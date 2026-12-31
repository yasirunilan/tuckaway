import { randomBytes, randomUUID } from "node:crypto";

import { MockLanguageModelV4 } from "ai/test";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { createAiAdapter, type AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter } from "@/lib/ai/fake";
import { normalizeDescription, type Description } from "@/lib/ai/schema";
import { readItemsPage } from "@/lib/export/read";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";
import { captureItem } from "@/lib/capture/capture";
import { sessionContext } from "@/lib/capture/context";
import { parseCapture } from "@/lib/capture/schema";
import { handleAnalyze } from "@/lib/items/analyze";
import { loadItem, openItem, toItemDetail, type ItemDetail } from "@/lib/items/detail";
import { listItems } from "@/lib/items/list";
import { handleRetry } from "@/lib/items/retry";
import { isUnreadable, readKeyOnce } from "@/lib/items/sealed-read";
import { TOKENIZER_VERSION } from "@/lib/search/words";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { makePng } from "@/lib/worker/enrichers/image-samples";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createQueue, type ClaimedJob } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { withMainKey, wrongMainKeys } from "../content-key-env";
import { openContent } from "../sealed";
import { admin, sealedFor } from "./helpers";
import { accountKeyOf, correctAs, describeAs, foundByWords, openedContent, openedFinalUrl, readableColumnsOf } from "./opened";
import { SEALED_LABEL, sealImage } from "./sealed-files";
import { createSearchUser, deleteSearchUser, type SearchUser } from "./search-helpers";

// Descriptions, final links and corrections stored sealed (USE-137, part 1,
// threats 217 and 219): whole worker runs against the local database, with
// the built-in fake models and a pretend web. Nothing here calls a model or
// the network. Every account and text is made up.
//
// Each test makes its own two accounts, A and B, which own nothing but what
// the test saves: the runs claim from the whole stack's queue, so the file
// is listed in tests/db/stack-alone.json.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

let a: SearchUser;
let b: SearchUser;
let files: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(async () => {
  [a, b] = await Promise.all([createSearchUser("sealing-alice"), createSearchUser("sealing-bob")]);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  if (files.length > 0) await admin.storage.from("items").remove(files);
  files = [];
  await Promise.all([deleteSearchUser(a), deleteSearchUser(b)]);
});

afterAll(async () => {
  await sql.end();
});

beforeAll(async () => {
  // Nothing of another file's may be due: these tests count jobs exactly.
  const [{ n }] = await sql`select count(*)::int as n from public.jobs where status = 'queued' and run_after <= now()`;
  expect(n).toBe(0);
});

// ---------------------------------------------------------------------------
// Saving, running and reading
// ---------------------------------------------------------------------------

type Saved = { note?: string; url?: string; image?: Uint8Array; sharedTitle?: string; skipAi?: boolean };

/** Save an item as the app's own session does, its link and note sealed (USE-137); its job is queued. */
async function save(user: SearchUser, { note, url, image, sharedTitle, skipAi }: Saved): Promise<string> {
  const id = randomUUID();
  if (image) {
    const file_path = `${user.id}/${id}.png`;
    // Sealed with the account's key for the item, as the upload route stores it (USE-140).
    const uploaded = await admin.storage.from("items").upload(file_path, await sealImage(user.id, id, image), { contentType: SEALED_LABEL });
    if (uploaded.error) throw new Error(`upload: ${uploaded.error.message}`);
    files.push(file_path);
  }
  const shared = { ...(sharedTitle === undefined ? {} : { sharedTitle }), ...(skipAi === undefined ? {} : { skipAi }) };
  const input = parseCapture(image ? { kind: "image", id, contentType: "image/png", note } : url ? { kind: "link", id, url, note, ...shared } : { kind: "note", id, note });
  if (!input.ok) throw new Error(`save: ${input.code}`);
  const ctx = sessionContext(user.id, user.client);
  const saved = await captureItem(ctx, await ctx.accountKey(), input.value);
  if (saved.outcome !== "created") throw new Error(`save: ${saved.outcome}`);
  return id;
}

/** The fake models, which count their calls. `embed: false`: no embedding model is set. */
function fakeAi({ embed = true, imageText }: { embed?: boolean; imageText?: string } = {}) {
  const meter = createFakeMeter();
  const ai = createAiAdapter({
    describe: { model: createFakeLanguageModel({ meter, imageText }), id: "fake/describe-v1" },
    embed: embed ? { model: createFakeEmbeddingModel({ meter }), id: "fake/embed-v2" } : null,
  });
  return { ai, meter };
}

type Rpc = { fn: string; args: Record<string, unknown> };

/** One worker run over both lanes: its result, its log, what it claimed and every database function it called. */
async function run(ai: AiAdapter, pages: Record<string, FakePage> = {}) {
  const calls: Rpc[] = [];
  const client = new Proxy(admin, {
    get(target, name) {
      if (name !== "rpc") return Reflect.get(target, name, target);
      return (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        return target.rpc(fn, args);
      };
    },
  });
  const queue = createQueue(client);
  const claimed: ClaimedJob[] = [];
  const keep = (jobs: ClaimedJob[]) => (claimed.push(...jobs), jobs);
  const watched = {
    ...queue,
    claimJobs: async (options: Parameters<typeof queue.claimJobs>[0]) => keep(await queue.claimJobs(options)),
    claimEmbedJobs: async (options: Parameters<typeof queue.claimEmbedJobs>[0]) => keep(await queue.claimEmbedJobs(options)),
  };
  const web = createFakeWeb(pages);
  const lines: Record<string, unknown>[] = [];
  const result = await runWorker({
    queue: watched,
    embedOnly: watched,
    createAi: () => ai,
    readBudget: () => FAR_CEILINGS,
    now: Date.now,
    log: (fields) => void lines.push({ ...fields }),
    enrichers: { note: enrichNote, link: createLinkEnricher(web.fetchPage), image: enrichImage },
  });
  return { result, lines, calls, claimed, web };
}

/** Everything stored of an account, as text: to compare before and after, byte for byte. */
async function everything(user: SearchUser): Promise<string> {
  return JSON.stringify({
    items: await sql`select * from public.items where user_id = ${user.id} order by id`,
    content: await sql`select * from public.item_content where user_id = ${user.id} order by item_id`,
    vectors: await sql`select item_id, model, embedding::text from public.item_embeddings where user_id = ${user.id} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${user.id} order by id`,
    usage: await sql`select * from public.usage where user_id = ${user.id} order by day`,
    keys: await sql`select user_id, kek_id, encode(wrapped, 'hex') as wrapped from public.account_keys where user_id = ${user.id}`,
  });
}

const keyRow = async (user: SearchUser) => JSON.parse(await everything(user)).keys as { wrapped: string }[];

/** The item page's item, read with the account's own session, or the code it can't be read for. */
async function pageOf(user: SearchUser, id: string): Promise<ItemDetail | string | null> {
  const row = await loadItem(user.client, user.id, id);
  if (!row) return null;
  const opened = await openItem(row, readKeyOnce(user.client, user.id), () => {});
  return isUnreadable(opened) ? opened.unreadable : toItemDetail(opened, user.id);
}

const statusOf = async (id: string) => (await admin.from("items").select("status").eq("id", id).single()).data?.status as string;
const jobsOf = async (id: string) => (await admin.from("jobs").select("kind, status, attempts, last_error").eq("item_id", id).order("created_at")).data!;
const reasonsFor = async (user: SearchUser, word: string) => (await foundByWords(user, word)).map((row) => ({ id: row.id, in: row.match.in }));

const page = (title: string, text: string): FakePage => ({ body: `<!doctype html><html><head><title>${title}</title></head><body><article><p>${text}</p></article></body></html>` });

/** The sealed columns of an item and of its content that hold something, after checking that each holds only bytes. */
async function sealedColumnsOf(id: string): Promise<string[]> {
  const [item, content] = await Promise.all([admin.from("items").select("*").eq("id", id).single(), admin.from("item_content").select("*").eq("item_id", id).single()]);
  const sealed = Object.entries({ ...item.data, ...content.data }).filter(([name, value]) => name.endsWith("_sealed") && value !== null);
  for (const [name, value] of sealed) expect(value, name).toMatch(/^\\x01[0-9a-f]{56,}$/);
  return sealed.map(([name]) => name.replace(/_sealed$/, "")).sort();
}

// ---------------------------------------------------------------------------
// What is stored, and what is shown
// ---------------------------------------------------------------------------

describe("after the worker describes an item", () => {
  it("a note, a link and an image hold their description and final link only sealed, and show, export and find as they should", async () => {
    const pages = { "https://short.test/go": { status: 302, headers: { location: "https://landed.test/tamarind" } }, "https://landed.test/tamarind": page("Quokka harbour", "Persimmon orchards along the estuary.") };
    const ids = {
      note: await save(a, { note: "Zanzibar lantern festival" }),
      link: await save(a, { url: "https://short.test/go", note: "Ocelot" }),
      image: await save(a, { image: makePng({ seed: randomBytes(24) }), note: "Pangolin" }),
    };
    const { ai } = fakeAi({ imageText: "kumquat ledger" });
    const { result, lines } = await run(ai, pages);
    expect(result).toMatchObject({ status: "ok", claimed: 3, done: 3 });

    for (const id of Object.values(ids)) {
      expect(await statusOf(id)).toBe("ready");
      expect(await readableColumnsOf(id)).toEqual([]);
    }
    const described = ["item_type", "summary", "tags", "title"];
    expect(await sealedColumnsOf(ids.note)).toEqual([...described, "user_note"].sort());
    expect(await sealedColumnsOf(ids.link)).toEqual([...described, "extracted_text", "final_url", "source_url", "user_note"].sort());
    expect(await sealedColumnsOf(ids.image)).toEqual([...described, "extracted_text", "user_note"].sort());

    // Opened, they are what the model gave.
    expect(await openedContent(ids.note)).toMatchObject({ user_id: a.id, title: "Zanzibar lantern festival", item_type: "note", tags: ["fake", "placeholder"], extracted_text: null, model: "fake/describe-v1", words_version: TOKENIZER_VERSION });
    expect(await openedContent(ids.link)).toMatchObject({ extracted_text: expect.stringContaining("Persimmon orchards") });
    expect(await openedFinalUrl(ids.link)).toBe("https://landed.test/tamarind");
    expect(await openedContent(ids.image)).toMatchObject({ extracted_text: "kumquat ledger", item_type: "image" });

    // Home, the item page and the export show them.
    const home = await listItems(a.client, a.id, null, 50);
    expect(home.items.find((row) => row.id === ids.note)).toMatchObject({ title: "Zanzibar lantern festival", unreadable: false });
    expect(await pageOf(a, ids.link)).toMatchObject({ title: expect.stringContaining("Quokka harbour"), url: "https://short.test/go", finalUrl: "https://landed.test/tamarind", summary: expect.stringContaining("fake model"), tags: ["fake", "placeholder"], text: { start: expect.stringContaining("Persimmon") }, unreadable: false });
    const exported = await readItemsPage(a.client, a.id, new Date().toISOString(), null);
    expect(exported.items.map((row) => [row.id, row.unreadable])).toEqual(expect.arrayContaining(Object.values(ids).map((id) => [id, false])));
    expect(exported.items.find((row) => row.id === ids.image)).toMatchObject({ description: { type: "image", text: "kumquat ledger" } });

    // Search finds each by a word of every field, and says which.
    expect(await reasonsFor(a, "zanzibar")).toEqual([{ id: ids.note, in: ["title", "note"] }]);
    expect(await reasonsFor(a, "quokka")).toEqual([{ id: ids.link, in: ["title"] }]);
    expect(await reasonsFor(a, "persimmon")).toEqual([{ id: ids.link, in: expect.arrayContaining(["text"]) }]);
    expect(await reasonsFor(a, "tamarind")).toEqual([{ id: ids.link, in: ["link"] }]);
    expect(await reasonsFor(a, "ocelot")).toEqual([{ id: ids.link, in: ["note"] }]);
    expect(await reasonsFor(a, "pangolin")).toEqual([{ id: ids.image, in: ["note"] }]);
    expect((await reasonsFor(a, "kumquat")).map((row) => row.id)).toEqual([ids.image]);
    expect((await reasonsFor(a, "kumquat"))[0].in).toContain("text");
    expect(new Set((await reasonsFor(a, "placeholder")).map((row) => row.id))).toEqual(new Set(Object.values(ids)));

    // None of it is in any row as it stands, nor in the log.
    const rows = JSON.parse(await everything(a));
    expect(JSON.stringify(rows.content)).not.toMatch(/zanzibar|quokka|persimmon|kumquat|tamarind|placeholder/i);
    expect(JSON.stringify(await sql`select row_to_json(i)::text from public.items i where user_id = ${a.id}`)).not.toMatch(/zanzibar|ocelot|pangolin|short\.test|tamarind/i);
    expect(JSON.stringify(lines)).not.toMatch(/zanzibar|quokka|persimmon|kumquat|tamarind|short\.test/i);
  });

  it("a second description replaces the first, a correction stays, and nothing readable is left behind by either", async () => {
    const id = await save(a, { note: "Saved first" });
    expect((await run(fakeAi({ embed: false }).ai)).result).toMatchObject({ done: 1 });
    const updatedAt = async () => (await admin.from("item_content").select("updated_at").eq("item_id", id).single()).data!.updated_at as string;
    const first = await updatedAt();
    expect(await correctAs(a, id, { title: "Marmalade", added: ["mine"], removed: ["fake"] })).toBe("saved");
    // A correction is not the AI writing.
    expect(await updatedAt()).toBe(first);
    expect(await readableColumnsOf(id)).toEqual([]);

    expect(await describeAs(a, id, { title: "Heliotrope", summary: "Second", tags: ["fake", "new"], extractedText: "xylophone", itemType: "article" })).toBe(true);
    expect(await updatedAt()).not.toBe(first);
    expect(await readableColumnsOf(id)).toEqual([]);
    expect(await openedContent(id)).toMatchObject({ title: "Heliotrope", summary: "Second", tags: ["fake", "new"], extracted_text: "xylophone", item_type: "article", owner_title: "Marmalade", owner_tags_added: ["mine"], owner_tags_removed: ["fake"] });
    expect(await pageOf(a, id)).toMatchObject({ title: "Marmalade", tags: ["new", "mine"], summary: "Second" });
    expect(await reasonsFor(a, "marmalade")).toEqual([{ id, in: ["title"] }]);
    expect(await reasonsFor(a, "xylophone")).toEqual([{ id, in: ["text"] }]);
    // Neither the title the owner replaced nor the tag they removed.
    for (const word of ["heliotrope", "fake", "placeholder"]) expect(await reasonsFor(a, word), word).toEqual([]);

    // A third with no text and no tags leaves none of the second's.
    expect(await describeAs(a, id, { title: "Third", summary: null, tags: [], extractedText: null })).toBe(true);
    expect(await openedContent(id)).toMatchObject({ title: "Third", summary: null, tags: [], extracted_text: null, owner_title: "Marmalade" });
    expect(await reasonsFor(a, "xylophone")).toEqual([]);
  });

  it("an embed-only job opens the description, sends the AI's words and never the owner's, and leaves every row of it as it was", async () => {
    const id = await save(a, { note: "A note with no vector yet" });
    expect((await run(fakeAi({ embed: false }).ai)).result).toMatchObject({ done: 1 });
    expect(await correctAs(a, id, { title: "Ownerword" })).toBe("saved");
    const before = JSON.parse(await everything(a));
    const { ai, meter } = fakeAi();
    const sent: string[] = [];
    const { result } = await run({ ...ai, embed: (text, options) => (sent.push(text), ai.embed(text, options)) });
    expect(result).toMatchObject({ claimed: 1, done: 1 });
    expect(meter.describe).toEqual([]);
    expect(sent).toEqual([expect.stringMatching(/^A note with no vector yet\nPlaceholder description[^]*fake placeholder\nA note with no vector yet$/)]);
    const after = JSON.parse(await everything(a));
    expect(after.vectors).toHaveLength(1);
    expect({ content: after.content, items: after.items, keys: after.keys }).toEqual({ content: before.content, items: before.items, keys: before.keys });
    expect(await readableColumnsOf(id)).toEqual([]);
  });

  it("a reply over each limit is cut as it was when the database checked it", async () => {
    const wide = "\u{1F600}";
    const reply: Description = {
      title: wide.repeat(400),
      summary: "s".repeat(4_001),
      itemType: "image",
      tags: Array.from({ length: 30 }, (_, n) => `tag ${n} ${"x".repeat(60)}`),
      extractedText: "é".repeat(200_100),
    };
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text" as const, text: JSON.stringify(reply) }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: { inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 2, text: 2, reasoning: undefined } },
        warnings: [],
      }),
    });
    const id = await save(a, { image: makePng({ seed: randomBytes(24) }) });
    expect((await run(createAiAdapter({ describe: { model, id: "test/describe" }, embed: null }))).result).toMatchObject({ done: 1 });
    const cut = normalizeDescription(reply);
    const stored = (await openedContent(id))!;
    expect(stored).toMatchObject({ title: cut.title, summary: cut.summary, item_type: cut.itemType, tags: cut.tags, extracted_text: cut.extractedText });
    // The limits the database's own checks hold the readable columns to.
    expect([stored.title.length, stored.summary.length, stored.tags.length, stored.extracted_text.length]).toEqual([500, 4_000, 20, 200_000]);
    for (const tag of stored.tags) expect(tag.length).toBeLessThanOrEqual(40);
  });

  it("the largest description of all is stored inside the worker's 5 seconds", async () => {
    const id = await save(a, { note: "the largest" });
    await sql`delete from public.jobs where item_id = ${id}`;
    // 200,000 characters of four bytes: the most the column takes, sealed.
    const text = Array.from({ length: 200_000 }, (_, n) => String.fromCodePoint(0x20000 + (n % 40_000))).join("");
    const wide = "\u{1F600}";
    const started = performance.now();
    expect(await describeAs(a, id, { title: wide.repeat(500), summary: wide.repeat(4_000), tags: Array.from({ length: 20 }, () => "é".repeat(40)), extractedText: text })).toBe(true);
    const ms = performance.now() - started;
    process.stdout.write(`largest store, ms: ${ms.toFixed(0)}\n`);
    expect(ms).toBeLessThan(5_000);
    expect((await openedContent(id))!.extracted_text).toBe(text);
  });
});

// ---------------------------------------------------------------------------
// The title a sharing app sent with a link (USE-209, decision 190, threat 273)
// ---------------------------------------------------------------------------

describe("a link with the title its sharing app sent", () => {
  /** The fake models, with everything each one is sent recorded. */
  function recordingAi() {
    const meter = createFakeMeter();
    const sent: string[] = [];
    // The fake models are objects; the adapter's types also allow a model's name.
    const record = <Model,>(model: Model, method: string): Model =>
      new Proxy(model as unknown as object, {
        get(target, name) {
          const value = Reflect.get(target, name, target);
          if (name !== method || typeof value !== "function") return value;
          return (options: unknown) => (sent.push(JSON.stringify(options)), value.call(target, options));
        },
      }) as unknown as Model;
    const ai = createAiAdapter({
      describe: { model: record(createFakeLanguageModel({ meter }), "doGenerate"), id: "fake/describe-v1" },
      embed: { model: record(createFakeEmbeddingModel({ meter }), "doEmbed"), id: "fake/embed-v2" },
    });
    return { ai, sent };
  }
  const sharedTitleOf = async (id: string) => (await admin.from("items").select("shared_title_sealed").eq("id", id).single()).data!.shared_title_sealed as string | null;

  it("is never sent to a model, is deleted when the page is read, and is kept and shown when it can't be", async () => {
    const pages = { "https://readable.test/page": page("Quokka harbour", "Persimmon orchards along the estuary."), "https://gone.test/page": { status: 404, body: "Not here" } };
    const readable = await save(a, { url: "https://readable.test/page", sharedTitle: "Kumquat shared title" });
    const gone = await save(a, { url: "https://gone.test/page", sharedTitle: "Quince shared title" });
    for (const id of [readable, gone]) expect(await sharedTitleOf(id)).toMatch(/^\\x01[0-9a-f]{56,}$/);

    const { ai, sent } = recordingAi();
    const { result, lines } = await run(ai, pages);
    expect(result).toMatchObject({ status: "ok", claimed: 2 });
    // The models were asked about the page that was read, and never sent either title.
    expect(sent.join("\n")).toContain("Persimmon");
    expect(sent.join("\n")).not.toMatch(/kumquat|quince/i);
    expect(JSON.stringify(lines)).not.toMatch(/kumquat|quince/i);

    // The page that was read ends as it would have with no title sent: its words go with it.
    expect(await statusOf(readable)).toBe("ready");
    expect(await sharedTitleOf(readable)).toBeNull();
    expect(await reasonsFor(a, "kumquat")).toEqual([]);
    expect(await pageOf(a, readable)).toMatchObject({ sharedTitle: null, readFailure: null });
    // The page that couldn't be read keeps it, shows it, and is found by it.
    expect(await statusOf(gone)).toBe("failed");
    expect(await pageOf(a, gone)).toMatchObject({ title: null, sharedTitle: "Quince shared title", readFailure: "gone" });
    expect(await reasonsFor(a, "quince")).toEqual([{ id: gone, in: ["title"] }]);
    // Positive for the first: the page's own words find the page that was read.
    expect((await reasonsFor(a, "persimmon")).map((found) => found.id)).toEqual([readable]);
  });

  // USE-261: shown while the link is marked "don't analyze", gone from the moment "Analyze this" has it read.
  it("is shown while the link is marked don't analyze, isn't while Analyze this has its page read, and is never sent to a model", async () => {
    const pages = { "https://readable.test/page": page("Quokka harbour", "Persimmon orchards along the estuary."), "https://gone.test/page": { status: 404, body: "Not here" } };
    const readable = await save(a, { url: "https://readable.test/page", sharedTitle: "Kumquat shared title", skipAi: true });
    const gone = await save(a, { url: "https://gone.test/page", sharedTitle: "Quince shared title", skipAi: true });
    expect(await pageOf(a, readable)).toMatchObject({ status: "ready", skipAi: true, sharedTitle: "Kumquat shared title" });
    expect(await reasonsFor(a, "kumquat")).toEqual([{ id: readable, in: ["title"] }]);
    expect(await reasonsFor(a, "quince")).toEqual([{ id: gone, in: ["title"] }]);

    for (const id of [readable, gone]) {
      const { data, error } = await a.client.rpc("analyze_item", { p_item_id: id });
      expect([error, data]).toEqual([null, "queued"]);
      expect(await pageOf(a, id)).toMatchObject({ status: "pending", title: null, sharedTitle: null });
    }
    expect(await reasonsFor(a, "kumquat")).toEqual([]);
    expect(await reasonsFor(a, "quince")).toEqual([]);

    const { ai, sent } = recordingAi();
    const { result, lines } = await run(ai, pages);
    expect(result).toMatchObject({ status: "ok", claimed: 2 });
    expect(sent.join("\n")).toContain("Persimmon");
    expect(sent.join("\n")).not.toMatch(/kumquat|quince/i);
    expect(JSON.stringify(lines)).not.toMatch(/kumquat|quince/i);
    // Read: the page's own title, and the shared one deleted. Not read: the shared title again.
    expect(await pageOf(a, readable)).toMatchObject({ status: "ready", title: expect.stringContaining("Quokka harbour"), sharedTitle: null });
    expect(await sharedTitleOf(readable)).toBeNull();
    expect(await reasonsFor(a, "kumquat")).toEqual([]);
    expect(await pageOf(a, gone)).toMatchObject({ status: "failed", readFailure: "gone", title: null, sharedTitle: "Quince shared title" });
    expect(await reasonsFor(a, "quince")).toEqual([{ id: gone, in: ["title"] }]);
  });

  it("stays when the owner corrects only the tags of a link marked don't analyze, and gives way for good to a title of theirs", async () => {
    const pages = { "https://readable.test/page": page("Quokka harbour", "Persimmon orchards along the estuary.") };
    const id = await save(a, { url: "https://readable.test/page", sharedTitle: "Kumquat shared title", skipAi: true });
    expect(await correctAs(a, id, { added: ["mine"], removed: [] })).toBe("saved");
    expect(await pageOf(a, id)).toMatchObject({ title: null, sharedTitle: "Kumquat shared title", tags: ["mine"], titleChanged: false });
    expect(await reasonsFor(a, "kumquat")).toEqual([{ id, in: ["title"] }]);
    // Another account can't correct it, nor find it by what it holds.
    expect(await correctAs(b, id, { title: "Bob's" })).not.toBe("saved");
    expect(await reasonsFor(b, "kumquat")).toEqual([]);

    expect(await correctAs(a, id, { title: "Marmalade", added: ["mine"], removed: [] })).toBe("saved");
    expect(await pageOf(a, id)).toMatchObject({ title: "Marmalade", sharedTitle: null, titleChanged: true });
    expect(await reasonsFor(a, "kumquat")).toEqual([]);
    expect((await a.client.rpc("analyze_item", { p_item_id: id })).data).toBe("queued");
    expect((await run(fakeAi().ai, pages)).result).toMatchObject({ status: "ok", claimed: 1, done: 1 });
    expect(await pageOf(a, id)).toMatchObject({ status: "ready", title: "Marmalade", sharedTitle: null, titleChanged: true });
    expect(await sharedTitleOf(id)).toBeNull();
    expect(await reasonsFor(a, "marmalade")).toEqual([{ id, in: ["title"] }]);
  });
});

// ---------------------------------------------------------------------------
// Two accounts (the issue's cross-account tests)
// ---------------------------------------------------------------------------

describe("two accounts in one worker run", () => {
  it("each job asks for its own account's key and no other, and what it seals opens with that key alone", async () => {
    // One described item of each account's with no vector, for the embed-only lane.
    const old = { a: await save(a, { note: "Alice's older marjoram note" }), b: await save(b, { note: "Bob's older marjoram note" }) };
    expect((await run(fakeAi({ embed: false }).ai)).result).toMatchObject({ claimed: 2, done: 2 });
    const keys = [await keyRow(a), await keyRow(b)];
    expect(keys.map((rows) => rows.length)).toEqual([1, 1]);
    expect(keys[0][0].wrapped).not.toBe(keys[1][0].wrapped);

    const fresh = { a: await save(a, { note: "Alice's new marjoram note" }), b: await save(b, { note: "Bob's new marjoram note" }) };
    const { result, calls, claimed } = await run(fakeAi().ai);
    expect(result).toMatchObject({ status: "ok", claimed: 4, done: 4 });
    expect(claimed.map((job) => [job.kind, job.userId, job.itemId]).sort()).toEqual(
      [
        ["enrich", a.id, fresh.a],
        ["enrich", b.id, fresh.b],
        ["reindex", a.id, old.a],
        ["reindex", b.id, old.b],
      ].sort(),
    );

    // Each key asked for with one job's own id, user and lock, and none offered: both accounts have one.
    const asked = calls.filter((call) => call.fn === "job_account_key").map(({ args }) => args);
    const named = claimed.map((job) => ({ p_job_id: job.jobId, p_user_id: job.userId, p_lock_token: job.lockToken, p_kek_id: null, p_wrapped: null }));
    for (const args of asked) expect(named).toContainEqual(args);
    for (const args of named) expect(asked).toContainEqual(args);
    expect([await keyRow(a), await keyRow(b)]).toEqual(keys);

    // openedContent opens with the row's own account's key; the other's does not.
    const [keyA, keyB] = [(await accountKeyOf(a.id))!, (await accountKeyOf(b.id))!];
    for (const [id, own, others] of [[fresh.a, keyA, keyB], [fresh.b, keyB, keyA]] as const) {
      const { data } = await admin.from("item_content").select("title_sealed").eq("item_id", id).single();
      const bytes = Buffer.from(data!.title_sealed.slice(2), "hex");
      expect(openContent(own, "item_content.title", id, bytes).toString()).toContain("new marjoram note");
      expect(() => openContent({ ...others, userId: own.userId }, "item_content.title", id, bytes)).toThrow();
    }
    // And each account finds only its own of the same words.
    expect(new Set((await foundByWords(a, "marjoram")).map((row) => row.id))).toEqual(new Set([old.a, fresh.a]));
    expect(new Set((await foundByWords(b, "marjoram")).map((row) => row.id))).toEqual(new Set([old.b, fresh.b]));
  });

  it("a key planted for one account holds that account's jobs, with their attempt and before any AI call; the other's finish", async () => {
    const other = await save(b, { note: "Bob's first note" });
    expect((await run(fakeAi().ai)).result).toMatchObject({ done: 1 });
    const ids = { first: await save(a, { note: "Alice's note" }), second: await save(a, { note: "Alice's other note" }), b: await save(b, { note: "Bob's note" }) };
    // B's wrapped key in A's row, once A's notes are saved with A's own.
    const own = await sql<{ wrapped: Buffer }[]>`select wrapped from public.account_keys where user_id = ${a.id}`;
    await sql`update public.account_keys set wrapped = (select wrapped from public.account_keys where user_id = ${b.id}) where user_id = ${a.id}`;
    const planted = await keyRow(a);

    const { ai, meter } = fakeAi();
    const { result, lines } = await run(ai);
    expect(result.status).toBe("ok");
    expect(meter.describe).toHaveLength(1);
    expect(meter.embed).toHaveLength(1);
    expect(await statusOf(ids.b)).toBe("ready");
    for (const id of [ids.first, ids.second]) {
      expect(await statusOf(id)).toBe("pending");
      expect(await openedContent(id)).toBeNull();
    }
    const held = [...(await jobsOf(ids.first)), ...(await jobsOf(ids.second))];
    expect(held.map((job) => [job.status, job.attempts])).toEqual([["queued", 0], ["queued", 0]]);
    // Each one the run took, held for the key: never as at the AI ceiling.
    // Which round takes which job is the claim's; ceiling.test.ts pins the order.
    const met = held.map((job) => job.last_error).filter((code) => code !== null);
    expect(met.length).toBeGreaterThan(0);
    expect(met.every((code) => code === "account_key")).toBe(true);
    expect(lines).toContainEqual(expect.objectContaining({ event: "job_finished", outcome: "released", errorCode: "account_key" }));
    expect(await keyRow(a)).toEqual(planted);

    // With A's own key back, the next run describes both.
    await sql`update public.account_keys set wrapped = ${own[0].wrapped} where user_id = ${a.id}`;
    expect((await run(fakeAi().ai)).result).toMatchObject({ status: "ok", claimed: 2, done: 2 });
    expect(await openedContent(ids.first)).toMatchObject({ user_id: a.id, title: "Alice's note" });
    expect(await openedContent(other)).toMatchObject({ user_id: b.id, title: "Bob's first note" });
  });

  it("an embed-only job is held by a key that won't open, and closed by a description that won't", async () => {
    const ids = { a: await save(a, { note: "Alice's note" }), b: await save(b, { note: "Bob's note" }) };
    expect((await run(fakeAi({ embed: false }).ai)).result).toMatchObject({ done: 2 });
    // A's key is now B's; B's title is A's, which no key of B's opens.
    const real = await sql<{ kek_id: string; wrapped: Buffer }[]>`select kek_id, wrapped from public.account_keys where user_id = ${a.id}`;
    await sql`update public.account_keys set wrapped = (select wrapped from public.account_keys where user_id = ${b.id}) where user_id = ${a.id}`;
    await sql`update public.item_content set title_sealed = (select title_sealed from public.item_content where item_id = ${ids.a}) where item_id = ${ids.b}`;
    const { ai, meter } = fakeAi();
    const { result } = await run(ai);
    expect(result).toMatchObject({ status: "ok", claimed: 2, done: 1, released: 1 });
    expect(meter.embed).toEqual([]);
    const embedJob = async (id: string) => (await jobsOf(id)).find((job) => job.kind === "reindex");
    expect(await embedJob(ids.a)).toMatchObject({ status: "queued", attempts: 0, last_error: "account_key" });
    expect(await embedJob(ids.b)).toMatchObject({ status: "done", last_error: "unreadable" });
    // With A's own key back, the held job is done.
    await sql`update public.account_keys set wrapped = ${real[0].wrapped} where user_id = ${a.id}`;
    expect((await run(fakeAi().ai)).result).toMatchObject({ claimed: 1, done: 1 });
    expect(JSON.parse(await everything(a)).vectors).toHaveLength(1);
    expect(JSON.parse(await everything(b)).vectors).toEqual([]);
  });

  it("A's sealed title and words copied into B's row: B sees the fixed state, can't correct it, and never finds it", async () => {
    const ids = { a: await save(a, { note: "Alice's heron" }), b: await save(b, { note: "Bob's walrus" }) };
    expect((await run(fakeAi().ai)).result).toMatchObject({ done: 2 });
    expect((await foundByWords(b, "walrus")).map((row) => row.id)).toEqual([ids.b]);
    await sql`update public.item_content t set title_sealed = s.title_sealed, head_words = s.head_words, text_words = s.text_words
                from public.item_content s where s.item_id = ${ids.a} and t.item_id = ${ids.b}`;
    await sql`update public.items t set own_words = s.own_words from public.items s where s.id = ${ids.a} and t.id = ${ids.b}`;
    const before = await everything(b);
    expect(await pageOf(b, ids.b)).toBe("unreadable");
    expect(await correctAs(b, ids.b, { title: "Mine now" })).toBe("server_error");
    expect(await everything(b)).toBe(before);
    for (const word of ["heron", "walrus"]) expect(await foundByWords(b, word)).toEqual([]);
    // A's own is as it was, and A finds it.
    expect((await foundByWords(a, "heron")).map((row) => row.id)).toEqual([ids.a]);
    expect(await pageOf(a, ids.a)).toMatchObject({ title: "Alice's heron" });
  });
});

// ---------------------------------------------------------------------------
// Sealed links and notes in the worker (USE-137, part 2)
// ---------------------------------------------------------------------------

describe("a sealed link and note", () => {
  const pages = { "https://a-site.test/alpha": page("Alpha", "Apricot groves."), "https://b-site.test/beta": page("Beta", "Bramble hedges."), "https://a-site.test/gamma": page("Gamma", "Gooseberry rows.") };

  /** The fake models, with what each describe and embed call was sent. */
  function recordingAi() {
    const { ai, meter } = fakeAi({ imageText: "words in a picture" });
    const described: { kind: string; text?: string; url?: string }[] = [];
    const embedded: string[] = [];
    const recording: AiAdapter = {
      ...ai,
      describe: (input, options) => (described.push({ kind: input.kind, ...(input.kind === "text" ? { text: input.text, url: "url" in input ? input.url : undefined } : {}) }), ai.describe(input, options)),
      embed: (text, options) => (embedded.push(text), ai.embed(text, options)),
    };
    return { ai: recording, meter, described, embedded };
  }

  it("of both accounts in one run are each opened with their own account's key, and the fetcher and the AI get exactly what was saved", async () => {
    const notes = { aLink: "Alice's quince", aImage: "Alice's medlar", bLink: "Bob's sorrel", bNote: "Bob's damson" };
    const ids = {
      aLink: await save(a, { url: "https://a-site.test/alpha", note: notes.aLink }),
      aImage: await save(a, { image: makePng({ seed: randomBytes(24) }), note: notes.aImage }),
      bLink: await save(b, { url: "https://b-site.test/beta", note: notes.bLink }),
      bNote: await save(b, { note: notes.bNote }),
    };
    const { ai, described, embedded } = recordingAi();
    const { result, web, calls } = await run(ai, pages);
    expect(result).toMatchObject({ status: "ok", claimed: 4, done: 4 });

    // The saved addresses, each once, and never another.
    expect([...web.requested].sort()).toEqual(["https://a-site.test/alpha", "https://b-site.test/beta"]);
    expect(described.filter((call) => call.kind === "text").map((call) => call.url ?? call.text).sort()).toEqual(["https://a-site.test/alpha", "https://b-site.test/beta", notes.bNote].sort());
    expect(described.map((call) => call.kind).sort()).toEqual(["image", "text", "text", "text"]);
    // Each note in the text its own item is embedded from, and in no other.
    for (const note of Object.values(notes)) expect(embedded.filter((text) => text.includes(note)), note).toHaveLength(1);
    expect(embedded.filter((text) => Object.values(notes).filter((note) => text.includes(note)).length > 1)).toEqual([]);

    // Each job's key was its own account's, asked for with the job's own user.
    const asked = calls.filter((call) => call.fn === "job_account_key").map(({ args }) => args.p_user_id);
    expect(asked.sort()).toEqual([a.id, a.id, b.id, b.id].sort());
    for (const [name, id] of Object.entries(ids)) {
      expect(await readableColumnsOf(id), name).toEqual([]);
      expect(await statusOf(id), name).toBe("ready");
    }
    // The words of a link follow its saved address and its note, and the address it led to.
    expect(await reasonsFor(a, "quince")).toEqual([{ id: ids.aLink, in: ["note"] }]);
    expect(await reasonsFor(a, "medlar")).toEqual([{ id: ids.aImage, in: ["note"] }]);
    expect((await reasonsFor(b, "damson")).map((row) => row.id)).toEqual([ids.bNote]);
    for (const word of ["quince", "medlar", "alpha"]) expect(await foundByWords(b, word), word).toEqual([]);
    for (const word of ["sorrel", "damson", "beta"]) expect(await foundByWords(a, word), word).toEqual([]);
  });

  it("copied from A's item into B's rows: B sees the fixed state, B's jobs fail for good with no fetch or AI call, and B finds nothing of A's", async () => {
    const mine = await save(a, { url: "https://a-site.test/alpha", note: "Alice's quince" });
    await sql`delete from public.jobs where item_id = ${mine}`;
    const theirs = { link: await save(b, { url: "https://b-site.test/beta" }), note: await save(b, { note: "Bob's damson" }), linkNote: await save(b, { url: "https://a-site.test/gamma", note: "Bob's sorrel" }) };
    await sql`update public.items t set source_url_sealed = s.source_url_sealed, own_words = s.own_words from public.items s where s.id = ${mine} and t.id = ${theirs.link}`;
    await sql`update public.items t set user_note_sealed = s.user_note_sealed, own_words = s.own_words from public.items s where s.id = ${mine} and t.id = ${theirs.note}`;
    await sql`update public.items t set user_note_sealed = s.user_note_sealed from public.items s where s.id = ${mine} and t.id = ${theirs.linkNote}`;
    const beforeA = await everything(a);

    // The home list shows a link by its address, so a link's note does not change its row.
    const home = await listItems(b.client, b.id, null, 50);
    expect(home.items.map((row) => [row.id, row.unreadable, row.title, row.site])).toEqual(expect.arrayContaining([theirs.link, theirs.note].map((id) => [id, true, "", null])));
    for (const id of Object.values(theirs)) expect(await pageOf(b, id)).toBe("unreadable");

    const { ai, meter, described } = recordingAi();
    const { result, web, lines } = await run(ai, pages);
    expect(result).toMatchObject({ claimed: 3, failed: 3 });
    expect([web.requested, described, meter.embed]).toEqual([[], [], []]);
    for (const id of Object.values(theirs)) {
      expect(await jobsOf(id)).toEqual([{ kind: "enrich", status: "failed", attempts: 1, last_error: "unreadable" }]);
      expect(await statusOf(id)).toBe("failed");
      expect(await openedContent(id)).toBeNull();
    }
    expect(lines.filter((line) => line.event === "job_finished").map((line) => line.errorCode)).toEqual(["unreadable", "unreadable", "unreadable"]);
    // The third kept its own words, which are B's: only its note was moved.
    for (const word of ["quince", "alpha", "damson"]) expect(await foundByWords(b, word), word).toEqual([]);
    expect((await foundByWords(a, "quince")).map((row) => row.id)).toEqual([mine]);
    expect(await everything(a)).toBe(beforeA);
  });

});

// ---------------------------------------------------------------------------
// A wrong main key
// ---------------------------------------------------------------------------

describe("with the main key refused", () => {
  const wrong = wrongMainKeys()[0].settings;

  it("a run ends content_key with every job, item, description and count as it was, and the right key then does the work", async () => {
    const described = await save(a, { note: "Described already" });
    expect((await run(fakeAi({ embed: false }).ai)).result).toMatchObject({ done: 1 });
    const waiting = await save(a, { note: "Waiting" });
    const before = await everything(a);
    const { ai, meter } = fakeAi();
    const { result, claimed } = await withMainKey(wrong, () => run(ai));
    expect(result).toMatchObject({ status: "content_key", claimed: 0 });
    expect(claimed).toEqual([]);
    expect([meter.describe, meter.embed]).toEqual([[], []]);
    expect(await everything(a)).toBe(before);

    expect((await run(fakeAi().ai)).result).toMatchObject({ status: "ok", claimed: 2, done: 2 });
    expect(await openedContent(waiting)).toMatchObject({ title: "Waiting" });
    expect(JSON.parse(await everything(a)).vectors.map((row: { item_id: string }) => row.item_id).sort()).toEqual([described, waiting].sort());
  });

  it("a correction, \"Try again\" and \"Analyze this\" answer 500, with nothing written or counted", async () => {
    const failed = await save(a, { note: "Failed" });
    await sql`update public.jobs set status = 'failed', last_error = 'ai_error' where item_id = ${failed}`;
    await sql`update public.items set status = 'failed' where id = ${failed}`;
    const markedId = randomUUID();
    const { data: marked, error } = await a.client.from("items").insert({ id: markedId, kind: "note", user_note_sealed: await sealedFor(a.id, "items.user_note", markedId, "Not analyzed"), skip_ai: true }).select("id").single();
    if (error) throw new Error(error.message);

    const lines: string[] = [];
    const deps = { authenticate: async () => ({ userId: a.id, supabase: a.client }), log: (line: string) => void lines.push(line), now: Date.now };
    const ask = (action: string, id: string) =>
      new Request(`https://tuckaway.example/api/items/${id}/${action}`, { method: "POST", headers: { origin: "https://tuckaway.example", host: "tuckaway.example", "content-type": "application/json" }, body: "{}" });
    const all = async () => [
      await correctAs(a, failed, { title: "Corrected" }),
      (await handleRetry(ask("retry", failed), failed, deps)).status,
      (await handleAnalyze(ask("analyze", marked.id), marked.id, deps)).status,
    ];
    const before = await everything(a);
    expect(await withMainKey(wrong, all)).toEqual(["server_error", 500, 500]);
    expect(await everything(a)).toBe(before);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["content_key", "content_key"]);
    // With the right key the same three go through.
    expect(await all()).toEqual(["saved", 200, 200]);
    await sql`delete from public.jobs where user_id = ${a.id}`;
  });
});
