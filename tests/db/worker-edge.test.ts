import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import type { AiAdapter } from "@/lib/ai/adapter";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, QueueError, type ClaimedJob, type Queue } from "@/lib/worker/queue";
import { runWorker, type WorkerOptions } from "@/lib/worker/run";

import { admin, createUserWithData, deleteUser, type TestUser } from "./helpers";
import { openedItemRow } from "./opened";
import { addNote, deleteNotes, getJob, itemStatus, makeDue, NOTES_ONLY, snapshot, usageTotal } from "./queue-helpers";

// Added by QA for USE-14: the worker against the local database in the
// situations a normal run does not reach. Hand-made models only; nothing
// here calls a provider.
let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("edge-alice"), createUserWithData("edge-bob")]);
});

afterEach(async () => {
  await deleteNotes(a, b);
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

const ok = (title = "A title"): Awaited<ReturnType<AiAdapter["describe"]>> => ({
  status: "ok",
  model: "test/describe",
  inputTokens: 11,
  outputTokens: 3,
  description: { title, summary: "A summary", itemType: "note", tags: ["t"], extractedText: "" },
});

/** Describe and embed steps that report their tokens as the adapter does, when the reply is in. */
const describeOk: AiAdapter["describe"] = async (_input, options) => {
  options?.onUsage?.({ inputTokens: 11, outputTokens: 3, embeddingTokens: 0 });
  return ok();
};

const embedOk: AiAdapter["embed"] = async (_text, options) => {
  options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 5 });
  return { embedding: [1, 0], dimensions: 2, model: "test/embed", tokens: 5 };
};

function run(ai: AiAdapter, options: Partial<WorkerOptions> = {}, queue: Queue = createQueue(admin)) {
  const lines: string[] = [];
  const result = runWorker({ queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger((line) => lines.push(line)), enrichers: NOTES_ONLY }, options);
  return { result, lines };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const contentFor = async (itemId: string) => (await admin.from("item_content").select("title_sealed, model").eq("item_id", itemId)).data;
const vectorsFor = async (itemId: string) => (await admin.from("item_embeddings").select("model").eq("item_id", itemId)).data;

async function spentSince(user: TestUser, before: Awaited<ReturnType<typeof usageTotal>>) {
  const now = await usageTotal(user);
  return [now.input - before.input, now.output - before.output, now.embedding - before.embedding];
}

describe("the worker's own read of an item", () => {
  it("returns nothing when the job names a user who does not own the item", async () => {
    const note = await addNote(a, "alice's private note");
    const job: ClaimedJob = {
      jobId: note.jobId,
      userId: a.id,
      itemId: note.itemId,
      kind: "enrich",
      attempts: 1,
      maxAttempts: 5,
      lockToken: randomUUID(),
      priority: 0,
    };
    const queue = createQueue(admin);

    // Positive side first: the rightful owner's job does load it.
    // It comes sealed (USE-143); opened with the account's key it is the note.
    const loaded = await queue.loadItem(job);
    expect(loaded).toMatchObject({ id: note.itemId, userId: a.id, userNote: null, userNoteSealed: expect.any(String) });
    const opened: Record<string, unknown> = await openedItemRow({ id: note.itemId, user_id: a.id, user_note_sealed: loaded!.userNoteSealed });
    expect(opened.user_note).toBe("alice's private note");
    // The same item under Bob's id: the service key could read it, the filter must not.
    expect(await queue.loadItem({ ...job, userId: b.id })).toBeNull();
  });
});

/** `queue`, and a wait until no call to it is on its way any more: whatever a run left behind has then written what it would. */
function watched(queue: Queue): { queue: Queue; quiet: () => Promise<void> } {
  let onTheWay = 0;
  const get = (target: Queue, name: string | symbol) => {
    const method: unknown = Reflect.get(target, name);
    if (typeof method !== "function") return method;
    return async (...args: unknown[]) => {
      onTheWay += 1;
      try {
        return await method.apply(target, args);
      } finally {
        onTheWay -= 1;
      }
    };
  };
  // Five looks in a row, 100 ms apart. A slow machine can't end them too early:
  // between the model's answer and the run's next call to the queue, and
  // between two such calls, only this process works, and it runs these timers
  // too. A call that is on its way at a look, however slow, starts the five again.
  const quiet = async () => {
    for (let still = 0; still < 5; still = onTheWay === 0 ? still + 1 : 0) await sleep(100);
  };
  return { queue: new Proxy(queue, { get }), quiet };
}

describe("a model that ignores the abort signal", () => {
  // Nothing here is timed (USE-377), so a slow machine or database can't fail
  // it: the job's time is up once the model has been asked, however long that
  // took, and the model answers once the run has ended.
  it("is cut off, and its late answer is never stored or counted", async () => {
    const note = await addNote(a, "slow model");
    const before = await usageTotal(a);

    // The worker's timer for the job is the only one of this length. It is
    // set as usual, and what it calls is kept, to be called early.
    const jobTimeoutMs = 59_999;
    let timeIsUp: (() => void) | undefined;
    const setTimer = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number, ...rest: []) => {
      if (ms === jobTimeoutMs) timeIsUp = callback;
      return setTimer(callback, ms, ...rest);
    }) as typeof setTimeout);

    let answer = () => {};
    const told = new Promise<void>((resolve) => (answer = resolve));
    let asked = false;
    let answered = false;
    const ai: AiAdapter = {
      async describe(_input, options) {
        asked = true;
        timeIsUp?.();
        await told; // does not look at the signal
        answered = true;
        options?.onUsage?.({ inputTokens: 11, outputTokens: 3, embeddingTokens: 0 });
        return ok("LATE ANSWER");
      },
      embed: embedOk,
    };

    // A worker that waits for the model gets its answer in the end, so that
    // its run ends too and the check below says what was wrong.
    const patience = setTimer(answer, 15_000);
    const { queue, quiet } = watched(createQueue(admin));
    const result = await run(ai, { jobTimeoutMs }, queue).result.finally(() => {
      clearTimeout(patience);
      timers.mockRestore();
    });
    expect({ asked, answered }, "the model was asked, and the run ended without its answer").toEqual({ asked: true, answered: false });
    expect(result).toMatchObject({ claimed: 1, retried: 1, done: 0 });

    // Let the ignored call finish and do whatever it would do.
    answer();
    await quiet();
    expect(answered).toBe(true);
    expect(await getJob(note.jobId)).toMatchObject({ status: "queued", attempts: 1, last_error: "timeout" });
    expect(await contentFor(note.itemId)).toEqual([]);
    expect(await vectorsFor(note.itemId)).toEqual([]);
    expect(await itemStatus(note.itemId)).toBe("pending");
    expect(await usageTotal(a)).toEqual(before);
  });
});

describe("an item deleted by its owner while its job runs", () => {
  it("gets no result written and leaves no rows behind", async () => {
    const note = await addNote(a, "delete me mid-run");
    const bobBefore = await snapshot(b);
    const ai: AiAdapter = {
      async describe() {
        const gone = await a.client.rpc("delete_item", { p_item_id: note.itemId });
        expect(gone.data).toBe("deleted");
        return ok();
      },
      embed: embedOk,
    };

    expect(await run(ai).result).toMatchObject({ claimed: 1, stale: 1, done: 0 });

    expect((await admin.from("jobs").select("id").eq("id", note.jobId)).data).toEqual([]);
    expect(await contentFor(note.itemId)).toEqual([]);
    expect(await vectorsFor(note.itemId)).toEqual([]);
    expect(await snapshot(b)).toBe(bobBefore);
  });
});

describe("usage counters", () => {
  it("are added once when a result is stored but the worker never hears back", async () => {
    const note = await addNote(a, "lost reply");
    const before = await usageTotal(a);
    const real = createQueue(admin);
    const lossy: Queue = {
      ...real,
      async completeJob(job, result) {
        await real.completeJob(job, result); // stored
        throw new QueueError("complete"); // but the reply is lost
      },
    };

    // The worker then reports a failure, which must change nothing.
    expect(await run({ describe: describeOk, embed: embedOk }, {}, lossy).result).toMatchObject({ claimed: 1, stale: 1 });

    expect(await getJob(note.jobId)).toMatchObject({ status: "done", attempts: 1, last_error: null });
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect(await spentSince(a, before)).toEqual([11, 3, 5]);
  });

  it("count what a failed attempt really spent, then what the retry spent, each once", async () => {
    // Before USE-36 this was a failing embed call. That no longer fails a
    // job (the description is stored without a vector), so the attempt that
    // fails here is a describe call whose first reply was billed and whose
    // second request the provider did not answer.
    const note = await addNote(a, "the provider fails after a billed reply");
    const [before, bobBefore] = await Promise.all([usageTotal(a), usageTotal(b)]);
    let describeCalls = 0;
    const ai: AiAdapter = {
      async describe(input, options) {
        describeCalls++;
        if (describeCalls === 1) {
          options?.onUsage?.({ inputTokens: 11, outputTokens: 3, embeddingTokens: 0 });
          throw new Error("provider is down");
        }
        return describeOk(input, options);
      },
      embed: embedOk,
    };

    expect(await run(ai).result).toMatchObject({ claimed: 1, retried: 1 });
    expect(await spentSince(a, before)).toEqual([11, 3, 0]);
    expect(await contentFor(note.itemId)).toEqual([]);

    await makeDue(note.jobId);
    expect(await run(ai).result).toMatchObject({ claimed: 1, done: 1 });
    expect(await spentSince(a, before)).toEqual([22, 6, 5]);
    expect(await usageTotal(b)).toEqual(bobBefore);
  });
});

describe("an error that carries the note text", () => {
  it("reaches neither the log nor the job row, whatever fields it has", async () => {
    const sentinel = `SENTINEL-${randomUUID()}`;
    const note = await addNote(a, `${sentinel} in the note`);
    const ai: AiAdapter = {
      async describe(input) {
        // Shaped like a provider error that quotes the request, with a code
        // field a careless handler might pass straight through.
        throw Object.assign(new Error(`bad request: ${JSON.stringify(input)}`), { code: sentinel });
      },
      embed: async () => null,
    };

    const { result, lines } = run(ai);
    expect(await result).toMatchObject({ claimed: 1, retried: 1 });

    expect(lines.join("\n")).not.toContain(sentinel);
    const job = await getJob(note.jobId);
    expect(job.last_error).toBe("ai_error");
    expect(JSON.stringify(job)).not.toContain(sentinel);
  });
});
