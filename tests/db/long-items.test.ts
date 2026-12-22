import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapter, MAX_EMBED_BYTES, MAX_OUTPUT_TOKENS, SHORT_EMBED_BYTES, type AiAdapter } from "@/lib/ai/adapter";
import {
  createFakeEmbeddingModel,
  createFakeLanguageModel,
  createFakeMeter,
  FAKE_EMBED_MAX_TOKENS,
  fakeBilled,
  fakeEmbedding,
  type FakeDecline,
  type FakeEmbeddingOptions,
  type FakeLanguageOptions,
} from "@/lib/ai/fake";
import { sampleText } from "@/lib/ai/samples";
import { createFakeWeb } from "@/lib/fetcher/testing";
import { processJob } from "@/lib/worker/enrich";
import { enrichImage, FALLBACK_IMAGE_TITLE } from "@/lib/worker/enrichers/image";
import { makePng } from "@/lib/worker/enrichers/image-samples";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, type ClaimedJob } from "@/lib/worker/queue";

import { admin, sealedItem } from "./helpers";
import { foundByWords, openedContent, scrambledFor } from "./opened";
import { SEALED_LABEL, sealImage } from "./sealed-files";
import { createSearchUser, deleteSearchUser, type SearchUser } from "./search-helpers";

// USE-36, through the worker's own job code and the local database: the two
// kinds of item that lost their description in the first check with a live
// model, and the tokens that were billed and not counted. The models are the
// built-in fake ones, set to behave as the live ones did. Every text here is
// made up. Any network call other than to the local stack fails the test.
//
// The local stack is shared, and a worker run claims whatever job is due. So
// no test here starts a run or leaves a job waiting: each item is saved with
// no job, given one that is already claimed by this file, and handed to the
// code that works on one claimed job. The fake models' own books then hold
// this file's calls and nobody else's.
let a: SearchUser;
let b: SearchUser;
let addedItems: string[] = [];
let addedFiles: string[] = [];

const realFetch = globalThis.fetch;

beforeAll(async () => {
  [a, b] = await Promise.all([createSearchUser("long-alice"), createSearchUser("long-bob")]);
});

beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  if (addedItems.length > 0) {
    const { error } = await admin.from("items").delete().in("id", addedItems);
    if (error) throw new Error(`delete items: ${error.message}`);
  }
  if (addedFiles.length > 0) await admin.storage.from("items").remove(addedFiles);
  addedItems = [];
  addedFiles = [];
});

afterAll(async () => {
  // Nothing of this file may be left behind on the shared stack.
  const left = await admin.from("jobs").select("id").in("user_id", [a.id, b.id]);
  expect(left.data).toEqual([]);
  await Promise.all([deleteSearchUser(a), deleteSearchUser(b)]);
});

type Saved = { kind: "note"; note: string } | { kind: "link"; url: string; note?: string } | { kind: "image"; bytes: Uint8Array; note?: string };

/**
 * Save an item and hand back a job for it that this file holds. The item is
 * inserted as "don't analyze", which queues nothing, then made an ordinary
 * pending item with a job that is already running under this file's lock.
 */
async function saveAndClaim(user: SearchUser, saved: Saved): Promise<ClaimedJob> {
  const itemId = randomUUID();
  let filePath: string | null = null;
  if (saved.kind === "image") {
    filePath = `${user.id}/${itemId}.png`;
    // Sealed with the account's key for the item, as the app stores it (USE-140).
    const uploaded = await admin.storage.from("items").upload(filePath, await sealImage(user.id, itemId, saved.bytes), { contentType: SEALED_LABEL });
    if (uploaded.error) throw new Error(`upload: ${uploaded.error.message}`);
    addedFiles.push(filePath);
  }
  // Sealed with the account's own key, as the app saves it (USE-143).
  const item = await admin.from("items").insert(
    await sealedItem({
      id: itemId,
      user_id: user.id,
      kind: saved.kind,
      source_url: saved.kind === "link" ? saved.url : null,
      file_path: filePath,
      user_note: saved.note ?? null,
      skip_ai: true,
    }),
  );
  if (item.error) throw new Error(`save item: ${item.error.message}`);
  addedItems.push(itemId);
  const pending = await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", itemId);
  if (pending.error) throw new Error(`make pending: ${pending.error.message}`);

  const lockToken = randomUUID();
  const job = await admin
    .from("jobs")
    .insert({ user_id: user.id, item_id: itemId, kind: "enrich", status: "running", attempts: 1, locked_at: new Date().toISOString(), lock_token: lockToken })
    .select("id, max_attempts")
    .single();
  if (job.error) throw new Error(`claim job: ${job.error.message}`);
  return { jobId: job.data.id, userId: user.id, itemId, kind: "enrich", attempts: 1, maxAttempts: job.data.max_attempts, lockToken, priority: 0 };
}

/** The fake models with a meter: the provider's own books for this one adapter. */
function fakeAi(language: FakeLanguageOptions = {}, embedding: FakeEmbeddingOptions | null = {}) {
  const meter = createFakeMeter();
  const ai = createAiAdapter({
    describe: { model: createFakeLanguageModel({ ...language, meter }), id: "fake/describe-v1" },
    embed: embedding ? { model: createFakeEmbeddingModel({ ...embedding, meter }), id: "fake/embed-v2" } : null,
  });
  return { ai, meter };
}

/** Work on one claimed job as the worker does, with the app's own enrichers over a pretend web. */
async function work(job: ClaimedJob, ai: AiAdapter, pages: Record<string, string> = {}) {
  const web = createFakeWeb(Object.fromEntries(Object.entries(pages).map(([url, body]) => [url, { body }])));
  const enrichers: EnricherRegistry = { note: enrichNote, link: createLinkEnricher(web.fetchPage), image: enrichImage };
  const lines: string[] = [];
  const outcome = await processJob(job, { queue: createQueue(admin), ai, budget: FAR_CEILINGS, log: createWorkerLogger((line) => lines.push(line)), now: Date.now, enrichers }, 60_000);
  return { outcome, line: JSON.parse(lines[0] ?? "{}") as Record<string, unknown>, raw: lines.join("\n"), web };
}

const itemOf = async (itemId: string) => (await admin.from("items").select("status").eq("id", itemId).single()).data;
const vectorsOf = async (itemId: string) => (await admin.from("item_embeddings").select("user_id, model, embedding").eq("item_id", itemId)).data ?? [];
const jobOf = async (jobId: string) => (await admin.from("jobs").select("status, attempts, last_error").eq("id", jobId).single()).data;

/** A user's token counters, summed over all days. */
async function counted(user: SearchUser) {
  const { data, error } = await admin.from("usage").select("ai_input_tokens, ai_output_tokens, embedding_tokens").eq("user_id", user.id);
  if (error) throw new Error(`usage: ${error.message}`);
  return (data ?? []).reduce(
    (sum, row) => ({ input: sum.input + Number(row.ai_input_tokens), output: sum.output + Number(row.ai_output_tokens), embedding: sum.embedding + Number(row.embedding_tokens) }),
    { input: 0, output: 0, embedding: 0 },
  );
}

const added = (after: Awaited<ReturnType<typeof counted>>, before: Awaited<ReturnType<typeof counted>>) => ({
  input: after.input - before.input,
  output: after.output - before.output,
  embedding: after.embedding - before.embedding,
});

const page = (title: string, text: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><article><p>${text}</p></article></body></html>`;

/** About 4,500 made-up words: far more than a reply of 4,000 tokens holds. */
const DENSE_TEXT = sampleText("english", 26_000);
const uniquePng = () => makePng({ seed: randomBytes(24) });

describe("a long page in a script that costs many tokens a character", () => {
  it.each([
    ["Sinhala", "sinhala", "පැරණි නගරය ගැන ලිපියක්"],
    ["Japanese", "japanese", "古い城についての記事"],
    ["Arabic", "arabic", "مقالة عن مدينة قديمة"],
  ] as const)("in %s ends ready with its title, summary, tags, page text and a vector, after one description", async (_name, script, title) => {
    // Longer than the 8,000 characters that were embedded before, which in
    // Sinhala were more tokens than the embedding model takes.
    const text = sampleText(script, 30_000);
    const url = `https://pages.test/${randomUUID()}`;
    const job = await saveAndClaim(a, { kind: "link", url });
    const { ai, meter } = fakeAi();
    const [before, beforeB] = [await counted(a), await counted(b)];

    const { outcome, line } = await work(job, ai, { [url]: page(title, text) });

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ outcome: "done", description: "ok", vector: "stored" });
    expect(await itemOf(job.itemId)).toEqual({ status: "ready" });
    expect(await jobOf(job.jobId)).toEqual({ status: "done", attempts: 1, last_error: null });
    const content = (await openedContent(job.itemId))!;
    expect(content.user_id).toBe(a.id);
    // The fake model titles an item by its first words: the page's own title comes first.
    expect(content.title.startsWith(title)).toBe(true);
    expect(content.summary).toMatch(/fake model/);
    expect(content.tags.length).toBeGreaterThan(0);
    // The whole page text, not only what was embedded.
    expect(content.extracted_text).toBe(text);

    // One description, one embed request that the model accepted.
    expect(meter.describe).toEqual([expect.objectContaining({ form: "full", finish: "stop" })]);
    expect(meter.embed).toHaveLength(1);
    expect(meter.embed[0]).toMatchObject({ refused: false });
    expect(meter.embed[0].bytes).toBeLessThanOrEqual(MAX_EMBED_BYTES);
    expect(meter.embed[0].tokens).toBeLessThanOrEqual(FAKE_EMBED_MAX_TOKENS);
    const vectors = await vectorsOf(job.itemId);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toMatchObject({ user_id: a.id, model: "fake/embed-v2" });

    // The counters equal the provider's own numbers, and only the owner's moved.
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter).embedding).toBeGreaterThan(0);
    expect(await counted(b)).toEqual(beforeB);

    // Found by a word of its own text, by its owner only.
    const word = text.split(" ")[0].slice(0, 5);
    if (script !== "japanese") expect((await foundByWords(a, word)).map((hit) => hit.id)).toContain(job.itemId);
    expect(await foundByWords(b, word)).toEqual([]);
  });

  it("in Sinhala was refused before: the first 8,000 characters are more than the fake model takes, as with the live one", async () => {
    const model = createFakeEmbeddingModel() as unknown as { doEmbed: (o: unknown) => Promise<unknown> };
    await expect(model.doEmbed({ values: [sampleText("sinhala", 8000)] })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe("an embedding that cannot be made", () => {
  it("does not throw away the description or cause a second one: the item is ready without a vector and keyword search finds it", async () => {
    const text = sampleText("sinhala", 30_000);
    const url = `https://pages.test/${randomUUID()}`;
    const job = await saveAndClaim(a, { kind: "link", url, note: "heron sanctuary reading list" });
    // An embedding model that refuses every input this page can be cut to.
    const { ai, meter } = fakeAi({}, { maxInputTokens: 50 });
    const before = await counted(a);

    const { outcome, line, raw, web } = await work(job, ai, { [url]: page("Wetland birds of the old canal", text) });

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ outcome: "done", description: "ok", vector: "failed" });
    expect(line.errorCode).toBeUndefined();
    expect(await itemOf(job.itemId)).toEqual({ status: "ready" });
    // Done on the first attempt: nothing is queued to fetch and describe it again.
    expect(await jobOf(job.jobId)).toEqual({ status: "done", attempts: 1, last_error: null });
    expect(web.requested).toHaveLength(1);
    expect(meter.describe).toHaveLength(1);
    // Asked twice, the second time much shorter, and refused twice.
    expect(meter.embed.map((call) => call.refused)).toEqual([true, true]);
    expect(meter.embed[0].bytes).toBeGreaterThan(SHORT_EMBED_BYTES);
    expect(meter.embed[1].bytes).toBeLessThanOrEqual(SHORT_EMBED_BYTES);

    const content = (await openedContent(job.itemId))!;
    expect(content.title.startsWith("Wetland birds of the old canal")).toBe(true);
    expect(content.extracted_text).toBe(text);
    expect(content.summary).toMatch(/fake model/);
    expect(await vectorsOf(job.itemId)).toEqual([]);

    // The description was billed and is counted; a refused embedding costs nothing.
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter)).toMatchObject({ embedding: 0 });
    expect(fakeBilled(meter).input).toBeGreaterThan(0);

    // Keyword search finds it by its title, its note and its page text.
    for (const query of ["wetland", "heron sanctuary", text.split(" ")[0].slice(0, 5)]) {
      expect((await foundByWords(a, query)).map((hit) => hit.id)).toContain(job.itemId);
    }
    // Nothing of the page or of the provider's refusal is in the log line.
    expect(raw).not.toContain("maximum input length");
    expect(raw).not.toContain(text.slice(0, 5));
  });

  it("is made from a much shorter text when the model's limit is smaller than the first cut", async () => {
    const text = sampleText("sinhala", 30_000);
    const url = `https://pages.test/${randomUUID()}`;
    const job = await saveAndClaim(a, { kind: "link", url });
    const { ai, meter } = fakeAi({}, { maxInputTokens: 2048 });
    const before = await counted(a);

    const { outcome, line } = await work(job, ai, { [url]: page("A long page", text) });

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ description: "ok", vector: "stored" });
    expect(meter.describe).toHaveLength(1);
    expect(meter.embed.map((call) => call.refused)).toEqual([true, false]);
    expect(await vectorsOf(job.itemId)).toHaveLength(1);
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter).embedding).toBe(meter.embed[1].tokens);
  });

  it("because the provider fails is the same: a ready item, one description, no vector", async () => {
    const job = await saveAndClaim(a, { kind: "note", note: "quince jelly needs more sugar than you think" });
    const { ai: fake, meter } = fakeAi({}, null);
    let embedCalls = 0;
    const ai: AiAdapter = {
      describe: fake.describe,
      async embed() {
        embedCalls++;
        throw new Error("the provider is down");
      },
    };
    const before = await counted(a);
    const { outcome, line } = await work(job, ai);
    expect(outcome).toBe("done");
    expect(line).toMatchObject({ description: "ok", vector: "failed" });
    expect(embedCalls).toBe(1);
    expect(meter.describe).toHaveLength(1);
    expect(await jobOf(job.jobId)).toMatchObject({ status: "done", attempts: 1 });
    expect((await openedContent(job.itemId))!.title).toBe("quince jelly needs more sugar than you think");
    expect(await vectorsOf(job.itemId)).toEqual([]);
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect((await foundByWords(a, "quince")).map((hit) => hit.id)).toContain(job.itemId);
  });
});

describe("a screenshot full of text", () => {
  it("ends ready with a real title and summary and as much of its text as fits, from one request", async () => {
    const job = await saveAndClaim(a, { kind: "image", bytes: uniquePng() });
    const { ai, meter } = fakeAi({ imageText: DENSE_TEXT });
    const [before, beforeB] = [await counted(a), await counted(b)];

    const { outcome, line } = await work(job, ai);

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ outcome: "done", description: "cut", vector: "stored" });
    expect(await itemOf(job.itemId)).toEqual({ status: "ready" });
    const content = (await openedContent(job.itemId))!;
    expect(content.title).toBe("old city hill palace water garden wall painting");
    expect(content.title).not.toBe(FALLBACK_IMAGE_TITLE);
    expect(content.summary).toMatch(/fake model/);
    expect(content.tags.length).toBeGreaterThan(0);
    expect(content.item_type).toBe("image");
    // The start of the text, as far as the reply got.
    expect(content.extracted_text.length).toBeGreaterThan(14_000);
    expect(DENSE_TEXT.startsWith(content.extracted_text)).toBe(true);

    // The reply was cut at the limit, and no second request was made at all.
    expect(meter.describe).toEqual([expect.objectContaining({ form: "full", finish: "length", outputTokens: MAX_OUTPUT_TOKENS.image })]);
    expect(await vectorsOf(job.itemId)).toHaveLength(1);
    // The cut reply's tokens are in the counters: before, none of them were.
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(added(await counted(a), before).output).toBe(MAX_OUTPUT_TOKENS.image);
    expect(await counted(b)).toEqual(beforeB);
    expect((await foundByWords(a, "palace garden")).map((hit) => hit.id)).toContain(job.itemId);
  });

  it("gets a real title and summary from a second, different request when the cut reply cannot be used", async () => {
    // A model that spends nearly the whole limit before it writes: the reply
    // stops in the summary. Asked without the text, the answer fits.
    const job = await saveAndClaim(a, { kind: "image", bytes: uniquePng() });
    const { ai, meter } = fakeAi({ imageText: DENSE_TEXT, minReasoningTokens: [MAX_OUTPUT_TOKENS.image - 30, 0] });
    const before = await counted(a);

    const { outcome, line } = await work(job, ai);

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ description: "cut", vector: "stored" });
    expect(meter.describe.map((call) => [call.form, call.finish])).toEqual([
      ["full", "length"],
      ["short", "stop"],
    ]);
    const content = (await openedContent(job.itemId))!;
    expect(content.title).toBe("old city hill palace water garden wall painting");
    expect(content.summary).toMatch(/fake model/);
    expect(content.extracted_text).toBeNull();
    // Both requests were billed, the hidden reasoning included, and both are counted.
    expect(meter.describe[0]).toMatchObject({ reasoningTokens: MAX_OUTPUT_TOKENS.image - 30, outputTokens: MAX_OUTPUT_TOKENS.image });
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
  });

  it("that no reply can be had for keeps the placeholder title, has no vector, and every token is still counted", async () => {
    // Reasoning takes the whole output limit on both requests.
    const job = await saveAndClaim(a, { kind: "image", bytes: uniquePng() });
    const { ai, meter } = fakeAi({ imageText: DENSE_TEXT, minReasoningTokens: 5000 });
    const before = await counted(a);

    const { outcome, line } = await work(job, ai);

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ description: "fallback", vector: "none" });
    expect(await openedContent(job.itemId)).toMatchObject({ title: FALLBACK_IMAGE_TITLE, summary: null, tags: [], extracted_text: null });
    // The placeholder is not embedded: the embedding model was never called.
    expect(meter.embed).toEqual([]);
    expect(await vectorsOf(job.itemId)).toEqual([]);
    // The second request was not the first one again.
    expect(meter.describe.map((call) => [call.form, call.finish])).toEqual([
      ["full", "length"],
      ["short", "length"],
    ]);
    // 8,000 output tokens were billed for nothing, and all of them are counted.
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter).output).toBe(2 * MAX_OUTPUT_TOKENS.image);
    expect(fakeBilled(meter).input).toBeGreaterThan(0);
  });

  it("with a note and no usable reply is embedded by the note alone, never by its title", async () => {
    const note = "ferry timetable for the island";
    const job = await saveAndClaim(a, { kind: "image", bytes: uniquePng(), note: `${note}\nsecond line` });
    const { ai, meter } = fakeAi({ invalidReplies: 2 });
    const before = await counted(a);

    const { line } = await work(job, ai);

    expect(line).toMatchObject({ description: "fallback", vector: "stored" });
    expect((await openedContent(job.itemId))!.title).toBe(note);
    const vectors = await vectorsOf(job.itemId);
    expect(vectors).toHaveLength(1);
    // Scrambled with the account's key, as every stored vector is (USE-139).
    expect(JSON.parse(vectors[0].embedding)).toEqual((await scrambledFor(a.id, fakeEmbedding(`${note}\nsecond line`))).map((value) => expect.closeTo(value, 5)));
    // Two invalid replies, both billed, both counted, and the embedding too.
    expect(meter.describe).toHaveLength(2);
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter).embedding).toBeGreaterThan(0);
  });

  it("two of which, with no usable reply and no note, do not end with the same vector: they have none", async () => {
    const jobs = [await saveAndClaim(a, { kind: "image", bytes: uniquePng() }), await saveAndClaim(a, { kind: "image", bytes: uniquePng() })];
    for (const job of jobs) {
      const { ai } = fakeAi({ invalidReplies: 2 });
      expect((await work(job, ai)).outcome).toBe("done");
      expect((await openedContent(job.itemId))!.title).toBe(FALLBACK_IMAGE_TITLE);
      expect(await vectorsOf(job.itemId)).toEqual([]);
    }
  });
});

describe("every billed token", () => {
  it("of an invalid reply is counted, with the reply that followed it", async () => {
    const job = await saveAndClaim(a, { kind: "note", note: "renew the allotment lease before March" });
    const { ai, meter } = fakeAi({ invalidReplies: 1 });
    const [before, beforeB] = [await counted(a), await counted(b)];

    const { outcome, line } = await work(job, ai);

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ description: "ok", vector: "stored" });
    expect(meter.describe).toHaveLength(2);
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    // More than the one reply that was used.
    expect(fakeBilled(meter).input).toBe(meter.describe[0].inputTokens * 2);
    expect(await counted(b)).toEqual(beforeB);
  });

  it("is counted on a job that fails after a billed reply, and nothing is counted twice when it is done again", async () => {
    const job = await saveAndClaim(a, { kind: "note", note: "the provider fails on the second request" });
    const meter = createFakeMeter();
    const invalidOnce = createFakeLanguageModel({ invalidReplies: 1, meter }) as unknown as { doGenerate: (o: unknown) => Promise<unknown> };
    let calls = 0;
    const failing = new Proxy(invalidOnce, {
      get(target, property, receiver) {
        if (property !== "doGenerate") return Reflect.get(target, property, receiver);
        return (options: unknown) => {
          if (calls++ === 1) throw new Error("the provider is down");
          return target.doGenerate(options);
        };
      },
    });
    const ai = createAiAdapter({ describe: { model: failing as never, id: "fake/describe-v1" }, embed: null });
    const before = await counted(a);

    const { outcome, line } = await work(job, ai);

    expect(outcome).toBe("retry");
    expect(line).toMatchObject({ outcome: "retry", errorCode: "ai_error" });
    expect(line.description).toBeUndefined();
    // The invalid reply was billed before the failure, and is counted.
    expect(meter.describe).toHaveLength(1);
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(await jobOf(job.jobId)).toMatchObject({ status: "queued", last_error: "ai_error" });

    // Park the retry at once: nothing of this file may wait in the shared queue.
    const parked = await admin.from("jobs").delete().eq("id", job.jobId);
    expect(parked.error).toBeNull();
  });

  // Threat 132 and USE-257: a request the provider's safety system declined
  // is the only one. The item ends as it did after two unusable replies, and
  // every token the request cost is counted. Later runs are the worker
  // test's (src/lib/worker/provider-errors.test.ts): no test here starts one.
  const NOTE = "bring the seed trays back to the shed\nand the twine";
  it.each<[string, () => Saved, FakeDecline, string]>([
    ["a note, declined with a few words", () => ({ kind: "note", note: NOTE }), "words", "bring the seed trays back to the shed"],
    ["an image with no note, declined with no text", () => ({ kind: "image", bytes: uniquePng() }), "silent", FALLBACK_IMAGE_TITLE],
  ])("of a declined request is counted, and the item is not asked about again (%s)", async (_name, save, decline, title) => {
    const saved = save();
    const job = await saveAndClaim(a, saved);
    const { ai, meter } = fakeAi({ declines: [decline] });
    const [before, beforeB] = [await counted(a), await counted(b)];

    const { outcome, line } = await work(job, ai);

    expect(outcome).toBe("done");
    expect(line).toMatchObject({ description: "fallback", vector: saved.kind === "note" ? "stored" : "none" });
    expect(await itemOf(job.itemId)).toEqual({ status: "ready" });
    expect(await openedContent(job.itemId)).toMatchObject({ title, summary: null, tags: [] });
    if (saved.kind === "note") {
      // Found by its own words: the note is embedded, never the title made from it.
      const vectors = await vectorsOf(job.itemId);
      expect(vectors).toHaveLength(1);
      expect(JSON.parse(vectors[0].embedding)).toEqual((await scrambledFor(a.id, fakeEmbedding(NOTE))).map((value) => expect.closeTo(value, 5)));
      expect((await foundByWords(a, "seed trays")).map((hit) => hit.id)).toEqual([job.itemId]);
    } else {
      expect(meter.embed).toEqual([]);
      expect(await vectorsOf(job.itemId)).toEqual([]);
    }
    // One request, and every token it cost is counted, for this account only.
    expect(meter.describe.map((call) => [call.form, call.finish])).toEqual([["full", "content-filter"]]);
    expect(added(await counted(a), before)).toEqual(fakeBilled(meter));
    expect(fakeBilled(meter).input).toBeGreaterThan(0);
    expect(await counted(b)).toEqual(beforeB);

    // Nothing of it waits for a later run: its one job is done, after one attempt.
    expect((await admin.from("jobs").select("status, attempts").eq("item_id", job.itemId)).data).toEqual([{ status: "done", attempts: 1 }]);
  });

  it("of one user never reaches the other's counters", async () => {
    const [mine, theirs] = [await saveAndClaim(a, { kind: "note", note: "alpha note about tide tables" }), await saveAndClaim(b, { kind: "note", note: "beta note about bus routes" })];
    const [beforeA, beforeB] = [await counted(a), await counted(b)];
    const first = fakeAi({ invalidReplies: 1 });
    await work(mine, first.ai);
    expect(added(await counted(a), beforeA)).toEqual(fakeBilled(first.meter));
    expect(await counted(b)).toEqual(beforeB);

    const second = fakeAi();
    await work(theirs, second.ai);
    expect(added(await counted(b), beforeB)).toEqual(fakeBilled(second.meter));
    expect(added(await counted(a), beforeA)).toEqual(fakeBilled(first.meter));
    // Each finds only their own.
    expect((await foundByWords(a, "tide")).map((hit) => hit.id)).toEqual([mine.itemId]);
    expect(await foundByWords(a, "bus routes")).toEqual([]);
    expect((await foundByWords(b, "bus routes")).map((hit) => hit.id)).toEqual([theirs.itemId]);
  });
});
