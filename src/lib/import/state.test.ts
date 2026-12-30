import { describe, expect, it } from "vitest";

import {
  batchReducer,
  canRetry,
  classifyChoice,
  continueRoom,
  countsOf,
  entryFor,
  failureLists,
  isUnfinished,
  isUsableType,
  matchChosen,
  MAX_FILES,
  newBatch,
  nextWaiting,
  quarterAnnouncement,
  type Batch,
  type BatchAction,
  type FailReason,
} from "./state";

const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";

function batchOf(count: number): Batch {
  const entries = Array.from({ length: count }, (_, index) => entryFor({ name: `shot ${index}.png`, size: 100 + index, lastModified: 1_700_000_000_000 + index }, `id-${index}`));
  return newBatch(IMPORT, false, 0, entries);
}

const run = (batch: Batch, ...actions: BatchAction[]) => actions.reduce(batchReducer, batch);
const send = (index: number): BatchAction[] => [
  { type: "preparing", index },
  { type: "uploading", index },
];

describe("a running import", () => {
  it("counts saved, left and failed, which always add up to the files chosen", () => {
    const batch = run(batchOf(5), ...send(0), { type: "saved", index: 0 }, ...send(1), { type: "failed", index: 1, reason: "server" }, ...send(2));
    expect(countsOf(batch.entries)).toEqual({ total: 5, saved: 1, left: 3, failed: 1, retryable: 1 });
    expect(batch.phase).toBe("running");
  });

  it("finishes when nothing is left to send", () => {
    const batch = run(batchOf(2), ...send(0), { type: "saved", index: 0 }, ...send(1), { type: "failed", index: 1, reason: "unsupported_type" });
    expect(batch.phase).toBe("finished");
  });

  it("takes files in order, one state at a time", () => {
    let batch = batchOf(3);
    expect(nextWaiting(batch.entries)).toBe(0);
    batch = run(batch, { type: "preparing", index: 0 });
    expect(nextWaiting(batch.entries)).toBe(1);
    // A file that is not being prepared cannot start uploading, and a file can be prepared only once.
    expect(run(batch, { type: "uploading", index: 1 })).toEqual(batch);
    expect(run(batch, { type: "preparing", index: 0 })).toEqual(batch);
  });

  it("puts a file back to wait when it is stopped between steps", () => {
    const batch = run(batchOf(2), { type: "preparing", index: 0 }, { type: "pause" }, { type: "requeue", index: 0 });
    expect(batch.entries[0].state).toBe("waiting");
    expect(batch.phase).toBe("paused");
  });
});

// USE-162: the busy note, said once each time it starts and gone when the import moves again.
describe("Tuckaway is busy", () => {
  it("is noted while running, and stays while lanes send and wait", () => {
    const busy = run(batchOf(3), ...send(0), { type: "busy" });
    expect(busy.busy).toBe(true);
    expect(run(busy, { type: "busy" })).toBe(busy);
    expect(run(busy, ...send(1), { type: "wait" }, { type: "waited" }, { type: "requeue", index: 0 }).busy).toBe(true);
  });

  it("goes when a file is saved or fails, or the import stops", () => {
    const busy = run(batchOf(3), ...send(0), { type: "busy" });
    for (const action of [{ type: "saved", index: 0 }, { type: "failed", index: 0, reason: "server" }, { type: "pause" }, { type: "offline" }, { type: "signed_out" }, { type: "cancel" }] as BatchAction[]) {
      expect(run(busy, action).busy, action.type).toBe(false);
    }
  });

  it("is not noted when the import is not running", () => {
    expect(run(batchOf(2), { type: "pause" }, { type: "busy" }).busy).toBe(false);
  });

  it("starts off", () => {
    expect(batchOf(1).busy).toBe(false);
  });
});

describe("connection losses", () => {
  it("pauses as 'connection lost' after three files in a row lose their connection, and those three wait again", () => {
    let batch = batchOf(10);
    for (const index of [0, 1]) batch = run(batch, ...send(index), { type: "failed", index, reason: "failed" });
    expect(batch.phase).toBe("running");
    expect(countsOf(batch.entries).failed).toBe(2);
    batch = run(batch, ...send(2), { type: "failed", index: 2, reason: "failed" });
    expect(batch.phase).toBe("offline");
    expect(countsOf(batch.entries)).toMatchObject({ failed: 0, left: 10 });
  });

  it("starts the count again after a file is saved, or fails another way", () => {
    let batch = batchOf(10);
    batch = run(batch, ...send(0), { type: "failed", index: 0, reason: "failed" }, ...send(1), { type: "failed", index: 1, reason: "failed" });
    batch = run(batch, ...send(2), { type: "saved", index: 2 });
    batch = run(batch, ...send(3), { type: "failed", index: 3, reason: "failed" }, ...send(4), { type: "failed", index: 4, reason: "server" });
    batch = run(batch, ...send(5), { type: "failed", index: 5, reason: "failed" });
    expect(batch.phase).toBe("running");
    expect(countsOf(batch.entries).failed).toBe(5);
  });

  it("lets a file that loses its connection while paused simply wait", () => {
    const batch = run(batchOf(3), ...send(0), { type: "pause" }, { type: "failed", index: 0, reason: "failed" });
    expect(batch.entries[0]).toMatchObject({ state: "waiting", reason: null });
  });

  it("carries on when the browser is back online, and only then", () => {
    const offline = run(batchOf(3), { type: "offline" });
    expect(offline.phase).toBe("offline");
    expect(run(offline, { type: "online" }).phase).toBe("running");
    // Online does not resume an import the owner paused.
    expect(run(batchOf(3), { type: "pause" }, { type: "online" }).phase).toBe("paused");
    // "Try now" does.
    expect(run(offline, { type: "resume" }).phase).toBe("running");
  });

  it("pauses when the owner leaves an import whose connection is lost, and then waits for 'Resume', not for the connection (USE-149)", () => {
    const left = run(batchOf(3), { type: "offline" }, { type: "pause" });
    expect(left.phase).toBe("paused");
    expect(run(left, { type: "online" }).phase).toBe("paused");
    expect(run(left, { type: "resume" }).phase).toBe("running");
  });
});

describe("pausing, stopping and signing out", () => {
  it("pauses and resumes", () => {
    const paused = run(batchOf(3), { type: "pause" });
    expect(paused.phase).toBe("paused");
    expect(run(paused, { type: "resume" }).phase).toBe("running");
  });

  it("pauses the whole import when the session ends, and the files on their way wait again", () => {
    const batch = run(batchOf(3), ...send(0), { type: "preparing", index: 1 }, { type: "signed_out" });
    expect(batch.phase).toBe("signed_out");
    expect(batch.entries.map((entry) => entry.state)).toEqual(["waiting", "waiting", "waiting"]);
  });

  it("stops for good when the tab is signed in to another account, and records nothing more", () => {
    const stopped = run(batchOf(3), ...send(0), { type: "account_changed" });
    expect(stopped.phase).toBe("account_changed");
    expect(run(stopped, { type: "saved", index: 0 }, { type: "resume" }, { type: "retry" })).toEqual(stopped);
  });

  it("cancels, and still counts a file that was on its way and was saved", () => {
    const batch = run(batchOf(3), ...send(0), { type: "cancel" }, { type: "saved", index: 0 });
    expect(batch.phase).toBe("cancelled");
    expect(countsOf(batch.entries)).toMatchObject({ saved: 1, left: 2 });
  });
});

describe("trying failed files again", () => {
  const reasons: FailReason[] = ["unsupported_type", "too_large", "failed", "server", "refused", "rejected"];

  it("retries connection, server and refused failures, never wrong type, too large or rejected", () => {
    expect(reasons.filter(canRetry)).toEqual(["failed", "server", "refused"]);
  });

  it("sends again only the failed files that can succeed, and leaves saved ones alone", () => {
    let batch = batchOf(6);
    batch = run(batch, ...send(0), { type: "saved", index: 0 });
    reasons.slice(0, 5).forEach((reason, offset) => {
      batch = run(batch, ...send(offset + 1), { type: "failed", index: offset + 1, reason });
    });
    expect(batch.phase).toBe("finished");
    const retried = run(batch, { type: "retry" });
    expect(retried.phase).toBe("running");
    expect(retried.entries.map((entry) => entry.state)).toEqual(["saved", "failed", "failed", "waiting", "waiting", "waiting"]);
    // The same item ids: a retry is the same save.
    expect(retried.entries.map((entry) => entry.itemId)).toEqual(batch.entries.map((entry) => entry.itemId));
  });

  it("lists failures in the order they happened, retryable and permanent apart", () => {
    let batch = batchOf(4);
    batch = run(batch, ...send(2), { type: "failed", index: 2, reason: "server" });
    batch = run(batch, ...send(0), { type: "failed", index: 0, reason: "too_large" });
    batch = run(batch, ...send(1), { type: "failed", index: 1, reason: "refused" });
    expect(failureLists(batch.entries)).toEqual({
      retryable: [
        { index: 2, name: "shot 2.png", reason: "server" },
        { index: 1, name: "shot 1.png", reason: "refused" },
      ],
      permanent: [{ index: 0, name: "shot 0.png", reason: "too_large" }],
    });
  });

  it("treats an import with a retryable failure as unfinished, and one with only permanent failures as finished", () => {
    expect(isUnfinished([{ state: "saved", reason: null }, { state: "failed", reason: "server" }])).toBe(true);
    expect(isUnfinished([{ state: "saved", reason: null }, { state: "failed", reason: "unsupported_type" }])).toBe(false);
    expect(isUnfinished([{ state: "waiting", reason: null }])).toBe(true);
  });
});

describe("choosing files", () => {
  const file = (name: string, type: string) => ({ name, type });

  it("uses the declared type, and the name's ending only when no type is declared", () => {
    expect(isUsableType(file("a.png", "image/png"))).toBe(true);
    expect(isUsableType(file("a.heic", "image/heic"))).toBe(false);
    expect(isUsableType(file("a.png", "image/heic"))).toBe(false);
    expect(isUsableType(file("a.JPEG", ""))).toBe(true);
    expect(isUsableType(file("a.gif", ""))).toBe(false);
  });

  it("counts the usable files and the ones that will be skipped", () => {
    expect(classifyChoice([file("a.png", "image/png"), file("b.heic", "image/heic"), file("c.webp", "image/webp")])).toEqual({ kind: "ok", chosen: 3, usable: [0, 2], unusable: 1 });
  });

  it("refuses a choice with nothing usable, and one of more than 1,000 files", () => {
    expect(classifyChoice([file("b.heic", "image/heic")])).toEqual({ kind: "none_usable", chosen: 1 });
    expect(classifyChoice(Array.from({ length: MAX_FILES + 1 }, () => file("a.png", "image/png")))).toEqual({ kind: "too_many", chosen: MAX_FILES + 1 });
    expect(classifyChoice(Array.from({ length: MAX_FILES }, () => file("a.png", "image/png"))).kind).toBe("ok");
  });
});

describe("matching the same images chosen again", () => {
  const facts = (index: number) => ({ name: `shot ${index}.png`, size: 100 + index, lastModified: 1_700_000_000_000 + index, type: "image/png" });

  it("matches by name, size and last-modified time, skips saved files and finds new ones", () => {
    const batch = run(batchOf(4), ...send(0), { type: "saved", index: 0 });
    const chosen = [facts(3), facts(0), { ...facts(1), size: 1 }, facts(2), { ...facts(9) }];
    const match = matchChosen(batch.entries, chosen);
    expect([...match.toImport]).toEqual([
      [3, 0],
      [2, 3],
    ]);
    expect(match.alreadySaved).toBe(1);
    // A different size is a different file.
    expect(match.extras).toEqual([2, 4]);
    expect(match.matched).toBe(3);
  });

  it("matches each entry once, so a file chosen twice is not imported twice", () => {
    const match = matchChosen(batchOf(1).entries, [facts(0), facts(0)]);
    expect(match.toImport.size).toBe(1);
    expect(match.extras).toEqual([1]);
  });

  it("does not offer a chosen file of an unusable type as new", () => {
    expect(matchChosen(batchOf(1).entries, [{ ...facts(5), type: "image/heic", name: "x.heic" }]).extras).toEqual([]);
  });
});

describe("carrying on keeps an import within 1,000 files (threat 109)", () => {
  const facts = (index: number) => ({ name: `f${index}.png`, size: index + 1, lastModified: index, type: "image/png" });

  it("lets new files join only while the whole batch stays within 1,000", () => {
    const entries = Array.from({ length: 990 }, (_, index) => entryFor(facts(index), `id-${index}`));
    const chosen = [...entries.map((_, index) => facts(index)), ...Array.from({ length: 10 }, (_, index) => facts(5000 + index))];
    expect(continueRoom(entries, matchChosen(entries, chosen))).toEqual({ kept: 990, room: 10, extrasFit: true });
    const more = [...chosen, facts(9999)];
    expect(continueRoom(entries, matchChosen(entries, more))).toEqual({ kept: 990, room: 10, extrasFit: false });
  });

  it("counts saved files and the ones chosen again, not the ones left out", () => {
    const entries = Array.from({ length: 4 }, (_, index) => entryFor(facts(index), `id-${index}`));
    entries[0] = { ...entries[0], state: "saved" };
    // Only file 1 is chosen again; 2 and 3 leave the batch.
    expect(continueRoom(entries, matchChosen(entries, [facts(1)])).kept).toBe(2);
  });
});

describe("quarter announcements", () => {
  const counts = (saved: number, failed = 0) => ({ total: 400, saved, left: 400 - saved - failed, failed, retryable: 0 });

  it("says each quarter once, with failures when there are any", () => {
    expect(quarterAnnouncement(counts(99), { quarter: 0, at: null }, 0)).toBeNull();
    const first = quarterAnnouncement(counts(100, 3), { quarter: 0, at: null }, 1000);
    expect(first?.text).toBe("100 of 400 saved. 3 couldn't be imported.");
    expect(quarterAnnouncement(counts(150), first!.memory, 60_000)).toBeNull();
  });

  it("skips a quarter reached within 30 seconds of the last one", () => {
    const first = quarterAnnouncement(counts(100), { quarter: 0, at: null }, 0)!;
    const skipped = quarterAnnouncement(counts(200), first.memory, 10_000)!;
    expect(skipped.text).toBe("");
    expect(skipped.memory).toEqual({ quarter: 2, at: 0 });
    expect(quarterAnnouncement(counts(300), skipped.memory, 31_000)?.text).toBe("300 of 400 saved.");
  });

  it("writes the numbers as the screen does", () => {
    const large = { total: 1000, saved: 250, left: 750, failed: 0, retryable: 0 };
    expect(quarterAnnouncement(large, { quarter: 0, at: null }, 0)?.text).toBe("250 of 1,000 saved.");
  });

  it("never announces 100%: the finish has its own words", () => {
    expect(quarterAnnouncement(counts(400), { quarter: 3, at: 0 }, 100_000)).toBeNull();
  });
});

// USE-54: turning "Don't analyze new items" on stops a batch that started analyzed.
describe("analysis stopped by the setting", () => {
  it("is not so when the batch starts, and is once, from any phase, for a batch that started analyzed", () => {
    const started = batchOf(3);
    expect(started.analysisStopped).toBe(false);
    for (const phase of [started, run(started, { type: "pause" }), run(started, { type: "cancel" }), run(started, { type: "offline" })]) {
      const stopped = run(phase, { type: "analysis_stopped" });
      expect(stopped.analysisStopped).toBe(true);
      // Nothing else changes: the files go on being saved.
      expect({ ...stopped, analysisStopped: false }).toEqual(phase);
      expect(run(stopped, { type: "analysis_stopped" })).toBe(stopped);
    }
  });

  it("never applies to a batch that started as don't analyze, or to another account's tab", () => {
    const quiet = newBatch(IMPORT, true, 0, batchOf(2).entries);
    expect(run(quiet, { type: "analysis_stopped" })).toBe(quiet);
    expect(newBatch(IMPORT, true, 0, [], true).analysisStopped).toBe(false);
    const elsewhere = run(batchOf(2), { type: "account_changed" });
    expect(run(elsewhere, { type: "analysis_stopped" })).toBe(elsewhere);
  });

  it("carries on when an import that was stopped is continued", () => {
    expect(newBatch(IMPORT, false, 0, [], true).analysisStopped).toBe(true);
    expect(newBatch(IMPORT, false, 0, []).analysisStopped).toBe(false);
  });
});

describe("an import the account's limits cut short (USE-102)", () => {
  const DAILY = { outcome: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" } as const;
  const ITEMS = { outcome: "item_limit", limit: 500 } as const;
  const planned = (count: number, room: number) => newBatch(IMPORT, false, 0, batchOf(count).entries, false, { room, stop: DAILY });

  it("holds back what does not fit, in the import's order, and counts it as left", () => {
    const batch = planned(5, 2);
    expect(batch.entries.map((entry) => entry.state)).toEqual(["waiting", "waiting", "held", "held", "held"]);
    expect(countsOf(batch.entries)).toMatchObject({ total: 5, left: 5 });
    expect(nextWaiting(batch.entries)).toBe(0);
  });

  it("gives the room to files still to send, not to those already saved", () => {
    const entries = batchOf(4).entries.map((entry, index) => (index === 0 ? { ...entry, state: "saved" as const } : entry));
    expect(newBatch(IMPORT, false, 0, entries, false, { room: 1, stop: DAILY }).entries.map((entry) => entry.state)).toEqual(["saved", "waiting", "held", "held"]);
  });

  it("stops at the planned limit once the files that fit are done, not 'finished'", () => {
    const batch = run(planned(3, 1), ...send(0), { type: "saved", index: 0 });
    expect(batch.phase).toBe("limited");
    expect(batch.limit).toEqual(DAILY);
  });

  it("finishes as usual when nothing is held", () => {
    const batch = run(planned(1, 1), ...send(0), { type: "saved", index: 0 });
    expect(batch.phase).toBe("finished");
    expect(batch.limit).toBeNull();
  });

  it("stops part of the way at a refusal: the file waits again, nothing fails, and the first limit met is named", () => {
    const batch = run(batchOf(4), ...send(0), ...send(1), { type: "limit", index: 0, stop: ITEMS }, { type: "limit", index: 1, stop: DAILY });
    expect(batch.phase).toBe("limited");
    expect(batch.limit).toEqual(ITEMS);
    expect(batch.entries.slice(0, 2).map((entry) => entry.state)).toEqual(["waiting", "waiting"]);
    expect(countsOf(batch.entries)).toMatchObject({ saved: 0, failed: 0, left: 4 });
    // A save already on its way that is then confirmed still counts.
    expect(countsOf(run(batch, { type: "saved", index: 1 }).entries).saved).toBe(1);
  });

  it("is not cancelled, signed out or retried once limited, and leaves a cancelled import as it was", () => {
    const limited = run(batchOf(2), ...send(0), { type: "limit", index: 0, stop: DAILY });
    for (const type of ["cancel", "signed_out", "retry", "pause", "resume"] as const) expect(run(limited, { type }).phase).toBe("limited");
    const cancelled = run(batchOf(2), ...send(0), { type: "cancel" }, { type: "limit", index: 0, stop: DAILY });
    expect(cancelled.phase).toBe("cancelled");
  });

  it("is still unfinished on the device, held files included, so it can be carried on", () => {
    expect(isUnfinished(planned(3, 1).entries.map((entry, index) => (index === 0 ? { ...entry, state: "saved" as const } : entry)))).toBe(true);
    expect(isUnfinished([{ state: "held", reason: null }])).toBe(true);
  });
});

describe("today's room for imports, kept for the end's words (USE-189)", () => {
  const CAP = { outcome: "import_cap", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" } as const;
  const DAY = { perDay: 50, cap: 40, keptFits: true, fillsCap: true, resetsAt: "2026-12-10T00:00:00.000Z" };

  it("is none unless the page planned with it", () => {
    expect(batchOf(2).day).toBeNull();
    expect(newBatch(IMPORT, false, 0, batchOf(2).entries, false, null, DAY).day).toEqual(DAY);
  });

  it("stays through the import, to Finished, a stop at the cap and a try again", () => {
    const start = newBatch(IMPORT, false, 0, batchOf(3).entries, false, null, DAY);
    const finished = run(start, ...send(0), { type: "saved", index: 0 }, ...send(1), { type: "saved", index: 1 }, ...send(2), { type: "failed", index: 2, reason: "server" });
    expect(finished).toMatchObject({ phase: "finished", day: DAY });
    const again = run(finished, { type: "retry" }, ...send(2), { type: "limit", index: 2, stop: CAP });
    expect(again).toMatchObject({ phase: "limited", limit: CAP, day: DAY });
  });
});

describe("what the device's record holds, taken in before an import is carried on (USE-155)", () => {
  const ids = (batch: Batch, ...indexes: number[]) => new Set(indexes.map((index) => batch.entries[index].itemId));

  it("saves what another tab saved, also an image that failed here, and takes nothing back", () => {
    const paused = run(batchOf(5), ...send(0), { type: "saved", index: 0 }, ...send(1), { type: "failed", index: 1, reason: "server" }, { type: "pause" });
    const taken = run(paused, { type: "recorded", saved: ids(paused, 1, 2, 3) });
    expect(taken.entries.map((entry) => entry.state)).toEqual(["saved", "saved", "saved", "saved", "waiting"]);
    expect(taken.entries[1]).toMatchObject({ reason: null, failedOrder: null });
    expect(taken.phase).toBe("paused");
    expect(run(taken, { type: "resume" }).phase).toBe("running");
  });

  it("changes nothing when the record holds no more than the page, or names an image it doesn't have", () => {
    const paused = run(batchOf(2), ...send(0), { type: "saved", index: 0 }, { type: "pause" });
    expect(run(paused, { type: "recorded", saved: ids(paused, 0) })).toBe(paused);
    expect(run(paused, { type: "recorded", saved: new Set(["not-one-of-them"]) })).toBe(paused);
  });

  it("is finished at Resume when the two between them saved everything", () => {
    const paused = run(batchOf(2), ...send(0), { type: "saved", index: 0 }, { type: "pause" });
    expect(run(paused, { type: "recorded", saved: ids(paused, 1) }, { type: "resume" })).toMatchObject({ phase: "finished" });
  });
});
