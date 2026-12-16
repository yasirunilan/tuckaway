import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapter, MAX_ITEM_BYTES, type AiAdapter } from "@/lib/ai/adapter";
import { CLOSING, OPENING } from "@/lib/ai/item-message";
import type { FetchPage } from "@/lib/fetcher";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";
import { utf8Length } from "@/lib/text";
import { enrichers as realEnrichers } from "@/lib/worker/enrich";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { EnrichError } from "@/lib/worker/errors";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker, type WorkerOptions } from "@/lib/worker/run";

import { admin, createUserWithData, deleteUser, sealedItem, type TestUser } from "./helpers";
import { openedContent } from "./opened";
import { getJob, getJobForItem, itemStatus, makeDue, snapshot, usageTotal } from "./queue-helpers";

// Added by QA for USE-16: saved links in the situations the main link tests
// do not reach. Pages come from the pretend web through the real fetcher;
// models are hand-made. Any network call other than to the local database
// fails the test.
let a: TestUser;
let b: TestUser;
let added: string[] = [];

const realFetch = globalThis.fetch;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("linkqa-alice"), createUserWithData("linkqa-bob")]);
  const seeded = await admin.from("jobs").update({ status: "done" }).in("item_id", [a.itemId, b.itemId]).select("id");
  if (seeded.error || seeded.data.length !== 2) throw new Error("could not finish the seeded link jobs");
});

beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a link test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const { error } = await admin.from("items").delete().in("id", added);
  if (error) throw new Error(`delete links: ${error.message}`);
  added = [];
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

async function addLink(user: TestUser, url: string, note: string | null = null) {
  // Sealed with the account's own key, as the app saves it (USE-143).
  const item = await admin.from("items").insert(await sealedItem({ user_id: user.id, kind: "link", source_url: url, user_note: note })).select("id").single();
  if (item.error) throw new Error(`add link: ${item.error.message}`);
  added.push(item.data.id);
  const job = await getJobForItem(item.data.id);
  return { itemId: item.data.id, jobId: job.id, url };
}


const description = { title: "A title", summary: "A summary", itemType: "article" as const, tags: ["t"], extractedText: "" };

/** A model stand-in that records what it was sent. */
function recordingAi(step: AiAdapter["describe"] = async () => ({ status: "ok", model: "test/describe", inputTokens: 11, outputTokens: 3, description })) {
  const inputs: { text: string; url?: string }[] = [];
  const embedded: string[] = [];
  const ai: AiAdapter = {
    describe(input, options) {
      if (input.kind === "text") inputs.push({ text: input.text, url: input.source === "page" ? input.url : undefined });
      return step(input, options);
    },
    embed: async (text) => {
      embedded.push(text);
      return null;
    },
  };
  return { ai, inputs, embedded };
}

/** The real adapter around a model that records the prompt it is given. */
function realAdapter(reply: string) {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text" as const, text: reply }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: {
        inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 9, text: 9, reasoning: undefined },
      },
      warnings: [],
    }),
  });
  return { model, ai: createAiAdapter({ describe: { model, id: "test/describe" }, embed: null }) };
}

/** The text parts of the user message the model was given. */
function promptParts(model: MockLanguageModelV4, call = 0): string[] {
  const parts: string[] = [];
  for (const message of model.doGenerateCalls[call].prompt) {
    if (message.role !== "user") continue;
    for (const part of message.content) if (part.type === "text") parts.push(part.text);
  }
  return parts;
}

function run(
  pages: Record<string, FakePage>,
  ai: AiAdapter,
  options: Partial<WorkerOptions> & { afterFetch?: () => Promise<void> } = {},
) {
  const { afterFetch, ...workerOptions } = options;
  const web = createFakeWeb(pages);
  // The real fetcher, with a pause after the page was read and before the
  // enricher hears of it: the moment "in the middle of the fetch".
  const fetchPage: FetchPage = async (url, fetchOptions) => {
    const page = await web.fetchPage(url, fetchOptions);
    await afterFetch?.();
    return page;
  };
  const lines: string[] = [];
  const result = runWorker(
    {
      queue: createQueue(admin),
      createAi: () => ai,
      readBudget: () => FAR_CEILINGS,
      now: Date.now,
      log: createWorkerLogger((line) => lines.push(line)),
      enrichers: { note: enrichNote, link: createLinkEnricher(fetchPage) },
    },
    workerOptions,
  );
  return { result, lines, web };
}

const page = (word: string): FakePage => ({ body: `<html><head><title>${word} title</title></head><body><p>${word} body</p></body></html>` });

describe("the link enricher the app registers", () => {
  // The other link tests pass their own enricher around a pretend web. This
  // one calls the registered enricher itself, with addresses that are refused
  // before any lookup or connection, so it still uses no network.
  it.each([
    ["http://127.0.0.1/admin", "blocked_address"],
    ["http://169.254.169.254/latest/meta-data/", "blocked_address"],
    ["http://[::1]/", "blocked_address"],
    ["https://example.com:8443/", "port_not_allowed"],
    ["ftp://example.com/file", "scheme_not_allowed"],
  ])("goes through the safe fetcher: %s is refused and not retried", async (url, code) => {
    const item = { id: a.itemId, userId: a.id, kind: "link" as const, sourceUrl: url, filePath: null, userNote: null, skipAi: false };
    const readFile = async (): Promise<never> => {
      throw new Error("a link must not read a file");
    };
    const error = await realEnrichers.link!(item, { signal: new AbortController().signal, readFile }).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(EnrichError);
    expect({ code: (error as EnrichError).code, retryable: (error as EnrichError).retryable }).toEqual({ code, retryable: false });
  });
});

describe("two users who saved the same link", () => {
  it("each get their own fetch and their own stored page: nothing is shared", async () => {
    const url = "https://shared.test/page";
    const [mine, theirs] = [await addLink(a, url, "alice-only note"), await addLink(b, url, "bob-only note")];
    const { ai, inputs, embedded } = recordingAi();
    const { result, web } = run({ [url]: page("SHARED") }, ai, { runConcurrency: 2 });
    expect(await result).toMatchObject({ claimed: 2, done: 2 });

    // One fetch per item, no reuse of the other user's result.
    expect(web.requested).toEqual([url, url]);
    expect(await openedContent(mine.itemId)).toMatchObject({ user_id: a.id, extracted_text: "SHARED body" });
    expect(await openedContent(theirs.itemId)).toMatchObject({ user_id: b.id, extracted_text: "SHARED body" });
    // A user's note is not sent to the describe job, and each embed text holds one user's note only.
    expect(JSON.stringify(inputs)).not.toMatch(/alice-only|bob-only/);
    expect(embedded.filter((text) => text.includes("alice-only") && text.includes("bob-only"))).toEqual([]);

    const seenByA = await a.client.from("item_content").select("item_id").in("item_id", [mine.itemId, theirs.itemId]);
    expect(seenByA.data).toEqual([{ item_id: mine.itemId }]);
  });
});

describe("a page that changes between attempts", () => {
  it("stores only what the successful attempt read", async () => {
    const url = "https://flip.test/page";
    const link = await addLink(a, url);
    let attempt = 0;
    const { ai } = recordingAi(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error(`provider said: page text FIRSTVERSION at ${url}`);
      return { status: "ok", model: "test/describe", inputTokens: 11, outputTokens: 3, description };
    });

    const first = run({ [url]: page("FIRSTVERSION") }, ai);
    expect(await first.result).toMatchObject({ claimed: 1, retried: 1 });
    expect(await openedContent(link.itemId)).toBeNull();
    // The provider's message, which quoted the page and the address, is reduced to a code.
    const job = await getJob(link.jobId);
    expect(job).toMatchObject({ status: "queued", attempts: 1, last_error: "ai_error" });
    expect(first.lines.join("\n")).not.toMatch(/FIRSTVERSION|flip\.test/);

    await makeDue(link.jobId);
    expect(await run({ [url]: page("SECONDVERSION") }, ai).result).toMatchObject({ claimed: 1, done: 1 });
    const content = await openedContent(link.itemId);
    expect(content).toMatchObject({ extracted_text: "SECONDVERSION body" });
    expect(JSON.stringify(content)).not.toContain("FIRSTVERSION");
  });
});

describe("a link job that runs out of time", () => {
  it("is cut off during the describe call, stores nothing, and is tried again", async () => {
    const url = "https://slowmodel.test/page";
    const link = await addLink(a, url);
    let aborted = false;
    const { ai } = recordingAi(
      (_input, options) =>
        new Promise((_, reject) => {
          options?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
        }),
    );
    const started = Date.now();
    const { result, web } = run({ [url]: page("SLOW") }, ai, { jobTimeoutMs: 300 });
    expect(await result).toMatchObject({ claimed: 1, retried: 1 });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(aborted).toBe(true);
    expect(web.requested).toEqual([url]);
    expect(await getJob(link.jobId)).toMatchObject({ status: "queued", attempts: 1, last_error: "timeout" });
    expect(await itemStatus(link.itemId)).toBe("pending");
    expect(await openedContent(link.itemId)).toBeNull();
  });
});

describe("a link deleted while its page is being fetched", () => {
  it("leaves nothing behind and touches nobody else", async () => {
    const url = "https://gone.test/page";
    const link = await addLink(a, url);
    const before = await snapshot(b);
    const { ai } = recordingAi();
    const { result } = run({ [url]: page("GONE") }, ai, {
      afterFetch: async () => {
        const removed = await a.client.rpc("delete_item", { p_item_id: link.itemId });
        expect(removed.data).toBe("deleted");
      },
    });
    expect(await result).toMatchObject({ claimed: 1, done: 0 });
    expect(await openedContent(link.itemId)).toBeNull();
    expect((await admin.from("jobs").select("id").eq("id", link.jobId)).data).toEqual([]);
    expect((await admin.from("item_embeddings").select("item_id").eq("item_id", link.itemId)).data).toEqual([]);
    expect(await snapshot(b)).toBe(before);
  });
});

describe("a very large page", () => {
  it("is stored within the column limit, and at most the capped amount is sent to the model", async () => {
    const url = "https://huge.test/page";
    const link = await addLink(a, url);
    // About 2.4 MiB of ordinary paragraphs: past the body cap and the text cap.
    const body = `<html><head><title>Huge</title></head><body><article>${"<p>lorem ipsum dolor sit amet consectetur</p>".repeat(55_000)}</article></body></html>`;
    const { model, ai } = realAdapter(JSON.stringify(description));
    const usageBefore = await usageTotal(a);
    expect(await run({ [url]: { body } }, ai).result).toMatchObject({ claimed: 1, done: 1 });

    const content = await openedContent(link.itemId);
    expect(content!.extracted_text.length).toBeGreaterThan(150_000);
    expect(content!.extracted_text.length).toBeLessThanOrEqual(200_000);
    expect(model.doGenerateCalls).toHaveLength(1);
    // The capped page text and the saved address, as one JSON object between
    // the app's fixed texts (USE-40), and nothing more.
    const [opening, item, closing, ...rest] = promptParts(model);
    expect([opening, closing, rest]).toEqual([OPENING.page, CLOSING, []]);
    const sent = JSON.parse(item) as { address: string; page: string };
    expect(Object.keys(sent)).toEqual(["address", "page"]);
    expect(sent.address).toBe(url);
    // Cut by bytes as sent since USE-100: the item part fills MAX_ITEM_BYTES, short of it by less than one character.
    expect(utf8Length(item)).toBeLessThanOrEqual(MAX_ITEM_BYTES);
    expect(utf8Length(item)).toBeGreaterThan(MAX_ITEM_BYTES - 7);
    expect(`Huge\n\n${content!.extracted_text}`.startsWith(sent.page)).toBe(true);
    const usage = await usageTotal(a);
    expect(usage.input - usageBefore.input).toBe(50);
  });
});

describe("a page whose title looks like markup", () => {
  it("is kept as the plain text it is when the model's reply is invalid", async () => {
    const url = "https://markup.test/page";
    const link = await addLink(a, url);
    const body = `<html><head><meta property="og:title" content="&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;"><title>ignored</title></head><body><p>Body text.</p></body></html>`;
    const { ai } = realAdapter("not json");
    expect(await run({ [url]: { body } }, ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(await openedContent(link.itemId)).toMatchObject({
      title: "<script>alert(1)</script><img src=x onerror=alert(2)>",
      item_type: "other",
      summary: null,
      tags: [],
      extracted_text: "Body text.",
    });
  });
});
