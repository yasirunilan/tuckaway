// How CI's jobs share the built-app test files (USE-345), and in the same way
// the database test files (USE-418, at the end of this comment). Each job
// runs `pnpm test:built --shard=<index>/<count>`, and vitest.config.mts hands
// vitest this split in place of its own. Vitest's own split gives each part
// the same number of files, picked by a hash of their names, and the files
// take very different times: on 26 December 2026 it gave one job 842 seconds
// of tests and the other 326. A split by file size did little better, 654
// against 467 in run 51919925607, because a file's size says little about
// its time: the second largest test file there took 7 seconds, and one of
// the smallest 49. So each file goes, slowest first, to the part with the
// fewest seconds so far, by the times CI last recorded
// (tests/built-times.mjs). Each job starts with its file from builtFirst
// there, which has no limit under a second on real time to miss while the
// job's local stack is new, and runs the rest slowest first. In four parts
// (USE-414) each job has about 11 minutes of tests, by the files' times in run
// 52703034679 (30 December 2026). CONTRIBUTING.md, "How the built-app tests
// are split", says when to update the times.
// tests/built-shards.test.ts holds the rule to what it says.
//
// The database tests run in two jobs, `pnpm test:db --shard=<index>/<count>`,
// with their times and the files that open their parts in tests/db-times.mjs.

/**
 * The files of part `index` (from 1) of `count`. Every file is in exactly one
 * part, whatever order the files come in. The files named in `first` open
 * the parts in the list's order, one to each part in turn, before the rest
 * are shared out; a name in `first` that isn't among the files changes
 * nothing. With no more of them than there are parts, no two parts differ by
 * more than the weight of the heaviest file.
 * @param {{ id: string; weight: number }[]} files
 * @param {number} index
 * @param {number} count
 * @param {string[]} [first]
 * @returns {string[]}
 */
export function splitFiles(files, index, count, first = []) {
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 1 || index > count) {
    throw new Error(`a part must be one of 1 to ${count}, not ${index}`);
  }
  const totals = Array.from({ length: count }, () => 0);
  const kept = [];
  const put = (file, part) => {
    totals[part] += file.weight;
    if (part === index - 1) kept.push(file.id);
  };
  leadsOf(files, first).forEach((file, at) => put(file, at % count));
  for (const file of restOf(files, first)) put(file, totals.indexOf(Math.min(...totals)));
  return kept;
}

/**
 * The order a job runs its part's files in: the files named in `first`, in
 * the list's order, and then the rest heaviest first, as vitest runs files
 * longest first when it has their times from an earlier run. In CI it has
 * none, and runs the largest first instead.
 * @param {{ id: string; weight: number }[]} files
 * @param {string[]} [first]
 * @returns {string[]}
 */
export function runOrder(files, first = []) {
  return [...leadsOf(files, first), ...restOf(files, first)].map((file) => file.id);
}

/**
 * @param {{ id: string; weight: number }[]} files
 * @param {string[]} first
 */
function leadsOf(files, first) {
  return [...new Set(first)].flatMap((id) => files.find((file) => file.id === id) ?? []);
}

/**
 * @param {{ id: string; weight: number }[]} files
 * @param {string[]} first
 */
function restOf(files, first) {
  return files.filter((file) => !first.includes(file.id)).sort(heaviestFirst);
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
