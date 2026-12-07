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
  ["claimJobs", (queue) => queue.claimJobs({ limit: 1, globalMax: 1, perUserMax: 1, visibilitySeconds: 300, itemKinds: ["note"], skipJobIds: [], skipBackgroundUsers: [] })],
  ["loadItem", (queue) => queue.loadItem(job)],
  ["completeJob", (queue) => queue.completeJob(job, { content: null, embedding: null, ...usage })],
  ["failJob", (queue) => queue.failJob(job, { code: "internal", retryable: true, ...usage })],
  ["checkBudget", (queue) => queue.checkBudget(job, usage, FAR_CEILINGS)],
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
