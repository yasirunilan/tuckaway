import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";

import { createQueue, DEFAULT_DB_TIMEOUT_MS, QueueError, type ClaimedJob, type Queue } from "./queue";
import { runWorker } from "./run";

// A database that accepts the connection and then never answers. Without a
// bound on each call, a worker run would hang until the host kills it.

const job: ClaimedJob = {
  jobId: "00000000-0000-4000-8000-000000000001",
  userId: "00000000-0000-4000-8000-000000000002",
  itemId: "00000000-0000-4000-8000-000000000003",
  kind: "enrich",
  attempts: 1,
  maxAttempts: 5,
  lockToken: "00000000-0000-4000-8000-000000000004",
  priority: 0,
};

const usage = { aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 };

/** `honoursAbort`: whether the connection reacts to the cancel signal at all. */
function silentDatabase(honoursAbort: boolean, timeoutMs = 60) {
  let requests = 0;
  let aborted = 0;
  const fetch: typeof globalThis.fetch = (_input, init) => {
    requests++;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted++;
        if (honoursAbort) reject(new DOMException("aborted", "AbortError"));
      });
    });
  };
  const client = createClient("http://127.0.0.1:9", "not-a-real-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  });
  return { queue: createQueue(client, { timeoutMs }), counts: () => ({ requests, aborted }) };
}

const CALLS: [name: string, call: (queue: Queue) => Promise<unknown>][] = [
  ["claimJobs", (queue) => queue.claimJobs({ limit: 1, globalMax: 1, perUserMax: 1, visibilitySeconds: 300, itemKinds: ["note"], skipJobIds: [], skipBackgroundUsers: [], skipUsers: [] })],
  ["loadItem", (queue) => queue.loadItem(job)],
  ["completeJob", (queue) => queue.completeJob(job, { content: null, embedding: null, ...usage })],
  ["failJob", (queue) => queue.failJob(job, { code: "internal", retryable: true, ...usage })],
  ["checkBudget", (queue) => queue.checkBudget(job, usage, FAR_CEILINGS, "whole")],
];

describe.each([
  ["reacts to the cancel signal", true],
  ["ignores the cancel signal", false],
])("a database that never answers and %s", (_name, honoursAbort) => {
  it.each(CALLS)("%s gives up after the timeout with a QueueError", async (_call, call) => {
    const { queue, counts } = silentDatabase(honoursAbort);
    const started = Date.now();
    await expect(call(queue)).rejects.toBeInstanceOf(QueueError);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(elapsed).toBeLessThan(1000);
    // The request was really sent, and really told to stop.
    expect(counts()).toEqual({ requests: 1, aborted: 1 });
  });

  it("ends a worker run instead of holding it", async () => {
    const { queue } = silentDatabase(honoursAbort);
    const ai: AiAdapter = {
      async describe() {
        throw new Error("must not be called");
      },
      async embed() {
        return null;
      },
    };
    const started = Date.now();
    const result = await runWorker({ queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {} });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result).toMatchObject({ status: "queue_error", claimed: 0 });
  });
});

describe("a database that stops answering after the claim", () => {
  it("ends the run with the job counted as an error, not as done", async () => {
    const { queue: silent } = silentDatabase(false);
    const queue: Queue = {
      ...silent,
      claimJobs: (() => {
        let given = false;
        return async () => (given ? [] : ((given = true), [job]));
      })(),
    };
    const ai: AiAdapter = {
      async describe() {
        throw new Error("must not be called: the item could not be loaded");
      },
      async embed() {
        return null;
      },
    };
    const started = Date.now();
    const result = await runWorker({ queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {} });
    // One load and one failJob, each bounded.
    expect(Date.now() - started).toBeLessThan(1500);
    expect(result).toMatchObject({ status: "ok", claimed: 1, done: 0, errors: 1 });
  });
});

describe("the default timeout", () => {
  it("is a few seconds, not minutes", () => {
    expect(DEFAULT_DB_TIMEOUT_MS).toBeGreaterThanOrEqual(1000);
    expect(DEFAULT_DB_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});

describe("a database error", () => {
  it("is reduced to the operation's name, without the database's own message", async () => {
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async () =>
          Response.json({ code: "23514", message: "check failed", details: "Failing row contains (SENTINEL note text)" }, { status: 400 }),
      },
    });
    const error = await createQueue(client).completeJob(job, { content: null, embedding: null, ...usage }).catch((caught) => caught);
    expect(error).toBeInstanceOf(QueueError);
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toContain("SENTINEL");
    expect(error.cause).toBeUndefined();
  });
});

// USE-54: the database's answer when the item was marked "don't analyze" while the job ran.
describe("the end-of-job answers", () => {
  /** A database that answers every call with `answer`. */
  function answering(answer: unknown) {
    const fetch: typeof globalThis.fetch = async () => new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
    return createQueue(client);
  }
  const release = { code: "ai_busy", giveBackAttempt: false, notBeforeSeconds: 0, ...usage };

  it("takes not_analyzed from fail_job and release_job", async () => {
    expect(await answering("not_analyzed").failJob(job, { code: "internal", retryable: true, ...usage })).toBe("not_analyzed");
    expect(await answering("not_analyzed").releaseJob(job, release)).toBe("not_analyzed");
  });

  it("still refuses a word it does not know", async () => {
    await expect(answering("analyzed").failJob(job, { code: "internal", retryable: true, ...usage })).rejects.toBeInstanceOf(QueueError);
    await expect(answering("analyzed").releaseJob(job, release)).rejects.toBeInstanceOf(QueueError);
  });
});

// USE-76: the amounts reach the database as exact decimal text, never as a
// float, and the line is the one the caller named.
describe("the ceiling check's request", () => {
  async function sent(line: "whole" | "imports") {
    const bodies: { url: string; body: unknown }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      bodies.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify("open"), { status: 200, headers: { "content-type": "application/json" } });
    };
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
    const budget = { ...FAR_CEILINGS, userCeilingUsd: 0.3, prices: { describeInput: 0.15, describeOutput: 0.6, embed: 0.03 } };
    expect(await createQueue(client).checkBudget(job, { aiInputTokens: 1, aiOutputTokens: 2, embeddingTokens: 3 }, budget, line)).toBe("open");
    expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toMatch(/\/rpc\/ai_budget_for_job$/);
    return bodies[0].body;
  }

  it("names the job's own user only, and sends every amount as text", async () => {
    expect(await sent("whole")).toEqual({
      p_user_id: job.userId,
      p_pending_input: 1,
      p_pending_output: 2,
      p_pending_embed: 3,
      p_price_input: "0.150000000000",
      p_price_output: "0.600000000000",
      p_price_embed: "0.030000000000",
      p_user_ceiling: "0.300000000000",
    });
  });

  it("sends exactly 80% of the ceiling for the import line", async () => {
    expect(await sent("imports")).toMatchObject({ p_user_ceiling: "0.2400000000000" });
  });
});

describe("the address a link led to (USE-57)", () => {
  /** A database that answers every request with `answer`, and records what was asked. */
  function recordingDatabase(answer: unknown) {
    const asked: { url: string; body: unknown }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      asked.push({ url: String(input), body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return Response.json(answer);
    };
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
    return { queue: createQueue(client), asked };
  }
  const content = { title: "T", summary: null, itemType: "article", tags: [], extractedText: null, model: "m" };

  it("is handed to complete_enrich_job with the description, and as null when there is none", async () => {
    const { queue, asked } = recordingDatabase(true);
    await queue.completeJob(job, { content: { ...content, finalUrl: "https://example.com/landing" }, embedding: null, ...usage });
    await queue.completeJob(job, { content: { ...content, finalUrl: null }, embedding: null, ...usage });
    await queue.completeJob(job, { content: null, embedding: null, ...usage });
    expect(asked.map((call) => new URL(call.url).pathname)).toEqual(Array(3).fill("/rest/v1/rpc/complete_enrich_job"));
    expect(asked.map((call) => (call.body as Record<string, unknown>).p_final_url)).toEqual(["https://example.com/landing", null, null]);
  });

  it("is never read back for a job: the item the worker loads carries the saved address only", async () => {
    const { queue, asked } = recordingDatabase([
      { id: job.itemId, user_id: job.userId, kind: "link", source_url: "https://short.test/x", file_path: null, user_note: null, skip_ai: false, final_url: "https://example.com/landing" },
    ]);
    const item = await queue.loadItem(job);
    const select = new URL(asked[0].url).searchParams.get("select") ?? "";
    expect(select.split(",").map((column) => column.trim())).toEqual(["id", "user_id", "kind", "source_url", "file_path", "user_note", "skip_ai"]);
    expect(item).toMatchObject({ sourceUrl: "https://short.test/x" });
    expect(JSON.stringify(item)).not.toContain("example.com/landing");
  });
});
