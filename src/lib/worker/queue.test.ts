import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { AiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { bytesForDatabase, ContentKeyError, openAccountKey } from "@/lib/crypto";

import { withMainKey } from "../../../tests/content-key-env";
import { asBytea, fingerprintOf, madeUpAccountKey, openContent, sealContent, wrapAccountKey } from "../../../tests/sealed";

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

describe("the job's content key (USE-137)", () => {
  const account = madeUpAccountKey(job.userId);
  const wrapped = wrapAccountKey(account);
  const row = { kek_id: wrapped.kekId, wrapped: bytesForDatabase(wrapped.wrapped) };

  /** A database that answers each request with the next of `answers`, and the bodies it was sent. */
  function scripted(...answers: unknown[]) {
    const asked: { path: string; body: Record<string, unknown> }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      asked.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) });
      return Response.json(answers.shift());
    };
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
    return { queue: createQueue(client), asked };
  }
  const named = { p_job_id: job.jobId, p_user_id: job.userId, p_lock_token: job.lockToken };

  it("is read for the job's own id, user and lock token, with no offer, and opens for that user", async () => {
    const { queue, asked } = scripted([row]);
    const key = await queue.accountKey(job);
    expect(asked).toEqual([{ path: "/rest/v1/rpc/job_account_key", body: { ...named, p_kek_id: null, p_wrapped: null } }]);
    expect(key.userId).toBe(job.userId);
    expect(openContent(account, "item_content.title", job.itemId, key.seal("item_content.title", job.itemId, "a title")).toString()).toBe("a title");
  });

  it("is offered only when there is none, and what comes back is what is opened", async () => {
    const { queue, asked } = scripted([], [row]);
    const key = await queue.accountKey(job);
    expect(asked.map((call) => call.body)).toEqual([
      { ...named, p_kek_id: null, p_wrapped: null },
      { ...named, p_kek_id: "k0", p_wrapped: expect.stringMatching(/^\\x01[0-9a-f]{120}$/) },
    ]);
    expect(asked[1].body.p_wrapped).not.toBe(row.wrapped);
    expect(openContent(account, "item_content.title", job.itemId, key.seal("item_content.title", job.itemId, "a title")).toString()).toBe("a title");
  });

  const other = wrapAccountKey(madeUpAccountKey("00000000-0000-4000-8000-0000000000aa"));
  it.each<[string, unknown[], string]>([
    ["no row comes back even after the offer", [[], []], "malformed_row"],
    ["the row is not a key", [[{ kek_id: "k0", wrapped: "\\x00" }]], "malformed_row"],
    ["it is another account's", [[{ kek_id: other.kekId, wrapped: bytesForDatabase(other.wrapped) }]], "unwrap_failed"],
  ])("is refused when %s", async (_what, answers, code) => {
    await expect(scripted(...answers).queue.accountKey(job)).rejects.toMatchObject({ name: "AccountKeyError", code });
  });

  it("asks the database nothing when the main key is refused", async () => {
    const { queue, asked } = scripted();
    await withMainKey({}, () => expect(queue.accountKey(job)).rejects.toBeInstanceOf(ContentKeyError));
    expect(asked).toEqual([]);
  });
});

describe("storing a description (USE-137)", () => {
  const account = madeUpAccountKey(job.userId);
  const key = openAccountKey(job.userId, wrapAccountKey(account));
  const content = { key, item: { userNote: "my note", sourceUrl: null }, title: "Their title", summary: null, itemType: "article", tags: ["theirs"], extractedText: null, model: "m", finalUrl: null };
  const seal = (field: string, value: string) => asBytea(sealContent(account, field, job.itemId, value));
  /** What the owner changed, as a content row holds it. */
  const owner = (title: string | null, at: string | null) => ({ owner_title_sealed: title && seal("item_content.owner_title", title), owner_tags_added_sealed: null, owner_tags_removed_sealed: null, owner_changed_at: at });

  /** A database whose reads of the content row and answers come from lists; the last of each repeats. */
  function scripted(rows: (object | null)[], answers: unknown[]) {
    const reads: URLSearchParams[] = [];
    const stores: Record<string, unknown>[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/rpc/complete_enrich_job")) {
        stores.push(JSON.parse(String(init?.body)));
        return Response.json(answers[Math.min(stores.length, answers.length) - 1]);
      }
      if (!url.pathname.endsWith("/item_content")) throw new Error(`asked for ${url.pathname}`);
      reads.push(url.searchParams);
      const row = rows[Math.min(reads.length, rows.length) - 1];
      return Response.json(row ? [row] : []);
    };
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
    return { queue: createQueue(client), reads, stores };
  }
  const store = (queue: ReturnType<typeof createQueue>) => queue.completeJob(job, { content, embedding: null, ...usage });
  const titleWord = (title: string) => fingerprintOf(account, "t", title);

  it("reads the owner's values with the job's user, and sends what it read back as the stamp, to the microsecond", async () => {
    const at = "2026-12-11T10:00:00.123456+00:00";
    const { queue, reads, stores } = scripted([owner("mine", at)], ["done"]);
    expect(await store(queue)).toBe(true);
    expect(reads.map((params) => [params.get("item_id"), params.get("user_id")])).toEqual([[`eq.${job.itemId}`, `eq.${job.userId}`]]);
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({ p_job_id: job.jobId, p_user_id: job.userId, p_lock_token: job.lockToken, p_store_content: true, p_owner_changed_at: at });
    // The words follow the title shown: the owner's, not the one just described.
    expect(stores[0].p_head_words).toContain(titleWord("mine"));
    expect(stores[0].p_head_words).not.toContain(titleWord("titl"));
    expect(JSON.stringify(stores[0])).not.toMatch(/their title|mine|my note|article/i);
  });

  it("sends a null stamp for an item with no content row, and for one never corrected", async () => {
    for (const row of [null, owner(null, null)]) {
      const { queue, stores } = scripted([row], ["done"]);
      await store(queue);
      expect(stores[0].p_owner_changed_at).toBeNull();
      expect(stores[0].p_head_words).toContain(titleWord("titl"));
    }
  });

  it("reads the owner's values again when they changed meanwhile, and stores the same description with new words", async () => {
    const rows = [null, owner("first", "2026-12-11T10:00:00.000001+00:00"), owner("second", "2026-12-11T10:00:00.000002+00:00")];
    const { queue, stores } = scripted(rows, ["owner_changed", "owner_changed", "done"]);
    expect(await store(queue)).toBe(true);
    expect(stores.map((args) => args.p_owner_changed_at)).toEqual([null, "2026-12-11T10:00:00.000001+00:00", "2026-12-11T10:00:00.000002+00:00"]);
    expect(stores[2].p_head_words).toContain(titleWord("second"));
    expect(new Set(stores.map((args) => args.p_title_sealed)).size).toBe(1);
  });

  it("gives up after three tries, as a failed store", async () => {
    const { queue, stores } = scripted([null], ["owner_changed"]);
    await expect(store(queue)).rejects.toBeInstanceOf(QueueError);
    expect(stores).toHaveLength(3);
  });

  it("is false when the lock was lost, and a fault for an answer it does not know", async () => {
    expect(await store(scripted([null], ["stale"]).queue)).toBe(false);
    for (const answer of [true, "saved", null]) await expect(store(scripted([null], [answer]).queue)).rejects.toBeInstanceOf(QueueError);
  });

  it("reads and sends nothing of an item's content for a job that stores none", async () => {
    const { queue, reads, stores } = scripted([], ["done"]);
    expect(await queue.completeJob(job, { content: null, embedding: null, ...usage })).toBe(true);
    expect(reads).toEqual([]);
    const sent = Object.entries(stores[0]).filter(([name, value]) => value !== null && !/^p_(job_id|user_id|lock_token|store_content|.*_tokens)$/.test(name));
    expect(sent).toEqual([]);
    expect(stores[0].p_store_content).toBe(false);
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
  it("is never read back for a job: the item the worker loads carries the saved address only", async () => {
    const { queue, asked } = recordingDatabase([
      { id: job.itemId, user_id: job.userId, kind: "link", source_url_sealed: "\\x01aa", file_path: null, user_note_sealed: null, skip_ai: false, final_url_sealed: "\\x01bb" },
    ]);
    const item = await queue.loadItem(job);
    const select = new URL(asked[0].url).searchParams.get("select") ?? "";
    expect(select.split(",").map((column) => column.trim())).toEqual(["id", "user_id", "kind", "source_url_sealed", "file_path", "user_note_sealed", "skip_ai"]);
    expect(item).toMatchObject({ sourceUrl: null, sourceUrlSealed: "\\x01aa" });
    expect(JSON.stringify(item)).not.toContain("x01bb");
  });

  it("reads no readable column, and drops one a row still carries (USE-143)", async () => {
    const { queue, asked } = recordingDatabase([
      { id: job.itemId, user_id: job.userId, kind: "note", source_url: "https://readable.test/", source_url_sealed: null, file_path: null, user_note: "readable note", user_note_sealed: "\\x01aa", skip_ai: false },
    ]);
    const item = await queue.loadItem(job);
    const select = new URL(asked[0].url).searchParams.get("select") ?? "";
    for (const column of ["source_url", "final_url", "user_note"]) expect(select.split(",").map((c) => c.trim())).not.toContain(column);
    expect(item).toMatchObject({ sourceUrl: null, userNote: null, userNoteSealed: "\\x01aa" });
    expect(JSON.stringify(item)).not.toMatch(/readable/);
  });
});

describe("the title a sharing app sent with a link (USE-209)", () => {
  it("is never read for a job, and dropped when a row carries it, so it can't reach a model", async () => {
    const asked: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      asked.push(String(input));
      return Response.json([
        { id: job.itemId, user_id: job.userId, kind: "link", source_url_sealed: "\\x01aa", file_path: null, user_note_sealed: null, skip_ai: false, shared_title_sealed: "\\x01cc" },
      ]);
    };
    const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
    const item = await createQueue(client).loadItem(job);
    const select = new URL(asked[0]).searchParams.get("select") ?? "";
    expect(select).not.toMatch(/shared|title/);
    expect(item).toMatchObject({ kind: "link", sourceUrlSealed: "\\x01aa" });
    expect(JSON.stringify(item)).not.toContain("x01cc");
  });
});
