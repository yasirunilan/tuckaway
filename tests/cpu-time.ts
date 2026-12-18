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

function ms(used: NodeJS.CpuUsage): number {
  return (used.user + used.system) / 1000;
}

/** CPU time this thread spends running `work`, in milliseconds. Time spent waiting for a core is not counted. */
export function cpuMs(work: () => unknown): number {
  const before = process.threadCpuUsage();
  work();
  return ms(process.threadCpuUsage(before));
}

/**
 * What `work` gives, and the CPU time this thread spends until it settles, in
 * milliseconds, for work that awaits. Time spent waiting, for a core or for
 * anything else, is not counted; anything else the thread runs meanwhile is,
 * so it suits work that has the thread to itself, such as a call to a mock.
 */
export async function cpuTimed<T>(work: () => Promise<T>): Promise<[value: T, ms: number]> {
  const before = process.threadCpuUsage();
  const value = await work();
  return [value, ms(process.threadCpuUsage(before))];
}

/**
 * The least CPU time of each of `works`, in milliseconds, over `rounds`
 * rounds after one to warm up. Each round runs them one after the other, so
 * that a busy machine or a change of core slows them alike. The least is
 * taken because a cold start, a garbage collection or a slower core only adds
 * to a run, while a slower implementation is slower in every one.
 */
export function leastCpuMs(works: readonly (() => unknown)[], rounds = 5): number[] {
  for (const work of works) work();
  const least = works.map(() => Infinity);
  for (let round = 0; round < rounds; round++) {
    works.forEach((work, index) => {
      least[index] = Math.min(least[index], cpuMs(work));
    });
  }
  return least;
}

/**
 * The most times longer than a sixteenth of an input the whole may take.
 * Work that grows in step with its input takes about 16 times as long on the
 * whole, and work that grows with its square about 256 times. A factor of
 * four is left on each side, for a core that changes between the runs.
 */
export const SIXTEENFOLD_LIMIT = 64;
