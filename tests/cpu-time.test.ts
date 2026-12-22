import { describe, expect, it } from "vitest";

import { clockStepMs, cpuMs, cpuRounds, cpuTimed, leastCpuMs, trustedMs } from "./cpu-time";

// What the unit tests that bound work rely on (USE-158): CPU time counts the
// work, and not the time spent waiting, which is what a busy machine adds;
// and a measurement is long enough to trust on Linux, whose clock moves only
// at the scheduler's tick.

/** About `count` additions: 10,000 take some hundredths of a millisecond. */
function busy(count: number): number {
  let total = 0;
  for (let index = 0; index < count; index++) total += index;
  return total;
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * That `ms`, cpuMs's time for one of `runs` runs, comes from a measurement
 * that filled `least`, the trusted length, and from more than one run.
 * Compared as cpuMs divides, so that a total exactly on the trusted length
 * passes: multiplied back, 50 ms over 97 runs gives 49.99999999999999
 * (USE-244).
 */
function expectTrusted(ms: number, runs: number, least = trustedMs()) {
  expect(runs).toBeGreaterThan(1);
  expect(ms).toBeGreaterThanOrEqual(least / runs);
}

describe("CPU time", () => {
  it("finds how far this thread's clock moves at a time", () => {
    // Microseconds on macOS; on Linux a tick, of 1 to 10 ms by the kernel's
    // setting, and a little more when a tick comes late.
    expect(clockStepMs()).toBeGreaterThan(0);
    expect(clockStepMs()).toBeLessThan(20);
    expect(trustedMs()).toBeGreaterThanOrEqual(Math.max(50, 25 * clockStepMs()));
  });

  it("counts the work this thread does", () => {
    expect(cpuMs(() => busy(20_000_000))).toBeGreaterThan(0);
  });

  // Twenty measurements, each of at least trustedMs() of CPU time: 1 s in all
  // on macOS, and 5 s at Linux's slowest tick of 100 Hz, before a busy machine
  // stretches it in wall time. So it has a limit of its own (USE-158).
  it("gives work far shorter than a tick its own share, every time", () => {
    // One run at a time, Linux reads this as 0 nearly always, and otherwise
    // as a whole tick.
    for (let measurement = 0; measurement < 20; measurement++) {
      const ms = cpuMs(() => busy(10_000));
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThan(0.5);
    }
  }, 60_000);

  it("runs short work until a measurement can be trusted", () => {
    let runs = 0;
    const ms = cpuMs(() => {
      runs++;
      busy(10_000);
    });
    expectTrusted(ms, runs);
  });

  // USE-244: a total of exactly the trusted length is enough, even for a
  // count of runs where the time of one run, multiplied back, rounds to under
  // it: 50 ms over 97 runs. The test sets the length as well as the clock.
  // The machine's own length follows its clock's step, a scheduler tick on
  // Linux, and for some of those lengths no count of runs rounds down.
  it("trusts a measurement that lands exactly on the trusted length", () => {
    const least = 50;
    const count = 97;
    // The check as it was, the time multiplied back, fails at this count.
    expect(count * (least / count)).toBeLessThan(least);
    // The start, readings short of the trusted length, then one exactly on it.
    const readings = [0, ...Array.from({ length: count - 1 }, (_, n) => (least * (n + 1)) / count), least];
    let runs = 0;
    const ms = cpuMs(
      () => {
        runs++;
      },
      { clock: () => readings.shift() ?? Number.NaN, trusted: least },
    );
    expect(runs).toBe(count);
    expect(runs * ms).toBeLessThan(least);
    expectTrusted(ms, runs, least);
  });

  it("gives up on work that waits, which it cannot time", () => {
    expect(() => cpuMs(() => sleep(10), { giveUpAfterMs: 100 })).toThrow(/short of the/);
  });

  it("leaves out time spent asleep", async () => {
    let woke: string | undefined;
    const [, ms] = await cpuTimed(async () => {
      woke = sleep(200);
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

  // Eight measurements: 0.4 s of CPU time on macOS and 2 s at 100 Hz, so a
  // limit of its own as well.
  it("measures each work in turn, round by round, after a run of each to warm up", () => {
    const calls: string[] = [];
    const works = [
      () => {
        calls.push("whole");
        busy(100_000);
      },
      () => {
        calls.push("part");
        busy(10_000);
      },
    ];
    const rounds = cpuRounds(works, 2);
    expect(rounds).toHaveLength(2);
    for (const [whole, part] of rounds) expect(whole).toBeGreaterThan(part);
    // Many runs make each measurement; in order, without repeats, they are
    // the warm-up and then the two rounds.
    const turns = calls.filter((call, index) => call !== calls[index - 1]);
    expect(turns).toEqual(["whole", "part", "whole", "part", "whole", "part"]);

    const [whole, part] = leastCpuMs(works, 2);
    expect(whole).toBeGreaterThan(part);
  }, 60_000);
});
