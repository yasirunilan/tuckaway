import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sign-in page's SessionSignal, run as the browser would run it: its
// effect is called at once (React is mocked so that useEffect runs the
// effect), with the Cache Storage and the cross-tab announcement replaced.
// Signing out lands on the sign-in page, so this is where a share left on the
// device is let go before anyone else signs in (threat 100), and where a
// device whose session was ended from elsewhere lets go of its import
// records (threat 106, USE-48), and where the browser's cache of pictures is
// emptied in the background (threat 208, USE-173).

const storage = { name: "fake cache storage" };
const calls = vi.hoisted(() => ({ clear: [] as unknown[], announce: 0, notice: null as string | null, ended: false, signedOut: false, steps: [] as string[], pictures: 0 }));

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useEffect: (effect: () => void) => effect() }));
vi.mock("@/lib/auth/session-watch", () => ({ announceSessionChange: () => (calls.announce += 1) }));
vi.mock("@/lib/auth/ended-marker", () => ({ takeSignInNotice: () => ({ notice: calls.notice, ended: calls.ended, signedOut: calls.signedOut }) }));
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
vi.mock("@/lib/share/inbox", () => ({
  browserCaches: () => storage,
  clearInbox: async (from: unknown) => {
    calls.clear.push(from);
  },
}));

const ID = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

async function signInPageAt(search: string) {
  vi.stubGlobal("window", { location: { search } });
  const { SessionSignal } = await import("./session-signal");
  expect(SessionSignal()).toBeNull();
}

beforeEach(() => {
  calls.clear = [];
  calls.announce = 0;
  calls.notice = null;
  calls.ended = false;
  calls.signedOut = false;
  calls.steps = [];
  calls.pictures = 0;
});

afterEach(() => {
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

  it("clears this device's import records, the marker first, when the proxy found the session ended from elsewhere", async () => {
    calls.notice = "ended";
    calls.ended = true;
    await signInPageAt("");
    expect(calls.steps).toEqual(["mark number", "clear"]);
  });

  // USE-162: Sign out is a form post to its route, whose reply sets the
  // sign-out marker. It has no line of its own, and clears the records even
  // when Settings' own clear was cut short by the page unloading.
  it("clears this device's import records, the marker first, after Sign out", async () => {
    calls.signedOut = true;
    await signInPageAt("");
    expect(calls.steps).toEqual(["mark number", "clear"]);
  });

  // USE-119: a Google notice wins the line, but the session was still ended.
  it.each(["no_account", "cancelled", "failed"])("clears them too when a Google notice (%s) is shown over the ended marker", async (notice) => {
    calls.notice = notice;
    calls.ended = true;
    await signInPageAt("");
    expect(calls.steps).toEqual(["mark number", "clear"]);
  });

  // USE-173: every sign-in page, whichever way the session ended, also on the
  // way to a share. The clear itself checks for the marker.
  it.each(["", "?signed_out=everywhere", `?next=${encodeURIComponent(`/share?id=${ID}`)}`, "?next=%2Fsettings&again=1"])("empties the picture cache in the background, once, without waiting for it (%s)", async (search) => {
    calls.ended = true;
    await signInPageAt(search);
    expect(calls.pictures).toBe(1);
    // Everything after it ran, though the clear has not finished.
    expect(calls.announce).toBe(1);
    expect(calls.steps).toEqual(["mark number", "clear"]);
  });

  it.each([null, "everywhere", "failed"] as const)("keeps the import records otherwise (%s): an expired session can still carry its import on, and this device already cleared them", async (notice) => {
    calls.notice = notice;
    await signInPageAt("");
    expect(calls.steps).toEqual([]);
  });
});
