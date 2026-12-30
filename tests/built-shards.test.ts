// How CI's built-app jobs share the built-app test files (USE-345, USE-414):
// tests/built-shards.mjs splits them by their recorded times, and
// vitest.config.mts hands vitest that split for `--shard`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import type { TestSpecification } from "vitest/node";

import config, { TimeShards } from "../vitest.config.mjs";
import { runOrder, splitFiles, weighFiles } from "./built-shards.mjs";
import { builtFirst, builtSeconds } from "./built-times.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

type Weighed = { id: string; weight: number };
const weightOf = (files: Weighed[], ids: string[]) => ids.reduce((total, id) => total + (files.find((file) => file.id === id)?.weight ?? 0), 0);

/** Every part of `count`, as the jobs would each ask for theirs. */
const parts = (files: Weighed[], count: number, first?: string[]) => Array.from({ length: count }, (_, at) => splitFiles(files, at + 1, count, first));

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
      // With no more files named first than there are parts.
      for (const first of [[], ["t1"], ["t7", "t1"]]) {
        const totals = parts(many, count, first).map((part) => weightOf(many, part));
        expect(Math.max(...totals) - Math.min(...totals), `${count} parts, ${first.length} named first`).toBeLessThanOrEqual(Math.max(...many.map((file) => file.weight)));
      }
    }
  });

  it("opens the parts with the files named first, in the list's order, one to each part in turn, and shares out the rest after", () => {
    // f (100) | d (300), then a (900) to f's part (1000), b (500) to d's (800), c (400) to d's (1200), e (300) to f's.
    expect(parts(files, 2, ["f", "d"])).toEqual([
      ["f", "a", "e"],
      ["d", "b", "c"],
    ]);
    expect(parts(files, 2, ["d", "f"])).toEqual([
      ["d", "b", "c"],
      ["f", "a", "e"],
    ]);
    for (const count of [2, 3]) expect(parts([...files].reverse(), count, ["f", "d"])).toEqual(parts(files, count, ["f", "d"]));
    // More named than there are parts: they go round the parts again.
    expect(parts(files, 2, ["f", "e", "d"]).map((part) => part.slice(0, 2))).toEqual([
      ["f", "d"],
      ["e", "a"],
    ]);
    // A name given twice opens only one part.
    expect(parts(files, 2, ["f", "f", "d"])).toEqual(parts(files, 2, ["f", "d"]));
  });

  it("splits as if a name in the files named first weren't there, when no file has it", () => {
    expect(parts(files, 2, ["gone"])).toEqual(parts(files, 2));
    expect(parts(files, 2, ["gone", "f", "d"])).toEqual(parts(files, 2, ["f", "d"]));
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

  it("runs the files named first before the rest, in the list's order, and ignores a name no file has", () => {
    const files = [
      { id: "b", weight: 5 },
      { id: "c", weight: 90 },
      { id: "a", weight: 5 },
      { id: "d", weight: 0 },
    ];
    expect(runOrder(files, ["d", "b"])).toEqual(["d", "b", "c", "a"]);
    expect(runOrder([...files].reverse(), ["d", "b"])).toEqual(["d", "b", "c", "a"]);
    expect(runOrder(files, ["b", "d"])).toEqual(["b", "d", "c", "a"]);
    expect(runOrder(files, ["gone"])).toEqual(runOrder(files));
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
  // The file each job starts with, in the parts' order: as many parts as the
  // workflow has jobs for (scripts/ci-plan.test.ts). A job's first file meets
  // a runner whose stack has only just started, so it must have no limit under
  // a second on real time (USE-345). page-change.test.ts holds each change
  // still while it reads it, as it has done first in every run on main.
  // page-policy.test.ts waits for each page and for a late violation, seconds
  // each, and times nothing. beside-line.test.ts and section-labels.test.ts
  // open pages, wait until each stands still and measure it, and time nothing
  // either. A change to this list is a change to what each job starts with.
  const OPENING = ["tests/built/page-change.test.ts", "tests/built/page-policy.test.ts", "tests/built/beside-line.test.ts", "tests/built/section-labels.test.ts"];
  const PARTS = OPENING.length;
  const INDEXES = OPENING.map((_, at) => at + 1);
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

  it("splits the files into four parts by their recorded times, every file in one", async () => {
    expect(PARTS).toBe(4);
    const parts = await Promise.all(INDEXES.map((index) => shardOf(index, PARTS)));
    expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual(ids.toSorted());
    const files = weighFiles(names, builtSeconds);
    const totals = parts.map((part) => weightOf(files, part.map(nameOf)));
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(Math.max(...files.map((file) => file.weight)));
    // The split, not vitest's own by a hash of the names.
    for (const [at, part] of parts.entries()) {
      expect(part.length, `part ${at + 1}`).toBeGreaterThan(0);
      expect(part.map(nameOf).toSorted(), `part ${at + 1}`).toEqual(splitFiles(files, at + 1, PARTS, builtFirst).toSorted());
    }
  });

  // Each job works out the split on its own, from the files its own vitest
  // finds, so the parts only fit together if every job splits them alike.
  it("gives each job its part of the same split, whatever order its vitest lists the files in", async () => {
    const backwards = (spec: TestSpecification) => [...spec.moduleId].reverse().join("");
    const orders = [specs, [...specs].reverse(), [...specs].sort((a, b) => (backwards(a) < backwards(b) ? -1 : 1))];
    for (const index of INDEXES) {
      const [one, ...others] = await Promise.all(orders.map(async (given) => (await shardOf(index, PARTS, given)).map(nameOf).toSorted()));
      for (const other of others) expect(other, `part ${index}`).toEqual(one);
    }
    // And with each job's vitest listing them in an order of its own.
    const parts = await Promise.all(INDEXES.map((index) => shardOf(index, PARTS, orders[index % orders.length])));
    expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual(ids.toSorted());
  });

  it("runs each part's file from builtFirst first and then the rest slowest first, by the recorded times, whatever order its vitest lists the files in", async () => {
    for (const index of INDEXES) {
      const part = (await shardOf(index, PARTS)).map((spec) => spec.moduleId);
      const expected = runOrder(
        weighFiles(
          part.map((id) => path.relative(root, id)),
          builtSeconds,
        ),
        builtFirst,
      );
      for (const given of [part, [...part].reverse()]) {
        const ordered = await orderOf(toOrder(given), { index, count: PARTS });
        expect(ordered.map(nameOf), `part ${index}`).toEqual(expected);
      }
    }
  });

  /** Whether a built-app test file starts the built app and Chrome. */
  const startsChrome = (file: string) => {
    const text = readFileSync(path.join(root, file), "utf8");
    return /\bstartBuiltApp\(/.test(text) && /\blaunchChrome\(/.test(text);
  };
  /** Part `index`, in the order its job runs it, from the files its vitest finds. */
  const runOf = async (index: number, given = specs) => (await orderOf(toOrder((await shardOf(index, PARTS, given)).map((spec) => spec.moduleId)), { index, count: PARTS })).map(nameOf);
  /** The file each job starts with, from the files its vitest finds. */
  const startsOf = async (given = specs) => {
    const starts: (string | undefined)[] = [];
    for (const index of INDEXES) starts.push((await runOf(index, given))[0]);
    return starts;
  };

  // frame-touch.test.ts times a tap in milliseconds. When it ran first in its
  // job, before the app had served anything, a tap took 65.7 ms of its 50
  // (run 51922821301). In one job it had always run after page-change.test.ts.
  it("runs frame-touch.test.ts only after another file of its part has started Chrome on the built app", async () => {
    const name = "tests/built/frame-touch.test.ts";
    expect(names).toContain(name);
    const parts = await Promise.all(INDEXES.map((index) => shardOf(index, PARTS)));
    const index = parts.findIndex((part) => part.some((spec) => nameOf(spec) === name)) + 1;
    const ordered = await runOf(index);
    const before = ordered.slice(0, Math.max(ordered.indexOf(name), 0));
    expect(before.length, `frame-touch.test.ts runs first in part ${index}`).toBeGreaterThan(0);
    expect(before.filter(startsChrome), `the files before frame-touch.test.ts in part ${index}`).not.toEqual([]);
  });

  it("starts each job with its file from the list, each of which starts the built app and Chrome", async () => {
    expect(builtFirst).toEqual(OPENING);
    for (const name of OPENING) {
      expect(names, `${name} is not a built-app test file`).toContain(name);
      expect(startsChrome(name), `${name} does not start the built app and Chrome`).toBe(true);
    }
    expect(await startsOf()).toEqual(OPENING);
  });

  it("prints a part's order, so its job's log shows each file's place, and prints nothing when no part is named", async () => {
    const part = (await shardOf(2, PARTS)).map((spec) => spec.moduleId);
    const ordered = await orderOf(toOrder(part), { index: 2, count: PARTS });
    expect(printed).toBe(
      `Part 2 of ${PARTS} runs ${ordered.length} files in this order, its file from builtFirst and then the rest slowest first, by tests/built-times.mjs:\n` + ordered.map((spec, at) => `  ${at + 1}. ${nameOf(spec)}\n`).join(""),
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
        builtFirst,
      ),
    );
  });

  it("runs a built-app file with no recorded time in exactly one part", async () => {
    const untimed = [path.join(folder, "not-timed-yet.test.ts"), path.join(folder, "nor-this.test.ts")];
    for (const id of untimed) expect(Object.hasOwn(builtSeconds, path.relative(root, id))).toBe(false);
    const given = [...specs, ...untimed.map(specOf)];
    const parts = await Promise.all(INDEXES.map((index) => shardOf(index, PARTS, given)));
    expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual([...ids, ...untimed].toSorted());
    for (const id of untimed) expect(parts.filter((part) => part.some((spec) => spec.moduleId === id)), id).toHaveLength(1);
    expect(await startsOf(given)).toEqual(OPENING);
  });

  // As if each recorded file in turn were deleted and its entry left in the
  // table, and in builtFirst if it is there: the jobs split what is left as
  // they would with no entry for it in either.
  it("splits the files the same way when the table still has an entry for a file that is gone", async () => {
    const untimed = path.join(folder, "not-timed-yet.test.ts");
    const recorded = ids.filter((id) => Object.hasOwn(builtSeconds, path.relative(root, id)));
    expect(recorded.length).toBeGreaterThan(1);
    for (const gone of recorded) {
      const left = [...ids.filter((id) => id !== gone), untimed];
      const without = Object.fromEntries(Object.entries(builtSeconds).filter(([name]) => name !== path.relative(root, gone)));
      for (const index of INDEXES) {
        const part = await shardOf(index, PARTS, left.map(specOf));
        const expected = splitFiles(
          weighFiles(
            left.map((id) => path.relative(root, id)),
            without,
          ),
          index,
          PARTS,
          builtFirst.filter((name) => name !== path.relative(root, gone)),
        );
        expect(part.map(nameOf).toSorted(), path.relative(root, gone)).toEqual(expected.toSorted());
      }
      // Each job still starts with its own file, unless that file is the one gone.
      if (!OPENING.includes(path.relative(root, gone))) {
        expect(await startsOf(left.map(specOf)), path.relative(root, gone)).toEqual(OPENING);
      }
    }
  });
});
