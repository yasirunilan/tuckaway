// How CI's jobs share the built-app test files (USE-345, USE-414) and the
// database test files (USE-418): tests/built-shards.mjs splits them by their
// recorded times, and vitest.config.mts hands vitest that split for `--shard`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import type { TestSpecification } from "vitest/node";

import config, { TimeShards } from "../vitest.config.mjs";
import { runOrder, splitFiles, weighFiles } from "./built-shards.mjs";
import { builtFirst, builtSeconds } from "./built-times.mjs";
import { databaseFirst, databaseSeconds } from "./db-times.mjs";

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

// The files each kind of job shares, and the file each job starts with, in the
// parts' order: as many parts as the workflow has jobs for
// (scripts/ci-plan.test.ts). A job's first file meets a runner whose stack has
// only just started, so it must have no limit under a second on real time
// (USE-345). A change to an `opening` list is a change to what each job starts
// with.
const BUILT = {
  kind: "built-app",
  project: "built",
  folder: "tests/built",
  table: "tests/built-times.mjs",
  seconds: builtSeconds,
  first: builtFirst,
  jobs: 4,
  // page-change.test.ts holds each change still while it reads it, as it has
  // done first in every run on main. page-policy.test.ts waits for each page
  // and for a late violation, seconds each, and times nothing.
  // beside-line.test.ts and section-labels.test.ts open pages, wait until each
  // stands still and measure it, and time nothing either.
  opening: ["tests/built/page-change.test.ts", "tests/built/page-policy.test.ts", "tests/built/beside-line.test.ts", "tests/built/section-labels.test.ts"],
};
const DATABASE = {
  kind: "database",
  project: "db",
  folder: "tests/db",
  table: "tests/db-times.mjs",
  seconds: databaseSeconds,
  first: databaseFirst,
  jobs: 2,
  // delete-account.test.ts wants a removal's answer within 3 seconds, and
  // account-bounds.test.ts times nothing.
  opening: ["tests/db/delete-account.test.ts", "tests/db/account-bounds.test.ts"],
};

/** What vitest hands the sequencer: one specification for each file. */
const specOf = (moduleId: string) => ({ moduleId }) as TestSpecification;
const nameOf = (spec: TestSpecification) => path.relative(root, spec.moduleId);
/** A project as vitest's own ordering reads it. */
const projectNamed = (name: string) => ({ name, config: { sequence: { groupOrder: 0 }, isolate: true } });

/** One kind's files, and its jobs' parts of them as the sequencer works them out. */
function filesOf({ project, folder: where, jobs }: typeof BUILT, Sequencer = TimeShards) {
  const folder = path.join(root, where);
  const ids = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".test.ts"))
    .map((name) => path.join(folder, name));
  const specs = ids.map(specOf);
  const names = ids.map((id) => path.relative(root, id));
  const INDEXES = Array.from({ length: jobs }, (_, at) => at + 1);
  // `root` as vitest resolves it, so a sequencer that falls back on vitest's
  // own split runs that split here instead of failing on a missing setting.
  const shardOf = (index: number, count: number, given = specs) =>
    new Sequencer({ config: { root: path.resolve(root), shard: { index, count } } } as ConstructorParameters<typeof TimeShards>[0]).shard(given);
  const own = projectNamed(project);
  /** What vitest hands the sequencer to order, with no record of earlier runs, as in CI. */
  const toOrder = (ids: string[], project: unknown = own) => ids.map((moduleId) => ({ moduleId, project }) as unknown as TestSpecification);
  /** The files in the sequencer's order, and what it printed. */
  const orderAndPrint = async (given: TestSpecification[], shard?: { index: number; count: number }) => {
    const ctx = { config: { root: path.resolve(root), shard }, cache: { getTestSpecificationResult: () => undefined } };
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const ordered = await new Sequencer(ctx as unknown as ConstructorParameters<typeof TimeShards>[0]).sort(given);
      return { ordered, printed: write.mock.calls.map(([chunk]) => String(chunk)).join("") };
    } finally {
      write.mockRestore();
    }
  };
  const orderOf = async (given: TestSpecification[], shard?: { index: number; count: number }) => (await orderAndPrint(given, shard)).ordered;
  /** Part `index`, in the order its job runs it, from the files its vitest finds. */
  const runOf = async (index: number, given = specs) => (await orderOf(toOrder((await shardOf(index, jobs, given)).map((spec) => spec.moduleId)), { index, count: jobs })).map(nameOf);
  /** The file each job starts with, from the files its vitest finds. */
  const startsOf = async (given = specs) => {
    const starts: (string | undefined)[] = [];
    for (const index of INDEXES) starts.push((await runOf(index, given))[0]);
    return starts;
  };
  return { folder, ids, specs, names, INDEXES, shardOf, toOrder, orderAndPrint, orderOf, runOf, startsOf };
}

it("is the sequencer vitest is given, for every run", () => {
  expect(config.test?.sequence?.sequencer).toBe(TimeShards);
});

describe.each([BUILT, DATABASE])("the $kind tests' parts", (given) => {
  const { kind, project, table, seconds, first, jobs: PARTS, opening: OPENING } = given;
  const { folder, ids, specs, names, INDEXES, shardOf, toOrder, orderAndPrint, orderOf, startsOf } = filesOf(given);

  it("records times only for test files that exist, as seconds", () => {
    expect(Object.keys(seconds).length).toBeGreaterThan(0);
    for (const [name, time] of Object.entries(seconds)) {
      expect(names, `${name} is not a ${kind} test file: take it out of ${table}`).toContain(name);
      expect(Number.isInteger(time) && time >= 0, name).toBe(true);
    }
  });

  it("splits the files into the jobs' parts by their recorded times, every file in one", async () => {
    const parts = await Promise.all(INDEXES.map((index) => shardOf(index, PARTS)));
    expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual(ids.toSorted());
    const files = weighFiles(names, seconds);
    const totals = parts.map((part) => weightOf(files, part.map(nameOf)));
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(Math.max(...files.map((file) => file.weight)));
    // The split, not vitest's own by a hash of the names.
    for (const [at, part] of parts.entries()) {
      expect(part.length, `part ${at + 1}`).toBeGreaterThan(0);
      expect(part.map(nameOf).toSorted(), `part ${at + 1}`).toEqual(splitFiles(files, at + 1, PARTS, first).toSorted());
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

  it("runs the file that opens each part first and then the rest slowest first, by the recorded times, whatever order its vitest lists the files in", async () => {
    for (const index of INDEXES) {
      const part = (await shardOf(index, PARTS)).map((spec) => spec.moduleId);
      const expected = runOrder(
        weighFiles(
          part.map((id) => path.relative(root, id)),
          seconds,
        ),
        first,
      );
      for (const given of [part, [...part].reverse()]) {
        const ordered = await orderOf(toOrder(given), { index, count: PARTS });
        expect(ordered.map(nameOf), `part ${index}`).toEqual(expected);
      }
    }
  });

  it("starts each job with its file from the list", async () => {
    expect(OPENING).toHaveLength(PARTS);
    expect(first).toEqual(OPENING);
    for (const name of OPENING) expect(names, `${name} is not a ${kind} test file`).toContain(name);
    expect(await startsOf()).toEqual(OPENING);
  });

  it("prints a part's order, so its job's log shows each file's place, and prints nothing when no part is named", async () => {
    const part = (await shardOf(2, PARTS)).map((spec) => spec.moduleId);
    const { ordered, printed } = await orderAndPrint(toOrder(part), { index: 2, count: PARTS });
    expect(ordered).toHaveLength(part.length);
    expect(printed).toBe(
      `Part 2 of ${PARTS} runs ${part.length} files in this order, the file that opens it and then the rest slowest first, by their recorded times:\n` + ordered.map((spec, at) => `  ${at + 1}. ${nameOf(spec)}\n`).join(""),
    );
    expect((await orderAndPrint(toOrder(ids))).printed).toBe("");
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
    expect(ordered.map((spec) => (spec.project as unknown as { name: string }).name)).toEqual([...Array(6).fill(project), ...Array(3).fill("unit")]);
    expect(ordered.slice(0, 6).map(nameOf)).toEqual(
      runOrder(
        weighFiles(
          ids.slice(3, 9).map((id) => path.relative(root, id)),
          seconds,
        ),
        first,
      ),
    );
  });

  it("runs a file with no recorded time in exactly one part", async () => {
    const untimed = [path.join(folder, "not-timed-yet.test.ts"), path.join(folder, "nor-this.test.ts")];
    for (const id of untimed) expect(Object.hasOwn(seconds, path.relative(root, id))).toBe(false);
    const given = [...specs, ...untimed.map(specOf)];
    const parts = await Promise.all(INDEXES.map((index) => shardOf(index, PARTS, given)));
    expect(parts.flat().map((spec) => spec.moduleId).toSorted()).toEqual([...ids, ...untimed].toSorted());
    for (const id of untimed) expect(parts.filter((part) => part.some((spec) => spec.moduleId === id)), id).toHaveLength(1);
    expect(await startsOf(given)).toEqual(OPENING);
  });

  // As if each recorded file in turn were deleted and its entry left in the
  // table, and in the list of first files if it is there: the jobs split what is left as
  // they would with no entry for it in either.
  it("splits the files the same way when the table still has an entry for a file that is gone", async () => {
    const untimed = path.join(folder, "not-timed-yet.test.ts");
    const recorded = ids.filter((id) => Object.hasOwn(seconds, path.relative(root, id)));
    expect(recorded.length).toBeGreaterThan(1);
    for (const gone of recorded) {
      const left = [...ids.filter((id) => id !== gone), untimed];
      const without = Object.fromEntries(Object.entries(seconds).filter(([name]) => name !== path.relative(root, gone)));
      for (const index of INDEXES) {
        const part = await shardOf(index, PARTS, left.map(specOf));
        const expected = splitFiles(
          weighFiles(
            left.map((id) => path.relative(root, id)),
            without,
          ),
          index,
          PARTS,
          first.filter((name) => name !== path.relative(root, gone)),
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

describe("the files that only a warm stack or app should meet", () => {
  // frame-touch.test.ts times a tap in milliseconds. When it ran first in its
  // job, before the app had served anything, a tap took 65.7 ms of its 50
  // (run 51922821301). In one job it had always run after page-change.test.ts.
  // sign-up.test.ts compares the times of two answers to within 250 ms.
  /** The files that run before `name` in its part. */
  const before = async (given: typeof BUILT, name: string) => {
    const { names, INDEXES, runOf } = filesOf(given);
    expect(names).toContain(name);
    for (const index of INDEXES) {
      const part = await runOf(index);
      if (part.includes(name)) return part.slice(0, part.indexOf(name));
    }
    return [];
  };
  /** Whether a built-app test file starts the built app and Chrome. */
  const startsChrome = (file: string) => {
    const text = readFileSync(path.join(root, file), "utf8");
    return /\bstartBuiltApp\(/.test(text) && /\blaunchChrome\(/.test(text);
  };

  it("runs frame-touch.test.ts only after another file of its part has started Chrome on the built app", async () => {
    expect((await before(BUILT, "tests/built/frame-touch.test.ts")).filter(startsChrome)).not.toEqual([]);
  });

  it("starts each built-app job with a file that starts the built app and Chrome", () => {
    for (const name of BUILT.opening) expect(startsChrome(name), `${name} does not start the built app and Chrome`).toBe(true);
  });

  it("runs sign-up.test.ts only after another database test file of its part", async () => {
    expect(await before(DATABASE, "tests/db/sign-up.test.ts")).not.toEqual([]);
  });

  // By the recorded times the two files that open the parts are the slowest as
  // well. On a quick runner sign-up.test.ts takes longer than
  // account-bounds.test.ts, and the next recording could say so.
  it("starts the database jobs with their own files even when sign-up.test.ts is the slowest", async () => {
    vi.resetModules();
    vi.doMock("./db-times.mjs", () => ({ databaseFirst, databaseSeconds: { ...databaseSeconds, "tests/db/sign-up.test.ts": 1000 } }));
    try {
      const { TimeShards: Slower } = await import("../vitest.config.mjs");
      const { runOf, startsOf } = filesOf(DATABASE, Slower);
      expect(await startsOf()).toEqual(DATABASE.opening);
      // It has nearly a whole part to itself, so these times were used.
      expect((await runOf(2)).slice(1)).toEqual(["tests/db/sign-up.test.ts"]);
    } finally {
      vi.doUnmock("./db-times.mjs");
    }
  });
});
