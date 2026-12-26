import { describe, expect, it, vi } from "vitest";

import { backupPingTarget, sendBackupPing } from "./notify";

// The backup's alert, against a mocked fetch: nothing leaves this process.

const BASE = new URL("https://hc-ping.example.com/made-up-check");

function recorder(reply: () => Response | Promise<Response> = () => new Response("OK")) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return reply();
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("the backup's ping", () => {
  it("goes to the check's address on success and to /fail after a failure", () => {
    expect(backupPingTarget(BASE, "success").href).toBe("https://hc-ping.example.com/made-up-check");
    expect(backupPingTarget(BASE, "fail").href).toBe("https://hc-ping.example.com/made-up-check/fail");
    expect(backupPingTarget(new URL("https://hc-ping.example.com/made-up-check/"), "fail").href).toBe("https://hc-ping.example.com/made-up-check/fail");
  });

  it("posts the outcome code alone, refuses redirects and is never cached", async () => {
    const { calls, fetchImpl } = recorder();

    expect(await sendBackupPing(BASE, "fail", "store_error", { fetchImpl })).toBe("ok");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://hc-ping.example.com/made-up-check/fail");
    expect(calls[0].init).toMatchObject({ method: "POST", body: "outcome=store_error", redirect: "error", cache: "no-store" });
  });

  it("sends nothing over http, or with an outcome that is not a code", async () => {
    const { fetchImpl } = recorder();

    expect(await sendBackupPing(new URL("http://hc-ping.example.com/x"), "success", "ok", { fetchImpl })).toBe("failed");
    expect(await sendBackupPing(BASE, "fail", "user 00000000-0000-4000-8000-00000000000a", { fetchImpl })).toBe("failed");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("gives the backup's outcome first, then the trigger check's field on a second line (USE-246)", async () => {
    const { calls, fetchImpl } = recorder();

    const sent: [kind: "success" | "fail", outcome: string, triggers: string][] = [
      ["success", "ok", "ok"],
      ["fail", "ok", "missing:google_identity_allowed"],
      ["fail", "store_error", "ok"],
      ["fail", "store_error", "missing:google_identity_allowed"],
      ["fail", "partial", "changed:google_identity_allowed,items_file_limit"],
      ["fail", "already_done", "missing:a;changed:b"],
      ["fail", "tampered", "unreadable"],
    ];
    for (const [kind, outcome, triggers] of sent) {
      expect(await sendBackupPing(BASE, kind, outcome, { triggers, fetchImpl })).toBe("ok");
      expect(calls.at(-1)!.init?.body).toBe(`outcome=${outcome}\ntriggers=${triggers}`);
      expect(String(calls.at(-1)!.init?.body).split("\n")).toEqual([`outcome=${outcome}`, `triggers=${triggers}`]);
    }
    expect(calls.map((call) => call.url)).toEqual(sent.map(([kind]) => backupPingTarget(BASE, kind).href));
  });

  it("sends today's single line when the run has no field, as before the check", async () => {
    const { calls, fetchImpl } = recorder();

    expect(await sendBackupPing(BASE, "fail", "db_error", { fetchImpl })).toBe("ok");
    expect(await sendBackupPing(BASE, "fail", "config_error", { triggers: undefined, fetchImpl })).toBe("ok");
    expect(calls.map((call) => call.init?.body)).toEqual(["outcome=db_error", "outcome=config_error"]);
  });

  it.each([
    ["a second line", "missing:a\noutcome=ok"],
    ["an equals sign", "missing:a=b"],
    ["capitals", "missing:One_authenticator"],
    ["ok in capitals", "OK"],
    ["an account's id", "missing:a0000000-0000-4000-8000-000000000000"],
    ["a count", "missing:a;accounts=2"],
    ["over 400 characters", `missing:${Array.from({ length: 30 }, () => "a".repeat(20)).join(",")}`],
    ["nothing", ""],
  ])("still pings, with the outcome line alone, when the field holds %s", async (_what, triggers) => {
    const { calls, fetchImpl } = recorder();

    expect(await sendBackupPing(BASE, "fail", "store_error", { triggers, fetchImpl })).toBe("ok");
    expect(calls).toHaveLength(1);
    expect(calls[0].init?.body).toBe("outcome=store_error");
  });

  it("gives the sign-in service's version on a third line, after the trigger check's field (USE-290)", async () => {
    const { calls, fetchImpl } = recorder();

    const sent: [kind: "success" | "fail", outcome: string, triggers: string, signInVersion: string][] = [
      ["fail", "ok", "ok", "moved:v2.200.0->v2.201.0"],
      ["success", "ok", "ok", "moved:v2.200.0->v2.201.0"],
      ["success", "ok", "ok", "ok"],
      ["fail", "store_error", "ok", "moved:v2.200.0->v2.199.0"],
      ["fail", "ok", "missing:one_authenticator", "unreadable"],
      ["fail", "timeout", "unreadable", "not_a_version"],
    ];
    for (const [kind, outcome, triggers, signInVersion] of sent) {
      expect(await sendBackupPing(BASE, kind, outcome, { triggers, signInVersion, fetchImpl })).toBe("ok");
      expect(String(calls.at(-1)!.init?.body).split("\n")).toEqual([`outcome=${outcome}`, `triggers=${triggers}`, `signInVersion=${signInVersion}`]);
    }
    expect(calls.map((call) => call.url)).toEqual(sent.map(([kind]) => backupPingTarget(BASE, kind).href));
  });

  it.each([
    ["a second line", "ok\noutcome=ok"],
    ["a version alone", "v2.201.0"],
    ["the reply's text", '{"version":"v2.201.0","name":"GoTrue"}'],
    ["a pre-release", "moved:v2.200.0->v2.201.0-rc.1"],
    ["markup", "moved:v2.200.0-><b>v2.201.0</b>"],
    ["nothing", ""],
  ])("still pings, without the version line, when the version field holds %s", async (_what, signInVersion) => {
    const { calls, fetchImpl } = recorder();

    expect(await sendBackupPing(BASE, "fail", "store_error", { triggers: "ok", signInVersion, fetchImpl })).toBe("ok");
    expect(calls[0].init?.body).toBe("outcome=store_error\ntriggers=ok");
  });

  it("keeps the version line when the trigger field is dropped, so each line still says which field it is", async () => {
    const { calls, fetchImpl } = recorder();

    expect(await sendBackupPing(BASE, "success", "ok", { triggers: "OK", signInVersion: "ok", fetchImpl })).toBe("ok");
    expect(calls[0].init?.body).toBe("outcome=ok\nsignInVersion=ok");
  });

  it("answers failed, and never throws, when the ping is refused, breaks or takes too long", async () => {
    expect(await sendBackupPing(BASE, "success", "ok", { fetchImpl: recorder(() => new Response("no", { status: 404 })).fetchImpl })).toBe("failed");
    expect(await sendBackupPing(BASE, "success", "ok", { fetchImpl: recorder(() => Promise.reject(new TypeError("network"))).fetchImpl })).toBe("failed");

    let aborted = false;
    const hanging = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    ) as unknown as typeof fetch;
    const started = Date.now();
    expect(await sendBackupPing(BASE, "success", "ok", { fetchImpl: hanging, timeoutMs: 50 })).toBe("failed");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(aborted).toBe(true);
  });
});
