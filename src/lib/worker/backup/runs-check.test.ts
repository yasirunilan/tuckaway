import { describe, expect, it } from "vitest";

import { snapshotName } from "./manifest";
import { RUNS_CHECK, runsAlarms } from "./runs-check";
import type { ListedVersion } from "./store";

// The check under runs/ on its own: what it flags, and where each limit lies.
// The run's side (an alarm that changes nothing there) is run.test.ts.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 19, 3, 0);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

let next = 0;
const upload = (name: string, uploadedAt: number, sha1: string | null = SHA_A): ListedVersion => ({ versionId: `4_z${++next}`, name, action: "upload", size: 100, sha1, uploadedAt });
const hide = (name: string, uploadedAt: number): ListedVersion => ({ versionId: `4_z${++next}`, name, action: "hide", size: 0, sha1: null, uploadedAt });
const named = (at: number) => snapshotName(new Date(at));
const check = (versions: ListedVersion[], complete = true) => runsAlarms({ versions, complete }, NOW);

describe("the check under runs/", () => {
  it("finds nothing in a run's own snapshots, a retried upload, or the lifecycle's hide", () => {
    const yesterday = NOW - DAY;
    const old = NOW - 30 * DAY - 2 * 60 * MINUTE;
    expect(
      check([
        upload(named(yesterday), yesterday + 20_000),
        upload(named(NOW - 6 * 60 * MINUTE), NOW - 6 * 60 * MINUTE + 5_000),
        upload(named(NOW - 6 * 60 * MINUTE), NOW - 6 * 60 * MINUTE + 9_000),
        upload(named(old), old + 3_000),
        hide(named(old), old + 30 * DAY),
      ]),
    ).toEqual([]);
  });

  it("finds a name that isn't a snapshot's, a stamp ahead, an upload long before or after its stamp, other contents, and an early hide", () => {
    expect(check([upload("runs/latest.age", NOW - MINUTE)])).toEqual(["runs_bad_name"]);
    expect(check([upload("runs/20261219T030000Z.age.age", NOW - MINUTE)])).toEqual(["runs_bad_name"]);
    expect(check([upload(named(NOW + 3 * MINUTE), NOW + 3 * MINUTE)])).toEqual(["runs_stamp_ahead"]);
    expect(check([upload(named(NOW), NOW - 3 * MINUTE)])).toEqual(["runs_upload_time"]);
    expect(check([upload(named(NOW - 20 * MINUTE), NOW - 9 * MINUTE)])).toEqual(["runs_upload_time"]);
    expect(check([upload(named(NOW - DAY), NOW - DAY), upload(named(NOW - DAY), NOW - MINUTE + 0, SHA_B)])).toEqual(["runs_upload_time", "runs_replaced"]);
    expect(check([upload(named(NOW - DAY), NOW - DAY), hide(named(NOW - DAY), NOW - MINUTE)])).toEqual(["runs_hidden_early"]);
    expect(check([upload(named(NOW - MINUTE), NOW - MINUTE)], false)).toEqual(["runs_too_many"]);
  });

  it("takes a second upload with no SHA-1 for other contents", () => {
    const at = NOW - 60 * MINUTE;
    expect(check([upload(named(at), at, null), upload(named(at), at + MINUTE, null)])).toEqual(["runs_replaced"]);
  });

  it("draws each line where the plan does", () => {
    // Two minutes ahead, or before the stamp, and ten after it, are still a run's.
    expect(check([upload(named(NOW + 2 * MINUTE), NOW)])).toEqual([]);
    expect(check([upload(named(NOW - 10 * MINUTE), NOW)])).toEqual([]);
    // A snapshot hidden at 29 days is the lifecycle's; a day younger is not.
    const stamp = NOW - 29 * DAY - MINUTE;
    expect(check([upload(named(stamp), stamp), hide(named(stamp), stamp + RUNS_CHECK.hiddenBeforeMs)])).toEqual([]);
    expect(check([upload(named(stamp), stamp), hide(named(stamp), stamp + RUNS_CHECK.hiddenBeforeMs - 1)])).toEqual(["runs_hidden_early"]);
  });

  it("looks only at the last 36 hours: what was done before them is missed, as the plan says", () => {
    expect(RUNS_CHECK.windowMs).toBe(36 * 60 * MINUTE);
    const before = NOW - RUNS_CHECK.windowMs - MINUTE;
    expect(check([upload("runs/latest.age", before), upload(named(NOW - 3 * DAY), before, SHA_B), hide(named(NOW - 3 * DAY), before)])).toEqual([]);
    expect(check([upload("runs/latest.age", NOW - RUNS_CHECK.windowMs)])).toEqual(["runs_bad_name"]);
  });

  it("finds a hide marker 30 hours old, from before the pass a day ago: the alert lets passes be 32 hours apart", () => {
    const stamp = NOW - 3 * DAY;
    expect(check([upload(named(stamp), stamp), hide(named(stamp), NOW - 30 * 60 * MINUTE)])).toEqual(["runs_hidden_early"]);
  });
});
