// How CI's built-app jobs share the built-app test files (USE-345). Each job
// runs `pnpm test:built --shard=<index>/<count>`, and vitest.config.mts hands
// vitest this split in place of its own. Vitest's own split gives each part
// the same number of files, picked by a hash of their names, and the files
// take very different times: on 26 December 2026 it gave one job 842 seconds
// of tests and the other 326. Here each file goes, largest first, to the part
// with the fewest bytes so far. A file's size follows its time well enough:
// the same day's files split this way into 587 and 581 seconds.
// tests/built-shards.test.ts holds the rule to what it says.

/**
 * The files of part `index` (from 1) of `count`. Every file is in exactly one
 * part, whatever order the files come in, and no two parts differ by more
 * than the size of the largest file.
 * @param {{ id: string; size: number }[]} files
 * @param {number} index
 * @param {number} count
 * @returns {string[]}
 */
export function shardBySize(files, index, count) {
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 1 || index > count) {
    throw new Error(`a part must be one of 1 to ${count}, not ${index}`);
  }
  const totals = Array.from({ length: count }, () => 0);
  const kept = [];
  // Largest first, and files of the same size by name, so that every machine
  // splits the same files the same way.
  const order = [...files].sort((a, b) => b.size - a.size || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const file of order) {
    const part = totals.indexOf(Math.min(...totals));
    totals[part] += file.size;
    if (part === index - 1) kept.push(file.id);
  }
  return kept;
}
