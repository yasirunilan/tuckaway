import { describe, expect, it } from "vitest";

import { createAiAdapter, SHORT_EMBED_BYTES, type AiAdapter, type CallOptions } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { AiCallError, type AiFailure } from "@/lib/ai/errors";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter, fakeBilled, fakeEmbedding } from "@/lib/ai/fake";
import { AccountKeyError, ContentKeyError, openAccountKey, type AccountKey } from "@/lib/crypto";
import type { Unreadable } from "@/lib/items/sealed-read";
import { cutToBytes, utf8Length } from "@/lib/text";

import { madeUpAccountKey, wrapAccountKey } from "../../../tests/sealed";

import { EMBED_JOB_TIMEOUT_MS, embedOnlyText, processEmbedJob, type EmbedDeps } from "./embed-only";
import { createRunState, type RunState } from "./enrich";
import { MAX_SKIPPED_BACKGROUND_USERS, MAX_SKIPPED_USERS, QueueError, type ClaimedJob, type EmbedFinish, type EmbedQueue, type EmbedSource, type Queue } from "./queue";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = uuid(1);

/** The job's account's made-up key: every vector is stored scrambled with it (USE-139). */
const KEY = openAccountKey(USER, wrapAccountKey(madeUpAccountKey(USER)));

const JOB: ClaimedJob = { jobId: uuid(10), userId: USER, itemId: uuid(20), kind: "reindex", attempts: 1, maxAttempts: 5, lockToken: uuid(30), priority: 1 };

const source = (overrides: { item?: Partial<EmbedSource["item"]>; content?: Partial<NonNullable<EmbedSource["content"]>> | null } = {}): EmbedSource => ({
  item: { id: JOB.itemId, userId: USER, kind: "note", status: "ready", skipAi: false, userNote: "the owner's note", ...overrides.item },
  content:
    overrides.content === null
      ? null
      : { title: "AI title", summary: "AI summary", tags: ["one", "two"], extractedText: null, model: "test/describe", ...overrides.content },
});

describe("embedOnlyText", () => {
  it("puts the AI's title, summary and tags first, then the note and the stored text", () => {
    expect(embedOnlyText(source({ content: { extractedText: "page text" } }))).toBe("AI title\nAI summary\none two\nthe owner's note\npage text");
  });

  it("leaves out blank parts", () => {
    expect(embedOnlyText(source({ item: { userNote: "  " }, content: { tags: [], extractedText: "" } }))).toBe("AI title\nAI summary");
  });

  it("counts tags alone as a description", () => {
    expect(embedOnlyText(source({ content: { summary: null } }))).toBe("AI title\none two\nthe owner's note");
  });

  it("embeds only the item's own words after a fallback, never its placeholder title", () => {
    // No usable reply when the item was described: no summary, no tags.
    const text = embedOnlyText(source({ item: { kind: "image", userNote: null }, content: { title: "Saved image", summary: null, tags: [], extractedText: "words in the image" } }));
    expect(text).toBe("words in the image");
    expect(embedOnlyText(source({ content: { title: "Saved image", summary: null, tags: [] } }))).toBe("the owner's note");
  });

  it("is blank when there is nothing of the item's own after a fallback", () => {
    expect(embedOnlyText(source({ item: { userNote: null }, content: { title: "Saved image", summary: null, tags: [] } }))).toBe("");
    expect(embedOnlyText(source({ item: { userNote: null }, content: null }))).toBe("");
  });
});

type Harness = {
  deps: EmbedDeps;
  finishes: EmbedFinish[];
  loads: () => number;
  budgetChecks: string[];
  lines: Record<string, unknown>[];
  embedCalls: () => number;
  keyReads: () => number;
  run: RunState;
};

/**
 * An embed-only job against in-memory stand-ins. `sources` are what each read
 * of the item returns in turn (the last one repeats).
 */
function harness(
  options: {
    sources?: (EmbedSource | Unreadable | null | Error)[];
    ai?: Partial<AiAdapter>;
    checkBudget?: Queue["checkBudget"];
    finish?: EmbedQueue["finishEmbedJob"];
    run?: RunState;
    accountKey?: () => Promise<AccountKey>;
  } = {},
): Harness {
  const sources = options.sources ?? [source()];
  let loadCount = 0;
  let keyReads = 0;
  const finishes: EmbedFinish[] = [];
  const budgetChecks: string[] = [];
  const lines: Record<string, unknown>[] = [];
  let embedCount = 0;
  const run = options.run ?? createRunState();
  const ai: AiAdapter = {
    embedModel: "test/embed",
    async describe() {
      throw new Error("an embed-only job never describes");
    },
    async embed(text, callOptions) {
      embedCount++;
      if (options.ai?.embed) return options.ai.embed(text, callOptions);
      callOptions?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 7 });
      return { embedding: [0.6, 0.8], dimensions: 2, model: "test/embed", tokens: 7 };
    },
  };
  const deps: EmbedDeps = {
    queue: {
      async checkBudget(job, pending, budget, line) {
        budgetChecks.push(line);
        return options.checkBudget ? options.checkBudget(job, pending, budget, line) : "open";
      },
      // USE-100: the admission is the user's check here; the whole app has room.
      async admitJob(job, pending, budget, line) {
        return this.checkBudget(job, pending, budget, line);
      },
      async accountKey(job) {
        keyReads++;
        expect(job).toBe(JOB);
        return options.accountKey ? options.accountKey() : KEY;
      },
    },
    embeds: {
      async claimEmbedJobs() {
        return [];
      },
      async loadEmbedSource() {
        const next = sources[Math.min(loadCount++, sources.length - 1)];
        if (next instanceof Error) throw next;
        return next;
      },
      async finishEmbedJob(job, finish) {
        finishes.push(finish);
        if (options.finish) return options.finish(job, finish);
        return finish.outcome === "store" ? "stored" : finish.outcome === "hold" ? "held" : finish.outcome === "fail" ? "failed" : finish.outcome;
      },
    },
    ai,
    budget: FAR_CEILINGS,
    log: (fields) => void lines.push(fields),
    now: Date.now,
    run,
  };
  return { deps, finishes, loads: () => loadCount, budgetChecks, lines, embedCalls: () => embedCount, keyReads: () => keyReads, run };
}

const failing = (failure: AiFailure, tokensFirst = 0): Partial<AiAdapter> => ({
  async embed(_text, options) {
    if (tokensFirst) options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: tokensFirst });
    throw new AiCallError(failure);
  },
});

describe("processEmbedJob", () => {
  it("makes one embed call from the stored description and stores the vector with its model and tokens", async () => {
    const h = harness();
    expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("stored");
    expect(h.embedCalls()).toBe(1);
    expect(h.finishes).toEqual([{ outcome: "store", vector: KEY.scramble([0.6, 0.8]), model: "test/embed", embeddingTokens: 7 }]);
    // Background work: the 80% line, as an import.
    expect(h.budgetChecks).toEqual(["imports"]);
    expect(h.lines).toEqual([expect.objectContaining({ event: "job_finished", jobId: JOB.jobId, itemId: JOB.itemId, kind: "reindex", outcome: "stored", vector: "stored", attempt: 1 })]);
    // Only a job that was described and embedded says the credit works.
    expect(h.run.answered).toBeNull();
  });

  it("sends the text built from the stored description, and nothing else", async () => {
    const sent: string[] = [];
    const h = harness({
      sources: [source({ content: { extractedText: "page text" } })],
      ai: {
        async embed(text) {
          sent.push(text);
          return null;
        },
      },
    });
    await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
    expect(sent).toEqual(["AI title\nAI summary\none two\nthe owner's note\npage text"]);
  });

  it.each([
    ["the item is gone", [null], "item_missing", "stale"],
    ["the item is \"don't analyze\"", [source({ item: { skipAi: true } })], "not_analyzed", "done"],
    ["the item is not ready", [source({ item: { status: "pending" } })], "not_described", "done"],
    ["the item has no description", [source({ content: null })], "not_described", "done"],
    ["the description has no model", [source({ content: { model: null } })], "not_described", "done"],
    ["there is nothing to embed", [source({ item: { userNote: null }, content: { title: "Saved image", summary: null, tags: [] } })], "nothing_to_embed", "done"],
  ] as const)("closes the job with no call when %s", async (_name, sources, code, answer) => {
    const h = harness({ sources: [...sources], finish: async () => answer });
    expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe(answer);
    expect(h.embedCalls()).toBe(0);
    expect(h.budgetChecks).toEqual([]);
    expect(h.finishes).toEqual([{ outcome: "done", code, embeddingTokens: 0 }]);
  });

  it("reads the item again after the ceiling check and sends nothing once it is \"don't analyze\"", async () => {
    const h = harness({ sources: [source(), source({ item: { skipAi: true } })] });
    await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
    expect(h.loads()).toBe(2);
    expect(h.budgetChecks).toEqual(["imports"]);
    expect(h.embedCalls()).toBe(0);
    expect(h.finishes).toEqual([{ outcome: "done", code: "not_analyzed", embeddingTokens: 0 }]);
  });

  it("closes the job when the item is deleted between the two reads", async () => {
    const h = harness({ sources: [source(), null] });
    await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
    expect(h.embedCalls()).toBe(0);
    expect(h.finishes).toEqual([{ outcome: "done", code: "item_missing", embeddingTokens: 0 }]);
  });

  // USE-137. The second read may be the one that meets it.
  describe("a sealed description", () => {
    it.each([1, 2])("that won't open closes the job with no call (read %i)", async (read) => {
      const h = harness({ sources: [...(read === 2 ? [source()] : []), { unreadable: "unreadable" }] });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.embedCalls()).toBe(0);
      expect(h.finishes).toEqual([{ outcome: "done", code: "unreadable", embeddingTokens: 0 }]);
      expect([...h.run.ceilingUsers]).toEqual([]);
    });

    it.each([
      ["account_key", 1],
      ["account_key", 2],
      ["content_key", 1],
    ] as const)("whose key can't be had (%s) holds the job in its place and leaves the account out of the run (read %i)", async (code, read) => {
      const h = harness({ sources: [...(read === 2 ? [source()] : []), { unreadable: code }] });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(h.embedCalls()).toBe(0);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "account_key", waitSeconds: 0, nextUtcDay: false, embeddingTokens: 0 }]);
      expect([...h.run.ceilingUsers]).toEqual([USER]);
    });

    it("holds the account's next job of the run for the key too, never as at its ceiling, with no check", async () => {
      const first = harness({ sources: [{ unreadable: "account_key" }] });
      await processEmbedJob(JOB, first.deps, EMBED_JOB_TIMEOUT_MS);
      const next = harness({ run: first.run });
      expect(await processEmbedJob({ ...JOB, jobId: uuid(11), itemId: uuid(21) }, next.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(next.finishes).toEqual([{ outcome: "hold", code: "account_key", waitSeconds: 0, nextUtcDay: false, embeddingTokens: 0 }]);
      expect([next.budgetChecks, next.embedCalls()]).toEqual([[], 0]);
    });

    it("holds it to the next UTC day when the run's list has no room for the account", async () => {
      const run = createRunState();
      for (let n = 0; n < MAX_SKIPPED_USERS; n += 1) run.ceilingUsers.add(uuid(1000 + n));
      const h = harness({ run, sources: [{ unreadable: "account_key" }] });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "account_key", waitSeconds: 0, nextUtcDay: true, embeddingTokens: 0 }]);
    });
  });

  // USE-139: the vector is stored scrambled with the account's key.
  describe("the vector", () => {
    it("is stored scrambled with the job's own account's key, never as the AI returned it", async () => {
      const h = harness();
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("stored");
      const stored = h.finishes[0].outcome === "store" ? h.finishes[0].vector : null;
      expect(stored).toEqual(KEY.scramble([0.6, 0.8]));
      expect(stored).not.toEqual([0.6, 0.8]);
      expect(h.keyReads()).toBe(1);
    });

    it("is scrambled with the key even for a description stored readable, which opened without it", async () => {
      // The stand-in source never asks for a key: as a readable description.
      const h = harness({ sources: [source()] });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.keyReads()).toBe(1);
      expect(h.finishes).toEqual([expect.objectContaining({ outcome: "store", vector: KEY.scramble([0.6, 0.8]) })]);
    });

    it.each([
      ["account_key", () => new AccountKeyError("unwrap_failed")],
      ["content_key", () => new ContentKeyError("missing")],
    ] as const)("is not paid for when the key can't be had (%s): the job is held in its place, the account left out of the run", async (_code, error) => {
      const h = harness({
        accountKey: async () => {
          throw error();
        },
      });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(h.embedCalls()).toBe(0);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "account_key", waitSeconds: 0, nextUtcDay: false, embeddingTokens: 0 }]);
      expect([...h.run.refusedKeys]).toEqual([USER]);
      expect([...h.run.ceilingUsers]).toEqual([USER]);
    });

    it("asks for no key for a job held at the ceiling", async () => {
      const h = harness({ checkBudget: async () => "user" });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(h.keyReads()).toBe(0);
    });

    it.each([
      ["no numbers", []],
      ["a number that isn't one", [0.6, Number.NaN]],
      ["too many numbers", new Array(4097).fill(0.01)],
    ])("is not stored when the reply holds %s: the job is tried again later", async (_name, embedding) => {
      const h = harness({ ai: { embed: async () => ({ embedding, dimensions: embedding.length, model: "test/embed", tokens: 7 }) } });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("retry");
      expect(h.finishes).toEqual([{ outcome: "retry", code: "ai_error", embeddingTokens: 0 }]);
      expect(h.lines).toEqual([expect.objectContaining({ outcome: "retry", errorCode: "ai_error", vector: "failed" })]);
    });
  });

  describe("the daily ceiling", () => {
    it("holds the job at 80%, keeping its place, and leaves the user's background work out of the run's later claims", async () => {
      const h = harness({ checkBudget: async () => "user" });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(h.embedCalls()).toBe(0);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_ceiling_import", waitSeconds: 0, nextUtcDay: false, embeddingTokens: 0 }]);
      expect([...h.run.heldImports]).toEqual([USER]);
      // At the 80% line only, not the whole ceiling: the user's normal work goes on.
      expect([...h.run.ceilingUsers]).toEqual([]);
    });

    it("holds without asking the database for a user the run already holds", async () => {
      const run = createRunState();
      run.ceilingUsers.add(USER);
      const h = harness({ run });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.budgetChecks).toEqual([]);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_ceiling_import", waitSeconds: 0, nextUtcDay: false, embeddingTokens: 0 }]);
    });

    it("holds to the next UTC day when the run's list has no room for the user", async () => {
      const run = createRunState();
      for (let n = 0; n < MAX_SKIPPED_BACKGROUND_USERS; n++) run.heldImports.add(uuid(1000 + n));
      const h = harness({ run, checkBudget: async () => "user" });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_ceiling_import", waitSeconds: 0, nextUtcDay: true, embeddingTokens: 0 }]);
    });

    it("holds the job for the short hold, and makes no call, when the ceiling cannot be checked", async () => {
      const h = harness({
        checkBudget: async () => {
          throw new QueueError("budget");
        },
      });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.embedCalls()).toBe(0);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_ceiling_unknown", waitSeconds: 300, nextUtcDay: false, embeddingTokens: 0 }]);
    });
  });

  describe("what becomes of the call", () => {
    it("closes the job without a vector when embeddings are off", async () => {
      const h = harness({ ai: { embed: async () => null } });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("done");
      expect(h.finishes).toEqual([{ outcome: "done", code: "embeddings_off", embeddingTokens: 0 }]);
      expect(h.lines[0]).toMatchObject({ vector: "none" });
    });

    it("holds the job in its place on a wrong setting, says so once, and makes no more calls in the run", async () => {
      const h = harness({ ai: failing({ kind: "config", setting: "model" }) });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_config", waitSeconds: 0, nextUtcDay: false, embeddingTokens: 0 }]);
      expect(h.run.embedSetting).toBe("model");
      expect(h.run.creditOut).toBeNull();
      await processEmbedJob({ ...JOB, jobId: uuid(11) }, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.embedCalls()).toBe(1);
      expect(h.lines.filter((line) => line.event === "ai_settings_wrong")).toEqual([{ event: "ai_settings_wrong", step: "embed", setting: "model" }]);
      expect(h.lines.at(-1)).toMatchObject({ event: "job_finished", outcome: "held", errorCode: "ai_config", vector: "none" });
    });

    it("records that the credit ran out when the account cannot pay", async () => {
      const h = harness({ ai: failing({ kind: "config", setting: "account" }) });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.run.creditOut).toEqual(JOB);
    });

    it.each([
      [undefined, 60],
      [5_000, 60],
      [120_000, 120],
      [7_200_000, 3600],
    ])("holds the job for a busy provider (retry after %s ms: %i s), and the run claims no more embed-only jobs", async (retryAfterMs, seconds) => {
      const h = harness({ ai: failing(retryAfterMs === undefined ? { kind: "busy" } : { kind: "busy", retryAfterMs }) });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("held");
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_busy", waitSeconds: seconds, nextUtcDay: false, embeddingTokens: 0 }]);
      expect(h.run.embedBusy).toBe(true);
      // The run's describe calls are not stopped by it.
      expect(h.run.busy).toBe(false);
    });

    it("makes no call for a job of a run whose embed provider is busy", async () => {
      const run = createRunState();
      run.embedBusy = true;
      const h = harness({ run });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.embedCalls()).toBe(0);
      expect(h.finishes).toEqual([{ outcome: "hold", code: "ai_busy", waitSeconds: 60, nextUtcDay: false, embeddingTokens: 0 }]);
    });

    it("fails the job on a refusal, and still counts what was billed", async () => {
      const h = harness({ ai: failing({ kind: "refused" }, 4) });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("failed");
      expect(h.finishes).toEqual([{ outcome: "fail", code: "ai_refused", embeddingTokens: 4 }]);
      expect(h.lines[0]).toMatchObject({ outcome: "failed", errorCode: "ai_refused", vector: "failed" });
    });

    it("tries again later on a provider failure, or on an error that is not the provider's", async () => {
      const transient = harness({ ai: failing({ kind: "transient" }) });
      expect(await processEmbedJob(JOB, transient.deps, EMBED_JOB_TIMEOUT_MS)).toBe("retry");
      expect(transient.finishes).toEqual([{ outcome: "retry", code: "ai_error", embeddingTokens: 0 }]);
      const other = harness({
        ai: {
          embed: async () => {
            throw new Error("not the provider's");
          },
        },
      });
      await processEmbedJob(JOB, other.deps, EMBED_JOB_TIMEOUT_MS);
      expect(other.finishes).toEqual([{ outcome: "retry", code: "ai_error", embeddingTokens: 0 }]);
    });

    it("tries again later when a database read fails", async () => {
      const h = harness({ sources: [new QueueError("load_embed")] });
      await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS);
      expect(h.finishes).toEqual([{ outcome: "retry", code: "database_error", embeddingTokens: 0 }]);
    });

    it("cuts the call off at the job's timeout, aborts it and tries again later", async () => {
      let aborted = false;
      const h = harness({
        ai: {
          embed: (_text, options?: CallOptions) =>
            new Promise((_, reject) => {
              options?.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(new Error("aborted"));
              });
            }),
        },
      });
      expect(await processEmbedJob(JOB, h.deps, 100)).toBe("retry");
      expect(aborted).toBe(true);
      expect(h.finishes).toEqual([{ outcome: "retry", code: "timeout", embeddingTokens: 0 }]);
    });

    // Its own limit is part of the test: with the 100 ms ignored, the job would
    // still time out, after its usual 20 seconds (USE-234).
    it("times out even when the call ignores the abort signal", async () => {
      const h = harness({ ai: { embed: () => new Promise(() => {}) } });
      expect(await processEmbedJob(JOB, h.deps, 100)).toBe("retry");
      expect(h.finishes).toEqual([{ outcome: "retry", code: "timeout", embeddingTokens: 0 }]);
    }, 3_000);

    it("answers error, and never throws, when the end cannot be written", async () => {
      const h = harness({
        finish: async () => {
          throw new QueueError("finish_embed");
        },
      });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("error");
      expect(h.lines[0]).toMatchObject({ outcome: "error", vector: "none" });
    });
  });

  describe("with the adapter and the fake embedding model", () => {
    const adapter = (embedOptions: Parameters<typeof createFakeEmbeddingModel>[0]) =>
      createAiAdapter({ describe: { model: createFakeLanguageModel(), id: "fake/describe-v1" }, embed: { model: createFakeEmbeddingModel(embedOptions), id: "fake/embed-v2" } });

    it("names the embedding model, or none", () => {
      expect(adapter({}).embedModel).toBe("fake/embed-v2");
      expect(createAiAdapter({ describe: { model: createFakeLanguageModel(), id: "fake/describe-v1" }, embed: null }).embedModel).toBeNull();
    });

    it("sends the shorter text once when the first is refused, stores that vector and counts only what was billed", async () => {
      const meter = createFakeMeter();
      const long = "ශ්‍රී ලංකාව ".repeat(2000);
      const h = harness({ sources: [source({ content: { extractedText: long } })], ai: { embed: adapter({ meter, maxInputTokens: 2048 }).embed } });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("stored");
      expect(meter.embed.map((call) => call.refused)).toEqual([true, false]);
      expect(meter.embed[1].bytes).toBeLessThanOrEqual(SHORT_EMBED_BYTES);
      const sent = embedOnlyText(source({ content: { extractedText: long } }));
      expect(h.finishes).toEqual([{ outcome: "store", vector: KEY.scramble(fakeEmbedding(cutToBytes(sent, SHORT_EMBED_BYTES).trimEnd())), model: "fake/embed-v2", embeddingTokens: fakeBilled(meter).embedding }]);
      expect(utf8Length(sent)).toBeGreaterThan(SHORT_EMBED_BYTES);
    });

    it("fails the job when the shorter text is refused too, with nothing billed", async () => {
      const meter = createFakeMeter();
      const h = harness({ sources: [source({ content: { extractedText: "ශ්‍රී ලංකාව ".repeat(2000) } })], ai: { embed: adapter({ meter, maxInputTokens: 10 }).embed } });
      expect(await processEmbedJob(JOB, h.deps, EMBED_JOB_TIMEOUT_MS)).toBe("failed");
      expect(meter.embed.map((call) => call.refused)).toEqual([true, true]);
      expect(h.finishes).toEqual([{ outcome: "fail", code: "ai_refused", embeddingTokens: 0 }]);
    });
  });
});
