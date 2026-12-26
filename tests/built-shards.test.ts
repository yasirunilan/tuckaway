// How CI's built-app jobs share the built-app test files (USE-345):
// tests/built-shards.mjs splits them by their recorded times, and
// vitest.config.mts hands vitest that split for `--shard`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import type { TestSpecification } from "vitest/node";

import config, { TimeShards } from "../vitest.config.mjs";
import { runOrder, splitFiles, weighFiles } from "./built-shards.mjs";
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

describe("runOrder", () => {
  it("runs the heaviest file first, and files of the same weight by name, whatever order they come in", () => {
    const files = [
      { id: "b", weight: 5 },
      { id: "c", weight: 90 },
      { id: "a", weight: 5 },
      { id: "d", weight: 0 },
    ];
    expect(runOrder(files)).toEqual(["c", "a", "b", "d"]);
    expect(runOrder([...files].reverse())).toEqual(["c", "a", "b", "d"]);
    expect(files.map((file) => file.id)).toEqual(["b", "c", "a", "d"]);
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
  const specOf = (moduleId: string) => ({ moduleId }) as TestSpecification;
  const specs = ids.map(specOf);
  const nameOf = (spec: TestSpecification) => path.relative(root, spec.moduleId);
  const names = ids.map((id) => path.relative(root, id));
  // `root` as vitest resolves it, so a sequencer that falls back on vitest's
  // own split runs that split here instead of failing on a missing setting.
  const shardOf = (index: number, count: number, given = specs) =>
    new TimeShards({ config: { root: path.resolve(root), shard: { index, count } } } as ConstructorParameters<typeof TimeShards>[0]).shard(given);

  /** A project as vitest's own ordering reads it. */
  const projectNamed = (name: string) => ({ name, config: { sequence: { groupOrder: 0 }, isolate: true } });
  const built = projectNamed("built");
  /** What vitest hands the sequencer to order, with no record of earlier runs, as in CI. */
  const toOrder = (ids: string[], project: unknown = built) => ids.map((moduleId) => ({ moduleId, project }) as unknown as TestSpecification);
  /** What the sequencer printed when it last ordered files here. */
  let printed = "";
  const orderOf = async (given: TestSpecification[], shard?: { index: number; count: number }) => {
    const ctx = { config: { root: path.resolve(root), shard }, cache: { getTestSpecificationResult: () => undefined } };
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      return await new TimeShards(ctx as unknown as ConstructorParameters<typeof TimeShards>[0]).sort(given);
    } finally {
      printed = write.mock.calls.map(([chunk]) => String(chunk)).join("");
      write.mockRestore();
    }
  };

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

  // Each job works out the split on its own, from the files its own vitest
  // finds, so the parts only fit together if every job splits them alike.
  it("gives each job its part of the same split, whatever order its vitest lists the files in", async () => {
    const backwards = (spec: TestSpecification) => [...spec.moduleId].reverse().join("");
    const orders = [specs, [...specs].reverse(), [...specs].sort((a, b) => (backwards(a) < backwards(b) ? -1 : 1))];
    for (const one of orders) {
      for (const two of orders) {
        const parts = [await shardOf(1, 2, one), await shardOf(2, 2, two)];
        expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual(ids.toSorted());
        expect(parts[0]?.map(nameOf).toSorted()).toEqual((await shardOf(1, 2)).map(nameOf).toSorted());
      }
    }
  });

  it("runs each part slowest first, by the recorded times, whatever order its vitest lists the files in", async () => {
    for (const index of [1, 2]) {
      const part = (await shardOf(index, 2)).map((spec) => spec.moduleId);
      const expected = runOrder(
        weighFiles(
          part.map((id) => path.relative(root, id)),
          builtSeconds,
        ),
      );
      for (const given of [part, [...part].reverse()]) {
        const ordered = await orderOf(toOrder(given), { index, count: 2 });
        expect(ordered.map(nameOf), `part ${index}`).toEqual(expected);
      }
    }
  });

  // frame-touch.test.ts times a tap in milliseconds. When it ran first in its
  // job, before the app had served anything, a tap took 65.7 ms of its 50
  // (run 51922821301). In one job it had always run after page-change.test.ts.
  it("runs frame-touch.test.ts only after another file of its part has started Chrome on the built app", async () => {
    const name = "tests/built/frame-touch.test.ts";
    expect(names).toContain(name);
    const index = (await shardOf(1, 2)).some((spec) => nameOf(spec) === name) ? 1 : 2;
    const ordered = (await orderOf(toOrder((await shardOf(index, 2)).map((spec) => spec.moduleId)), { index, count: 2 })).map(nameOf);
    const before = ordered.slice(0, Math.max(ordered.indexOf(name), 0));
    expect(before.length, `frame-touch.test.ts runs first in part ${index}`).toBeGreaterThan(0);
    const startsChrome = (file: string) => {
      const text = readFileSync(path.join(root, file), "utf8");
      return /\bstartBuiltApp\(/.test(text) && /\blaunchChrome\(/.test(text);
    };
    expect(before.filter(startsChrome), `the files before frame-touch.test.ts in part ${index}`).not.toEqual([]);
  });

  it("prints a part's order, so its job's log shows each file's place, and prints nothing when no part is named", async () => {
    const part = (await shardOf(2, 2)).map((spec) => spec.moduleId);
    const ordered = await orderOf(toOrder(part), { index: 2, count: 2 });
    expect(printed).toBe(
      `Part 2 of 2 runs ${ordered.length} files in this order, slowest first by tests/built-times.mjs:\n` + ordered.map((spec, at) => `  ${at + 1}. ${nameOf(spec)}\n`).join(""),
    );
    await orderOf(toOrder(ids));
    expect(printed).toBe("");
  });

  it("keeps vitest's own order when no part is named, and each project's files together", async () => {
    // Largest first, as vitest orders files it has no record of.
    expect((await orderOf(specs.map((spec) => toOrder([spec.moduleId])[0] as TestSpecification))).map((spec) => spec.moduleId)).toEqual(
      [...ids].sort((a, b) => statSync(b).size - statSync(a).size),
    );
    // In a part, the slowest first within each project, and the projects in vitest's order.
    const unit = projectNamed("unit");
    const mixed = [...toOrder(ids.slice(0, 3), unit), ...toOrder(ids.slice(3, 9))].reverse();
    const ordered = await orderOf(mixed, { index: 1, count: 1 });
    expect(ordered.map((spec) => (spec.project as unknown as { name: string }).name)).toEqual([...Array(6).fill("built"), ...Array(3).fill("unit")]);
    expect(ordered.slice(0, 6).map(nameOf)).toEqual(
      runOrder(
        weighFiles(
          ids.slice(3, 9).map((id) => path.relative(root, id)),
          builtSeconds,
        ),
      ),
    );
  });

  it("runs a built-app file with no recorded time in exactly one part", async () => {
    const untimed = [path.join(folder, "not-timed-yet.test.ts"), path.join(folder, "nor-this.test.ts")];
    for (const id of untimed) expect(Object.hasOwn(builtSeconds, path.relative(root, id))).toBe(false);
    const given = [...specs, ...untimed.map(specOf)];
    const parts = [await shardOf(1, 2, given), await shardOf(2, 2, given)];
    expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual([...ids, ...untimed].toSorted());
    for (const id of untimed) expect(parts.filter((part) => part.some((spec) => spec.moduleId === id)), id).toHaveLength(1);
  });

  // As if each recorded file in turn were deleted and its entry left in the
  // table: the jobs split what is left as they would with no entry for it.
  it("splits the files the same way when the table still has an entry for a file that is gone", async () => {
    const untimed = path.join(folder, "not-timed-yet.test.ts");
    const recorded = ids.filter((id) => Object.hasOwn(builtSeconds, path.relative(root, id)));
    expect(recorded.length).toBeGreaterThan(1);
    for (const gone of recorded) {
      const left = [...ids.filter((id) => id !== gone), untimed];
      const without = Object.fromEntries(Object.entries(builtSeconds).filter(([name]) => name !== path.relative(root, gone)));
      for (const index of [1, 2]) {
        const part = await shardOf(index, 2, left.map(specOf));
        const expected = splitFiles(
          weighFiles(
            left.map((id) => path.relative(root, id)),
            without,
          ),
          index,
          2,
        );
        expect(part.map(nameOf).toSorted(), path.relative(root, gone)).toEqual(expected.toSorted());
      }
    }
  });
});
