import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearSeqNow, endedSeqNow, lastSent, observe, requestSent, resetSpell, subscribeSpell, watchAnswers } from "./busy-spell";
import { sessionBusyActionResponse, sessionBusyResponse } from "./session-busy";

// USE-226: the busy spells as the tab sees them, for the thumbnails' one more
// try (docs/DESIGN.md "Tuckaway is busy in the other places", sections 4 and
// 8.5).

/** As the browser hands back an answer from this app's own address. */
function sameOrigin(response: Response, type: ResponseType = "basic"): Response {
  return Object.defineProperty(response, "type", { value: type });
}
const clear = () => sameOrigin(new Response("{}", { status: 200 }));
const busy = () => sameOrigin(sessionBusyResponse());
const numbers = () => ({ sent: lastSent(), clear: clearSeqNow(), ended: endedSeqNow() });

beforeEach(() => {
  resetSpell();
});

describe("the spell", () => {
  it("starts with no request and no answer", () => {
    expect(numbers()).toEqual({ sent: 0, clear: 0, ended: 0 });
  });

  it("moves the busy number on X-Tuckaway-Busy: 1 alone, whatever the status, and the clear number on any other answer", () => {
    const first = requestSent();
    observe(first, sameOrigin(sessionBusyActionResponse()));
    expect(numbers()).toEqual({ sent: 1, clear: 0, ended: 0 });
    // A plain 503 isn't busy: the spell is over.
    const second = requestSent();
    observe(second, sameOrigin(Response.json({ error: "unavailable" }, { status: 503 })));
    expect(numbers()).toEqual({ sent: 2, clear: 2, ended: 1 });
  });

  it("ends a spell only at an answer to a request sent after the one answered busy, in whatever order the answers come", () => {
    const early = requestSent();
    const seen = requestSent();
    observe(seen, busy());
    // Sent before the busy one: no news of the spell's end.
    observe(early, clear());
    expect(numbers()).toEqual({ sent: 2, clear: 1, ended: 0 });
    const later = requestSent();
    observe(later, clear());
    expect(numbers()).toEqual({ sent: 3, clear: 3, ended: 2 });
    // A busy answer to an earlier request, come late: that spell had ended too.
    const before = requestSent();
    const after = requestSent();
    observe(after, clear());
    observe(before, busy());
    expect(numbers()).toEqual({ sent: 5, clear: 5, ended: 4 });
  });

  it("keeps the last ended spell when the next one starts, so nothing drawn again is taken away", () => {
    observe(requestSent(), busy());
    observe(requestSent(), clear());
    expect(endedSeqNow()).toBe(1);
    observe(requestSent(), busy());
    expect(endedSeqNow()).toBe(1);
    observe(requestSent(), clear());
    expect(endedSeqNow()).toBe(3);
  });

  it("moves nothing on an answer from another address, header or not", () => {
    for (const type of ["cors", "opaque", "default"] as const) {
      observe(requestSent(), sameOrigin(sessionBusyResponse(), type));
      observe(requestSent(), sameOrigin(new Response("{}"), type));
    }
    expect(numbers()).toEqual({ sent: 6, clear: 0, ended: 0 });
  });

  it("tells its listeners only when a thumbnail could draw again", () => {
    const heard = vi.fn();
    const stop = subscribeSpell(heard);
    observe(requestSent(), busy());
    expect(heard).not.toHaveBeenCalled();
    const answered = requestSent();
    observe(answered, clear());
    observe(answered, clear());
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    observe(requestSent(), clear());
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe("watchAnswers", () => {
  it("is what a later look-up of fetch finds, as the router's and server actions' requests make", async () => {
    const target = { fetch: vi.fn<typeof fetch>(async () => clear()) };
    const original = target.fetch;
    watchAnswers(target);
    const later = target.fetch;
    expect(later).not.toBe(original);
    await later("/api/items", { headers: { accept: "application/json" } });
    expect(original).toHaveBeenCalledWith("/api/items", { headers: { accept: "application/json" } });
    expect(numbers()).toEqual({ sent: 1, clear: 1, ended: 0 });
  });

  it("hands back the same answer, its body unread and unlocked", async () => {
    const answer = busy();
    const target = { fetch: vi.fn<typeof fetch>(async () => answer) };
    watchAnswers(target);
    const got = await target.fetch("/api/items");
    expect(got).toBe(answer);
    expect(got.bodyUsed).toBe(false);
    expect(got.body?.locked).toBe(false);
    expect(await got.json()).toMatchObject({ error: "session_busy" });
  });

  it("numbers a request before it is sent, and takes in its answer: busy, then clear", async () => {
    let answer = busy();
    let numberedFirst = 0;
    const target = {
      fetch: vi.fn<typeof fetch>(async () => {
        numberedFirst = lastSent();
        return answer;
      }),
    };
    watchAnswers(target);
    await target.fetch("/api/items");
    expect(numberedFirst).toBe(1);
    expect(numbers()).toEqual({ sent: 1, clear: 0, ended: 0 });
    answer = clear();
    await target.fetch("/api/session");
    expect(numbers()).toEqual({ sent: 2, clear: 2, ended: 1 });
  });

  it("passes a failed request's error through as it was, and moves nothing", async () => {
    const offline = new TypeError("Failed to fetch");
    const target = { fetch: vi.fn<typeof fetch>(async () => Promise.reject(offline)) };
    watchAnswers(target);
    await expect(target.fetch("/api/items")).rejects.toBe(offline);
    expect(clearSeqNow()).toBe(0);
    expect(endedSeqNow()).toBe(0);
  });

  it("wraps once, however often it is called", async () => {
    const original = vi.fn<typeof fetch>(async () => clear());
    const target = { fetch: original };
    watchAnswers(target);
    const watched = target.fetch;
    watchAnswers(target);
    expect(target.fetch).toBe(watched);
    await target.fetch("/api/items");
    expect(original).toHaveBeenCalledTimes(1);
    expect(lastSent()).toBe(1);
  });

  it("still hands back the answer when a listener throws", async () => {
    const answer = clear();
    const target = { fetch: vi.fn<typeof fetch>(async () => answer) };
    watchAnswers(target);
    const stop = subscribeSpell(() => {
      throw new Error("a listener's own fault");
    });
    try {
      expect(await target.fetch("/api/items")).toBe(answer);
      expect(clearSeqNow()).toBe(1);
    } finally {
      stop();
    }
  });
});
