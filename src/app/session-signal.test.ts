import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeCacheStorage } from "@/lib/share/fake-caches";

// The sign-in page's SessionSignal, run as the browser would run it: its
// effect is called at once (React is mocked so that useEffect runs the
// effect), with the Cache Storage and the cross-tab announcement replaced.
// Signing out lands on the sign-in page, so this is where a share left on the
// device is let go before anyone else signs in (threat 100), and where a
// device whose session was ended from elsewhere lets go of its import
// records (threat 106, USE-48), and where the browser's cache of pictures is
// emptied in the background (threat 208, USE-173).

const storage = { name: "fake cache storage" };
const calls = vi.hoisted(() => ({ clear: [] as unknown[], announce: 0, notice: null as string | null, ended: false, signedOut: false, deleted: false, why: null as string | null, steps: [] as string[], pictures: 0, emptied: (): void => {} }));

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useEffect: (effect: () => void) => effect() }));
vi.mock("@/lib/auth/session-watch", () => ({ announceSessionChange: () => (calls.announce += 1) }));
vi.mock("@/lib/auth/ended-marker", () => ({ takeSignInNotice: () => ({ notice: calls.notice, ended: calls.ended, signedOut: calls.signedOut, deleted: calls.deleted }) }));
vi.mock("@/lib/auth/marker-cookies", () => ({ reasonHere: () => calls.why, removeMarkers: () => void calls.steps.push("remove markers") }));
// Held until the test lets it finish, as the share worker takes a moment.
vi.mock("@/lib/share/sign-out", () => ({
  emptyKept: (account: string | null, why: string) => {
    calls.steps.push(`empty ${account}, ${why}`);
    return new Promise<void>((resolve) => (calls.emptied = resolve));
  },
}));
vi.mock("@/lib/import/writer", () => ({ markSignedOut: (now: number) => calls.steps.push(`mark ${typeof now}`) }));
vi.mock("@/lib/import/manifest", () => ({ clearAllImportRecords: async () => void calls.steps.push("clear") }));
// Never settles, as Chrome's clear takes about 30 seconds: the page must not wait for it.
vi.mock("@/lib/security/picture-cache", async (original) => ({
  ...(await original<typeof import("@/lib/security/picture-cache")>()),
  clearPicturesIfMarked: () => {
    calls.pictures += 1;
    return new Promise(() => {});
  },
}));
/** A device's Cache Storage, for the one test that lets the real cleaning run. */
let device: FakeCacheStorage | null = null;
vi.mock("@/lib/share/inbox", async (original) => {
  const real = await original<typeof import("@/lib/share/inbox")>();
  return {
    ...real,
    browserCaches: () => device ?? storage,
    clearInbox: async (from: CacheStorage, now: number) => {
      calls.clear.push(from);
      if (device) await real.clearInbox(from, now);
    },
  };
});

const ID = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

async function signInPageAt(search: string) {
  vi.stubGlobal("window", { location: { search } });
  const { SessionSignal } = await import("./session-signal");
  expect(SessionSignal()).toBeNull();
}

/** The clearing's steps before the share worker has answered. */
const clearedFor = (why: string) => ["mark number", "clear", `empty null, ${why}`];
/** Also what it goes by with no marker there any more. */
const CLEARED = clearedFor("ended");

beforeEach(() => {
  calls.clear = [];
  calls.announce = 0;
  calls.notice = null;
  calls.ended = false;
  calls.signedOut = false;
  calls.deleted = false;
  calls.why = null;
  calls.steps = [];
  calls.pictures = 0;
});

afterEach(() => {
  device = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the sign-in page", () => {
  it.each(["", "?next=%2F", "?next=%2Fsettings", `?next=${encodeURIComponent("https://evil.example/share")}`, "?next=%2Fshare-target", "?next=%2Fshared"])(
    "empties the share inbox when it loads (%s)",
    async (search) => {
      await signInPageAt(search);
      expect(calls.clear).toEqual([storage]);
      expect(calls.announce).toBe(1);
    },
  );

  it.each([`?next=${encodeURIComponent(`/share?id=${ID}`)}`, "?next=%2Fshare%3Fmissed%3D1", "?next=%2Fshare"])(
    "keeps the inbox when the sign-in is on the way to a share (%s)",
    async (search) => {
      await signInPageAt(search);
      expect(calls.clear).toEqual([]);
      expect(calls.announce).toBe(1);
    },
  );

  // A later version keeps what was added on home and couldn't be saved, each with the time until which it is kept (USE-374, planned).
  it("leaves an item from home that waits to be saved until its time, by the clock as the page loads", async () => {
    const now = Date.parse("2026-12-29T21:00:00Z");
    vi.useFakeTimers({ now, toFake: ["Date"] });
    device = new FakeCacheStorage();
    const { SHARE_CACHE } = await import("@/lib/share/inbox");
    const cache = await device.open(SHARE_CACHE);
    const kept = (until: number) => new Response("a made-up item", { headers: { "x-tuckaway-until": String(until) } });
    await cache.put("/share/home/waits/item", kept(now + 60_000));
    await cache.put("/share/home/is-over/item", kept(now - 1));
    await signInPageAt("");
    await vi.waitFor(() => expect(cache.paths()).toEqual(["/share/home/waits/item"]));
    vi.setSystemTime(now + 60_000);
    await signInPageAt("");
    await vi.waitFor(() => expect(cache.paths()).toEqual([]));
  });

  it("clears this device's import records, the marker first, and what this phone keeps, when the proxy found the session ended from elsewhere", async () => {
    calls.notice = "ended";
    calls.ended = true;
    await signInPageAt("");
    expect(calls.steps).toEqual(CLEARED);
  });

  // USE-162: Sign out is a form post to its route, whose reply sets the
  // sign-out marker. It has no line of its own, and clears the records even
  // when Settings' own clear was cut short by the page unloading.
  it("clears both, the marker first, after Sign out", async () => {
    calls.signedOut = true;
    calls.why = "signed_out";
    await signInPageAt("");
    expect(calls.steps).toEqual(clearedFor("signed_out"));
  });

  // USE-389: the notice is kept as long as the document is, and "Sign in again" comes back here without a new one.
  it("goes by the marker that is there now, not by the notice, for why the session is over", async () => {
    calls.signedOut = true;
    calls.why = "signed_out";
    await signInPageAt("");
    calls.steps = [];
    calls.why = null;
    await signInPageAt("");
    expect(calls.steps).toEqual(CLEARED);
  });

  it("clears both after the account was deleted, in case the page that deleted it closed before it had", async () => {
    calls.deleted = true;
    calls.why = "deleted";
    await signInPageAt("");
    expect(calls.steps).toEqual(clearedFor("deleted"));
  });

  // USE-389: while a marker is there, a press on "Continue with Google" that
  // leaves the page is sent back to it.
  it("deletes the markers once both are done, and says until then that it is clearing", async () => {
    calls.signedOut = true;
    await signInPageAt("");
    const { clearingNow } = await import("@/lib/share/sign-in-settle");
    const clearing = clearingNow();
    expect(clearing).not.toBeNull();
    expect(calls.steps).toEqual(CLEARED);
    calls.emptied();
    await clearing;
    expect(calls.steps).toEqual([...CLEARED, "remove markers"]);
    expect(clearingNow()).toBeNull();
  });

  // USE-119: a Google notice wins the line, but the session was still ended.
  it.each(["no_account", "cancelled", "failed"])("clears them too when a Google notice (%s) is shown over the ended marker", async (notice) => {
    calls.notice = notice;
    calls.ended = true;
    await signInPageAt("");
    expect(calls.steps).toEqual(CLEARED);
  });

  // USE-173: every sign-in page, whichever way the session ended, also on the
  // way to a share. The clear itself checks for the marker.
  it.each(["", "?signed_out=everywhere", `?next=${encodeURIComponent(`/share?id=${ID}`)}`, "?next=%2Fsettings&again=1"])("empties the picture cache in the background, once, without waiting for it (%s)", async (search) => {
    calls.ended = true;
    await signInPageAt(search);
    expect(calls.pictures).toBe(1);
    // Everything after it ran, though the clear has not finished.
    expect(calls.announce).toBe(1);
    expect(calls.steps).toEqual(CLEARED);
  });

  it.each([null, "everywhere", "failed"] as const)("keeps the import records and what this phone keeps otherwise (%s): an expired session can still carry its import on, and this device already cleared them", async (notice) => {
    calls.notice = notice;
    await signInPageAt("");
    expect(calls.steps).toEqual([]);
  });
});
