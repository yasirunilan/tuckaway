import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { admin, createUserWithData, deleteUser, type TestUser } from "./helpers";
import { addNote, claim, completeArgs, deleteNotes, type Claimed } from "./queue-helpers";

// claim_jobs must be fair between users across claims, not only inside one
// batch. The rule: at the same position in each user's own queue, the user
// whose most recent claim is oldest goes first, and a user who has never been
// served goes before everyone.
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

// Deleting the notes deletes their jobs, and with them each user's history
// of being served, so every test starts with three users never served.
afterEach(() => deleteNotes(a, b, c));

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b), deleteUser(c)]);
});

/** Add notes whose jobs became due `secondsAgo` seconds ago. */
async function addNotes(user: TestUser, count: number, secondsAgo: number) {
  const jobIds: string[] = [];
  for (let index = 0; index < count; index++) {
    const note = await addNote(user, `note ${index}`);
    jobIds.push(note.jobId);
  }
  const { error } = await admin.from("jobs").update({ run_after: new Date(Date.now() - secondsAgo * 1000).toISOString() }).in("id", jobIds);
  if (error) throw new Error(`age jobs: ${error.message}`);
}

async function finish(jobs: Claimed[]) {
  for (const job of jobs) {
    const { data, error } = await admin.rpc("complete_enrich_job", completeArgs(job, { p_embedding: null, p_embedding_model: null }));
    if (error || data !== true) throw new Error("complete failed");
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
