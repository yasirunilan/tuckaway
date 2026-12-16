import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { admin, createUserWithData, deleteUser, sealedItem, type TestUser } from "./helpers";
import { addNote, claim, completeArgs, completeIn, deleteNotes, SEALED_SHAPE, type Claimed } from "./queue-helpers";

// claim_jobs must be fair between users across claims, not only inside one
// batch. The rule: at the same position in each user's own queue, the user
// who was served longest ago goes first, and a user who has never been served
// goes before everyone. "Served" is the account's row in queue_served, which
// claim_jobs writes and nothing else changes: deleting items does not reset it
// (USE-30, threat 91).
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
let a: TestUser;
let b: TestUser;
let c: TestUser;

beforeAll(async () => {
  [a, b, c] = await Promise.all([
    createUserWithData("fair-alice"),
    createUserWithData("fair-bob"),
    createUserWithData("fair-carol"),
  ]);
});

// Deleting the notes deletes their jobs but not the users' history of being
// served, so that is removed as well, and every test starts with three users
// never served.
afterEach(async () => {
  await deleteNotes(a, b, c);
  // The service role may not delete these rows; only the account's deletion does.
  await sql`delete from public.queue_served where user_id in (${a.id}, ${b.id}, ${c.id})`;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b), deleteUser(c)]);
  await sql.end();
});

/**
 * Add notes whose jobs became due `secondsAgo` seconds ago, by the database's
 * clock: claim_jobs compares with that clock, and a claim made a few
 * milliseconds later must find a job due "0 seconds ago" due.
 */
async function addNotes(user: TestUser, count: number, secondsAgo: number) {
  const jobIds: string[] = [];
  for (let index = 0; index < count; index++) {
    const note = await addNote(user, `note ${index}`);
    jobIds.push(note.jobId);
  }
  const aged = await sql`update public.jobs set run_after = now() - make_interval(secs => ${secondsAgo}) where id = any (${jobIds}::uuid[])`;
  if (aged.count !== jobIds.length) throw new Error("age jobs: not every job was found");
}

async function finish(jobs: Claimed[]) {
  for (const job of jobs) {
    const { data, error } = await admin.rpc("complete_enrich_job", completeArgs(job, { p_embedding: null, p_embedding_model: null }));
    if (error || data !== "done") throw new Error("complete failed");
  }
}

const name = (userId: string) => (userId === a.id ? "A" : userId === b.id ? "B" : userId === c.id ? "C" : "?");

/** Claim and finish, round after round, until nothing is left. Returns who was served in each round. */
async function drain(options: Parameters<typeof claim>[0], maxRounds = 30): Promise<string[]> {
  const rounds: string[] = [];
  for (let round = 0; round < maxRounds; round++) {
    const jobs = await claim(options);
    if (jobs.length === 0) break;
    rounds.push(jobs.map((job) => name(job.user_id)).sort().join(""));
    await finish(jobs);
  }
  return rounds;
}

describe("claiming is fair between users across claims", () => {
  it("serves a third user with one newer job by the second round, not after two backlogs", async () => {
    await addNotes(a, 6, 120);
    await addNotes(b, 6, 120);
    await addNotes(c, 1, 0);

    const rounds = await drain({ p_limit: 2, p_global_max: 4, p_per_user_max: 2 });

    // 13 jobs, two at a time.
    expect(rounds).toHaveLength(7);
    expect(rounds.join("").length).toBe(13);
    // Before the fix this was AB, AB, AB, AB, AB, AB, C.
    const carolsRound = rounds.findIndex((round) => round.includes("C"));
    expect(carolsRound).toBeGreaterThanOrEqual(0);
    expect(carolsRound).toBeLessThanOrEqual(1);
    // And the two backlogs stay level with each other throughout.
    let served = { A: 0, B: 0 };
    for (const round of rounds) {
      served = { A: served.A + (round.includes("A") ? 1 : 0), B: served.B + (round.includes("B") ? 1 : 0) };
      expect(Math.abs(served.A - served.B)).toBeLessThanOrEqual(1);
    }
    expect(served).toEqual({ A: 6, B: 6 });
  });

  it("serves a user with one newer job second when jobs are claimed one at a time", async () => {
    await addNotes(a, 5, 120);
    await addNotes(b, 1, 0);

    const rounds = await drain({ p_limit: 1 });

    // Before the fix this was A, A, A, A, A, B.
    expect(rounds).toEqual(["A", "B", "A", "A", "A", "A"]);
  });

  it("does not let one user's huge backlog delay a newcomer by more than one claim", async () => {
    await addNotes(a, 30, 3600);
    // The backlog is already being worked through.
    for (let round = 0; round < 3; round++) await finish(await claim({ p_limit: 1 }));

    // Carol arrives now, with a job far newer than everything Alice has waiting.
    await addNotes(c, 1, 0);

    const next = await claim({ p_limit: 1 });
    expect(next.map((job) => name(job.user_id))).toEqual(["C"]);
    await finish(next);

    // Alice carries on afterwards: fairness did not stall her.
    const after = await claim({ p_limit: 1 });
    expect(after.map((job) => name(job.user_id))).toEqual(["A"]);
  });

  it("puts a newcomer in the very next batch even when the backlog's jobs are still running", async () => {
    await addNotes(a, 30, 3600);
    const running = await claim({ p_limit: 2, p_global_max: 4, p_per_user_max: 2 });
    expect(running.map((job) => name(job.user_id))).toEqual(["A", "A"]);

    await addNotes(c, 1, 0);
    // Alice is at her per-user cap, so the room that is left goes to Carol.
    const next = await claim({ p_limit: 2, p_global_max: 4, p_per_user_max: 2 });
    expect(next.map((job) => name(job.user_id))).toEqual(["C"]);
  });

  it("takes turns by who was served longest ago, not by whose job is oldest", async () => {
    // Bob's jobs are older than Alice's, but Bob was served more recently.
    await addNotes(a, 3, 60);
    await addNotes(b, 3, 600);
    await finish(await claim({ p_limit: 1 })); // Bob (oldest job, nobody served yet)
    await finish(await claim({ p_limit: 1 })); // Alice (never served)

    const order: string[] = [];
    for (let round = 0; round < 4; round++) {
      const jobs = await claim({ p_limit: 1 });
      order.push(...jobs.map((job) => name(job.user_id)));
      await finish(jobs);
    }
    expect(order).toEqual(["B", "A", "B", "A"]);
  });

  it("still gives every user their first job before anyone's second inside one batch", async () => {
    await addNotes(a, 4, 600);
    await addNotes(b, 1, 0);
    await addNotes(c, 1, 0);
    const jobs = await claim({ p_limit: 3 });
    expect(jobs.map((job) => name(job.user_id)).sort()).toEqual(["A", "B", "C"]);
  });

  it("records when a job was claimed and keeps it after the job ends", async () => {
    await addNotes(a, 1, 0);
    const before = Date.now();
    const [job] = await claim({ p_limit: 1 });
    await finish([job]);
    const row = await admin.from("jobs").select("status, claimed_at, locked_at").eq("id", job.job_id).single();
    expect(row.data).toMatchObject({ status: "done", locked_at: null });
    expect(Date.parse(row.data!.claimed_at)).toBeGreaterThanOrEqual(before - 5000);
  });
});

// ---------------------------------------------------------------------------
// Deleting items does not reset "last served" (USE-30)
//
// Most of these run inside one transaction that is rolled back, on a
// connection that holds the claim lock, with every other run's due job set
// aside inside it: the claims see only this file's users, and nothing is
// claimed for real. The owner's deletes and saves are made there as plain
// statements; that they are the owner's own to make is tested in
// isolation.test.ts.
// ---------------------------------------------------------------------------

type Tx = postgres.TransactionSql;

async function rolledBack(run: (tx: Tx) => Promise<void>) {
  await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
  try {
    await sql
      .begin(async (tx) => {
        await tx`update public.jobs set run_after = now() + interval '1 year'
                  where status = 'queued' and run_after <= now() and user_id not in (${a.id}, ${b.id}, ${c.id})`;
        await run(tx);
        throw new Error("rollback");
      })
      .catch((error: Error) => {
        if (error.message !== "rollback") throw error;
      });
  } finally {
    await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
  }
}

async function txNote(tx: Tx, user: TestUser, secondsAgo = 0) {
  // Only claimed, never opened: a value of the sealed shape is enough.
  const [item] = await tx`insert into public.items (user_id, kind, user_note_sealed) values (${user.id}, 'note', ${SEALED_SHAPE}) returning id`;
  await tx`update public.jobs set run_after = now() - make_interval(secs => ${secondsAgo}) where item_id = ${item.id}`;
}

/** One claim of one job, finished at once. Returns who was served, or "" for nobody. */
async function txServe(tx: Tx): Promise<string> {
  const jobs = await tx`select * from public.claim_jobs(1, 1000000, 1000, 300, array['note'])`;
  for (const job of jobs) {
    await completeIn(tx, completeArgs(job as unknown as Claimed, { p_store_content: false, p_embedding: null, p_embedding_model: null }));
  }
  return jobs.map((job) => name(job.user_id)).join("");
}

async function txServed(tx: Tx, user: TestUser): Promise<Date | null> {
  const [row] = await tx`select last_served_at from public.queue_served where user_id = ${user.id}`;
  return row ? new Date(row.last_served_at) : null;
}

describe("an account that deletes its items keeps its place", () => {
  it("does not let A jump ahead of B by deleting everything and saving again before every claim", async () => {
    const served: string[] = [];
    await rolledBack(async (tx) => {
      await txNote(tx, b, 600);
      await txNote(tx, b, 600);
      await txNote(tx, a, 60);
      // B is served once, then A once. B has one job left waiting.
      served.push(await txServe(tx), await txServe(tx));
      for (let round = 0; round < 10; round++) {
        await tx`delete from public.items where user_id = ${a.id}`;
        await txNote(tx, a);
        served.push(await txServe(tx));
      }
    });
    expect(served.slice(0, 2)).toEqual(["B", "A"]);
    // B, served longer ago than A, is served at the first claim, and A only after.
    // Before USE-30 the delete made A look never served: A every time, and B waited.
    expect(served.slice(2)).toEqual(["B", ...Array<string>(9).fill("A")]);
  });

  it("keeps A's row, with the same time, after A deletes every item", async () => {
    await rolledBack(async (tx) => {
      await txNote(tx, a);
      expect(await txServe(tx)).toBe("A");
      const before = await txServed(tx, a);
      expect(before).not.toBeNull();
      await tx`delete from public.items where user_id = ${a.id}`;
      expect(await tx`select id from public.jobs where user_id = ${a.id}`).toHaveLength(0);
      expect(await txServed(tx, a)).toEqual(before);
    });
  });

  it("writes the row at claim time and never moves it backwards", async () => {
    await rolledBack(async (tx) => {
      expect(await txServed(tx, a)).toBeNull();
      await txNote(tx, a);
      const [{ now }] = await tx`select clock_timestamp() as now`;
      expect(await txServe(tx)).toBe("A");
      const first = (await txServed(tx, a))!;
      expect(first.getTime()).toBeGreaterThanOrEqual(new Date(now).getTime());
      // A later claim moves it forward.
      await txNote(tx, a);
      expect(await txServe(tx)).toBe("A");
      const second = (await txServed(tx, a))!;
      expect(second.getTime()).toBeGreaterThan(first.getTime());
      // A row already later than the claim, as after the clock was stepped back, stays where it is.
      await tx`update public.queue_served set last_served_at = '2999-01-01T00:00:00Z' where user_id = ${a.id}`;
      await txNote(tx, a);
      expect(await txServe(tx)).toBe("A");
      expect((await txServed(tx, a))!.toISOString()).toBe("2999-01-01T00:00:00.000Z");
    });
  });

  it("is not changed by release_job or retry_item", async () => {
    const written = await admin.from("queue_served").insert({ user_id: a.id, last_served_at: "2026-01-01T00:00:00Z" });
    expect(written.error).toBeNull();
    const servedAt = async () => (await admin.from("queue_served").select("last_served_at").eq("user_id", a.id).single()).data?.last_served_at;
    const before = await servedAt();
    expect(before).toBeTruthy();

    // A running job, as a claim leaves it, that the worker hands back.
    const item = await admin.from("items").insert(await sealedItem({ user_id: a.id, kind: "note", user_note: "fair note", skip_ai: true })).select("id").single();
    if (item.error) throw new Error(`item: ${item.error.message}`);
    await admin.from("items").update({ skip_ai: false, status: "pending" }).eq("id", item.data.id);
    const lockToken = randomUUID();
    const now = new Date().toISOString();
    const job = await admin
      .from("jobs")
      .insert({ user_id: a.id, item_id: item.data.id, kind: "enrich", status: "running", attempts: 1, max_attempts: 1, locked_at: now, claimed_at: now, lock_token: lockToken })
      .select("id")
      .single();
    if (job.error) throw new Error(`job: ${job.error.message}`);
    // Held, so the job the retry queues is parked before anyone can claim it.
    await sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;
    try {
      const released = await admin.rpc("release_job", {
        p_job_id: job.data.id,
        p_user_id: a.id,
        p_lock_token: lockToken,
        p_error_code: "ai_error",
        p_give_back_attempt: false,
        p_not_before_seconds: 0,
        p_ai_input_tokens: 0,
        p_ai_output_tokens: 0,
        p_embedding_tokens: 0,
        p_next_utc_day: false,
        p_count_config_answer: false,
      });
      // One attempt of one: the release fails the item, which is what a retry needs.
      expect(released.data).toBe("failed");
      expect(await servedAt()).toBe(before);
      const retried = await a.client.rpc("retry_item", { p_item_id: item.data.id });
      expect(retried.data).toBe("queued");
      expect(await servedAt()).toBe(before);
    } finally {
      await sql`update public.jobs set run_after = now() + interval '1 year' where user_id = ${a.id} and status = 'queued'`;
      await sql`select pg_advisory_unlock(hashtext('tuckaway.claim_jobs'))`;
    }
    await admin.from("items").delete().eq("id", item.data.id);
    await sql`update public.usage set retries = 0 where user_id = ${a.id}`;
  });

  it("goes with the account when the account is deleted", async () => {
    const temp = await createUserWithData("fair-dave");
    const written = await admin.from("queue_served").insert({ user_id: temp.id, last_served_at: new Date().toISOString() });
    expect(written.error).toBeNull();
    expect((await admin.from("queue_served").select("user_id").eq("user_id", temp.id)).data).toHaveLength(1);
    await deleteUser(temp);
    expect((await admin.from("queue_served").select("user_id").eq("user_id", temp.id)).data).toEqual([]);
  });
});
