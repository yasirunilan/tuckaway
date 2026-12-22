// The backup's dead-man's switch (USE-47, decision 68): a Healthchecks.io
// check with a period of a day and a grace of 8 hours. A run pings it when a
// daily snapshot is written, and pings `<address>/fail` after any failure, so
// Healthchecks emails the owner at once on a failure, and when a day passes
// without a snapshot (threat 143).
//
// The address comes from a setting, never from a person (trust boundary 3,
// like the capacity ping), so it needs no safe fetcher. Redirects are
// refused, it gives up after 5 seconds, and the body is the run's outcome
// code alone: nothing about any account. A ping that fails is ignored and
// never fails the run.

export const PING_TIMEOUT_MS = 5_000;

export type PingKind = "success" | "fail";

/** The address for this ping. Healthchecks takes `/fail` after the check's own path. */
export function backupPingTarget(base: URL, kind: PingKind): URL {
  const target = new URL(base.href);
  if (kind === "fail") target.pathname = `${target.pathname.replace(/\/+$/, "")}/fail`;
  return target;
}

/** Sends one ping. Never throws: a ping that fails or takes too long is `failed`. */
export async function sendBackupPing(base: URL, kind: PingKind, outcome: string, fetchImpl: typeof fetch = fetch, timeoutMs = PING_TIMEOUT_MS): Promise<"ok" | "failed"> {
  if (base.protocol !== "https:" || !/^[a-z_]{1,40}$/.test(outcome)) return "failed";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"failed">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("failed");
    }, timeoutMs);
  });
  const send = async (): Promise<"ok" | "failed"> => {
    try {
      const response = await fetchImpl(backupPingTarget(base, kind), {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: `outcome=${outcome}`,
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      });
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
