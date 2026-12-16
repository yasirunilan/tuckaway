import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { admin, anon, createUserWithData, deleteUser, type TestUser } from "./helpers";
import {
  addNote,
  ageLock,
  claim,
  completeArgs,
  deleteNotes,
  failArgs,
  getJob,
  itemStatus,
  makeDue,
  SEALED_SHAPE,
  snapshot,
  usageTotal,
} from "./queue-helpers";

// These tests call the queue functions the way the worker does: through the
// API with the service key. They claim only note jobs, so the link and image
// jobs that every test user also owns stay untouched.
const SEALED_FIELDS = { title_sealed: SEALED_SHAPE, summary_sealed: SEALED_SHAPE, item_type_sealed: SEALED_SHAPE, tags_sealed: SEALED_SHAPE };

let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("queue-alice"), createUserWithData("queue-bob")]);
});

afterEach(() => deleteNotes(a, b));

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

describe("claim_jobs", () => {
  it("claims a due job and leaves one that is not due yet", async () => {
    const due = await addNote(a, "due now");
    const later = await addNote(a, "due later");
    await admin.from("jobs").update({ run_after: new Date(Date.now() + 3_600_000).toISOString() }).eq("id", later.jobId);

    const claimed = await claim();
    expect(claimed.map((job) => job.job_id)).toEqual([due.jobId]);
    expect(claimed[0]).toMatchObject({ user_id: a.id, item_id: due.itemId, kind: "enrich", attempts: 1, max_attempts: 5 });

    const row = await getJob(due.jobId);
    expect(row).toMatchObject({ status: "running", attempts: 1, lock_token: claimed[0].lock_token });
    expect(row.locked_at).not.toBeNull();
    expect(await getJob(later.jobId)).toMatchObject({ status: "queued", attempts: 0, lock_token: null, locked_at: null });
  });

  it("does not claim a job that is already running", async () => {
    await addNote(a, "one");
    expect(await claim()).toHaveLength(1);
    expect(await claim()).toEqual([]);
  });

  it("leaves link and image jobs queued when only notes are asked for", async () => {
    await addNote(a, "a note");
    const claimed = await claim();
    expect(claimed).toHaveLength(1);
    const others = await admin.from("jobs").select("status, attempts").in("item_id", [a.itemId, a.imageItemId, b.itemId, b.imageItemId]);
    expect(others.data).toHaveLength(4);
    expect(others.data!.every((job) => job.status === "queued" && job.attempts === 0)).toBe(true);
  });

  it("gives one job to exactly one of two claims made at the same moment", async () => {
    const note = await addNote(a, "contested");
    const results = await Promise.all([claim(), claim(), claim(), claim()]);
    const winners = results.flat();
    expect(winners.map((job) => job.job_id)).toEqual([note.jobId]);
    expect((await getJob(note.jobId)).attempts).toBe(1);
  });

  it("never hands the same job to two claims when many are due", async () => {
    const notes = await Promise.all(Array.from({ length: 8 }, (_, index) => addNote(a, `note ${index}`)));
    const results = await Promise.all(Array.from({ length: 4 }, () => claim({ p_limit: 3 })));
    const ids = results.flat().map((job) => job.job_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(8);
    expect(new Set(ids)).toEqual(new Set(notes.map((note) => note.jobId)));
    const tokens = results.flat().map((job) => job.lock_token);
    expect(new Set(tokens).size).toBe(8);
  });

  it("caps one user's share and still serves the other user", async () => {
    for (let index = 0; index < 5; index++) await addNote(a, `alice ${index}`);
    const bobs = await addNote(b, "bob 0");

    const claimed = await claim({ p_per_user_max: 2, p_global_max: 3 });
    expect(claimed).toHaveLength(3);
    expect(claimed.filter((job) => job.user_id === a.id)).toHaveLength(2);
    expect(claimed.filter((job) => job.user_id === b.id).map((job) => job.job_id)).toEqual([bobs.jobId]);
  });

  it("counts jobs that are already running against the per-user cap", async () => {
    for (let index = 0; index < 4; index++) await addNote(a, `alice ${index}`);
    expect(await claim({ p_limit: 1, p_per_user_max: 2 })).toHaveLength(1);
    expect(await claim({ p_per_user_max: 2 })).toHaveLength(1);
    expect(await claim({ p_per_user_max: 2 })).toEqual([]);
  });

  it("counts jobs that are already running against the global cap", async () => {
    for (let index = 0; index < 3; index++) await addNote(a, `alice ${index}`);
    for (let index = 0; index < 3; index++) await addNote(b, `bob ${index}`);
    expect(await claim({ p_limit: 2, p_global_max: 3 })).toHaveLength(2);
    expect(await claim({ p_global_max: 3 })).toHaveLength(1);
    expect(await claim({ p_global_max: 3 })).toEqual([]);
  });

  it("takes the oldest due job first", async () => {
    const first = await addNote(a, "first");
    const second = await addNote(a, "second");
    await admin.from("jobs").update({ run_after: new Date(Date.now() - 60_000).toISOString() }).eq("id", second.jobId);
    const claimed = await claim({ p_limit: 1 });
    expect(claimed.map((job) => job.job_id)).toEqual([second.jobId]);
    expect((await getJob(first.jobId)).status).toBe("queued");
  });
});

describe("a lock that expired", () => {
  it("is handed out again with a new token, and the old token can write nothing", async () => {
    const note = await addNote(a, "slow worker");
    const [first] = await claim();
    await ageLock(note.jobId, 301);

    const [second] = await claim();
    expect(second.job_id).toBe(note.jobId);
    expect(second.attempts).toBe(2);
    expect(second.lock_token).not.toBe(first.lock_token);

    const before = await snapshot(a);
    const completed = await admin.rpc("complete_enrich_job", completeArgs(first));
    expect(completed.error).toBeNull();
    expect(completed.data).toBe("stale");
    const failed = await admin.rpc("fail_job", failArgs(first, { p_ai_input_tokens: 50 }));
    expect(failed.data).toBe("stale");
    expect(await snapshot(a)).toBe(before);

    // The new holder is unaffected and can still finish.
    const finished = await admin.rpc("complete_enrich_job", completeArgs(second));
    expect(finished.data).toBe("done");
    expect((await getJob(note.jobId)).status).toBe("done");
  });

  it("is left alone while it is younger than the visibility timeout", async () => {
    const note = await addNote(a, "still working");
    const [first] = await claim();
    await ageLock(note.jobId, 200);
    expect(await claim()).toEqual([]);
    expect(await getJob(note.jobId)).toMatchObject({ status: "running", attempts: 1, lock_token: first.lock_token });
  });

  it("fails the job and its item when no attempts are left", async () => {
    const note = await addNote(a, "always crashes the worker");
    await claim();
    await admin.from("jobs").update({ attempts: 5 }).eq("id", note.jobId);
    await ageLock(note.jobId, 301);

    expect(await claim()).toEqual([]);
    expect(await getJob(note.jobId)).toMatchObject({ status: "failed", attempts: 5, last_error: "timed_out", lock_token: null, locked_at: null });
    expect(await itemStatus(note.itemId)).toBe("failed");
  });
});

describe("complete_enrich_job", () => {
  it("stores the result, marks the item ready, adds usage and finishes the job", async () => {
    const note = await addNote(a, "to be described");
    const usageBefore = await usageTotal(a);
    const [job] = await claim();

    const { data, error } = await admin.rpc("complete_enrich_job", completeArgs(job, { p_own_words: [1], p_head_words: [2], p_text_words: [3], p_words_version: 2 }));
    expect(error).toBeNull();
    expect(data).toBe("done");

    const content = await admin.from("item_content").select("*").eq("item_id", note.itemId).single();
    expect(content.data).toMatchObject({ user_id: a.id, ...SEALED_FIELDS, extracted_text_sealed: null, model: "test/describe", head_words: [2], text_words: [3], words_version: 2 });
    // Nothing of it can be stored readable: there is no column for it (threat 217, USE-143).
    for (const column of ["title", "summary", "item_type", "tags", "extracted_text"]) expect(content.data).not.toHaveProperty(column);
    const item = await admin.from("items").select("own_words, words_version, final_url_sealed").eq("id", note.itemId).single();
    expect(item.data).toEqual({ own_words: [1], words_version: 2, final_url_sealed: null });
    const vector = await admin.from("item_embeddings").select("user_id, model, dimensions, embedding").eq("item_id", note.itemId).single();
    expect(vector.data).toMatchObject({ user_id: a.id, model: "test/embed", dimensions: 2 });
    expect(JSON.parse(vector.data!.embedding)).toEqual([0.6, 0.8]);
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect(await getJob(note.jobId)).toMatchObject({ status: "done", lock_token: null, locked_at: null, last_error: null });

    const usageAfter = await usageTotal(a);
    expect(usageAfter).toEqual({ ...usageBefore, input: usageBefore.input + 100, output: usageBefore.output + 20, embedding: usageBefore.embedding + 7 });
  });

  it("changes nothing when called a second time", async () => {
    await addNote(a, "finished once");
    const [job] = await claim();
    expect((await admin.rpc("complete_enrich_job", completeArgs(job))).data).toBe("done");

    const before = await snapshot(a);
    const again = await admin.rpc("complete_enrich_job", completeArgs(job, { p_title_sealed: `${SEALED_SHAPE}01`, p_ai_input_tokens: 999 }));
    expect(again.error).toBeNull();
    expect(again.data).toBe("stale");
    expect(await snapshot(a)).toBe(before);
  });

  it("finishes without storing a description when asked not to", async () => {
    const note = await addNote(a, "do not analyze after all");
    const [job] = await claim();
    const done = await admin.rpc(
      "complete_enrich_job",
      completeArgs(job, { p_store_content: false, p_embedding: null, p_embedding_model: null, p_ai_input_tokens: 0, p_ai_output_tokens: 0, p_embedding_tokens: 0 }),
    );
    expect(done.data).toBe("done");
    expect((await admin.from("item_content").select("item_id").eq("item_id", note.itemId)).data).toEqual([]);
    expect((await admin.from("item_embeddings").select("item_id").eq("item_id", note.itemId)).data).toEqual([]);
    expect(await itemStatus(note.itemId)).toBe("ready");
  });

  it("refuses a wrong or missing lock token", async () => {
    const note = await addNote(a, "guarded");
    const [job] = await claim();
    const before = await snapshot(a);
    expect((await admin.rpc("complete_enrich_job", completeArgs({ ...job, lock_token: randomUUID() }))).data).toBe("stale");
    expect((await admin.rpc("complete_enrich_job", completeArgs(job, { p_lock_token: null }))).data).toBe("stale");
    expect(await snapshot(a)).toBe(before);
    expect((await getJob(note.jobId)).status).toBe("running");
  });

  it("refuses a job that was never claimed", async () => {
    const note = await addNote(a, "still queued");
    const before = await snapshot(a);
    const result = await admin.rpc("complete_enrich_job", completeArgs({ job_id: note.jobId, user_id: a.id, lock_token: randomUUID() }));
    expect(result.data).toBe("stale");
    expect(await snapshot(a)).toBe(before);
  });

  it.each(["p_title_sealed", "p_summary_sealed", "p_item_type_sealed", "p_tags_sealed", "p_extracted_text_sealed"])("refuses readable text in %s, and stores nothing", async (argument) => {
    const note = await addNote(a, "readable?");
    const [job] = await claim();
    const before = await snapshot(a);
    const result = await admin.rpc("complete_enrich_job", completeArgs(job, { [argument]: "a title that anyone can read" }));
    expect(result.error?.code).toBe("23514");
    expect(await snapshot(a)).toBe(before);
    expect((await getJob(note.jobId)).status).toBe("running");
  });

  it("keeps the item's final address and words when it stores no description", async () => {
    const note = await addNote(a, "kept as it was");
    await admin.from("items").update({ own_words: [7], words_version: 1 }).eq("id", note.itemId);
    const [job] = await claim();
    expect((await admin.rpc("complete_enrich_job", completeArgs(job, { p_store_content: false, p_own_words: [8] }))).data).toBe("done");
    expect((await admin.from("items").select("own_words, words_version").eq("id", note.itemId).single()).data).toEqual({ own_words: [7], words_version: 1 });
  });

  it("rolls everything back when one part of the result is rejected", async () => {
    const note = await addNote(a, "half written?");
    const [job] = await claim();
    const before = await snapshot(a);
    // A final address is for a link only: the item's own check refuses it on
    // a note, after the content row was written and the job row locked.
    const result = await admin.rpc("complete_enrich_job", completeArgs(job, { p_final_url_sealed: SEALED_SHAPE }));
    expect(result.error?.code).toBe("23514");
    expect(await snapshot(a)).toBe(before);
    expect((await getJob(note.jobId)).status).toBe("running");
  });
});

describe("fail_job", () => {
  it("waits longer after each failure and gives up after the fifth", async () => {
    const note = await addNote(a, "keeps failing");
    const waits: number[] = [];

    for (let attempt = 1; attempt <= 4; attempt++) {
      const [job] = await claim();
      expect(job.attempts).toBe(attempt);
      const outcome = await admin.rpc("fail_job", failArgs(job));
      expect(outcome.data).toBe("retry");

      const row = await getJob(note.jobId);
      expect(row).toMatchObject({ status: "queued", attempts: attempt, last_error: "ai_error", lock_token: null, locked_at: null });
      // updated_at is set in the same transaction, so the difference is the wait itself.
      const wait = (Date.parse(row.run_after) - Date.parse(row.updated_at)) / 1000;
      const base = 30 * 4 ** (attempt - 1);
      expect(wait).toBeGreaterThanOrEqual(base * 0.8 - 0.01);
      expect(wait).toBeLessThanOrEqual(base * 1.2 + 0.01);
      waits.push(wait);
      expect(await itemStatus(note.itemId)).toBe("pending");

      // Not due yet, so a claim now finds nothing.
      expect(await claim()).toEqual([]);
      await makeDue(note.jobId);
    }
    expect(waits[1]).toBeGreaterThan(waits[0]);
    expect(waits[2]).toBeGreaterThan(waits[1]);
    expect(waits[3]).toBeGreaterThan(waits[2]);

    const [last] = await claim();
    expect(last.attempts).toBe(5);
    expect((await admin.rpc("fail_job", failArgs(last))).data).toBe("failed");
    expect(await getJob(note.jobId)).toMatchObject({ status: "failed", attempts: 5, last_error: "ai_error", lock_token: null });
    expect(await itemStatus(note.itemId)).toBe("failed");

    // A failed job is finished: it is never claimed again.
    await makeDue(note.jobId);
    expect(await claim()).toEqual([]);
  });

  it("gives up at once when the failure is not retryable", async () => {
    const note = await addNote(a, "cannot work");
    const [job] = await claim();
    expect((await admin.rpc("fail_job", failArgs(job, { p_error_code: "item_missing", p_retryable: false }))).data).toBe("failed");
    expect(await getJob(note.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "item_missing" });
    expect(await itemStatus(note.itemId)).toBe("failed");
  });

  it("still counts the tokens a failed attempt spent", async () => {
    await addNote(a, "spent then failed");
    const before = await usageTotal(a);
    const [job] = await claim();
    await admin.rpc("fail_job", failArgs(job, { p_ai_input_tokens: 40, p_ai_output_tokens: 3 }));
    const after = await usageTotal(a);
    expect(after).toEqual({ ...before, input: before.input + 40, output: before.output + 3 });
  });

  it("changes nothing when called a second time", async () => {
    await addNote(a, "failed once");
    const [job] = await claim();
    expect((await admin.rpc("fail_job", failArgs(job))).data).toBe("retry");
    const before = await snapshot(a);
    expect((await admin.rpc("fail_job", failArgs(job, { p_ai_input_tokens: 500 }))).data).toBe("stale");
    expect(await snapshot(a)).toBe(before);
  });
});

describe("last_error", () => {
  it("accepts only fixed codes, never free text", async () => {
    const note = await addNote(a, "error text");
    const [job] = await claim();

    const direct = await admin.from("jobs").update({ last_error: "Provider said: the note text was bad" }).eq("id", note.jobId);
    expect(direct.error?.code).toBe("23514");

    const before = await snapshot(a);
    const viaFunction = await admin.rpc("fail_job", failArgs(job, { p_error_code: "Error: something with spaces" }));
    expect(viaFunction.error?.code).toBe("23514");
    // The whole call rolled back: the job is still running under its lock.
    expect(await snapshot(a)).toBe(before);

    const code = await admin.from("jobs").update({ last_error: "ai_error" }).eq("id", note.jobId);
    expect(code.error).toBeNull();
  });
});

describe("another user's job", () => {
  it("cannot be completed or failed by naming a different user", async () => {
    const note = await addNote(a, "alice's note");
    await addNote(b, "bob's note");
    const claimed = await claim();
    const alices = claimed.find((job) => job.job_id === note.jobId)!;
    expect(alices).toBeDefined();

    const [beforeA, beforeB] = await Promise.all([snapshot(a), snapshot(b)]);

    // Alice's job id and lock token, but Bob named as the owner.
    const completed = await admin.rpc("complete_enrich_job", completeArgs({ ...alices, user_id: b.id }));
    expect(completed.error).toBeNull();
    expect(completed.data).toBe("stale");
    const failed = await admin.rpc("fail_job", failArgs({ ...alices, user_id: b.id }, { p_ai_input_tokens: 1000 }));
    expect(failed.data).toBe("stale");

    expect(await snapshot(a)).toBe(beforeA);
    expect(await snapshot(b)).toBe(beforeB);

    // With the right owner the same call works, so the refusals above were
    // about the owner and nothing else.
    expect((await admin.rpc("complete_enrich_job", completeArgs(alices))).data).toBe("done");
  });
});

describe("the queue functions are closed to users", () => {
  const calls = (job: { job_id: string; user_id: string; lock_token: string }) =>
    [
      ["claim_jobs", { p_limit: 5, p_global_max: 5, p_per_user_max: 5, p_visibility_seconds: 300, p_item_kinds: ["note"] }],
      ["complete_enrich_job", completeArgs(job)],
      ["fail_job", failArgs(job, { p_retryable: false })],
    ] as const;

  it("the service role can call them (so the refusals below mean something)", async () => {
    await addNote(a, "claimable");
    expect(await claim()).toHaveLength(1);
  });

  it.each(["a signed-out visitor", "a signed-in user"])("%s is refused by all three, and nothing changes", async (who) => {
    const client = who === "a signed-in user" ? a.client : anon;
    const running = await addNote(a, "alice's running note");
    const [job] = await claim();
    await addNote(a, "alice's queued note");
    const before = await snapshot(a);

    // The user's own job id and the real lock token: knowing them is not enough.
    for (const [name, args] of calls(job)) {
      const { data, error } = await client.rpc(name, args);
      expect(error, name).not.toBeNull();
      expect(error!.code, name).toBe("42501");
      expect(data, name).toBeNull();
    }

    expect(await snapshot(a)).toBe(before);
    expect((await getJob(running.jobId)).status).toBe("running");
  });

  it("a signed-in user still cannot read or change the queue", async () => {
    const note = await addNote(a, "invisible job");
    const read = await a.client.from("jobs").select("id");
    expect(read.data ?? []).toEqual([]);
    const write = await a.client.from("jobs").update({ status: "done" }).eq("id", note.jobId).select("id");
    expect(write.data ?? []).toEqual([]);
    expect((await getJob(note.jobId)).status).toBe("queued");
  });
});
