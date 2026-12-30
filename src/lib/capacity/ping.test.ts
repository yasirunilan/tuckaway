import { describe, expect, it } from "vitest";

import { pingBody, pingTarget, sendCapacityPing, type CapacityReport } from "./ping";

// The capacity warning's one fetch (USE-108). Nothing here reaches the network.

const BASE = new URL("https://hc-ping.example.com/0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11");
const UNDER: CapacityReport = { db: 41, storage: 12, egress: 63, closed: false };
const CLOSED: CapacityReport = { db: 41, storage: 81, egress: 63, closed: true };

type Sent = { url: string; init: RequestInit | undefined };

function recorder(answer: () => Response | Promise<Response> = () => new Response("OK")) {
  const sent: Sent[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    sent.push({ url: input instanceof URL ? input.href : String(input), init });
    return answer();
  };
  return { sent, fetchImpl };
}

describe("the ping's body", () => {
  it("holds the three percentages and whether sign-ups are closed, in a fixed form", () => {
    expect(pingBody(UNDER)).toBe("db=41 storage=12 egress=63 closed=no");
    expect(pingBody(CLOSED)).toBe("db=41 storage=81 egress=63 closed=yes");
    expect(pingBody("failed")).toBe("check=failed");
    expect(pingBody({ db: 12.9, storage: -3, egress: 140, closed: false })).toBe("db=12 storage=0 egress=140 closed=no");
  });
});

describe("where the ping goes", () => {
  it("is the plain address when all is under the share, and /fail when closed or not measured", () => {
    expect(pingTarget(BASE, UNDER).href).toBe(BASE.href);
    expect(pingTarget(BASE, CLOSED).href).toBe(`${BASE.href}/fail`);
    expect(pingTarget(BASE, "failed").href).toBe(`${BASE.href}/fail`);
    expect(pingTarget(new URL(`${BASE.href}/`), "failed").href).toBe(`${BASE.href}/fail`);
    // The base is not changed.
    expect(BASE.href).not.toContain("fail");
  });
});

describe("sending the ping", () => {
  it("posts the body once, refuses redirects and asks for no caching", async () => {
    const { sent, fetchImpl } = recorder();
    expect(await sendCapacityPing(BASE, CLOSED, fetchImpl)).toBe("ok");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${BASE.href}/fail`);
    expect(sent[0].init).toMatchObject({ method: "POST", body: "db=41 storage=81 egress=63 closed=yes", redirect: "error", cache: "no-store" });
    expect(sent[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("is failed for an answer that is not 2xx, a redirect refused, or a fetch that throws", async () => {
    expect(await sendCapacityPing(BASE, UNDER, recorder(() => new Response("no", { status: 404 })).fetchImpl)).toBe("failed");
    expect(await sendCapacityPing(BASE, UNDER, recorder(() => Response.redirect("https://elsewhere.example.com/", 302)).fetchImpl)).toBe("failed");
    expect(
      await sendCapacityPing(
        BASE,
        UNDER,
        recorder(() => {
          throw new TypeError("fetch failed: redirect mode is set to error");
        }).fetchImpl,
      ),
    ).toBe("failed");
  });

  it("sends nothing to an address that is not https", async () => {
    const { sent, fetchImpl } = recorder();
    expect(await sendCapacityPing(new URL("http://hc-ping.example.com/abc"), UNDER, fetchImpl)).toBe("failed");
    expect(sent).toEqual([]);
  });

  it("gives up after its timeout, even when the fetch ignores the signal", async () => {
    const never: typeof fetch = () => new Promise<Response>(() => {});
    const started = Date.now();
    expect(await sendCapacityPing(BASE, UNDER, never, 50)).toBe("failed");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  // Its own limit is part of the test: with the 20 ms ignored, the request would
  // still be aborted, after its usual 5 seconds (USE-234).
  it("aborts the request at the timeout", async () => {
    let aborted = false;
    const slow: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("aborted", "AbortError"));
        });
      });
    expect(await sendCapacityPing(BASE, UNDER, slow, 20)).toBe("failed");
    expect(aborted).toBe(true);
  }, 3_000);
});
