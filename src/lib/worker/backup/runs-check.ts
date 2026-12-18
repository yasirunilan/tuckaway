import { snapshotStamp } from "./manifest";
import type { ListedVersion } from "./store";

// The tamper check under runs/ (USE-47, decision 162): an alarm, never a
// repair. Each snapshot pass lists every version there and looks at those
// uploaded or hidden lately for what no run makes. Nothing under runs/ is
// hidden, deleted or uploaded again because of it: the real snapshots are
// locked for 30 days, and a restore uses only one whose proof checks with the
// main key, whatever else is there. What it can't see is a well-formed name
// uploaded at a plausible time; the proof stops that one, at restore.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const RUNS_CHECK = {
  /**
   * Versions uploaded or hidden this long ago or less are looked at. Two
   * snapshot passes can be up to 32 hours apart before the alert says so (a
   * day, and 8 hours' grace), so 36 leaves nothing between two passes unseen,
   * with room for the clocks; one event may be reported twice.
   */
  windowMs: 36 * 60 * MINUTE,
  /** A stamp further ahead of the run's clock than this. */
  aheadMs: 2 * MINUTE,
  /** An upload further than this before its stamp, or than `lateMs` after it. A run uploads its snapshot within seconds. */
  earlyMs: 2 * MINUTE,
  lateMs: 10 * MINUTE,
  /** A snapshot hidden younger than this: the lifecycle rule hides one at 30 days. */
  hiddenBeforeMs: 29 * DAY,
} as const;

/**
 * What the check finds, as fixed codes: more versions than one listing reads,
 * a name that isn't a snapshot's, a stamp ahead of the clock, an upload long
 * before or after its stamp, a second upload of a name with other contents,
 * and a snapshot hidden before its 30 days.
 */
export const RUNS_ALARMS = ["runs_too_many", "runs_bad_name", "runs_stamp_ahead", "runs_upload_time", "runs_replaced", "runs_hidden_early"] as const;
export type RunsAlarm = (typeof RUNS_ALARMS)[number];

/** The alarms a listing of runs/ raises at `now`, in a fixed order, each once. Empty when it holds only what runs make. */
export function runsAlarms(listing: { versions: readonly ListedVersion[]; complete: boolean }, now: number): RunsAlarm[] {
  const found = new Set<RunsAlarm>();
  if (!listing.complete) found.add("runs_too_many");
  const byName = new Map<string, ListedVersion[]>();
  for (const version of listing.versions) {
    const versions = byName.get(version.name);
    if (versions) versions.push(version);
    else byName.set(version.name, [version]);
  }
  for (const [name, versions] of byName) {
    const recent = versions.filter((version) => version.uploadedAt >= now - RUNS_CHECK.windowMs);
    if (recent.length === 0) continue;
    const stamp = snapshotStamp(name);
    if (stamp === null) {
      found.add("runs_bad_name");
      continue;
    }
    if (stamp > now + RUNS_CHECK.aheadMs) found.add("runs_stamp_ahead");
    for (const version of recent) {
      if (version.action === "upload" && (version.uploadedAt < stamp - RUNS_CHECK.earlyMs || version.uploadedAt > stamp + RUNS_CHECK.lateMs)) found.add("runs_upload_time");
      if (version.action === "hide" && version.uploadedAt - stamp < RUNS_CHECK.hiddenBeforeMs) found.add("runs_hidden_early");
    }
    // A retried upload stores the same bytes again: the same SHA-1. Anything else is someone else's.
    const uploads = versions.filter((version) => version.action === "upload");
    if (uploads.length > 1 && recent.some((version) => version.action === "upload") && uploads.some((version) => version.sha1 === null || version.sha1 !== uploads[0].sha1)) {
      found.add("runs_replaced");
    }
  }
  return RUNS_ALARMS.filter((alarm) => found.has(alarm));
}
