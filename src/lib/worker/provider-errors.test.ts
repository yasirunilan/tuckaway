import { afterEach, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapter, createAiAdapterFromConfig, type AiAdapter } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter, fakeBilled, fakeFingerprint, type FakeDecline, type FakeFailure, type FakeMeter, type FakeSeen } from "@/lib/ai/fake";
import { PROBE_NOTE, probeInput } from "@/lib/ai/probe";

import type { EnricherRegistry } from "./enrichers/types";
import { enrichNote } from "./enrichers/note";
import { createWorkerLogger, type LogFields } from "./log";
import type { ClaimedJob, Queue, WorkerItem } from "./queue";
import { runWorker } from "./run";
import { madeUpKey, storedItem } from "./testing";

// USE-37: what a worker run does with each kind of provider error. The
// models are the fake ones, so the adapter's classification and the AI SDK's
// own retries are part of every test. The queue is in memory and keeps
// attempts, due times, places in line, wrong-setting counts and usage as the
// database functions do; tests/db runs the same rules against the real
// functions. Since USE-52 a run checks a wrong-setting answer with its
// settings probes before it stops (src/lib/worker/config-answers.test.ts).

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = uuid(999);

type Job = {
  id: string;
  itemId: string;
  note: string;
  attempts: number;
  maxAttempts: number;
  status: "queued" | "running" | "done" | "failed";
  dueAt: number;
  lockToken: string | null;
  lastError: string | null;
  configAnswers: number;
};

/** The waits fail_job uses, without the random factor: 30 s × 4^(attempts−1), capped at an hour. */
const backoffMs = (attempts: number) => Math.min(30_000 * 4 ** (attempts - 1), 3_600_000);

function memoryQueue(count: number) {
  let clock = 0;
  let tokens = 0;
  const usage = { input: 0, output: 0, embedding: 0 };
  const jobs: Job[] = Array.from({ length: count }, (_, index) => ({
    id: uuid(index),
    itemId: uuid(100 + index),
    note: `note number ${index}`,
    attempts: 0,
    maxAttempts: 5,
    status: "queued",
    dueAt: 0,
    lockToken: null,
    lastError: null,
    configAnswers: 0,
  }));
  const stored: Record<string, { title: string; vector: boolean }> = {};
  const find = (job: ClaimedJob) => {
    const row = jobs.find((candidate) => candidate.id === job.jobId);
    return row && row.status === "running" && row.lockToken === job.lockToken ? row : null;
  };
  const count_ = (spent: { aiInputTokens: number; aiOutputTokens: number; embeddingTokens: number }) => {
    usage.input += spent.aiInputTokens;
    usage.output += spent.aiOutputTokens;
    usage.embedding += spent.embeddingTokens;
  };
  const queue: Queue = {
    accountKey: madeUpKey,
    async claimJobs({ limit, skipJobIds }) {
      // Oldest due first, as claim_jobs orders one account's jobs; skipped jobs take no place.
      const due = jobs
        .filter((job) => job.status === "queued" && job.dueAt <= clock && !skipJobIds.includes(job.id))
        .sort((one, two) => one.dueAt - two.dueAt || one.id.localeCompare(two.id))
        .slice(0, limit);
      return due.map((job) => {
        job.status = "running";
        job.attempts += 1;
        job.lockToken = uuid(500 + tokens++);
        return { jobId: job.id, userId: USER, itemId: job.itemId, kind: "enrich", attempts: job.attempts, maxAttempts: job.maxAttempts, lockToken: job.lockToken, priority: 0 as const };
      });
    },
    async loadItem(job): Promise<WorkerItem | null> {
      const row = jobs.find((candidate) => candidate.id === job.jobId)!;
      return storedItem({ id: row.itemId, userId: USER, kind: "note", sourceUrl: null, filePath: null, userNote: row.note, skipAi: false });
    },
    async completeJob(job, result) {
      const row = find(job);
      if (!row) return false;
      count_(result);
      row.status = "done";
      row.lockToken = null;
      stored[row.itemId] = { title: result.content?.title ?? "", vector: result.embedding !== null };
      return true;
    },
    async failJob(job, failure) {
      const row = find(job);
      if (!row) return "stale";
      count_(failure);
      row.lockToken = null;
      row.lastError = failure.code;
      if (failure.retryable && row.attempts < row.maxAttempts) {
        row.status = "queued";
        row.dueAt = clock + backoffMs(row.attempts);
        return "retry";
      }
      row.status = "failed";
      return "failed";
    },
    async releaseJob(job, release) {
      const row = find(job);
      if (!row) return "stale";
      count_(release);
      row.lockToken = null;
      row.lastError = release.code;
      const hold = Math.min(Math.max(release.notBeforeSeconds, 0), 3600) * 1000;
      if (release.countConfigAnswer) {
        row.configAnswers += 1;
        if (row.configAnswers >= 5) {
          row.status = "failed";
          row.lastError = "ai_config_repeated";
          return "failed";
        }
      }
      if (release.giveBackAttempt) {
        row.attempts = Math.max(row.attempts - 1, 0);
        row.status = "queued";
        // No wait: the job keeps its place in line.
        if (hold > 0) row.dueAt = clock + hold;
        return "released";
      }
      if (row.attempts >= row.maxAttempts) {
        row.status = "failed";
        return "failed";
      }
      row.status = "queued";
      row.dueAt = clock + Math.max(backoffMs(row.attempts), hold);
      return "retry";
    },
    async readFile() {
      return { status: "missing" };
    },
    async checkBudget() {
      return "open";
    },
    // USE-100: the admission is the user's check here; the whole app has room.
    async admitJob(job, pending, budget, line) {
      return queue.checkBudget(job, pending, budget, line);
    },
    async checkApp() {
      return "open";
    },
    async recordCredit() {},
  };
  return {
    queue,
    jobs,
    stored,
    usage,
    /** Moves the queue's clock, as time passing between worker runs. */
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

/**
 * An adapter on the fake models. `maxRetries: 0` keeps the SDK from waiting
 * between its own retries of a busy answer; the adapter tests cover those.
 */
function fakeAi(options: { describe?: (FakeFailure | null)[]; declines?: (FakeDecline | null)[]; embed?: (FakeFailure | null)[]; retryAfterSeconds?: number; meter?: FakeMeter; seen?: (FakeSeen | null)[] }) {
  const meter = options.meter ?? createFakeMeter();
  const adapter = createAiAdapter({
    describe: { model: createFakeLanguageModel({ failures: options.describe, declines: options.declines, meter, retryAfterSeconds: options.retryAfterSeconds, seen: options.seen }), id: "fake/describe-v1" },
    embed: { model: createFakeEmbeddingModel({ failures: options.embed, meter, retryAfterSeconds: options.retryAfterSeconds }), id: "fake/embed-v2" },
  });
  const ai: AiAdapter = {
    describe: (input, callOptions) => adapter.describe(input, { ...callOptions, maxRetries: 0 }),
    embed: (text, callOptions) => adapter.embed(text, { ...callOptions, maxRetries: 0 }),
  };
  return { ai, meter };
}

function run(memory: ReturnType<typeof memoryQueue>, ai: AiAdapter, options: { runConcurrency?: number; enrichers?: EnricherRegistry } = {}) {
  const lines: LogFields[] = [];
  const written: string[] = [];
  // The real logger, so what reaches a log line is what the allow-list lets through.
  const write = createWorkerLogger((line) => written.push(line));
  const log = (fields: LogFields) => {
    lines.push(fields);
    write(fields);
  };
  const result = runWorker({ queue: memory.queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log, enrichers: options.enrichers }, { runConcurrency: options.runConcurrency ?? 1 });
  return { result, lines, written };
}

const waiting = (memory: ReturnType<typeof memoryQueue>) => memory.jobs.filter((job) => job.status === "queued");
const settingLines = (lines: LogFields[]) => lines.filter((line) => line.event === "ai_settings_wrong");
/** What the fake provider finds in the image probe: the made-up picture, by its length and fingerprint. */
function probeImageSeen(): FakeSeen {
  const input = probeInput("image");
  if (input.kind !== "image") throw new Error("the image probe is an image");
  return { source: "image", image: { mediaType: input.mediaType, bytes: input.data.length, fingerprint: fakeFingerprint(input.data) } };
}
/** What the fake provider found in each request: the oldest note, then the two made-up probes. */
const ITEM_THEN_PROBES: FakeSeen[] = [{ source: "note", text: "note number 0" }, { source: "note", text: PROBE_NOTE }, probeImageSeen()];

describe("a wrong AI setting", () => {
  it.each<[FakeFailure, string]>([
    ["key", "key"],
    ["model", "model"],
    ["permission", "permission"],
    ["google_key", "key"],
    ["gateway_key", "key"],
    ["gateway_no_zdr", "terms"],
  ])("(%s) stops the run after the first failed call and both probes, and leaves every item waiting with no attempt used", async (failure, setting) => {
    const memory = memoryQueue(4);
    const seen: (FakeSeen | null)[] = [];
    const { ai, meter } = fakeAi({ describe: Array(10).fill(failure), seen });
    const { result, lines, written } = run(memory, ai);

    expect(await result).toMatchObject({ status: "ai_config", claimed: 1, released: 1, failed: 0, retried: 0, done: 0 });
    // One saved item, then the two made-up probes (USE-52), then no other call.
    expect(meter.failed).toHaveLength(3);
    expect(meter.describe).toHaveLength(0);
    expect(seen).toEqual(ITEM_THEN_PROBES);
    // Every item is still waiting, none has used an attempt or been counted, and none is held back.
    expect(memory.jobs.every((job) => job.status === "queued" && job.attempts === 0 && job.dueAt === 0 && job.configAnswers === 0)).toBe(true);
    // One line names the kind of setting, and no line says more.
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting }]);
    expect(written.filter((line) => line.includes("ai_settings_wrong"))).toEqual([JSON.stringify({ source: "worker", event: "ai_settings_wrong", step: "describe", setting })]);
    expect(lines.filter((line) => line.event === "config_probe").map(({ input, outcome }) => ({ input, outcome }))).toEqual([
      { input: "text", outcome: "wrong_setting" },
      { input: "image", outcome: "wrong_setting" },
    ]);
    expect(lines.at(-1)).toMatchObject({ event: "run_finished", outcome: "ai_config" });
  });

  it("(account) stops the run after the first failed call, with no probe: credit that has run out is never the item's", async () => {
    const memory = memoryQueue(4);
    const { ai, meter } = fakeAi({ describe: Array(10).fill("account") });
    const { result, lines } = run(memory, ai);

    expect(await result).toMatchObject({ status: "ai_config", claimed: 1, released: 1, failed: 0, retried: 0, done: 0 });
    expect(meter.failed).toHaveLength(1);
    expect(memory.jobs.every((job) => job.status === "queued" && job.attempts === 0 && job.dueAt === 0 && job.configAnswers === 0)).toBe(true);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "account" }]);
    expect(lines.filter((line) => line.event === "config_probe")).toEqual([]);
  });

  describe("a wrong Vercel AI Gateway key, which generateText hands on in another shape", () => {
    afterEach(() => vi.unstubAllEnvs());

    // QA, USE-37: seen live, both jobs used all five attempts and ended failed.
    it.each(["development", "production"])("with NODE_ENV=%s, stops the run and leaves the items waiting", async (mode) => {
      vi.stubEnv("NODE_ENV", mode);
      const memory = memoryQueue(3);
      const { ai, meter } = fakeAi({ describe: Array(10).fill("gateway_key") });
      const { result, lines } = run(memory, ai, { runConcurrency: 2 });
      expect(await result).toMatchObject({ status: "ai_config", released: 2, failed: 0, retried: 0 });
      // At most the round's two calls and the two probes.
      expect(meter.failed.length).toBeLessThanOrEqual(4);
      expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "key" }]);
      expect(memory.jobs.every((job) => job.status === "queued" && job.attempts === 0 && job.configAnswers === 0)).toBe(true);
    });
  });

  it("never fails an item, however many runs meet it, and the first run after the fix describes them all", async () => {
    const memory = memoryQueue(3);
    for (let attempt = 0; attempt < 8; attempt++) {
      const { ai } = fakeAi({ describe: Array(10).fill("key") });
      expect(await run(memory, ai, { runConcurrency: 2 }).result).toMatchObject({ status: "ai_config", failed: 0, retried: 0 });
      memory.advance(60_000);
    }
    expect(waiting(memory)).toHaveLength(3);
    expect(memory.jobs.every((job) => job.attempts === 0 && job.configAnswers === 0)).toBe(true);

    // The setting is corrected; nothing else is done.
    const { ai } = fakeAi({});
    expect(await run(memory, ai).result).toMatchObject({ status: "ok", claimed: 3, done: 3 });
    expect(memory.jobs.every((job) => job.status === "done" && job.attempts === 1)).toBe(true);
    expect(Object.values(memory.stored).map((item) => item.title)).toEqual(["note number 0", "note number 1", "note number 2"]);
  });

  it("makes no describe call for a job of the same round that reaches its call after the first one failed", async () => {
    const memory = memoryQueue(4);
    const { ai, meter } = fakeAi({ describe: Array(10).fill("key") });
    // The second job of the round takes longer to prepare, as a page fetch would.
    const slowSecond: EnricherRegistry = {
      note: async (item, context) => {
        if (item.id === uuid(101)) await new Promise((resolve) => setTimeout(resolve, 30));
        return enrichNote(item, context);
      },
    };
    const { result, lines } = run(memory, ai, { runConcurrency: 2, enrichers: slowSecond });
    expect(await result).toMatchObject({ status: "ai_config", claimed: 2, released: 2, failed: 0 });
    // The first job's call and the two probes.
    expect(meter.failed).toHaveLength(3);
    expect(settingLines(lines)).toHaveLength(1);
    expect(memory.jobs.every((job) => job.status === "queued" && job.attempts === 0)).toBe(true);
  });

  it("writes one setting line when two calls of the same round fail together", async () => {
    const memory = memoryQueue(4);
    const { ai, meter } = fakeAi({ describe: Array(10).fill("model") });
    const { result, lines } = run(memory, ai, { runConcurrency: 2 });
    expect(await result).toMatchObject({ status: "ai_config", claimed: 2, released: 2 });
    // Both were already on their way; after them only the two probes, one of each type.
    expect(meter.failed.length).toBeLessThanOrEqual(4);
    expect(lines.filter((line) => line.event === "config_probe")).toHaveLength(2);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "model" }]);
    expect(memory.jobs.every((job) => job.status === "queued" && job.attempts === 0)).toBe(true);
  });

  it("does not count tokens for the refused call", async () => {
    const memory = memoryQueue(2);
    const { ai, meter } = fakeAi({ describe: Array(10).fill("key") });
    await run(memory, ai).result;
    expect(memory.usage).toEqual({ input: 0, output: 0, embedding: 0 });
    expect(fakeBilled(meter)).toEqual({ input: 0, output: 0, embedding: 0 });
  });
});

describe("a wrong embedding setting", () => {
  it.each<FakeFailure>(["key", "model", "google_key"])("(%s) stores each description without a vector, embeds no more in the run and says so once", async (failure) => {
    const memory = memoryQueue(3);
    const { ai, meter } = fakeAi({ embed: Array(10).fill(failure) });
    const { result, lines } = run(memory, ai);
    expect(await result).toMatchObject({ status: "ok", claimed: 3, done: 3, released: 0, failed: 0 });
    // Every item described; one embed request in the whole run, and no shorter second one.
    expect(meter.describe).toHaveLength(3);
    expect(meter.failed).toEqual([{ job: "embed", failure }]);
    expect(Object.values(memory.stored)).toEqual([
      { title: "note number 0", vector: false },
      { title: "note number 1", vector: false },
      { title: "note number 2", vector: false },
    ]);
    expect(lines.filter((line) => line.event === "job_finished").map((line) => line.vector)).toEqual(["failed", "failed", "failed"]);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "embed", setting: failure === "model" ? "model" : "key" }]);
    // Describe tokens counted, nothing for the refused embed request.
    expect(memory.usage).toEqual(fakeBilled(meter));
  });
});

describe("a busy provider", () => {
  it.each<FakeFailure>(["rate_limit", "overloaded"])("(%s) puts the item back for at least as long as the provider asks, and the run stops claiming", async (failure) => {
    const memory = memoryQueue(3);
    const { ai } = fakeAi({ describe: [failure], retryAfterSeconds: 600 });
    const { result } = run(memory, ai);
    expect(await result).toMatchObject({ status: "ai_busy", claimed: 1, retried: 1, failed: 0 });
    const [first, ...others] = memory.jobs;
    // The attempt is used: an endless rate limit still ends.
    expect(first).toMatchObject({ status: "queued", attempts: 1, lastError: "ai_busy" });
    expect(first.dueAt).toBeGreaterThanOrEqual(600_000);
    // The others were not claimed.
    expect(others.every((job) => job.status === "queued" && job.attempts === 0)).toBe(true);
  });

  it("waits the usual time when that is longer than what the provider asks", async () => {
    const memory = memoryQueue(1);
    memory.jobs[0].attempts = 2;
    const { ai } = fakeAi({ describe: ["rate_limit"], retryAfterSeconds: 5 });
    await run(memory, ai).result;
    expect(memory.jobs[0].dueAt).toBe(backoffMs(3));
  });

  it("holds an item back at most an hour, whatever the provider asks", async () => {
    const memory = memoryQueue(1);
    const { ai } = fakeAi({ describe: ["rate_limit"], retryAfterSeconds: 86_400 });
    await run(memory, ai).result;
    expect(memory.jobs[0].dueAt).toBe(3_600_000);
  });

  it("does not try the item again before its time, then describes it", async () => {
    const memory = memoryQueue(1);
    await run(memory, fakeAi({ describe: ["rate_limit"], retryAfterSeconds: 600 }).ai).result;
    memory.advance(599_000);
    expect(await run(memory, fakeAi({}).ai).result).toMatchObject({ claimed: 0 });
    memory.advance(1_000);
    expect(await run(memory, fakeAi({}).ai).result).toMatchObject({ claimed: 1, done: 1 });
  });

  it("fails the item after the usual five attempts when the provider stays busy", async () => {
    const memory = memoryQueue(1);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await run(memory, fakeAi({ describe: ["rate_limit"], retryAfterSeconds: 60 }).ai).result;
      memory.advance(3_600_000);
    }
    expect(memory.jobs[0]).toMatchObject({ status: "failed", attempts: 5, lastError: "ai_busy" });
  });

  it("counts the tokens of a reply that came before the busy answer, and none for the busy one", async () => {
    const memory = memoryQueue(1);
    const meter = createFakeMeter();
    const model = createFakeLanguageModel({ failures: [null, "rate_limit"], invalidReplies: 1, meter });
    const adapter = createAiAdapter({ describe: { model, id: "fake/describe-v1" }, embed: null });
    const ai: AiAdapter = { describe: (input, options) => adapter.describe(input, { ...options, maxRetries: 0 }), embed: adapter.embed };
    await run(memory, ai).result;
    expect(meter.describe).toHaveLength(1);
    expect(memory.usage).toEqual(fakeBilled(meter));
    expect(memory.usage.input).toBeGreaterThan(0);
  });
});

describe("a request refused because of the item", () => {
  it("is not repeated, fails that item alone, and the run goes on with the others", async () => {
    const memory = memoryQueue(3);
    const { ai, meter } = fakeAi({ describe: ["refused", null, null] });
    const { result, lines } = run(memory, ai);
    expect(await result).toMatchObject({ status: "ok", claimed: 3, failed: 1, done: 2, retried: 0 });
    expect(memory.jobs[0]).toMatchObject({ status: "failed", attempts: 1, lastError: "ai_refused" });
    expect(memory.jobs.slice(1).every((job) => job.status === "done")).toBe(true);
    expect(meter.failed).toHaveLength(1);
    expect(settingLines(lines)).toEqual([]);
  });

  // Threat 132: nothing documents a refusal as an error, but if a provider's
  // safety system ever answered with a 400, the item would end here, and no
  // later run would ask about it again.
  it("is not asked about by a later run either", async () => {
    const memory = memoryQueue(1);
    const seen: (FakeSeen | null)[] = [];
    const { ai, meter } = fakeAi({ describe: ["refused", null], seen });
    expect(await run(memory, ai).result).toMatchObject({ status: "ok", claimed: 1, failed: 1, done: 0, retried: 0 });
    expect(memory.jobs[0]).toMatchObject({ status: "failed", attempts: 1, lastError: "ai_refused" });
    expect(seen).toHaveLength(1);

    memory.advance(24 * 60 * 60 * 1000);
    expect(await run(memory, ai).result).toMatchObject({ status: "ok", claimed: 0 });
    expect(seen).toHaveLength(1);
    expect(meter.failed).toHaveLength(1);
    expect(meter.describe).toEqual([]);
  });
});

// Threat 132 and USE-257: the way the installed packages report a decline.
describe("a request the provider's safety system declined", () => {
  it("is the only one: the item falls back to its own words, and no later run asks about it", async () => {
    const memory = memoryQueue(1);
    const { ai, meter } = fakeAi({ declines: ["words", null] });
    expect(await run(memory, ai).result).toMatchObject({ status: "ok", claimed: 1, done: 1, failed: 0, retried: 0 });
    expect(memory.jobs[0]).toMatchObject({ status: "done", attempts: 1 });
    expect(memory.stored[memory.jobs[0].itemId]).toEqual({ title: "note number 0", vector: true });
    expect(meter.describe.map((call) => call.finish)).toEqual(["content-filter"]);
    expect(memory.usage).toEqual(fakeBilled(meter));

    memory.advance(24 * 60 * 60 * 1000);
    expect(await run(memory, ai).result).toMatchObject({ status: "ok", claimed: 0 });
    expect(meter.describe).toHaveLength(1);
  });
});

describe("a provider error that may pass", () => {
  it.each<FakeFailure>(["server", "network"])("(%s) is retried later with the usual wait, and the run goes on", async (failure) => {
    const memory = memoryQueue(2);
    const { ai } = fakeAi({ describe: [failure, null] });
    expect(await run(memory, ai).result).toMatchObject({ status: "ok", claimed: 2, retried: 1, done: 1 });
    expect(memory.jobs[0]).toMatchObject({ status: "queued", attempts: 1, lastError: "ai_error", dueAt: backoffMs(1) });
  });
});

// USE-117: the AI Gateway's daily team budget ($1.50, the owner's decision of
// 9 December 2026) sits behind the app's own ceilings. Past it the gateway
// answers 402 `quota_for_entity_exceeded`. Here the real gateway package
// builds that error from the reply; only `fetch` is replaced.
describe("the AI Gateway's daily budget, once reached", () => {
  afterEach(() => vi.unstubAllGlobals());

  const key = ["not", "a", "real", "key"].join("-");
  const gatewayJobs = {
    AI_DESCRIBE_PROVIDER: "gateway",
    AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5",
    AI_DESCRIBE_API_KEY: key,
    AI_EMBED_PROVIDER: "gateway",
    AI_EMBED_MODEL: "openai/text-embedding-3-small",
    AI_EMBED_API_KEY: key,
  };

  // USE-100: the owner's decision of 9 December 2026. The record is the
  // gateway's budget, not credit: people see "Reading is paused for
  // everyone", with no time.
  it("leaves every item waiting with no attempt used, records the gateway's budget as reached for the job's user, and stops the run", async () => {
    const reply = { error: { message: "fake: budget reached", type: "quota_for_entity_exceeded" } };
    const requests = vi.fn(async () => new Response(JSON.stringify(reply), { status: 402, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", requests);
    const memory = memoryQueue(3);
    const recorded: { out: boolean; quota?: true; userId: string }[] = [];
    memory.queue.recordCredit = async (state) => {
      recorded.push({ out: state.out, ...(state.quota ? { quota: state.quota } : {}), userId: state.job.userId });
    };
    const { result, lines } = run(memory, createAiAdapterFromConfig(readAiConfig(gatewayJobs)));

    expect(await result).toMatchObject({ status: "ai_config", claimed: 1, released: 1, failed: 0, retried: 0, done: 0 });
    // One request, not repeated by the SDK, and no settings probe: a budget that is reached is never the item's.
    expect(requests).toHaveBeenCalledTimes(1);
    expect(lines.filter((line) => line.event === "config_probe")).toEqual([]);
    expect(memory.jobs.every((job) => job.status === "queued" && job.attempts === 0 && job.dueAt === 0 && job.configAnswers === 0)).toBe(true);
    expect(memory.usage).toEqual({ input: 0, output: 0, embedding: 0 });
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "quota" }]);
    // The record behind every user's "Reading is paused for everyone" notice.
    expect(recorded).toEqual([{ out: true, quota: true, userId: USER }]);
    expect(lines).toContainEqual({ event: "ai_credit", outcome: "quota" });
  });
});
