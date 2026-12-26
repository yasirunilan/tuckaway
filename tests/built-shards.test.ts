// How CI's built-app jobs share the built-app test files (USE-345):
// tests/built-shards.mjs splits them by their recorded times, and
// vitest.config.mts hands vitest that split for `--shard`.

import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import type { TestSpecification } from "vitest/node";

import config, { TimeShards } from "../vitest.config.mjs";
import { splitFiles, weighFiles } from "./built-shards.mjs";
import { builtSeconds } from "./built-times.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

type Weighed = { id: string; weight: number };
const weightOf = (files: Weighed[], ids: string[]) => ids.reduce((total, id) => total + (files.find((file) => file.id === id)?.weight ?? 0), 0);

/** Every part of `count`, as the jobs would each ask for theirs. */
const parts = (files: Weighed[], count: number) => Array.from({ length: count }, (_, at) => splitFiles(files, at + 1, count));

describe("splitFiles", () => {
  const files = [
    { id: "a", weight: 900 },
    { id: "b", weight: 500 },
    { id: "c", weight: 400 },
    { id: "d", weight: 300 },
    { id: "e", weight: 300 },
    { id: "f", weight: 100 },
  ];

  it.each([1, 2, 3, 4, 6])("puts every file in exactly one of %i parts", (count) => {
    const split = parts(files, count);
    expect(split.flat().toSorted()).toEqual(files.map((file) => file.id).toSorted());
    for (const part of split) expect(part.length).toBeGreaterThan(0);
  });

  it("gives each file, heaviest first, to the part with the least weight so far", () => {
    // a (900) | b (500), c (400) to b's part (900), d (300) to a's (1200), e to b's (1200), f to a's.
    expect(parts(files, 2)).toEqual([
      ["a", "d", "f"],
      ["b", "c", "e"],
    ]);
  });

  it("splits the same files the same way whatever order they come in", () => {
    const reversed = [...files].reverse();
    for (const count of [2, 3]) expect(parts(reversed, count)).toEqual(parts(files, count));
    // Files of the same weight go by name.
    expect(parts([{ id: "y", weight: 1 }, { id: "x", weight: 1 }], 2)).toEqual([["x"], ["y"]]);
  });

  it("keeps no two parts further apart than the heaviest file", () => {
    const many = Array.from({ length: 60 }, (_, n) => ({ id: `t${n}`, weight: ((n * 7919) % 997) + 1 }));
    for (const count of [2, 3, 5]) {
      const totals = parts(many, count).map((part) => weightOf(many, part));
      expect(Math.max(...totals) - Math.min(...totals), `${count} parts`).toBeLessThanOrEqual(Math.max(...many.map((file) => file.weight)));
    }
  });

  it.each([
    [0, 2],
    [3, 2],
    [1, 0],
    [1.5, 2],
  ])("refuses part %s of %s", (index, count) => {
    expect(() => splitFiles(files, index, count)).toThrow("a part must be one of");
  });
});

describe("weighFiles", () => {
  it("weighs each file by its recorded seconds, and a file with none by their average", () => {
    expect(weighFiles(["a", "b", "new", "c"], { a: 10, b: 0, c: 50, gone: 1000 })).toEqual([
      { id: "a", weight: 10 },
      { id: "b", weight: 0 },
      { id: "new", weight: 20 },
      { id: "c", weight: 50 },
    ]);
  });

  it("weighs every file the same when none has a recorded time", () => {
    expect(weighFiles(["a", "b"], {})).toEqual([
      { id: "a", weight: 1 },
      { id: "b", weight: 1 },
    ]);
  });

  it("reads only the table's own entries, not names every object has", () => {
    expect(weighFiles(["constructor", "a"], { a: 4 })).toEqual([
      { id: "constructor", weight: 4 },
      { id: "a", weight: 4 },
    ]);
  });
});

describe("the built-app tests' parts", () => {
  const folder = path.join(root, "tests", "built");
  const ids = readdirSync(folder)
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => path.join(folder, name));
  /** What vitest hands the sequencer: one specification for each file. */
  const specs = ids.map((moduleId) => ({ moduleId }) as TestSpecification);
  // `root` as vitest resolves it, so a sequencer that falls back on vitest's
  // own split runs that split here instead of failing on a missing setting.
  const shardOf = (index: number, count: number) =>
    new TimeShards({ config: { root: path.resolve(root), shard: { index, count } } } as ConstructorParameters<typeof TimeShards>[0]).shard(specs);

  it("is the sequencer vitest is given, for every run", () => {
    expect(config.test?.sequence?.sequencer).toBe(TimeShards);
  });

  it("records times only for built-app test files that exist, as seconds", () => {
    const names = ids.map((id) => path.relative(root, id));
    expect(Object.keys(builtSeconds).length).toBeGreaterThan(0);
    for (const [name, seconds] of Object.entries(builtSeconds)) {
      expect(names, `${name} is not a built-app test file: take it out of tests/built-times.mjs`).toContain(name);
      expect(Number.isInteger(seconds) && seconds >= 0, name).toBe(true);
    }
  });

  it("splits the files into two parts by their recorded times, every file in one", async () => {
    const [first, second] = await Promise.all([shardOf(1, 2), shardOf(2, 2)]);
    expect([...first, ...second].map((spec) => spec.moduleId).toSorted()).toEqual(ids.toSorted());
    expect(first.length).toBeGreaterThan(0);
    expect(second.length).toBeGreaterThan(0);
    const files = weighFiles(
      ids.map((id) => path.relative(root, id)),
      builtSeconds,
    );
    const [one, two] = [first, second].map((part) => weightOf(files, part.map((spec) => path.relative(root, spec.moduleId))));
    expect(Math.abs(one - two)).toBeLessThanOrEqual(Math.max(...files.map((file) => file.weight)));
    // The split, not vitest's own by a hash of the names.
    expect(first.map((spec) => path.relative(root, spec.moduleId)).toSorted()).toEqual(splitFiles(files, 1, 2).toSorted());
  });
});
