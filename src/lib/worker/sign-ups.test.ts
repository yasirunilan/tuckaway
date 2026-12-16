import { describe, expect, it } from "vitest";

import { createWorkerLogger } from "./log";
import type { SignUpQueue } from "./queue";
import { runSignUpLane, SIGN_UP_SWEEP_LIMIT } from "./sign-ups";

// The removal of sign-ups nobody claimed (USE-106, threat 228). The database
// checks each account again before it deletes (tests/db/sign-up.test.ts);
// this is the lane around those calls.

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function lane(queue: SignUpQueue, open: () => boolean = () => true) {
  const written: string[] = [];
  const counts = { signUpsRemoved: 0 };
  const run = runSignUpLane({ queue, log: createWorkerLogger((line) => void written.push(line)), now: () => 0 }, { open }, counts);
  return { run, counts, written };
}

describe("the unclaimed sign-up lane", () => {
  it("asks for at most 20, removes each by its own call, and counts what was removed", async () => {
    const asked: number[] = [];
    const removed: string[] = [];
    const { run, counts, written } = lane({
      async unclaimedSignUps(limit) {
        asked.push(limit);
        return [ID(1), ID(2), ID(3)];
      },
      async removeUnclaimedSignUp(id) {
        removed.push(id);
        return id !== ID(2);
      },
    });
    await run;
    expect(SIGN_UP_SWEEP_LIMIT).toBe(20);
    expect(asked).toEqual([20]);
    expect(removed).toEqual([ID(1), ID(2), ID(3)]);
    expect(counts).toEqual({ signUpsRemoved: 2 });
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0])).toMatchObject({ event: "sign_up_sweep", outcome: "ok", removed: 2, notRemoved: 1 });
    for (const n of [1, 2, 3]) expect(written[0]).not.toContain(ID(n));
  });

  it("never removes more than the limit, even when the queue lists more", async () => {
    const removed: string[] = [];
    const { run, counts } = lane({
      async unclaimedSignUps() {
        return Array.from({ length: 30 }, (_, n) => ID(n + 1));
      },
      async removeUnclaimedSignUp(id) {
        removed.push(id);
        return true;
      },
    });
    await run;
    expect(removed).toHaveLength(20);
    expect(counts.signUpsRemoved).toBe(20);
  });

  it("does nothing when the run's window is closed", async () => {
    let asked = false;
    const { run, counts } = lane(
      {
        async unclaimedSignUps() {
          asked = true;
          return [ID(1)];
        },
        async removeUnclaimedSignUp() {
          return true;
        },
      },
      () => false,
    );
    await run;
    expect(asked).toBe(false);
    expect(counts.signUpsRemoved).toBe(0);
  });

  // The run's window can close between removals; the lane stops then, and
  // leaves the rest for the next run.
  it("stops before the next removal once the run's window closes", async () => {
    let open = true;
    const removed: string[] = [];
    const { run, counts, written } = lane(
      {
        async unclaimedSignUps() {
          return [ID(1), ID(2), ID(3)];
        },
        async removeUnclaimedSignUp(id) {
          removed.push(id);
          open = false;
          return true;
        },
      },
      () => open,
    );
    await run;
    expect(removed).toEqual([ID(1)]);
    expect(counts.signUpsRemoved).toBe(1);
    expect(JSON.parse(written[0])).toMatchObject({ outcome: "ok", removed: 1, notRemoved: 0 });
  });

  it("goes on after a failed removal, and ends quietly when the listing fails", async () => {
    const failing = lane({
      async unclaimedSignUps() {
        return [ID(1), ID(2)];
      },
      async removeUnclaimedSignUp(id) {
        if (id === ID(1)) throw new Error("queue remove_sign_up failed");
        return true;
      },
    });
    await failing.run;
    expect(failing.counts.signUpsRemoved).toBe(1);
    expect(JSON.parse(failing.written[0])).toMatchObject({ outcome: "remove_failed", removed: 1 });

    const unlisted = lane({
      async unclaimedSignUps() {
        throw new Error("queue unclaimed_sign_ups failed");
      },
      async removeUnclaimedSignUp() {
        throw new Error("never called");
      },
    });
    await expect(unlisted.run).resolves.toBeUndefined();
    expect(JSON.parse(unlisted.written[0])).toMatchObject({ outcome: "list_failed", removed: 0 });
  });
});
