import { describe, expect, it } from "vitest";

import { cpuMs, cpuTimed, leastCpuMs } from "./cpu-time";

// What the unit tests that bound work rely on (USE-158): CPU time counts the
// work, and not the time spent waiting, which is what a busy machine adds.

/** About 20 million additions. */
function busy(): number {
  let total = 0;
  for (let index = 0; index < 20_000_000; index++) total += index;
  return total;
}

describe("CPU time", () => {
  it("counts the work this thread does", () => {
    expect(cpuMs(busy)).toBeGreaterThan(0);
  });

  it("leaves out time spent asleep", () => {
    let woke: string | undefined;
    const ms = cpuMs(() => {
      woke = Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    });
    expect(woke).toBe("timed-out");
    expect(ms).toBeLessThan(50);
  });

  it("leaves out an awaited wait, and gives what the work gave", async () => {
    const [value, ms] = await cpuTimed(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return "done";
    });
    expect(value).toBe("done");
    expect(ms).toBeLessThan(50);
  });

  it("times each work in turn, after a round to warm up", () => {
    const calls: string[] = [];
    const least = leastCpuMs([() => calls.push("whole"), () => calls.push("part")], 2);
    expect(least).toHaveLength(2);
    expect(calls).toEqual(["whole", "part", "whole", "part", "whole", "part"]);
  });
});
