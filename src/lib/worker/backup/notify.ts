// The backup's dead-man's switch (USE-47, decision 68): a Healthchecks.io
// check with a period of a day and a grace of 8 hours. A run pings it when a
// daily snapshot is written, and pings `<address>/fail` after any failure, so
// Healthchecks emails the owner at once on a failure, and when a day passes
// without a snapshot (threat 143).
//
// The address comes from a setting, never from a person (trust boundary 3,
// like the capacity ping), so it needs no safe fetcher. Redirects are
// refused, it gives up after 5 seconds, and the body is the backup's own
// outcome code, then, once the run has it, the trigger check's field on a
// second line (USE-246): `ok`, names from the code's own list, or a fixed
// code. Nothing about any account, not even a count. Healthchecks' alert
// email shows the body, the backup's result first. A ping that fails is
// ignored and never fails the run.

import { isTriggersField } from "./triggers";

export const PING_TIMEOUT_MS = 5_000;

export type PingKind = "success" | "fail";

/** The address for this ping. Healthchecks takes `/fail` after the check's own path. */
export function backupPingTarget(base: URL, kind: PingKind): URL {
  const target = new URL(base.href);
  if (kind === "fail") target.pathname = `${target.pathname.replace(/\/+$/, "")}/fail`;
  return target;
}

export type PingOptions = {
  /** The trigger check's field. Sent as the body's second line only in its fixed form; otherwise the ping goes with the outcome alone. */
  triggers?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/** Sends one ping. Never throws: a ping that fails or takes too long is `failed`. */
export async function sendBackupPing(base: URL, kind: PingKind, outcome: string, { triggers, fetchImpl = fetch, timeoutMs = PING_TIMEOUT_MS }: PingOptions = {}): Promise<"ok" | "failed"> {
  if (base.protocol !== "https:" || !/^[a-z_]{1,40}$/.test(outcome)) return "failed";
  const body = isTriggersField(triggers) ? `outcome=${outcome}\ntriggers=${triggers}` : `outcome=${outcome}`;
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
        body,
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
