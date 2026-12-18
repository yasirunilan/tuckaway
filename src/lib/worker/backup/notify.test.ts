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

    expect(await sendBackupPing(BASE, "fail", "store_error", fetchImpl)).toBe("ok");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://hc-ping.example.com/made-up-check/fail");
    expect(calls[0].init).toMatchObject({ method: "POST", body: "outcome=store_error", redirect: "error", cache: "no-store" });
  });

  it("sends nothing over http, or with an outcome that is not a code", async () => {
    const { fetchImpl } = recorder();

    expect(await sendBackupPing(new URL("http://hc-ping.example.com/x"), "success", "ok", fetchImpl)).toBe("failed");
    expect(await sendBackupPing(BASE, "fail", "user 00000000-0000-4000-8000-00000000000a", fetchImpl)).toBe("failed");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers failed, and never throws, when the ping is refused, breaks or takes too long", async () => {
    expect(await sendBackupPing(BASE, "success", "ok", recorder(() => new Response("no", { status: 404 })).fetchImpl)).toBe("failed");
    expect(await sendBackupPing(BASE, "success", "ok", recorder(() => Promise.reject(new TypeError("network"))).fetchImpl)).toBe("failed");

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
    expect(await sendBackupPing(BASE, "success", "ok", hanging, 50)).toBe("failed");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(aborted).toBe(true);
  });
});
