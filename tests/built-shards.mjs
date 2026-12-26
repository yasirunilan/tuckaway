// How CI's built-app jobs share the built-app test files (USE-345). Each job
// runs `pnpm test:built --shard=<index>/<count>`, and vitest.config.mts hands
// vitest this split in place of its own. Vitest's own split gives each part
// the same number of files, picked by a hash of their names, and the files
// take very different times: on 26 December 2026 it gave one job 842 seconds
// of tests and the other 326. A split by file size did little better, 654
// against 467 in run 51919925607, because a file's size says little about
// its time: the second largest test file there took 7 seconds, and one of
// the smallest 49. So each file goes, slowest first, to the part with the
// fewest seconds so far, by the times CI last recorded
// (tests/built-times.mjs), and each job runs its part slowest first. Job 1
// usually takes about 11 minutes and job 2 about 12 (runs 51922821301 and
// 51924703553, 26 December 2026). CONTRIBUTING.md, "How the built-app tests
// are split", says when to update the times.
// tests/built-shards.test.ts holds the rule to what it says.

/**
 * The files of part `index` (from 1) of `count`. Every file is in exactly one
 * part, whatever order the files come in, and no two parts differ by more
 * than the weight of the heaviest file.
 * @param {{ id: string; weight: number }[]} files
 * @param {number} index
 * @param {number} count
 * @returns {string[]}
 */
export function splitFiles(files, index, count) {
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 1 || index > count) {
    throw new Error(`a part must be one of 1 to ${count}, not ${index}`);
  }
  const totals = Array.from({ length: count }, () => 0);
  const kept = [];
  for (const file of [...files].sort(heaviestFirst)) {
    const part = totals.indexOf(Math.min(...totals));
    totals[part] += file.weight;
    if (part === index - 1) kept.push(file.id);
  }
  return kept;
}

/**
 * The order a job runs its part's files in: heaviest first, as vitest runs
 * files longest first when it has their times from an earlier run. In CI it
 * has none, and runs the largest first instead.
 * @param {{ id: string; weight: number }[]} files
 * @returns {string[]}
 */
export function runOrder(files) {
  return [...files].sort(heaviestFirst).map((file) => file.id);
}

/**
 * Heaviest first, and files of the same weight by name, so that every machine
 * splits and orders the same files the same way.
 * @param {{ id: string; weight: number }} a
 * @param {{ id: string; weight: number }} b
 */
function heaviestFirst(a, b) {
  return b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Each file with its recorded time as its weight. A file with no recorded
 * time, such as one added since, weighs the average of those that have one,
 * so it lands in whichever part is lighter.
 * @param {string[]} ids
 * @param {Record<string, number>} seconds
 * @returns {{ id: string; weight: number }[]}
 */
export function weighFiles(ids, seconds) {
  const known = ids.filter((id) => Object.hasOwn(seconds, id)).map((id) => seconds[id]);
  const average = known.length > 0 ? known.reduce((total, time) => total + time, 0) / known.length : 1;
  return ids.map((id) => ({ id, weight: Object.hasOwn(seconds, id) ? seconds[id] : average }));
}
