import { describe, expect, it } from "vitest";

import { createWorkerLogger, type LogFields } from "./log";
import { ORPHAN_LIMITS, runOrphanLane, type OrphanCaps, type OrphanCounts } from "./orphans";
import { QueueError, type FileOwner, type OrphanQueue } from "./queue";

// The sweep of unconfirmed uploads (USE-28) against a pretend queue. The real
// database and storage are used in tests/db/orphan-files.test.ts.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const file = (owner: string, n: number) => `${owner}/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.png`;

type Call = { op: "owners"; limit: number } | { op: "list"; userId: string; after: string | null; limit: number } | { op: "remove"; userId: string; paths: string[] };

/** A queue over a fixed set of files per owner, removing what it is asked to. */
function fakeQueue(files: Record<string, string[]>, overrides: Partial<OrphanQueue> = {}) {
  const left = Object.fromEntries(Object.entries(files).map(([owner, names]) => [owner, [...names].sort()]));
  const calls: Call[] = [];
  const queue: OrphanQueue = {
    async orphanOwners(limit) {
      calls.push({ op: "owners", limit });
      return Object.keys(left)
        .filter((owner) => left[owner].length > 0)
        .slice(0, limit);
    },
    async listOrphans(owner: FileOwner, after, limit) {
      calls.push({ op: "list", userId: owner.userId, after, limit });
      return (left[owner.userId] ?? []).filter((name) => after === null || name > after).slice(0, limit);
    },
    async removeFiles(owner, paths) {
      calls.push({ op: "remove", userId: owner.userId, paths: [...paths] });
      const before = left[owner.userId].length;
      left[owner.userId] = left[owner.userId].filter((name) => !paths.includes(name));
      return { removed: before - left[owner.userId].length, refused: 0 };
    },
    ...overrides,
  };
  return { queue, calls, left };
}

function lane(queue: OrphanQueue, { open = () => true, caps }: { open?: () => boolean; caps?: OrphanCaps } = {}) {
  const lines: LogFields[] = [];
  const counts: OrphanCounts = { orphansRemoved: 0, orphansNotRemoved: 0 };
  let clock = 0;
  const run = runOrphanLane({ queue, log: (fields) => void lines.push(fields), now: () => (clock += 5) }, { open, caps }, counts);
  return { run, lines, counts };
}

describe("the default limits", () => {
  it("are 20 owners, 200 files per owner, 500 per run and pages of 50", () => {
    expect(ORPHAN_LIMITS).toEqual({ owners: 20, filesPerOwner: 200, filesPerRun: 500, pageSize: 50 });
  });
});

describe("the sweep", () => {
  it("removes every listed file of every owner, one owner at a time, and counts them", async () => {
    const { queue, calls, left } = fakeQueue({ [A]: [file(A, 1), file(A, 2)], [B]: [file(B, 1)] });
    const { run, counts, lines } = lane(queue);
    await run;
    expect(left).toEqual({ [A]: [], [B]: [] });
    expect(counts).toEqual({ orphansRemoved: 3, orphansNotRemoved: 0 });
    // Every removal names one owner, and only that owner's files.
    for (const call of calls) if (call.op === "remove") expect(call.paths.every((path) => path.startsWith(`${call.userId}/`))).toBe(true);
    expect(lines).toEqual([{ event: "orphan_sweep", outcome: "ok", removed: 3, notRemoved: 0, skipped: 0, owners: 2, ms: expect.any(Number) }]);
  });

  it("pages through an owner's files after the last name it saw", async () => {
    const names = Array.from({ length: 5 }, (_, n) => file(A, n));
    const { queue, calls } = fakeQueue({ [A]: names });
    await lane(queue, { caps: { owners: 20, filesPerOwner: 200, filesPerRun: 500, pageSize: 2 } }).run;
    expect(calls.filter((call) => call.op === "list")).toEqual([
      { op: "list", userId: A, after: null, limit: 2 },
      { op: "list", userId: A, after: names[1], limit: 2 },
      { op: "list", userId: A, after: names[3], limit: 2 },
    ]);
  });

  it("stops at the caps, and the next run goes on where it stopped, with nothing kept between runs", async () => {
    const { queue, left } = fakeQueue({ [A]: Array.from({ length: 5 }, (_, n) => file(A, n)), [B]: [file(B, 1)] });
    const caps = { owners: 1, filesPerOwner: 2, filesPerRun: 500, pageSize: 50 };
    const first = lane(queue, { caps });
    await first.run;
    expect(first.counts.orphansRemoved).toBe(2);
    expect(left[A]).toHaveLength(3);
    expect(left[B]).toHaveLength(1);
    await lane(queue, { caps }).run;
    expect(left[A]).toHaveLength(1);
    await lane(queue, { caps }).run;
    expect(left[A]).toHaveLength(0);
    await lane(queue, { caps }).run;
    expect(left[B]).toHaveLength(0);
  });

  it("holds the whole run to its cap across owners", async () => {
    const { queue, left } = fakeQueue({ [A]: [file(A, 1), file(A, 2), file(A, 3)], [B]: [file(B, 1), file(B, 2)] });
    const { run, counts } = lane(queue, { caps: { owners: 20, filesPerOwner: 200, filesPerRun: 4, pageSize: 50 } });
    await run;
    expect(counts.orphansRemoved).toBe(4);
    expect(left[A].length + left[B].length).toBe(1);
  });

  it("asks for no more owners than its cap", async () => {
    const { queue, calls } = fakeQueue({ [A]: [file(A, 1)] });
    await lane(queue).run;
    expect(calls[0]).toEqual({ op: "owners", limit: 20 });
  });

  it("starts nothing once the run's window has closed, and still writes its line", async () => {
    const { queue, calls } = fakeQueue({ [A]: [file(A, 1)] });
    const { run, lines } = lane(queue, { open: () => false });
    await run;
    expect(calls).toEqual([]);
    expect(lines).toEqual([{ event: "orphan_sweep", outcome: "ok", removed: 0, notRemoved: 0, skipped: 0, owners: 0, ms: expect.any(Number) }]);
  });

  it("stops between steps when the window closes part way", async () => {
    const { queue, calls } = fakeQueue({ [A]: Array.from({ length: 6 }, (_, n) => file(A, n)) });
    let checks = 0;
    // Open for the owners call, the owner, and one page.
    await lane(queue, { open: () => ++checks <= 3, caps: { owners: 20, filesPerOwner: 200, filesPerRun: 500, pageSize: 2 } }).run;
    expect(calls.filter((call) => call.op === "remove")).toHaveLength(1);
  });
});

describe("names the path rule refuses", () => {
  it("are passed over without asking storage, do not count against the caps, and do not hold back later names", async () => {
    // Both sort before the good name, so with a cap of one file they come first.
    const escaped = `${A}/%2e%2e/${B}/x.png`;
    const climbing = `${A}/../${B}/x.png`;
    const { queue, calls, left } = fakeQueue({ [A]: [climbing, escaped, file(A, 1)] });
    const { run, counts, lines } = lane(queue, { caps: { owners: 20, filesPerOwner: 1, filesPerRun: 500, pageSize: 50 } });
    await run;
    const removals = calls.filter((call) => call.op === "remove");
    expect(removals).toEqual([{ op: "remove", userId: A, paths: [file(A, 1)] }]);
    expect(left[A]).toEqual([climbing, escaped].sort());
    expect(counts).toEqual({ orphansRemoved: 1, orphansNotRemoved: 0 });
    expect(lines[0]).toMatchObject({ skipped: 2, removed: 1 });
  });
});

describe("failures", () => {
  it("does nothing more when the owners cannot be listed, and says so", async () => {
    const { queue, calls } = fakeQueue({ [A]: [file(A, 1)] }, {
      async orphanOwners() {
        throw new QueueError("orphan_owners");
      },
    });
    const { run, lines } = lane(queue);
    await expect(run).resolves.toBeUndefined();
    expect(calls.filter((call) => call.op !== "owners")).toEqual([]);
    expect(lines).toEqual([{ event: "orphan_sweep", outcome: "owners_failed", removed: 0, notRemoved: 0, skipped: 0, owners: 0, ms: expect.any(Number) }]);
  });

  it("goes on with the next owner when one owner's files cannot be listed", async () => {
    const base = fakeQueue({ [A]: [file(A, 1)], [B]: [file(B, 1)] });
    const { queue, left } = fakeQueue({ [A]: [file(A, 1)], [B]: [file(B, 1)] }, {
      async listOrphans(owner, after, limit) {
        if (owner.userId === A) throw new QueueError("list_orphans");
        return base.queue.listOrphans(owner, after, limit);
      },
    });
    const { run, lines } = lane(queue);
    await run;
    expect(left[B]).toEqual([]);
    expect(left[A]).toEqual([file(A, 1)]);
    expect(lines[0]).toMatchObject({ outcome: "list_failed", removed: 1, owners: 2 });
  });

  it("counts a removal that fails as not removed, and goes on with the next page", async () => {
    const names = Array.from({ length: 4 }, (_, n) => file(A, n));
    let removals = 0;
    const real = fakeQueue({ [A]: names });
    const { queue } = fakeQueue({ [A]: names }, {
      listOrphans: real.queue.listOrphans,
      async removeFiles(owner, paths) {
        if (++removals === 1) throw new QueueError("remove_orphans");
        return real.queue.removeFiles(owner, paths);
      },
    });
    const { run, counts } = lane(queue, { caps: { owners: 20, filesPerOwner: 200, filesPerRun: 500, pageSize: 2 } });
    await run;
    expect(counts).toEqual({ orphansRemoved: 2, orphansNotRemoved: 2 });
    expect(real.left[A]).toEqual(names.slice(0, 2));
  });

  it("counts files storage did not report removed", async () => {
    const { queue } = fakeQueue({ [A]: [file(A, 1), file(A, 2)] }, {
      async removeFiles() {
        return { removed: 1, refused: 0 };
      },
    });
    const { run, counts } = lane(queue);
    await run;
    expect(counts).toEqual({ orphansRemoved: 1, orphansNotRemoved: 1 });
  });

  it("never throws, even when the queue breaks its contract or the logger throws", async () => {
    const broken = {
      orphanOwners: () => Promise.resolve([A]),
      listOrphans: () => {
        throw new Error("not a promise");
      },
      removeFiles: () => Promise.reject(new Error("x")),
    } as unknown as OrphanQueue;
    const counts = { orphansRemoved: 0, orphansNotRemoved: 0 };
    await expect(
      runOrphanLane(
        {
          queue: broken,
          log: () => {
            throw new Error("logger down");
          },
          now: () => 0,
        },
        { open: () => true },
        counts,
      ),
    ).resolves.toBeUndefined();
  });
});

describe("the log line", () => {
  it("holds counts and fixed codes only: no account, no path, no name", async () => {
    const written: string[] = [];
    const { queue } = fakeQueue({ [A]: [file(A, 1), `${A}/x?y.png`], [B]: [file(B, 2)] });
    await runOrphanLane({ queue, log: createWorkerLogger((line) => void written.push(line)), now: () => 0 }, { open: () => true }, { orphansRemoved: 0, orphansNotRemoved: 0 });
    expect(written).toHaveLength(1);
    expect(written[0]).not.toMatch(UUID);
    expect(written[0]).not.toMatch(/\.png|\//);
    expect(JSON.parse(written[0])).toEqual({ source: "worker", event: "orphan_sweep", outcome: "ok", removed: 2, notRemoved: 0, skipped: 1, owners: 2, ms: 0 });
  });
});
