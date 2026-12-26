// How CI's built-app jobs share the built-app test files (USE-345):
// tests/built-shards.mjs splits them by size, and vitest.config.mts hands
// vitest that split for `--shard`.

import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import type { TestSpecification } from "vitest/node";

import config, { SizeShards } from "../vitest.config.mjs";
import { shardBySize } from "./built-shards.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const sizeOf = (files: { id: string; size: number }[], ids: string[]) => ids.reduce((total, id) => total + (files.find((file) => file.id === id)?.size ?? 0), 0);

/** Every part of `count`, as the jobs would each ask for theirs. */
const parts = (files: { id: string; size: number }[], count: number) => Array.from({ length: count }, (_, at) => shardBySize(files, at + 1, count));

describe("shardBySize", () => {
  const files = [
    { id: "a", size: 900 },
    { id: "b", size: 500 },
    { id: "c", size: 400 },
    { id: "d", size: 300 },
    { id: "e", size: 300 },
    { id: "f", size: 100 },
  ];

  it.each([1, 2, 3, 4, 6])("puts every file in exactly one of %i parts", (count) => {
    const split = parts(files, count);
    expect(split.flat().toSorted()).toEqual(files.map((file) => file.id).toSorted());
    for (const part of split) expect(part.length).toBeGreaterThan(0);
  });

  it("gives each file, largest first, to the part with the fewest bytes so far", () => {
    // a (900) | b (500), c (400) to b's part (900), d (300) to a's (1200), e to b's (1200), f to a's.
    expect(parts(files, 2)).toEqual([
      ["a", "d", "f"],
      ["b", "c", "e"],
    ]);
  });

  it("splits the same files the same way whatever order they come in", () => {
    const reversed = [...files].reverse();
    for (const count of [2, 3]) expect(parts(reversed, count)).toEqual(parts(files, count));
    // Files of the same size go by name.
    expect(parts([{ id: "y", size: 1 }, { id: "x", size: 1 }], 2)).toEqual([["x"], ["y"]]);
  });

  it("keeps no two parts further apart than the largest file", () => {
    const many = Array.from({ length: 60 }, (_, n) => ({ id: `t${n}`, size: ((n * 7919) % 997) + 1 }));
    for (const count of [2, 3, 5]) {
      const totals = parts(many, count).map((part) => sizeOf(many, part));
      expect(Math.max(...totals) - Math.min(...totals), `${count} parts`).toBeLessThanOrEqual(Math.max(...many.map((file) => file.size)));
    }
  });

  it.each([
    [0, 2],
    [3, 2],
    [1, 0],
    [1.5, 2],
  ])("refuses part %s of %s", (index, count) => {
    expect(() => shardBySize(files, index, count)).toThrow("a part must be one of");
  });
});

describe("the built-app tests' parts", () => {
  const ids = readdirSync(path.join(root, "tests", "built"))
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => path.join(root, "tests", "built", name));
  /** What vitest hands the sequencer: one specification for each file. */
  const specs = ids.map((moduleId) => ({ moduleId }) as TestSpecification);
  // `root` as vitest resolves it, so a sequencer that falls back on vitest's
  // own split runs that split here instead of failing on a missing setting.
  const shardOf = (index: number, count: number) =>
    new SizeShards({ config: { root: path.resolve(root), shard: { index, count } } } as ConstructorParameters<typeof SizeShards>[0]).shard(specs);

  it("is the sequencer vitest is given, for every run", () => {
    expect(config.test?.sequence?.sequencer).toBe(SizeShards);
  });

  it("splits the files into two parts by size, every file in one", async () => {
    const [first, second] = await Promise.all([shardOf(1, 2), shardOf(2, 2)]);
    expect([...first, ...second].map((spec) => spec.moduleId).toSorted()).toEqual(ids.toSorted());
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    const files = ids.map((id) => ({ id, size: statSync(id).size }));
    const [one, two] = [first, second].map((part) => sizeOf(files, part.map((spec) => spec.moduleId)));
    expect(Math.abs(one - two)).toBeLessThanOrEqual(Math.max(...files.map((file) => file.size)));
    // The split, not vitest's own by a hash of the names.
    const expected = shardBySize(
      ids.map((id) => ({ id: path.relative(root, id), size: statSync(id).size })),
      1,
      2,
    );
    expect(first.map((spec) => spec.moduleId).toSorted()).toEqual(expected.map((id) => path.join(root, id)).toSorted());
  });
});
