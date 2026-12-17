import "server-only";

// The capacity warning (USE-108, decision 140): one ping to the deployer's
// Healthchecks.io check on every scheduled run. The plain address when every
// measure is under the share; `<address>/fail` when one is over, sign-ups
// are already closed, or the check could not be made. Healthchecks emails
// the owner when the check goes from up to down, and also when pings stop
// coming, which is what a paused deployment looks like (threats 94 and 96).
//
// The only fetch of this module. The address comes from a setting, never
// from a person (trust boundary 3, like the AI Gateway's), so it needs no
// safe fetcher. Redirects are refused, it gives up after 5 seconds, and the
// body holds percentages only: no id, address or count of accounts.

export const PING_TIMEOUT_MS = 5_000;

/** What the check found, in whole percents of each limit, or `failed` when there are no numbers. */
export type CapacityReport = { db: number; storage: number; egress: number; closed: boolean } | "failed";

/** The ping's body: a fixed form, numbers only. */
export function pingBody(report: CapacityReport): string {
  if (report === "failed") return "check=failed";
  const whole = (n: number) => String(Math.max(0, Math.floor(n)));
  return `db=${whole(report.db)} storage=${whole(report.storage)} egress=${whole(report.egress)} closed=${report.closed ? "yes" : "no"}`;
}

/** Whether this report is a failure to Healthchecks: over, closed, or not measured. */
export function isFailure(report: CapacityReport): boolean {
  return report === "failed" || report.closed;
}

/** The address to ping for this report. Healthchecks takes `/fail` after the check's own path. */
export function pingTarget(base: URL, report: CapacityReport): URL {
  const target = new URL(base.href);
  if (isFailure(report)) target.pathname = `${target.pathname.replace(/\/+$/, "")}/fail`;
  return target;
}

export type PingOutcome = "ok" | "failed";

/** Sends one ping. Never throws: a ping that fails or takes too long is `failed`. */
export async function sendCapacityPing(base: URL, report: CapacityReport, fetchImpl: typeof fetch = fetch, timeoutMs = PING_TIMEOUT_MS): Promise<PingOutcome> {
  if (base.protocol !== "https:") return "failed";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The race also covers a connection that ignores the signal, so a run is
  // never held past the timeout by its warning.
  const deadline = new Promise<"failed">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("failed");
    }, timeoutMs);
  });
  const send = async (): Promise<PingOutcome> => {
    try {
      const response = await fetchImpl(pingTarget(base, report), {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: pingBody(report),
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
      // The reply's body is not read: only whether it was taken.
      await response.body?.cancel().catch(() => {});
      return response.ok ? "ok" : "failed";
    } catch {
      return "failed";
    }
  };
  try {
    return await Promise.race([send(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
