import { randomUUID } from "node:crypto";

import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapter, createAiAdapterFromConfig, type AiAdapter } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { FAKE_EMBEDDING_DIMENSIONS } from "@/lib/ai/fake";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue } from "@/lib/worker/queue";
import { runWorker, type WorkerOptions } from "@/lib/worker/run";

import { admin, createUserWithData, deleteUser, type TestUser } from "./helpers";
import { addNote, deleteNotes, getJob, itemStatus, makeDue, NOTES_ONLY, snapshot, usageTotal } from "./queue-helpers";

// The whole worker against the local database, with the built-in fake models
// or hand-made ones. No test here can reach a real AI provider: any network
// call other than to the local database fails the test.
let a: TestUser;
let b: TestUser;

const realFetch = globalThis.fetch;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("worker-alice"), createUserWithData("worker-bob")]);
});

beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("a worker test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await deleteNotes(a, b);
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

const fakeAi = (env: Record<string, string>) => () => createAiAdapterFromConfig(readAiConfig(env));
const DESCRIBE_ONLY = { AI_DESCRIBE_PROVIDER: "fake" };
const WITH_EMBEDDINGS = { AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" };

function run(createAi: () => AiAdapter, options: Partial<WorkerOptions> = {}) {
  const lines: string[] = [];
  const result = runWorker({ queue: createQueue(admin), createAi, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger((line) => lines.push(line)), enrichers: NOTES_ONLY }, options);
  return { result, lines };
}

/** A model stand-in whose describe step is supplied by the test. */
function aiWith(describeStep: AiAdapter["describe"]) {
  let describeCalls = 0;
  let embedCalls = 0;
  const ai: AiAdapter = {
    describe(input, options) {
      describeCalls++;
      return describeStep(input, options);
    },
    async embed() {
      embedCalls++;
      return null;
    },
  };
  return { ai, calls: () => ({ describe: describeCalls, embed: embedCalls }) };
}

const okDescribe: AiAdapter["describe"] = async (_input, options) => {
  // As the adapter does: the worker counts what is reported when a reply is in.
  options?.onUsage?.({ inputTokens: 11, outputTokens: 3, embeddingTokens: 0 });
  return {
    status: "ok",
    model: "test/describe",
    inputTokens: 11,
    outputTokens: 3,
    description: { title: "A title", summary: "A summary", itemType: "note", tags: ["t"], extractedText: "" },
  };
};

describe("one worker run with the fake AI setting and no AI key", () => {
  it("makes a queued note ready with a title, summary and tags from the fake model", async () => {
    const note = await addNote(a, "Call the dentist about the appointment on Tuesday\nand ask about the invoice");
    expect(await itemStatus(note.itemId)).toBe("pending");

    const { result } = run(fakeAi(DESCRIBE_ONLY));
    // The run is given no clean-up queue (USE-58), so it cleans nothing.
    expect(await result).toEqual({ status: "ok", claimed: 1, done: 1, retried: 0, failed: 0, stale: 0, released: 0, errors: 0, cleaned: 0, cleanupFailed: 0, orphansRemoved: 0, orphansNotRemoved: 0 });

    expect(await itemStatus(note.itemId)).toBe("ready");
    const content = await admin.from("item_content").select("*").eq("item_id", note.itemId).single();
    expect(content.data).toMatchObject({
      user_id: a.id,
      title: "Call the dentist about the appointment on Tuesday",
      item_type: "note",
      model: "fake/describe-v1",
    });
    expect(content.data!.summary).toMatch(/fake model/);
    expect(content.data!.tags.length).toBeGreaterThan(0);
    expect(await getJob(note.jobId)).toMatchObject({ status: "done", attempts: 1, last_error: null, lock_token: null });
  });

  it("stores no vector when no embedding model is set, and the note is still ready", async () => {
    const note = await addNote(a, "no embeddings configured");
    await run(fakeAi(DESCRIBE_ONLY)).result;
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect((await admin.from("item_embeddings").select("item_id").eq("item_id", note.itemId)).data).toEqual([]);
  });

  it("stores one vector with its model and size when the fake embedding model is set", async () => {
    const note = await addNote(a, "embeddings configured");
    await run(fakeAi(WITH_EMBEDDINGS)).result;
    expect(await itemStatus(note.itemId)).toBe("ready");
    const vectors = await admin.from("item_embeddings").select("user_id, model, dimensions, embedding").eq("item_id", note.itemId);
    expect(vectors.data).toHaveLength(1);
    expect(vectors.data![0]).toMatchObject({ user_id: a.id, model: "fake/embed-v2", dimensions: FAKE_EMBEDDING_DIMENSIONS });
    expect(JSON.parse(vectors.data![0].embedding)).toHaveLength(FAKE_EMBEDDING_DIMENSIONS);
  });

  it("changes nothing when run again after the job is finished", async () => {
    await addNote(a, "finished already");
    await run(fakeAi(WITH_EMBEDDINGS)).result;
    const before = await snapshot(a);
    expect(await run(fakeAi(WITH_EMBEDDINGS)).result).toMatchObject({ status: "ok", claimed: 0 });
    expect(await snapshot(a)).toBe(before);
  });

  it("leaves jobs of a kind it has no enricher for queued, and their items pending", async () => {
    await addNote(a, "this run handles notes only");
    await run(fakeAi(DESCRIBE_ONLY)).result;
    const items = [a.itemId, a.imageItemId, b.itemId, b.imageItemId];
    const jobs = await admin.from("jobs").select("status, attempts").in("item_id", items);
    expect(jobs.data).toHaveLength(4);
    expect(jobs.data!.every((job) => job.status === "queued" && job.attempts === 0)).toBe(true);
    for (const id of items) expect(await itemStatus(id)).toBe("pending");
  });
});

describe("a job that fails", () => {
  it("goes back to the queue with a later start time, and the item stays pending", async () => {
    const note = await addNote(a, "provider is down");
    const { ai, calls } = aiWith(async () => {
      throw new Error("503 from provider");
    });
    const startedAt = Date.now();
    expect(await run(() => ai).result).toMatchObject({ status: "ok", claimed: 1, retried: 1, done: 0 });
    expect(calls().describe).toBe(1);

    const job = await getJob(note.jobId);
    expect(job).toMatchObject({ status: "queued", attempts: 1, last_error: "ai_error", lock_token: null });
    expect(Date.parse(job.run_after)).toBeGreaterThan(startedAt + 20_000);
    expect(await itemStatus(note.itemId)).toBe("pending");
    expect((await admin.from("item_content").select("item_id").eq("item_id", note.itemId)).data).toEqual([]);

    // Not due yet: another run right away does not touch it.
    expect(await run(() => ai).result).toMatchObject({ claimed: 0 });
    expect(calls().describe).toBe(1);
  });

  it("is marked failed after five attempts, each wait longer than the last", async () => {
    const note = await addNote(a, "provider is always down");
    const { ai, calls } = aiWith(async () => {
      throw new Error("503 from provider");
    });
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await run(() => ai).result).toMatchObject({ claimed: 1, retried: 1 });
      const job = await getJob(note.jobId);
      waits.push(Date.parse(job.run_after) - Date.parse(job.updated_at));
      expect(await itemStatus(note.itemId)).toBe("pending");
      await makeDue(note.jobId);
    }
    expect([...waits].sort((x, y) => x - y)).toEqual(waits);
    expect(new Set(waits).size).toBe(4);

    expect(await run(() => ai).result).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect(calls().describe).toBe(5);
    expect(await getJob(note.jobId)).toMatchObject({ status: "failed", attempts: 5, last_error: "ai_error" });
    expect(await itemStatus(note.itemId)).toBe("failed");

    // Finished for good: a sixth run does not try again.
    await makeDue(note.jobId);
    expect(await run(() => ai).result).toMatchObject({ claimed: 0 });
    expect(calls().describe).toBe(5);
  });

  it("is not counted as a failure when the model's reply is invalid: the note gets minimal details", async () => {
    const long = `${"x".repeat(100)}\nsecond line`;
    const note = await addNote(a, long);
    const { ai } = aiWith(async () => ({ status: "invalid", model: "test/describe", inputTokens: 0, outputTokens: 0 }));
    expect(await run(() => ai).result).toMatchObject({ claimed: 1, done: 1, retried: 0 });

    expect(await itemStatus(note.itemId)).toBe("ready");
    const content = await admin.from("item_content").select("title, summary, item_type, tags, model").eq("item_id", note.itemId).single();
    expect(content.data).toEqual({ title: "x".repeat(80), summary: null, item_type: "note", tags: [], model: "test/describe" });
  });
});

describe("a note whose reply claims to have read text", () => {
  it("stores and embeds none of it: the text column stays empty and search does not find it", async () => {
    const word = `madeup${randomUUID().replaceAll("-", "")}`;
    const note = await addNote(a, "buy oat milk");
    const embedded: string[] = [];
    const ai: AiAdapter = {
      describe: async () => ({
        status: "ok",
        model: "test/describe",
        inputTokens: 5,
        outputTokens: 2,
        description: { title: "Shopping", summary: "A list.", itemType: "note", tags: ["list"], extractedText: `text the model returned ${word}` },
      }),
      embed: async (text) => {
        embedded.push(text);
        return null;
      },
    };
    expect(await run(() => ai).result).toMatchObject({ claimed: 1, done: 1 });

    expect(await itemStatus(note.itemId)).toBe("ready");
    const content = await admin.from("item_content").select("title, extracted_text").eq("item_id", note.itemId).single();
    expect(content.data).toEqual({ title: "Shopping", extracted_text: null });
    expect(embedded.join("\n")).toContain("buy oat milk");
    expect(embedded.join("\n")).not.toContain(word);
    // The owner's full-text search does not find the note by that word, and does by its title.
    const byModelWord = await a.client.from("item_content").select("item_id").textSearch("search_text", word);
    expect(byModelWord.error).toBeNull();
    expect(byModelWord.data).toEqual([]);
    const byTitle = await a.client.from("item_content").select("item_id").textSearch("search_text", "shopping").eq("item_id", note.itemId);
    expect(byTitle.data).toEqual([{ item_id: note.itemId }]);
  });
});

describe("a note whose reply has a title that is empty once it is cleaned", () => {
  it.each([
    ["only spaces", "   "],
    ["only a character that cannot be stored", "\u0000"],
  ])("gets the first line of the note as its title, never an empty one: %s", async (_name, title) => {
    const note = await addNote(a, "buy oat milk\nand bread");
    // The real adapter, around a model that answers as a provider would.
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text" as const, text: JSON.stringify({ title, summary: "S", itemType: "note", tags: ["t"], extractedText: "" }) }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: { inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 2, text: 2, reasoning: undefined } },
        warnings: [],
      }),
    });
    const ai = createAiAdapter({ describe: { model, id: "test/describe" }, embed: null });
    expect(await run(() => ai).result).toMatchObject({ claimed: 1, done: 1, retried: 0 });

    expect(model.doGenerateCalls).toHaveLength(2);
    expect(await itemStatus(note.itemId)).toBe("ready");
    const content = await admin.from("item_content").select("title, summary, item_type, tags").eq("item_id", note.itemId).single();
    expect(content.data).toEqual({ title: "buy oat milk", summary: null, item_type: "note", tags: [] });
  });
});

describe("a note switched to \"don't analyze\" after it was saved", () => {
  it("is finished without any AI call and without a description", async () => {
    const note = await addNote(a, "private after all");
    // The service role stands in for the setting's trigger, the one app path that
    // marks an item after saving: a session cannot update the mark (USE-85).
    const switched = await admin.from("items").update({ skip_ai: true }).eq("id", note.itemId).eq("user_id", a.id).select("id");
    expect(switched.data).toHaveLength(1);

    const { ai, calls } = aiWith(okDescribe);
    expect(await run(() => ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(calls()).toEqual({ describe: 0, embed: 0 });
    expect((await getJob(note.jobId)).status).toBe("done");
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect((await admin.from("item_content").select("item_id").eq("item_id", note.itemId)).data).toEqual([]);
  });
});

describe("two worker runs at the same moment", () => {
  it("process each job exactly once", async () => {
    const notes = await Promise.all(Array.from({ length: 6 }, (_, index) => addNote(a, `note ${index}`)));
    const { ai, calls } = aiWith(async (input, options) => {
      // Slow enough that both runs are claiming while jobs are in progress.
      await new Promise((resolve) => setTimeout(resolve, 40));
      return okDescribe(input, options);
    });
    const usageBefore = await usageTotal(a);
    const caps = { globalConcurrency: 4, perUserConcurrency: 4 };
    const [first, second] = await Promise.all([run(() => ai, caps).result, run(() => ai, caps).result]);

    expect(calls().describe).toBe(6);
    expect(first.claimed + second.claimed).toBe(6);
    expect(first.done + second.done).toBe(6);
    // Both runs took part; otherwise this would not test two workers.
    expect(first.claimed).toBeGreaterThan(0);
    expect(second.claimed).toBeGreaterThan(0);
    for (const note of notes) {
      expect(await getJob(note.jobId)).toMatchObject({ status: "done", attempts: 1 });
      expect(await itemStatus(note.itemId)).toBe("ready");
    }
    // Usage was added once per job, not once per worker that saw it.
    const usage = await usageTotal(a);
    expect(usage.input - usageBefore.input).toBe(6 * 11);
    expect(usage.output - usageBefore.output).toBe(6 * 3);
  });
});

describe("the time budget", () => {
  it("ends the run in time and leaves the remaining jobs queued and untouched", async () => {
    const notes = await Promise.all(Array.from({ length: 5 }, (_, index) => addNote(a, `slow ${index}`)));
    const { ai, calls } = aiWith(async (input, options) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return okDescribe(input, options);
    });

    const started = Date.now();
    const result = await run(() => ai, { runConcurrency: 1, runBudgetMs: 800, minRemainingMs: 600, jobTimeoutMs: 500 }).result;
    const elapsed = Date.now() - started;

    expect(result.status).toBe("ok");
    expect(elapsed).toBeLessThan(800 + 500);
    expect(result.claimed).toBeGreaterThanOrEqual(1);
    expect(result.claimed).toBeLessThan(5);
    expect(result.done).toBe(result.claimed);
    expect(calls().describe).toBe(result.claimed);

    const jobs = await Promise.all(notes.map((note) => getJob(note.jobId)));
    const left = jobs.filter((job) => job.status === "queued");
    expect(left).toHaveLength(5 - result.claimed);
    expect(left.every((job) => job.attempts === 0 && job.lock_token === null)).toBe(true);

    // The next run picks them up.
    const { ai: fast } = aiWith(okDescribe);
    expect(await run(() => fast).result).toMatchObject({ claimed: left.length, done: left.length });
  });

  it("cuts off a job that takes longer than the job timeout and retries it later", async () => {
    const note = await addNote(a, "hangs");
    const { ai } = aiWith(() => new Promise(() => {}));
    const started = Date.now();
    const result = await run(() => ai, { jobTimeoutMs: 200 }).result;
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result).toMatchObject({ claimed: 1, retried: 1 });
    expect(await getJob(note.jobId)).toMatchObject({ status: "queued", attempts: 1, last_error: "timeout" });
    expect(await itemStatus(note.itemId)).toBe("pending");
  });
});

describe("wrong AI settings", () => {
  it("claim nothing, so no attempt is used up", async () => {
    const note = await addNote(a, "waiting for a key");
    // The default provider with no key.
    const { result } = run(fakeAi({}));
    expect(await result).toMatchObject({ status: "ai_config", claimed: 0 });
    expect(await getJob(note.jobId)).toMatchObject({ status: "queued", attempts: 0 });
  });
});

describe("processing one user's jobs", () => {
  it("leaves every row of another user unchanged and adds usage to the owner only", async () => {
    const notes = [await addNote(a, "alice one"), await addNote(a, "alice two")];
    const [beforeB, usageA, usageB] = await Promise.all([snapshot(b), usageTotal(a), usageTotal(b)]);

    expect(await run(fakeAi(WITH_EMBEDDINGS)).result).toMatchObject({ claimed: 2, done: 2 });

    // Positive side first: Alice's notes were really processed.
    for (const note of notes) expect(await itemStatus(note.itemId)).toBe("ready");
    const content = await admin.from("item_content").select("user_id").in("item_id", notes.map((note) => note.itemId));
    expect(content.data).toEqual([{ user_id: a.id }, { user_id: a.id }]);
    const vectors = await admin.from("item_embeddings").select("user_id").in("item_id", notes.map((note) => note.itemId));
    expect(vectors.data).toEqual([{ user_id: a.id }, { user_id: a.id }]);

    expect(await snapshot(b)).toBe(beforeB);
    const afterA = await usageTotal(a);
    expect(afterA.input).toBeGreaterThan(usageA.input);
    expect(afterA.output).toBeGreaterThan(usageA.output);
    expect(afterA.embedding).toBeGreaterThan(usageA.embedding);
    expect(await usageTotal(b)).toEqual(usageB);
  });

  it("does not let one user's backlog use the whole run's share", async () => {
    const alices = [];
    for (let index = 0; index < 4; index++) alices.push(await addNote(a, `alice ${index}`));
    const bobs = await addNote(b, "bob's only note");

    // A clock the test controls: the first job to be described uses up the
    // budget, so the run is exactly one round of two jobs.
    let clock = 0;
    const { ai } = aiWith(async (input, options) => {
      clock = 1_000_000;
      return okDescribe(input, options);
    });
    const result = await runWorker(
      { queue: createQueue(admin), createAi: () => ai, readBudget: () => FAR_CEILINGS, now: () => clock, log: () => {}, enrichers: NOTES_ONLY },
      { runConcurrency: 2 },
    );

    // One for each user, not two for Alice.
    expect(result).toMatchObject({ claimed: 2, done: 2 });
    expect((await getJob(bobs.jobId)).status).toBe("done");
    const alicesJobs = await Promise.all(alices.map((note) => getJob(note.jobId)));
    expect(alicesJobs.filter((job) => job.status === "done")).toHaveLength(1);
    expect(alicesJobs.filter((job) => job.status === "queued")).toHaveLength(3);
  });
});

describe("worker logs", () => {
  const consoleSpies = () => [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];

  it("show job identifiers and outcomes, and never the note text", async () => {
    const sentinel = `SENTINEL-${randomUUID()}`;
    const note = await addNote(a, `${sentinel} is the first line of this private note`);
    const spies = consoleSpies();

    const { result, lines } = run(fakeAi(WITH_EMBEDDINGS));
    expect(await result).toMatchObject({ claimed: 1, done: 1 });

    const finished = lines.map((line) => JSON.parse(line)).find((line) => line.event === "job_finished");
    expect(finished).toMatchObject({ source: "worker", jobId: note.jobId, itemId: note.itemId, outcome: "done", attempt: 1 });
    expect(lines.join("\n")).not.toContain(sentinel);
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(sentinel);
      spy.mockRestore();
    }
    // The stored title does hold the note's words, so the sentinel was really in play.
    const content = await admin.from("item_content").select("title").eq("item_id", note.itemId).single();
    expect(content.data!.title).toContain(sentinel);
  });

  it("never show a provider's error message, and the stored error is a code", async () => {
    const sentinel = `SENTINEL-${randomUUID()}`;
    const note = await addNote(a, "an ordinary note");
    const { ai } = aiWith(async () => {
      throw new Error(`Provider rejected the request. Prompt was: ${sentinel}`);
    });
    const spies = consoleSpies();

    const { result, lines } = run(() => ai);
    expect(await result).toMatchObject({ claimed: 1, retried: 1 });

    const finished = lines.map((line) => JSON.parse(line)).find((line) => line.event === "job_finished");
    expect(finished).toMatchObject({ jobId: note.jobId, outcome: "retry", errorCode: "ai_error" });
    expect(lines.join("\n")).not.toContain(sentinel);
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(sentinel);
      spy.mockRestore();
    }
    const job = await getJob(note.jobId);
    expect(job.last_error).toBe("ai_error");
    expect(JSON.stringify(job)).not.toContain(sentinel);
  });

  it("never show the failing row when the database rejects a result", async () => {
    const sentinel = `SENTINEL-${randomUUID()}`;
    const note = await addNote(a, "an ordinary note");
    // 600 characters breaks the title's column check, so Postgres reports the
    // failing row, sentinel included, in the error it sends back.
    const { ai } = aiWith(async () => ({
      status: "ok",
      model: "test/describe",
      inputTokens: 1,
      outputTokens: 1,
      description: { title: `${sentinel}${"x".repeat(600)}`, summary: "s", itemType: "note", tags: [], extractedText: "" },
    }));
    const spies = consoleSpies();

    const { result, lines } = run(() => ai);
    expect(await result).toMatchObject({ claimed: 1, retried: 1 });
    expect(lines.join("\n")).not.toContain(sentinel);
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(sentinel);
      spy.mockRestore();
    }
    expect(await getJob(note.jobId)).toMatchObject({ status: "queued", last_error: "database_error" });
  });
});
