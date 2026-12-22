// CPU time, for the unit tests that bound how much work code does (USE-158).
//
// On a busy machine wall-clock time grows with everything else that runs:
// the test thread waits for a core, or gets a slower one. QA saw the word
// cutter take 3.2 s against a 300 ms budget while several stacks and builds
// ran. This thread's CPU time leaves the waiting out. Measured on the owner's
// Mac (4 performance and 6 efficiency cores) with 6 other programs spinning
// and the tests held to the efficiency cores, it grew at most 2.8 times, all
// of it from the slower cores. A whole input against a sixteenth of it,
// timed in the same run, did not move at all.
//
// The clock is fine on macOS but coarse on Linux, where CI runs:
// process.threadCpuUsage reads getrusage's RUSAGE_THREAD, which moves only
// when the scheduler ticks, every 1 to 10 ms by the kernel's setting. There
// QA saw 1,838 of 2,000 readings of short work give 0, and a sixteenth that
// took no time at all. So a measurement runs its work again and again until
// the clock has moved many steps, and gives the time of one run.

/** This thread's CPU time so far, in milliseconds. */
function threadMs(): number {
  const used = process.threadCpuUsage();
  return (used.user + used.system) / 1000;
}

let step: number | undefined;

/**
 * How far this thread's CPU clock moves at a time, in milliseconds: a few
 * microseconds on macOS, a scheduler tick on Linux. The largest of a few
 * moves, measured once.
 */
export function clockStepMs(): number {
  if (step === undefined) {
    let largest = 0;
    let last = threadMs();
    for (let moves = 0; moves < 8; ) {
      const reading = threadMs();
      if (reading > last) {
        largest = Math.max(largest, reading - last);
        last = reading;
        moves++;
      }
    }
    step = largest;
  }
  return step;
}

/**
 * The CPU time a measurement must fill to be trusted, in milliseconds: 25
 * steps of the clock, so that a reading a step out at either end is off by
 * under 4%, and never under 50 ms.
 */
export function trustedMs(): number {
  return Math.max(50, 25 * clockStepMs());
}

/**
 * The CPU time this thread spends on one run of `work`, in milliseconds.
 * The work runs as many times as it takes to fill a trusted measurement, and
 * the time is shared among the runs. Time spent waiting, for a core or
 * anything else, is not counted, so work that waits cannot fill one: after
 * `giveUpAfterMs` of the wall clock this throws instead. `clock` is this
 * thread's CPU clock and `trusted` the time a measurement must fill, which
 * only this file's own tests replace: with a length of their own, their
 * counts of runs are the same on every machine (USE-244).
 */
export function cpuMs(work: () => unknown, { giveUpAfterMs = 20_000, clock = threadMs, trusted = trustedMs() } = {}): number {
  const least = trusted;
  const startedAt = Date.now();
  const start = clock();
  let runs = 0;
  let used = 0;
  while (used < least) {
    work();
    runs++;
    used = clock() - start;
    if (used < least && Date.now() - startedAt > giveUpAfterMs) {
      throw new Error(`${runs} runs filled ${used} ms of CPU time in ${giveUpAfterMs} ms, short of the ${least} ms a measurement needs`);
    }
  }
  return used / runs;
}

/**
 * What `work` gives, and the CPU time this thread spends until it settles, in
 * milliseconds, for work that awaits. It runs once, so it suits only a bound
 * far above the clock's step, of some tens of milliseconds or more. Time
 * spent waiting, for a core or for anything else, is not counted; anything
 * else the thread runs meanwhile is, so it suits work that has the thread to
 * itself, such as a call to a mock.
 */
export async function cpuTimed<T>(work: () => Promise<T>): Promise<[value: T, ms: number]> {
  const start = threadMs();
  const value = await work();
  return [value, threadMs() - start];
}

/**
 * The CPU time of one run of each of `works`, in milliseconds, in each of
 * `rounds` rounds after one run of each to warm up: one array a round, in the
 * order of `works`. Each round measures them one after the other, so that
 * within a round a busy machine or a change of core slows them alike.
 */
export function cpuRounds(works: readonly (() => unknown)[], rounds = 3): number[][] {
  for (const work of works) work();
  return Array.from({ length: rounds }, () => works.map((work) => cpuMs(work)));
}

/**
 * The least CPU time of one run of each of `works` over cpuRounds, in
 * milliseconds. The least is taken because a cold start, a garbage
 * collection or a slower core only adds to a measurement, while a slower
 * implementation is slower in every one.
 */
export function leastCpuMs(works: readonly (() => unknown)[], rounds = 3): number[] {
  const measured = cpuRounds(works, rounds);
  return works.map((_, index) => Math.min(...measured.map((round) => round[index])));
}

/**
 * The most times longer than a sixteenth of an input the whole may take.
 * Work that grows in step with its input takes about 16 times as long on the
 * whole, and work that grows with its square about 256 times. A factor of
 * four is left on each side, for a core that changes between the runs.
 */
export const SIXTEENFOLD_LIMIT = 64;
