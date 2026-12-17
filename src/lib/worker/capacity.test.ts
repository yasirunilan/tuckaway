import { afterEach, describe, expect, it } from "vitest";

import { FREE_LIMITS, OTHER_EGRESS_PERCENT } from "@/lib/capacity/limits";
import type { CapacityReport } from "@/lib/capacity/ping";
import type { CapacitySettings } from "@/lib/capacity/settings";

import { resetCapacityReport, runCapacityLane, type CapacityPing } from "./capacity";
import { createWorkerLogger } from "./log";
import type { CapacityAnswer, CapacityCheckArgs, CapacityQueue } from "./queue";
import { runWorker, type WorkerDeps } from "./run";

// The capacity check and its warning (USE-108). The database's side, the
// latch and the measures, is in tests/db/capacity.test.ts; this is the lane
// around that one call and the ping.

const BASE = new URL("https://hc-ping.example.com/0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11");
const UNDER: CapacityAnswer = { db: 41, storage: 12, egress: 63, closed: false };
const OVER: CapacityAnswer = { db: 41, storage: 81, egress: 63, closed: true };

afterEach(() => resetCapacityReport());

function lane(answer: () => Promise<CapacityAnswer>, settings: CapacitySettings = { share: 80, ping: BASE }, ping?: CapacityPing) {
  const asked: CapacityCheckArgs[] = [];
  const pinged: { base: URL; report: CapacityReport }[] = [];
  const written: string[] = [];
  const queue: CapacityQueue = {
    async checkCapacity(args) {
      asked.push(args);
      return answer();
    },
  };
  const run = runCapacityLane({
    queue,
    settings,
    ping:
      ping ??
      (async (base, report) => {
        pinged.push({ base, report });
        return "ok";
      }),
    log: createWorkerLogger((line) => void written.push(line)),
    now: () => 0,
  });
  return { run, asked, pinged, lines: () => written.map((line) => JSON.parse(line)) };
}

describe("the capacity lane", () => {
  it("asks once with the share and the free limits, pings the plain address when under, and logs percentages only", async () => {
    const { run, asked, pinged, lines } = lane(async () => UNDER);
    await run;
    expect(asked).toEqual([{ share: 80, dbLimit: FREE_LIMITS.databaseBytes, storageLimit: FREE_LIMITS.storageBytes, egressLimit: FREE_LIMITS.egressBytes, otherPercent: OTHER_EGRESS_PERCENT }]);
    expect(FREE_LIMITS).toMatchObject({ databaseBytes: 500_000_000, storageBytes: 1_000_000_000, egressBytes: 5_000_000_000 });
    expect(OTHER_EGRESS_PERCENT).toBe(25);
    expect(pinged).toEqual([{ base: BASE, report: UNDER }]);
    expect(lines()).toEqual([{ source: "worker", event: "capacity", outcome: "ok", db: 41, storage: 12, egress: 63, closed: false, ping: "ok", ms: 0 }]);
  });

  it("passes on a closed answer, which the ping sends to /fail", async () => {
    const { run, pinged, lines } = lane(async () => OVER);
    await run;
    expect(pinged).toEqual([{ base: BASE, report: OVER }]);
    expect(lines()[0]).toMatchObject({ outcome: "ok", storage: 81, closed: true, ping: "ok" });
  });

  it("pings a failure when the check fails, and never throws", async () => {
    const { run, pinged, lines } = lane(async () => {
      throw new Error("queue capacity failed");
    });
    await expect(run).resolves.toBeUndefined();
    expect(pinged).toEqual([{ base: BASE, report: "failed" }]);
    expect(lines()).toEqual([{ source: "worker", event: "capacity", outcome: "check_failed", ping: "ok", ms: 0 }]);
  });

  it("does not check with a wrong share, and pings a failure", async () => {
    const { run, asked, pinged, lines } = lane(async () => UNDER, { share: "wrong", ping: BASE });
    await run;
    expect(asked).toEqual([]);
    expect(pinged).toEqual([{ base: BASE, report: "failed" }]);
    expect(lines()).toEqual([{ source: "worker", event: "capacity", outcome: "setting_wrong", ping: "ok", ms: 0 }]);
  });

  it("still checks with no ping address, says so once per process, and fetches nothing", async () => {
    for (const ping of ["unset", "wrong"] as const) {
      resetCapacityReport();
      const first = lane(async () => OVER, { share: 80, ping });
      await first.run;
      const second = lane(async () => OVER, { share: 80, ping });
      await second.run;
      const label = ping === "unset" ? "off" : "setting_wrong";
      expect(first.asked).toHaveLength(1);
      expect(first.pinged).toEqual([]);
      expect(first.lines()).toEqual([
        { source: "worker", event: "capacity_ping", outcome: ping === "unset" ? "not_set" : "setting_wrong" },
        { source: "worker", event: "capacity", outcome: "ok", db: 41, storage: 81, egress: 63, closed: true, ping: label, ms: 0 },
      ]);
      expect(second.lines()).toEqual([{ source: "worker", event: "capacity", outcome: "ok", db: 41, storage: 81, egress: 63, closed: true, ping: label, ms: 0 }]);
    }
  });

  it("logs a failed ping, and a ping that throws, as failed", async () => {
    const failed = lane(async () => UNDER, undefined, async () => "failed");
    await failed.run;
    expect(failed.lines()[0]).toMatchObject({ ping: "failed", closed: false });
    const thrown = lane(async () => UNDER, undefined, async () => {
      throw new Error("never");
    });
    await expect(thrown.run).resolves.toBeUndefined();
    expect(thrown.lines()[0]).toMatchObject({ ping: "failed" });
  });

  it("holds no other field, whatever the queue answers", async () => {
    const odd = { ...UNDER, address: "someone@example.com", user_id: "0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11" } as unknown as CapacityAnswer;
    const { run, lines } = lane(async () => odd);
    await run;
    expect(Object.keys(lines()[0]).sort()).toEqual(["closed", "db", "egress", "event", "ms", "outcome", "ping", "source", "storage"]);
  });
});

describe("the capacity lane in a worker run", () => {
  function deps(capacity?: WorkerDeps["capacity"]): WorkerDeps {
    return {
      queue: {} as WorkerDeps["queue"],
      // A setting that stops the AI rounds before any claim: the lane must still run.
      createAi: () => {
        throw new Error("no AI here");
      },
      readBudget: () => {
        throw new Error("never");
      },
      now: () => 0,
      log: () => {},
      capacity,
    };
  }

  it("runs once when given, whatever stops the AI rounds, and the run waits for it", async () => {
    let checks = 0;
    let pinged = false;
    const result = await runWorker(
      deps({
        queue: {
          async checkCapacity() {
            checks += 1;
            return UNDER;
          },
        },
        settings: { share: 80, ping: BASE },
        ping: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          pinged = true;
          return "ok";
        },
      }),
    );
    expect(result.status).toBe("ai_config");
    expect(checks).toBe(1);
    expect(pinged).toBe(true);
  });

  it("does not run when not given", async () => {
    const result = await runWorker(deps());
    expect(result.status).toBe("ai_config");
  });
});
