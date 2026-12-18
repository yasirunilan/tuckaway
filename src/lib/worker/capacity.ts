import { FREE_LIMITS, OTHER_EGRESS_PERCENT } from "@/lib/capacity/limits";
import type { CapacityReport, PingOutcome } from "@/lib/capacity/ping";
import type { CapacitySettings } from "@/lib/capacity/settings";

import type { WorkerLogger } from "./log";
import type { CapacityQueue } from "./queue";

// The capacity check (USE-108, decision 140, threat 235). On every scheduled
// run, one database call measures the database's size, the stored files and
// an estimate of this billing cycle's egress. When any of them is at or over
// the set share of its free limit, the database closes sign-ups, and they
// stay closed until the owner reopens them: nothing here or in the database
// opens them again. Then one ping tells the owner's Healthchecks.io check
// whether all is well, and a failed ping is all the owner needs to hear.
//
// It runs on scheduled runs only, whatever the AI's state and the run's
// window: it is two calls, each with its own time limit. A failed check or
// ping never fails the run. Its one log line holds percentages and codes:
// never a size, an address or an account.
//
// The same database call also removes sign-in email records over 40 days
// old (USE-99, 20261218100000_sign_in_emails_sweep.sql), so the privacy
// policy's 40 days hold even when no email is sent. Nothing here changes for it.

export type CapacityPing = (base: URL, report: CapacityReport) => Promise<PingOutcome>;

export type CapacityLaneDeps = {
  queue: CapacityQueue;
  settings: CapacitySettings;
  ping: CapacityPing;
  log: WorkerLogger;
  now: () => number;
};

// Said once per process, so a blank or wrong address is seen without a line
// on every run.
let pingSettingReported = false;

/** Tests only: the next blank or wrong ping address is reported again. */
export function resetCapacityReport(): void {
  pingSettingReported = false;
}

/** One run's capacity check and warning. Writes one log line, never throws. */
export async function runCapacityLane(deps: CapacityLaneDeps): Promise<void> {
  const started = deps.now();
  const { settings } = deps;
  let outcome: "ok" | "check_failed" | "setting_wrong" = "ok";
  let report: CapacityReport = "failed";

  if (settings.share === "wrong") {
    outcome = "setting_wrong";
  } else {
    try {
      report = await deps.queue.checkCapacity({
        share: settings.share,
        dbLimit: FREE_LIMITS.databaseBytes,
        storageLimit: FREE_LIMITS.storageBytes,
        egressLimit: FREE_LIMITS.egressBytes,
        otherPercent: OTHER_EGRESS_PERCENT,
      });
    } catch {
      outcome = "check_failed";
    }
  }

  let ping: PingOutcome | "off" | "setting_wrong";
  if (settings.ping instanceof URL) {
    try {
      ping = await deps.ping(settings.ping, report);
    } catch {
      ping = "failed";
    }
  } else {
    ping = settings.ping === "unset" ? "off" : "setting_wrong";
    if (!pingSettingReported) {
      pingSettingReported = true;
      try {
        deps.log({ event: "capacity_ping", outcome: ping === "off" ? "not_set" : "setting_wrong" });
      } catch {
        // A logger that throws must not break the run.
      }
    }
  }

  try {
    deps.log({
      event: "capacity",
      outcome,
      ...(report === "failed" ? {} : { db: report.db, storage: report.storage, egress: report.egress, closed: report.closed }),
      ping,
      ms: deps.now() - started,
    });
  } catch {
    // A logger that throws must not break the run.
  }
}
