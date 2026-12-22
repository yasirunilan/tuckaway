import { describe, expect, it, vi } from "vitest";

import { cpuTimed } from "../../../tests/cpu-time";

import { createAiAdapter, type AiAdapter, type DescribeInput } from "@/lib/ai/adapter";
import type { BudgetVerdict } from "@/lib/ai/budget";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { AiCallError, type AiFailure, type AiSetting } from "@/lib/ai/errors";
import { createFakeLanguageModel, fakeFingerprint, type FakeFailure, type FakeSeen } from "@/lib/ai/fake";
import { PROBE_NOTE, probeInput } from "@/lib/ai/probe";

import { EMBED_RESERVE_MS, PROBE_MAX_MS } from "./enrich";
import { enrichNote } from "./enrichers/note";
import type { EnricherRegistry } from "./enrichers/types";
import { createWorkerLogger, type LogFields } from "./log";
import { MAX_SKIPPED_JOBS, QueueError, type ClaimedJob, type ClaimOptions, type ItemKind, type JobRelease, type Queue, type WorkerItem } from "./queue";
import { runWorker, WORKER_LIMITS, type WorkerOptions } from "./run";
import { madeUpKey, storedItem } from "./testing";

// USE-52: a saved item that keeps stopping the worker fails on its own after
// five runs, while a setting that really is wrong still fails nothing. The
// queue is in memory and keeps due times, places in line, attempts, item
// kinds, the skip list and the count as the database functions do;
// tests/db/config-answers.test.ts runs the same rules against the real ones.
// The AI is a stand-in or the built-in fake model: nothing here reaches a
// network.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ALICE = uuid(901);
const BOB = uuid(902);
const DAY_MS = 24 * 60 * 60 * 1000;

type Row = {
  id: string;
  userId: string;
  itemId: string;
  kind: ItemKind;
  /** A note's text, a link's address, or an image's made-up label. */
  content: string;
  status: "queued" | "running" | "done" | "failed";
  item: "pending" | "ready" | "failed";
  attempts: number;
  dueAt: number;
  lockToken: string | null;
  lastError: string | null;
  configAnswers: number;
};

type QueueOptions = {
  /** The ceiling's answer for a user's `nth` check (from 1). */
  budget?: (userId: string, nth: number) => BudgetVerdict | "throw";
  /** Whether the item reads "don't analyze" at its `nth` load (from 1). */
  skipAi?: (row: Row, nth: number) => boolean;
  /** Whether the `nth` claim (from 1) fails. */
  claimFails?: (nth: number) => boolean;
};

/** The waits fail_job uses, without the random factor. */
const backoffMs = (attempts: number) => Math.min(30_000 * 4 ** (attempts - 1), 3_600_000);

function memoryQueue(options: QueueOptions = {}) {
  let clock = 0;
  let tokens = 0;
  const rows: Row[] = [];
  const claims: ClaimOptions[] = [];
  const releases: { row: Row; release: JobRelease }[] = [];
  const done: string[] = [];
  const credits: { out: boolean; userId: string }[] = [];
  const usage: Record<string, { input: number; output: number }> = {};
  const checks: Record<string, number> = {};
  const loads: Record<string, number> = {};
  const owned = (job: ClaimedJob) => {
    const row = rows.find((candidate) => candidate.id === job.jobId);
    return row && row.status === "running" && row.lockToken === job.lockToken ? row : null;
  };
  const spend = (userId: string, spent: { aiInputTokens: number; aiOutputTokens: number }) => {
    const user = (usage[userId] ??= { input: 0, output: 0 });
    user.input += spent.aiInputTokens;
    user.output += spent.aiOutputTokens;
  };
  const queue: Queue = {
    accountKey: madeUpKey,
    async claimJobs(claim) {
      claims.push(claim);
      if (options.claimFails?.(claims.length)) throw new QueueError("claim");
      // The database refuses a longer list.
      if (claim.skipJobIds.length > MAX_SKIPPED_JOBS) throw new QueueError("claim");
      // Oldest due first; a skipped job takes no place.
      const due = rows
        .filter((row) => row.status === "queued" && row.dueAt <= clock && claim.itemKinds.includes(row.kind) && !claim.skipJobIds.includes(row.id))
        // Users at their whole ceiling take no place (USE-69).
        .filter((row) => !claim.skipUsers.includes(row.userId))
        .sort((one, two) => one.dueAt - two.dueAt || one.id.localeCompare(two.id))
        .slice(0, claim.limit);
      return due.map((row) => {
        row.status = "running";
        row.attempts += 1;
        row.lockToken = uuid(5000 + tokens++);
        return { jobId: row.id, userId: row.userId, itemId: row.itemId, kind: "enrich", attempts: row.attempts, maxAttempts: 5, lockToken: row.lockToken, priority: 0 as const };
      });
    },
    async loadItem(job): Promise<WorkerItem | null> {
      const row = rows.find((candidate) => candidate.id === job.jobId)!;
      const nth = (loads[row.id] = (loads[row.id] ?? 0) + 1);
      return storedItem({
        id: row.itemId,
        userId: row.userId,
        kind: row.kind,
        sourceUrl: row.kind === "link" ? row.content : null,
        filePath: row.kind === "image" ? row.content : null,
        userNote: row.kind === "note" ? row.content : null,
        skipAi: options.skipAi?.(row, nth) ?? false,
      });
    },
    async completeJob(job, result) {
      const row = owned(job);
      if (!row) return false;
      spend(row.userId, result);
      row.status = "done";
      row.item = "ready";
      row.lockToken = null;
      done.push(row.content);
      return true;
    },
    async failJob(job, failure) {
      const row = owned(job);
      if (!row) return "stale";
      spend(row.userId, failure);
      row.lockToken = null;
      row.lastError = failure.code;
      if (failure.retryable && row.attempts < 5) {
        row.status = "queued";
        row.dueAt = clock + backoffMs(row.attempts);
        return "retry";
      }
      row.status = "failed";
      row.item = "failed";
      return "failed";
    },
    async releaseJob(job, release) {
      const row = owned(job);
      if (!row) return "stale";
      releases.push({ row, release });
      spend(row.userId, release);
      row.lockToken = null;
      row.lastError = release.code;
      if (release.countConfigAnswer) {
        row.configAnswers += 1;
        if (row.configAnswers >= 5) {
          row.status = "failed";
          row.item = "failed";
          row.lastError = "ai_config_repeated";
          return "failed";
        }
      }
      const hold = Math.min(Math.max(release.notBeforeSeconds, 0), 3600) * 1000;
      if (release.giveBackAttempt) {
        row.status = "queued";
        row.attempts = Math.max(row.attempts - 1, 0);
        // No wait: the job keeps its place in line.
        if (release.nextUtcDay) row.dueAt = clock + DAY_MS;
        else if (hold > 0) row.dueAt = clock + hold;
        return "released";
      }
      if (row.attempts >= 5) {
        row.status = "failed";
        row.item = "failed";
        return "failed";
      }
      row.status = "queued";
      row.dueAt = clock + Math.max(backoffMs(row.attempts), hold);
      return "retry";
    },
    async readFile() {
      return { status: "missing" };
    },
    async checkBudget(job) {
      const nth = (checks[job.userId] = (checks[job.userId] ?? 0) + 1);
      const answer = options.budget?.(job.userId, nth) ?? "open";
      if (answer === "throw") throw new QueueError("budget");
      return answer;
    },
    // USE-100: the admission is the user's check here; the whole app has room.
    async admitJob(job, pending, budget, line) {
      return queue.checkBudget(job, pending, budget, line);
    },
    async checkApp() {
      return "open";
    },
    async recordCredit(state) {
      credits.push({ out: state.out, userId: state.job.userId });
    },
  };
  let next = 0;
  const add = (kind: ItemKind, content: string, userId = ALICE) => {
    const n = next++;
    const row: Row = { id: uuid(n), userId, itemId: uuid(1000 + n), kind, content, status: "queued", item: "pending", attempts: 0, dueAt: clock, lockToken: null, lastError: null, configAnswers: 0 };
    rows.push(row);
    return row;
  };
  return { queue, rows, add, claims, releases, done, credits, usage, advance: (ms: number) => (clock += ms) };
}

type Memory = ReturnType<typeof memoryQueue>;

const PROBE_IMAGE = (() => {
  const input = probeInput("image");
  if (input.kind !== "image") throw new Error("the image probe is an image");
  return input.data;
})();

/** What a describe call carried: one of the two probes, or the saved item's own content. */
function sentOf(input: DescribeInput): string {
  if (input.kind === "text") return input.text === PROBE_NOTE ? "probe:text" : input.text;
  if (input.data.length === PROBE_IMAGE.length && fakeFingerprint(input.data) === fakeFingerprint(PROBE_IMAGE)) return "probe:image";
  return new TextDecoder().decode(input.data);
}

/** Enrichers that use no network. A link's text is its address, and an image's bytes are its label. */
const ENRICHERS: EnricherRegistry = {
  note: enrichNote,
  link: async (item) => ({
    input: { kind: "text", source: "page", text: item.sourceUrl ?? "", url: item.sourceUrl ?? "" },
    extractedText: null,
    embedText: item.sourceUrl ?? "",
    fallback: { title: "A page", itemType: "other" },
  }),
  image: async (item) => ({
    input: { kind: "image", data: new TextEncoder().encode(item.filePath ?? ""), mediaType: "image/png" },
    embedText: "",
    fallback: { title: "Saved image", itemType: "image" },
  }),
};

type Answer = "ok" | "cut" | "invalid" | "busy" | "refused" | "transient" | "hang" | AiSetting;

const failureOf = (answer: Exclude<Answer, "ok" | "cut" | "invalid" | "hang">): AiFailure =>
  answer === "busy" ? { kind: "busy" } : answer === "refused" ? { kind: "refused" } : answer === "transient" ? { kind: "transient" } : { kind: "config", setting: answer };

/**
 * A stand-in for the adapter whose answer depends on what it is sent. A
 * usable reply reports 10 input and 5 output tokens, as a provider does; a
 * refused one reports none. `hang` never answers, whatever the stop signal.
 */
function scripted(answer: (sent: string) => Answer, options: { delayMs?: (sent: string) => number; embed?: (text: string) => "ok" | "account" } = {}) {
  const sent: string[] = [];
  const ai: AiAdapter = {
    async describe(input, call) {
      const what = sentOf(input);
      sent.push(what);
      const delay = options.delayMs?.(what) ?? 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      const reply = answer(what);
      if (reply === "hang") return new Promise(() => {});
      if (reply === "ok" || reply === "cut" || reply === "invalid") {
        call?.onUsage?.({ inputTokens: 10, outputTokens: 5, embeddingTokens: 0 });
        if (reply === "invalid") return { status: "invalid", model: "test/describe", inputTokens: 10, outputTokens: 5 };
        const description = { title: `About ${what}`, summary: "S", itemType: "note" as const, tags: [], extractedText: "" };
        return { status: "ok", description, model: "test/describe", inputTokens: 10, outputTokens: 5, ...(reply === "cut" ? { cut: true } : {}) };
      }
      throw new AiCallError(failureOf(reply));
    },
    async embed(text) {
      if (options.embed?.(text) === "account") throw new AiCallError({ kind: "config", setting: "account" });
      return options.embed ? { embedding: [1], dimensions: 1, model: "test/embed", tokens: 0 } : null;
    },
  };
  return { ai, sent };
}

/** The real adapter on the built-in fake model, failing as `failures` says, one entry per request. */
function fakeAdapter(failures: (FakeFailure | null)[]) {
  const seen: (FakeSeen | null)[] = [];
  const adapter = createAiAdapter({ describe: { model: createFakeLanguageModel({ failures, seen }), id: "fake/describe-v1" }, embed: null });
  const ai: AiAdapter = { describe: (input, call) => adapter.describe(input, { ...call, maxRetries: 0 }), embed: adapter.embed };
  return { ai, seen };
}

async function run(memory: Memory, ai: AiAdapter, options: Partial<WorkerOptions> & { now?: () => number; enrichers?: EnricherRegistry } = {}) {
  const { now = Date.now, enrichers = ENRICHERS, ...worker } = options;
  const lines: LogFields[] = [];
  const written: string[] = [];
  // The real logger too, so what reaches a line is what the allow-list lets through.
  const write = createWorkerLogger((line) => written.push(line));
  const log = (fields: LogFields) => {
    lines.push(fields);
    write(fields);
  };
  const result = await runWorker({ queue: memory.queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now, log, enrichers }, { runConcurrency: 1, ...worker });
  return { result, lines, written };
}

const probeLines = (lines: LogFields[]) => lines.filter((line) => line.event === "config_probe").map(({ input, outcome }) => ({ input, outcome }));
const countedIds = (lines: LogFields[]) => lines.filter((line) => line.event === "job_finished" && line.counted === true).map((line) => line.jobId);
const settingLines = (lines: LogFields[]) => lines.filter((line) => line.event === "ai_settings_wrong");
const untouched = (row: Row) => row.status === "queued" && row.attempts === 0 && row.dueAt === 0 && row.configAnswers === 0;
const isProblem = (sent: string) => sent.startsWith("problem");

// ---------------------------------------------------------------------------

describe("a setting that really is wrong (threat 85)", () => {
  const PROBE_IMAGE_SEEN: FakeSeen = { source: "image", image: { mediaType: "image/png", bytes: PROBE_IMAGE.length, fingerprint: fakeFingerprint(PROBE_IMAGE) } };

  it.each<[FakeFailure, string]>([
    ["key", "key"],
    ["model", "model"],
    ["permission", "permission"],
    ["gateway_no_zdr", "terms"],
  ])("(%s), eight runs in a row: each sends one saved item and both probes, counts nothing, and the run after the fix describes every item, oldest first", async (failure, setting) => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    memory.add("image", "image two");
    memory.add("note", "note three");
    memory.add("link", "https://example.com/four");
    const { ai, seen } = fakeAdapter(Array(100).fill(failure));

    for (let attempt = 0; attempt < 8; attempt++) {
      const { result, lines } = await run(memory, ai);
      expect(result).toMatchObject({ status: "ai_config", claimed: 1, released: 1, failed: 0, retried: 0, done: 0 });
      expect(seen.slice(attempt * 3)).toEqual([{ source: "note", text: "note one" }, { source: "note", text: PROBE_NOTE }, PROBE_IMAGE_SEEN]);
      expect(probeLines(lines)).toEqual([
        { input: "text", outcome: "wrong_setting" },
        { input: "image", outcome: "wrong_setting" },
      ]);
      expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting }]);
      expect(countedIds(lines)).toEqual([]);
    }
    expect(memory.rows.every(untouched)).toBe(true);

    // The setting is corrected; nothing else is done.
    const fixed = fakeAdapter([]);
    expect((await run(memory, fixed.ai)).result).toMatchObject({ status: "ok", claimed: 4, done: 4 });
    expect(memory.done).toEqual(["note one", "image two", "note three", "https://example.com/four"]);
  });

  it("(a wrong address) sends only the two oldest items and the probes, however many items wait and runs follow", async () => {
    const memory = memoryQueue();
    for (let index = 0; index < 10; index++) memory.add("note", `note ${index}`);
    const { ai, seen } = fakeAdapter(Array(200).fill("model"));
    for (let attempt = 0; attempt < 6; attempt++) {
      expect((await run(memory, ai, { runConcurrency: 2 })).result).toMatchObject({ status: "ai_config", claimed: 2, released: 2 });
      // A save between runs adds nothing to what is sent: the oldest stay first.
      memory.add("note", `newer note ${attempt}`);
    }
    const reached = new Set(seen.map((item) => (item?.source === "note" ? item.text : item?.source)));
    expect([...reached].sort()).toEqual([PROBE_NOTE, "image", "note 0", "note 1"].sort());
    expect(memory.rows.every(untouched)).toBe(true);
  });
});

describe("problem items (threat 86)", () => {
  it.each([1, 2, 5])("%i at the head of the queue: each is counted once per run, other items are described in every run, and all fail at their fifth run", async (k) => {
    const memory = memoryQueue();
    const problems = Array.from({ length: k }, (_, index) => memory.add("note", `problem ${index}`));
    const { ai, sent } = scripted((what) => (isProblem(what) ? "model" : "ok"));

    for (let attempt = 1; attempt <= 6; attempt++) {
      const fresh = [memory.add("note", `note ${attempt}.1`), memory.add("note", `note ${attempt}.2`)];
      const before = sent.length;
      const { result, lines } = await run(memory, ai, { runConcurrency: 2 });
      expect(result.status).toBe("ok");
      // Every item saved since the last run is described in this one.
      expect(fresh.every((row) => row.status === "done")).toBe(true);
      // At most one probe of each type in a run.
      expect(sent.slice(before).filter((what) => what === "probe:text").length).toBeLessThanOrEqual(1);
      expect(sent.slice(before)).not.toContain("probe:image");
      if (attempt <= 5) {
        expect(problems.map((row) => row.configAnswers)).toEqual(Array(k).fill(attempt));
        expect(countedIds(lines).sort()).toEqual(problems.map((row) => row.id).sort());
      } else {
        // Failed for good: no longer claimed, nothing more is counted.
        expect(countedIds(lines)).toEqual([]);
        expect(sent.slice(before).filter(isProblem)).toEqual([]);
      }
      // No line says that a setting is wrong.
      expect(settingLines(lines)).toEqual([]);
    }
    for (const row of problems) expect(row).toMatchObject({ status: "failed", item: "failed", lastError: "ai_config_repeated", configAnswers: 5, attempts: 1 });
  });

  it("with no answer yet in the run, the probe decides: answered, the suspect is counted, and later suspects of the type are counted with no second probe", async () => {
    const memory = memoryQueue();
    const first = memory.add("note", "problem one");
    const second = memory.add("note", "problem two");
    memory.add("note", "note three");
    const { ai, sent } = scripted((what) => (isProblem(what) ? "key" : "ok"));
    const { result, lines, written } = await run(memory, ai);

    expect(result).toMatchObject({ status: "ok", claimed: 3, released: 2, done: 1 });
    expect(sent).toEqual(["problem one", "probe:text", "problem two", "note three"]);
    expect([first.configAnswers, second.configAnswers]).toEqual([1, 1]);
    expect(probeLines(lines)).toEqual([{ input: "text", outcome: "ok" }]);
    expect(countedIds(lines)).toEqual([first.id, second.id]);
    // Each claim leaves out the jobs the run gave back.
    expect(memory.claims.map((claim) => claim.skipJobIds)).toEqual([[], [first.id], [first.id, second.id], [first.id, second.id]]);
    // The lines that reach the log: fixed codes and ids, `counted` and `input` among them.
    expect(written).toContainEqual(expect.stringContaining('"event":"config_probe"'));
    expect(written.find((line) => line.includes('"counted":true'))).toBe(
      JSON.stringify({ source: "worker", event: "job_finished", jobId: first.id, itemId: first.itemId, kind: "enrich", outcome: "released", errorCode: "ai_config", counted: true, attempt: 1, ms: JSON.parse(written.find((line) => line.includes('"counted":true'))!).ms }),
    );
  });

  it("a suspect of a type the run already got an answer for is counted with no probe, and the run carries on", async () => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    const problem = memory.add("note", "problem two");
    memory.add("link", "https://example.com/three");
    const { ai, sent } = scripted((what) => (isProblem(what) ? "permission" : "ok"));
    const { result, lines } = await run(memory, ai);

    expect(result).toMatchObject({ status: "ok", claimed: 3, done: 2, released: 1 });
    expect(sent).toEqual(["note one", "problem two", "https://example.com/three"]);
    expect(problem).toMatchObject({ status: "queued", configAnswers: 1, attempts: 0, dueAt: 0 });
    expect(probeLines(lines)).toEqual([]);
  });

  it("the probe's reply is stored nowhere, and the fake provider receives only the fixed note", async () => {
    const memory = memoryQueue();
    memory.add("note", "problem one");
    memory.add("note", "note two");
    // The saved item's request is answered "unknown model"; every other one is answered.
    const { ai, seen } = fakeAdapter(["model"]);
    const { result, written } = await run(memory, ai);

    expect(result).toMatchObject({ status: "ok", released: 1, done: 1 });
    expect(seen).toEqual([
      { source: "note", text: "problem one" },
      { source: "note", text: PROBE_NOTE },
      { source: "note", text: "note two" },
    ]);
    // Only the note's own description was stored, and nothing of the probe's reply was logged.
    expect(memory.done).toEqual(["note two"]);
    expect(written.join("\n")).not.toMatch(/Shopping|lemons|PLOMBIX/);
  });
});

describe("one input type's settings wrong", () => {
  const imagesBroken = (what: string): Answer => (what === "probe:image" || what.startsWith("image") ? "model" : "ok");

  it("images only: notes and links are still described, and images wait, uncounted, and are not claimed again in the run", async () => {
    const memory = memoryQueue();
    const first = memory.add("image", "image one");
    memory.add("note", "note two");
    const later = memory.add("image", "image three");
    memory.add("link", "https://example.com/four");
    const { ai, sent } = scripted(imagesBroken);
    const { result, lines } = await run(memory, ai);

    // The run goes on with text, and says at the end that a setting is wrong.
    expect(result).toMatchObject({ status: "ai_config", claimed: 3, released: 1, done: 2 });
    expect(sent).toEqual(["image one", "probe:image", "probe:text", "note two", "https://example.com/four"]);
    expect(probeLines(lines)).toEqual([
      { input: "image", outcome: "wrong_setting" },
      { input: "text", outcome: "ok" },
    ]);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "model", input: "image" }]);
    expect(untouched(first) && untouched(later)).toBe(true);
    expect(memory.claims.slice(1).every((claim) => !claim.itemKinds.includes("image"))).toBe(true);
    expect(memory.claims[0].itemKinds).toContain("image");
  });

  it("sends no second probe when the run already has an answer for the other type", async () => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    memory.add("image", "image two");
    memory.add("image", "image three");
    memory.add("note", "note four");
    const { ai, sent } = scripted(imagesBroken);
    const { result, lines } = await run(memory, ai);

    expect(result).toMatchObject({ status: "ai_config", claimed: 3, done: 2, released: 1 });
    expect(sent).toEqual(["note one", "image two", "probe:image", "note four"]);
    expect(probeLines(lines)).toEqual([{ input: "image", outcome: "wrong_setting" }]);
    expect(memory.rows.filter((row) => row.kind === "image").every(untouched)).toBe(true);
  });

  it("text and images both: the run stops at once, as for any wrong setting", async () => {
    const memory = memoryQueue();
    memory.add("image", "image one");
    memory.add("note", "note two");
    const { ai, sent } = scripted(() => "model");
    const { result, lines } = await run(memory, ai);

    expect(result).toMatchObject({ status: "ai_config", claimed: 1 });
    expect(sent).toEqual(["image one", "probe:image", "probe:text"]);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "model" }]);
    expect(memory.rows.every(untouched)).toBe(true);
  });
});

describe("what a probe can answer", () => {
  it.each<[Answer, string, string]>([
    ["busy", "busy", "ai_busy"],
    ["refused", "unknown", "ai_config"],
    ["invalid", "unknown", "ai_config"],
    ["transient", "unknown", "ai_config"],
  ])("%s: the run stops claiming and counts nothing", async (answer, outcome, status) => {
    const memory = memoryQueue();
    const problem = memory.add("note", "problem one");
    memory.add("note", "note two");
    const { ai } = scripted((what) => (what === "probe:text" ? answer : isProblem(what) ? "model" : "ok"));
    const { result, lines } = await run(memory, ai);

    expect(result).toMatchObject({ status, claimed: 1, released: 1 });
    expect(probeLines(lines)).toEqual([{ input: "text", outcome }]);
    expect(countedIds(lines)).toEqual([]);
    expect(memory.rows.every(untouched)).toBe(true);
    expect(problem.lastError).toBe("ai_config");
  });

  it("no answer within its time: the job that sent it is released, not timed out, before its own deadline", async () => {
    const memory = memoryQueue();
    memory.add("note", "problem one");
    const { ai } = scripted((what) => (what === "probe:text" ? "hang" : "model"));
    // The probe's time ends a tenth of a shorter job's time before its deadline.
    const jobTimeoutMs = 400;
    const probeEnds = jobTimeoutMs - jobTimeoutMs / 10;
    // On a clock the test moves on itself (USE-200): a busy machine runs
    // timers late, the probe's among them, by more than a timer of our own
    // can measure (USE-158). So the times below are the ones the worker set,
    // whatever the load. The thread's CPU time, which a busy machine does not
    // add to, is bounded too, for a job that holds the thread.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const started = Date.now();
    let finished = NaN;
    const running = cpuTimed(() => run(memory, ai, { jobTimeoutMs })).finally(() => {
      finished = Date.now();
    });
    try {
      // Ten milliseconds at a time: each timer fires at its own time, and
      // the work between them runs.
      while (Number.isNaN(finished)) await vi.advanceTimersByTimeAsync(10);
    } finally {
      vi.useRealTimers();
    }
    const [{ result, lines }, cpuMs] = await running;
    const took = finished - started;

    // Released, by the probe's end, before the job's own deadline.
    expect(took).toBeLessThan(jobTimeoutMs);
    expect(result).toMatchObject({ status: "ai_config", released: 1, retried: 0 });
    expect(lines.find((line) => line.event === "job_finished")).toMatchObject({ outcome: "released", errorCode: "ai_config" });
    const probe = lines.find((line) => line.event === "config_probe")!;
    expect(probe).toMatchObject({ input: "text", outcome: "unknown" });
    expect(probe.ms).toBeLessThanOrEqual(probeEnds);
    // Measured 4 to 6 ms of CPU time; a job that holds the thread longer than
    // 100 ms fails, whenever it does.
    expect(cpuMs).toBeLessThan(100);
    expect(memory.rows.every(untouched)).toBe(true);
  });

  it("no time left to send it: nothing is sent, and the run stops claiming", async () => {
    const memory = memoryQueue();
    memory.add("note", "problem one");
    memory.add("note", "note two");
    const { ai, sent } = scripted((what) => (isProblem(what) ? "model" : "ok"));
    let clock = 0;
    // Every look at the clock moves it on by a minute.
    const { result, lines } = await run(memory, ai, { now: () => (clock += 60_000), runBudgetMs: 3_600_000 });

    expect(sent).toEqual(["problem one"]);
    expect(probeLines(lines)).toEqual([{ input: "text", outcome: "unknown" }]);
    expect(result).toMatchObject({ status: "ai_config", claimed: 1 });
    expect(memory.rows.every(untouched)).toBe(true);
  });

  it("cannot pay: the credit-out path, and nothing is counted", async () => {
    const memory = memoryQueue();
    memory.add("note", "problem one");
    const { ai } = scripted((what) => (what === "probe:text" ? "account" : "model"));
    const { result, lines } = await run(memory, ai);

    expect(result).toMatchObject({ status: "ai_config", released: 1 });
    expect(memory.credits).toEqual([{ out: true, userId: ALICE }]);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "account" }]);
    expect(countedIds(lines)).toEqual([]);
    expect(memory.rows.every(untouched)).toBe(true);
  });

  it("after an embed call met 'cannot pay', a suspect is not counted, though the run has an answer for its type", async () => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    const problem = memory.add("note", "problem two");
    const { ai, sent } = scripted((what) => (isProblem(what) ? "model" : "ok"), { embed: () => "account" });
    const { lines } = await run(memory, ai);

    expect(sent).toEqual(["note one", "problem two"]);
    expect(problem).toMatchObject({ status: "queued", configAnswers: 0 });
    expect(countedIds(lines)).toEqual([]);
  });
});

describe("the probe's limits", () => {
  it("at most one probe of each type in a run, however many suspects meet it at once", async () => {
    const memory = memoryQueue();
    for (let index = 0; index < 4; index++) memory.add("note", `problem note ${index}`);
    for (let index = 0; index < 4; index++) memory.add("image", `problem image ${index}`);
    const { ai, sent } = scripted((what) => (isProblem(what) ? "model" : "ok"));
    const { result } = await run(memory, ai, { runConcurrency: 4 });

    expect(result).toMatchObject({ status: "ok", claimed: 8, released: 8 });
    expect(sent.filter((what) => what === "probe:text")).toHaveLength(1);
    expect(sent.filter((what) => what === "probe:image")).toHaveLength(1);
    expect(memory.rows.every((row) => row.configAnswers === 1)).toBe(true);
  });

  it("a job waits for a probe of its type on its way, and makes no call when the probe meets a wrong setting", async () => {
    const memory = memoryQueue();
    memory.add("note", "problem one");
    const waiter = memory.add("note", "note two");
    // The second job reaches its call after the first one's probe was sent.
    const slow: EnricherRegistry = {
      ...ENRICHERS,
      note: async (item, context) => {
        if (item.userNote === "note two") await new Promise((resolve) => setTimeout(resolve, 30));
        return enrichNote(item, context);
      },
    };
    const { ai, sent } = scripted((what) => (what === "probe:image" ? "ok" : "model"), { delayMs: (what) => (what === "probe:text" ? 100 : 0) });
    const { result } = await run(memory, ai, { runConcurrency: 2, enrichers: slow });

    expect(sent).toEqual(["problem one", "probe:text", "probe:image"]);
    expect(result).toMatchObject({ status: "ai_config", claimed: 2, released: 2 });
    expect(untouched(waiter)).toBe(true);
  });

  it("a suspect whose call fails after the probe found its type wrong is not counted, though another call of the type was answered first (USE-67)", async () => {
    // QA's case: three notes in one round. A fails at once and sends the
    // text probe; B is answered at 20 ms; the probe meets "unknown model" at
    // 50 ms; C fails at 80 ms, after the run found text wrong.
    const memory = memoryQueue();
    const a = memory.add("note", "problem A");
    memory.add("note", "note B");
    const c = memory.add("note", "problem C");
    const delays: Record<string, number> = { "note B": 20, "probe:text": 50, "problem C": 80 };
    const { ai, sent } = scripted((what) => (what === "probe:text" || isProblem(what) ? "model" : "ok"), { delayMs: (what) => delays[what] ?? 0 });
    const { result, lines } = await run(memory, ai, { runConcurrency: 3 });

    expect(sent).toEqual(["problem A", "note B", "problem C", "probe:text", "probe:image"]);
    expect(probeLines(lines)).toEqual([
      { input: "text", outcome: "wrong_setting" },
      { input: "image", outcome: "ok" },
    ]);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "model", input: "text" }]);
    expect(countedIds(lines)).toEqual([]);
    expect([a.configAnswers, c.configAnswers]).toEqual([0, 0]);
    expect(result).toMatchObject({ status: "ai_config", claimed: 3, done: 1, released: 2 });
  });

  it("a suspect of the other input type is still counted after one type was found wrong (USE-67)", async () => {
    // As above, with an image in C's place: finding text wrong says nothing
    // about images, and the image probe is answered.
    const memory = memoryQueue();
    memory.add("note", "problem A");
    const d = memory.add("image", "problem image D");
    memory.add("note", "note B");
    const delays: Record<string, number> = { "note B": 20, "probe:text": 50, "problem image D": 80 };
    const { ai, sent } = scripted((what) => (what === "probe:text" || isProblem(what) ? "model" : "ok"), { delayMs: (what) => delays[what] ?? 0 });
    const { lines } = await run(memory, ai, { runConcurrency: 3 });

    // The three jobs' calls start together; which goes first depends on how
    // soon each item is opened (a note is sealed, the image's file is read
    // later), so only the probes' order is the test's.
    expect(sent.slice(0, 3).sort()).toEqual(["note B", "problem A", "problem image D"]);
    expect(sent.slice(3)).toEqual(["probe:text", "probe:image"]);
    expect(settingLines(lines)).toEqual([{ event: "ai_settings_wrong", step: "describe", setting: "model", input: "text" }]);
    expect(countedIds(lines)).toEqual([d.id]);
  });

  it("the probe's tokens are counted once, for the user of the job that sent it", async () => {
    const memory = memoryQueue();
    memory.add("note", "problem alice", ALICE);
    memory.add("note", "problem bob", BOB);
    const { ai } = scripted((what) => (isProblem(what) ? "model" : "ok"));
    const { lines } = await run(memory, ai, { runConcurrency: 2 });

    const sender = lines.find((line) => line.event === "config_probe")!.jobId;
    const withTokens = memory.releases.filter(({ release }) => release.aiInputTokens > 0);
    expect(withTokens.map(({ row }) => row.id)).toEqual([sender]);
    expect(withTokens[0].release).toMatchObject({ aiInputTokens: 10, aiOutputTokens: 5, countConfigAnswer: true });
    const payer = withTokens[0].row.userId;
    const other = payer === ALICE ? BOB : ALICE;
    expect(memory.usage[payer]).toEqual({ input: 10, output: 5 });
    expect(memory.usage[other]).toEqual({ input: 0, output: 0 });
  });

  it("at the suspect's user's ceiling the job keeps its place and sends no probe; another user's suspect sends it", async () => {
    // Alice passes the two checks before her call, and is at her ceiling at the third.
    const memory = memoryQueue({ budget: (userId, nth) => (userId === ALICE && nth >= 3 ? "user" : "open") });
    const alices = memory.add("note", "problem alice", ALICE);
    const bobs = memory.add("note", "problem bob", BOB);
    const due = alices.dueAt;
    const { ai, sent } = scripted((what) => (isProblem(what) ? "model" : "ok"));
    const { result, lines } = await run(memory, ai);

    expect(sent).toEqual(["problem alice", "problem bob", "probe:text"]);
    const held = memory.releases.find(({ row }) => row === alices)!.release;
    expect(held).toMatchObject({ code: "ai_ceiling_user", giveBackAttempt: true, notBeforeSeconds: 0 });
    // Not the next UTC day (USE-69), and not counted as a wrong-setting answer.
    expect(held).not.toHaveProperty("nextUtcDay");
    expect(held).not.toHaveProperty("countConfigAnswer");
    expect(alices).toMatchObject({ status: "queued", configAnswers: 0, dueAt: due });
    expect(bobs).toMatchObject({ status: "queued", configAnswers: 1 });
    expect(lines.filter((line) => line.event === "config_probe").map(({ jobId, outcome }) => [jobId, outcome])).toEqual([
      [alices.id, "skipped"],
      [bobs.id, "ok"],
    ]);
    expect(result.status).toBe("ok");
  });

  it("with the ceiling unknown, the job waits the five-minute hold and sends no probe", async () => {
    const memory = memoryQueue({ budget: (_userId, nth) => (nth >= 3 ? "throw" : "open") });
    const problem = memory.add("note", "problem one");
    const { ai, sent } = scripted(() => "model");
    await run(memory, ai);

    expect(sent).toEqual(["problem one"]);
    expect(memory.releases[0].release).toMatchObject({ code: "ai_ceiling_unknown", notBeforeSeconds: 300, giveBackAttempt: true });
    expect(problem).toMatchObject({ status: "queued", configAnswers: 0, dueAt: 300_000 });
  });

  it("an item marked 'don't analyze' since its call sends no probe, and ends not analyzed", async () => {
    // Loads: when the job starts, before its call, and before the probe.
    const memory = memoryQueue({ skipAi: (_row, nth) => nth >= 3 });
    const problem = memory.add("note", "problem one");
    const { ai, sent } = scripted(() => "model");
    const { result, lines } = await run(memory, ai);

    expect(sent).toEqual(["problem one"]);
    expect(probeLines(lines)).toEqual([{ input: "text", outcome: "skipped" }]);
    expect(problem).toMatchObject({ status: "done", item: "ready", configAnswers: 0 });
    expect(result).toMatchObject({ status: "ok", done: 1 });
  });
});

describe("what counts as an answer", () => {
  it.each<[string, Answer, Partial<WorkerOptions>]>([
    ["an unusable reply", "invalid", {}],
    ["a refusal, as for an over-size image", "refused", {}],
    ["a failed call", "transient", {}],
    ["a busy provider", "busy", { runConcurrency: 2 }],
    ["a call cut off at the job's deadline", "hang", { jobTimeoutMs: 300 }],
  ])("%s is no answer: a later suspect of the type still needs the probe", async (_name, answer, options) => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    const problem = memory.add("note", "problem two");
    const { ai, sent } = scripted((what) => (what === "note one" ? answer : isProblem(what) ? "model" : "ok"));
    await run(memory, ai, options);

    expect(sent).toContain("probe:text");
    expect(problem.configAnswers).toBe(1);
  });

  it("an embed call that succeeded is no answer for describe", async () => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    memory.add("note", "problem two");
    const { ai, sent } = scripted((what) => (what === "note one" ? "invalid" : isProblem(what) ? "model" : "ok"), { embed: () => "ok" });
    await run(memory, ai);
    expect(sent).toEqual(["note one", "problem two", "probe:text"]);
  });

  it("a usable reply is an answer, also one cut at the output limit", async () => {
    const memory = memoryQueue();
    memory.add("note", "note one");
    const problem = memory.add("note", "problem two");
    const { ai, sent } = scripted((what) => (what === "note one" ? "cut" : "model"));
    await run(memory, ai);
    expect(sent).toEqual(["note one", "problem two"]);
    expect(problem.configAnswers).toBe(1);
  });

  it("an image's answer is none for a note, and a note's none for an image", async () => {
    const forNote = memoryQueue();
    forNote.add("image", "image one");
    forNote.add("note", "problem two");
    const text = scripted((what) => (isProblem(what) ? "model" : "ok"));
    await run(forNote, text.ai);
    expect(text.sent).toEqual(["image one", "problem two", "probe:text"]);

    const forImage = memoryQueue();
    forImage.add("note", "note one");
    forImage.add("image", "problem image two");
    const image = scripted((what) => (isProblem(what) ? "model" : "ok"));
    await run(forImage, image.ai);
    expect(image.sent).toEqual(["note one", "problem image two", "probe:image"]);
  });
});

describe("the skip list", () => {
  it("a run that ends abnormally holds nothing back: the count stands, and the next run takes the suspect first", async () => {
    let failing = true;
    const memory = memoryQueue({ claimFails: (nth) => failing && nth === 2 });
    const problem = memory.add("note", "problem one");
    memory.add("note", "note two");
    const { ai, sent } = scripted((what) => (isProblem(what) ? "model" : "ok"));

    expect((await run(memory, ai)).result.status).toBe("queue_error");
    expect(problem).toMatchObject({ status: "queued", configAnswers: 1, dueAt: 0 });

    failing = false;
    const before = sent.length;
    await run(memory, ai);
    expect(sent.slice(before)[0]).toBe("problem one");
    expect(memory.claims[2].skipJobIds).toEqual([]);
    expect(problem.configAnswers).toBe(2);
  });

  it("a run whose list grows past what one claim may name stops claiming, and the next run goes on", async () => {
    const memory = memoryQueue();
    memory.add("note", "note zero");
    for (let index = 0; index < 120; index++) memory.add("note", `problem ${index}`);
    const { ai } = scripted((what) => (isProblem(what) ? "model" : "ok"));
    const { result, lines } = await run(memory, ai, { runConcurrency: 4, runBudgetMs: 3_600_000 });

    expect(result.status).toBe("ok");
    expect(memory.claims.every((claim) => claim.skipJobIds.length <= MAX_SKIPPED_JOBS)).toBe(true);
    const first = countedIds(lines).length;
    expect(first).toBeGreaterThan(MAX_SKIPPED_JOBS);
    expect(first).toBeLessThan(120);
    // Every problem item was counted once at most, and the rest wait for the next run.
    expect(memory.rows.every((row) => row.configAnswers <= 1)).toBe(true);
    const { lines: next } = await run(memory, ai, { runConcurrency: 4, runBudgetMs: 3_600_000 });
    expect(countedIds(next).length).toBeGreaterThan(0);
  });
});

describe("the probe's time (the plan's timing check)", () => {
  it("is at most 15 seconds, and ends 3 seconds before the deadline of the job that sent it", () => {
    expect(PROBE_MAX_MS).toBe(15_000);
    expect(EMBED_RESERVE_MS).toBe(3_000);
    expect(PROBE_MAX_MS + EMBED_RESERVE_MS).toBeLessThan(WORKER_LIMITS.jobTimeoutMs);
  });

  it("a job of the slowest kind that waits for a probe loses at most the probe's time, and still makes its call before its deadline", async () => {
    const memory = memoryQueue();
    memory.add("image", "problem image one");
    const waiter = memory.add("image", "image two");
    const slow: EnricherRegistry = {
      ...ENRICHERS,
      image: async (item, context) => {
        if (item.filePath === "image two") await new Promise((resolve) => setTimeout(resolve, 30));
        return ENRICHERS.image!(item, context);
      },
    };
    // The probe never answers: it ends at its own time limit.
    const { ai, sent } = scripted((what) => (what === "probe:image" ? "hang" : isProblem(what) ? "model" : "ok"));
    const jobTimeoutMs = 600;
    const { lines } = await run(memory, ai, { runConcurrency: 2, jobTimeoutMs, enrichers: slow });

    expect(sent).toEqual(["problem image one", "probe:image", "image two"]);
    const finished = lines.find((line) => line.event === "job_finished" && line.jobId === waiter.id)!;
    expect(finished).toMatchObject({ outcome: "done" });
    // It waited for most of the probe's time, and finished before its deadline.
    expect(finished.ms).toBeGreaterThanOrEqual(jobTimeoutMs - jobTimeoutMs / 10 - 60);
    expect(finished.ms).toBeLessThan(jobTimeoutMs);
  });
});
