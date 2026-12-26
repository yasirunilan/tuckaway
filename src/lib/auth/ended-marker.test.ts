import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ACCOUNT_DELETED_COOKIE,
  ACCOUNT_DELETED_COOKIE_OPTIONS,
  deletedMarker,
  ENDED_MARKER_VALUES,
  endedMarker,
  hasEndedMarker,
  SESSION_ENDED_COOKIE,
  SESSION_ENDED_COOKIE_OPTIONS,
  signInNotice,
  SIGNED_OUT_EVERYWHERE_PATH,
  withoutNoticeParam,
} from "./ended-marker";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The module as a build of this mode has it: the marker's name is fixed when it loads. */
async function markerIn(mode: "production" | "development") {
  vi.stubEnv("NODE_ENV", mode);
  vi.resetModules();
  return import("./ended-marker");
}

describe("the sign-in page's notice", () => {
  it("is the done line only for the exact marker that sign out everywhere sends", () => {
    expect(SIGNED_OUT_EVERYWHERE_PATH).toBe("/sign-in?signed_out=everywhere");
    expect(signInNotice("?signed_out=everywhere", "")).toBe("everywhere");
    expect(signInNotice("?next=%2Fsettings&signed_out=everywhere", "")).toBe("everywhere");
    for (const search of ["", "?signed_out=", "?signed_out=Everywhere", "?signed_out=1", "?signedout=everywhere"]) {
      expect(signInNotice(search, ""), search).toBeNull();
    }
  });

  it("is the ended line when the proxy's cookie is there, and the done line wins over it", () => {
    expect(signInNotice("", `${SESSION_ENDED_COOKIE}=1`)).toBe("ended");
    expect(signInNotice("", `theme=dark; ${SESSION_ENDED_COOKIE}=1; other=x`)).toBe("ended");
    expect(signInNotice("?signed_out=everywhere", `${SESSION_ENDED_COOKIE}=1`)).toBe("everywhere");
  });

  // USE-105: from a cookie only, never from the address, so a link anyone can make never says the account is deleted.
  it("is the deleted line only for the deleted marker's exact values, which win over the ended line and the done line", () => {
    expect(signInNotice("", `${ACCOUNT_DELETED_COOKIE}=1`)).toBe("deleted");
    expect(signInNotice("", `theme=dark; ${ACCOUNT_DELETED_COOKIE}=unconfirmed`)).toBe("maybe_deleted");
    expect(signInNotice("?signed_out=everywhere", `${SESSION_ENDED_COOKIE}=1; ${ACCOUNT_DELETED_COOKIE}=1`)).toBe("deleted");
    for (const search of ["?deleted=1", "?signed_out=deleted", "?account=deleted", `?${ACCOUNT_DELETED_COOKIE}=1`]) expect(signInNotice(search, ""), search).toBeNull();
    for (const cookie of [`${ACCOUNT_DELETED_COOKIE}=0`, `${ACCOUNT_DELETED_COOKIE}=`, `x${ACCOUNT_DELETED_COOKIE}=1`, `${ACCOUNT_DELETED_COOKIE}=11`, `${ACCOUNT_DELETED_COOKIE}=Unconfirmed`]) {
      expect(deletedMarker(cookie), cookie).toBeNull();
    }
    // A Google notice answers what was just pressed, and still wins.
    expect(signInNotice("?google=failed", `${ACCOUNT_DELETED_COOKIE}=1`)).toBe("failed");
  });

  it("keeps the deleted marker as short-lived as the ended one, and readable by the page that removes it", () => {
    expect(ACCOUNT_DELETED_COOKIE_OPTIONS).toEqual(SESSION_ENDED_COOKIE_OPTIONS);
    expect(ACCOUNT_DELETED_COOKIE_OPTIONS.maxAge).toBe(600);
    expect(ACCOUNT_DELETED_COOKIE_OPTIONS.httpOnly).toBe(false);
  });

  it("does not take a look-alike cookie for the marker", () => {
    for (const cookie of [`${SESSION_ENDED_COOKIE}=0`, `${SESSION_ENDED_COOKIE}=`, `x${SESSION_ENDED_COOKIE}=1`, `${SESSION_ENDED_COOKIE}x=1`, `${SESSION_ENDED_COOKIE}=11`]) {
      expect(hasEndedMarker(cookie), cookie).toBe(false);
    }
  });

  // USE-265: the proxy's second value, for a session of a stopped account.
  it("is the stopped line for the marker's stopped value, in the ended line's place", () => {
    expect(ENDED_MARKER_VALUES).toEqual({ ended: "1", stopped: "stopped" });
    expect(signInNotice("", `${SESSION_ENDED_COOKIE}=stopped`)).toBe("stopped");
    expect(signInNotice("", `theme=dark; ${SESSION_ENDED_COOKIE}=stopped; other=x`)).toBe("stopped");
    expect(endedMarker(`${SESSION_ENDED_COOKIE}=stopped`)).toBe("stopped");
    expect(hasEndedMarker(`${SESSION_ENDED_COOKIE}=stopped`)).toBe(true);
    // Its first value is still the ended line.
    expect(endedMarker(`${SESSION_ENDED_COOKIE}=1`)).toBe("ended");
    expect(signInNotice("", `${SESSION_ENDED_COOKIE}=1`)).toBe("ended");
    // A Google notice, the deleted marker and the done line still win, as they do over the ended line.
    expect(signInNotice("?google=failed", `${SESSION_ENDED_COOKIE}=stopped`)).toBe("failed");
    expect(signInNotice("", `${SESSION_ENDED_COOKIE}=stopped; ${ACCOUNT_DELETED_COOKIE}=1`)).toBe("deleted");
    expect(signInNotice("?signed_out=everywhere", `${SESSION_ENDED_COOKIE}=stopped`)).toBe("everywhere");
  });

  it("gives no line, and is no marker, for any other value", () => {
    for (const value of ["Stopped", "STOPPED", "stopped1", "stop", "ended", "2", "true", "%73topped", '"stopped"']) {
      const cookie = `${SESSION_ENDED_COOKIE}=${value}`;
      expect(endedMarker(cookie), cookie).toBeNull();
      expect(hasEndedMarker(cookie), cookie).toBe(false);
      expect(signInNotice("", cookie), cookie).toBeNull();
    }
    for (const cookie of [`x${SESSION_ENDED_COOKIE}=stopped`, `${SESSION_ENDED_COOKIE}x=stopped`]) expect(endedMarker(cookie), cookie).toBeNull();
  });

  it("removes only its own parameters from the address", () => {
    expect(withoutNoticeParam("?signed_out=everywhere")).toBe("");
    expect(withoutNoticeParam("?next=%2Fsettings&signed_out=everywhere")).toBe("?next=%2Fsettings");
    expect(withoutNoticeParam("?next=%2Fsettings")).toBeNull();
    expect(withoutNoticeParam("")).toBeNull();
    // USE-119: Google's, with next kept.
    expect(withoutNoticeParam("?google=failed")).toBe("");
    expect(withoutNoticeParam("?next=%2Fsettings&google=no_account")).toBe("?next=%2Fsettings");
    expect(withoutNoticeParam("?google=nonsense&next=%2Fx")).toBe("?next=%2Fx");
    expect(withoutNoticeParam("?google=failed&signed_out=everywhere")).toBe("");
  });

  // USE-119, docs/DESIGN.md "Notices after Google".
  it.each(["no_account", "cancelled", "failed"])("is the Google line %s only for that exact value, and it wins over the others", (value) => {
    expect(signInNotice(`?google=${value}`, "")).toBe(value);
    expect(signInNotice(`?next=%2Fsettings&google=${value}`, "")).toBe(value);
    expect(signInNotice(`?signed_out=everywhere&google=${value}`, `${SESSION_ENDED_COOKIE}=1`)).toBe(value);
    expect(signInNotice(`?google=${value}`, `${SESSION_ENDED_COOKIE}=1`)).toBe(value);
  });

  it.each(["", "Failed", "failed ", "refused", "toString", "__proto__", "constructor", "hasOwnProperty", "no_account\u0000", "error_description"])(
    "shows no Google line for google=%s",
    (value) => {
      expect(signInNotice(`?google=${encodeURIComponent(value)}`, "")).toBeNull();
      expect(signInNotice(`?google=${encodeURIComponent(value)}&signed_out=everywhere`, "")).toBe("everywhere");
    },
  );

  it("sets a marker that holds no data, lasts ten minutes, and that page scripts can delete", () => {
    expect(SESSION_ENDED_COOKIE_OPTIONS).toMatchObject({ path: "/", maxAge: 600, sameSite: "lax", httpOnly: false });
  });
});

// USE-70, threat 185: in a production build the marker is a `__Host-` cookie,
// so another subdomain or a plain-http reply cannot plant it, and only that
// name counts. Under `next dev` and in tests it has no prefix and no Secure.
describe("the marker's name in each mode", () => {
  it("is __Host- and Secure in production, with no domain", async () => {
    const marker = await markerIn("production");
    expect(marker.SESSION_ENDED_COOKIE).toBe("__Host-tuckaway-session-ended");
    expect(marker.SESSION_ENDED_COOKIE_OPTIONS).toMatchObject({ path: "/", secure: true });
    expect(marker.SESSION_ENDED_COOKIE_OPTIONS).not.toHaveProperty("domain");
  });

  it("is plain and not Secure in development", async () => {
    const marker = await markerIn("development");
    expect(marker.SESSION_ENDED_COOKIE).toBe("tuckaway-session-ended");
    expect(marker.SESSION_ENDED_COOKIE_OPTIONS).toMatchObject({ path: "/", secure: false });
  });

  it("in production, does not take a planted unprefixed or encoded name for the marker", async () => {
    const { hasEndedMarker, signInNotice } = await markerIn("production");
    expect(hasEndedMarker("__Host-tuckaway-session-ended=1")).toBe(true);
    // USE-265: the same for its stopped value.
    expect(signInNotice("", "__Host-tuckaway-session-ended=stopped")).toBe("stopped");
    for (const cookie of ["tuckaway-session-ended=1", "%5F%5FHost-tuckaway-session-ended=1", "__host-tuckaway-session-ended=1", "x__Host-tuckaway-session-ended=1", "tuckaway-session-ended=stopped", "__host-tuckaway-session-ended=stopped"]) {
      expect(hasEndedMarker(cookie), cookie).toBe(false);
      expect(signInNotice("", cookie), cookie).toBeNull();
    }
  });

  it("names the deleted marker the same way (USE-105): __Host- in production, and only that name counts", async () => {
    const production = await markerIn("production");
    expect(production.ACCOUNT_DELETED_COOKIE).toBe("__Host-tuckaway-account-deleted");
    expect(production.signInNotice("", "__Host-tuckaway-account-deleted=1")).toBe("deleted");
    for (const cookie of ["tuckaway-account-deleted=1", "%5F%5FHost-tuckaway-account-deleted=1", "__host-tuckaway-account-deleted=1"]) {
      expect(production.signInNotice("", cookie), cookie).toBeNull();
    }
    const development = await markerIn("development");
    expect(development.ACCOUNT_DELETED_COOKIE).toBe("tuckaway-account-deleted");
  });

  it("in development, reads only the plain name", async () => {
    const { hasEndedMarker } = await markerIn("development");
    expect(hasEndedMarker("tuckaway-session-ended=1")).toBe(true);
    expect(hasEndedMarker("__Host-tuckaway-session-ended=1")).toBe(false);
  });
});

describe("takeSignInNotice", () => {
  function page(search: string, cookie: string, protocol = "https:") {
    const replaced: string[] = [];
    const doc = { cookie };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", {
      location: { search, pathname: "/sign-in", hash: "", protocol },
      history: { state: { kept: true }, replaceState: (_state: unknown, _unused: string, url: string) => replaced.push(url) },
    });
    return { replaced, doc };
  }

  it("reads once, then removes the cookie and the parameter, and keeps its answer for the rest of the document", async () => {
    const { replaced, doc } = page("?next=%2F&signed_out=everywhere", `${SESSION_ENDED_COOKIE}=1`);
    const { signInNoticeOnce, takeSignInNotice } = await import("./ended-marker");
    expect(signInNoticeOnce()).toBe("everywhere");
    expect(takeSignInNotice()).toEqual({ notice: "everywhere", ended: true, signedOut: false });
    // Tests run in the development mode: no prefix, so no Secure, even on an https page.
    expect(doc.cookie).toBe(`${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
    expect(replaced).toEqual(["/sign-in?next=%2F"]);
    // A later read in the same document gets the first answer.
    expect(signInNoticeOnce()).toBe("everywhere");
  });

  // USE-119: shown once, then gone from the address with next kept; the
  // ended marker still counts for the device, though its line is not shown.
  it("takes a Google notice once, removes it from the address, and still reports the ended marker", async () => {
    const { replaced, doc } = page("?next=%2Fsettings&google=failed", `${SESSION_ENDED_COOKIE}=1`);
    const { signInNoticeOnce, takeSignInNotice } = await import("./ended-marker");
    expect(signInNoticeOnce()).toBe("failed");
    expect(takeSignInNotice()).toEqual({ notice: "failed", ended: true, signedOut: false });
    expect(replaced).toEqual(["/sign-in?next=%2Fsettings"]);
    expect(doc.cookie).toBe(`${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
    expect(signInNoticeOnce()).toBe("failed");
  });

  // USE-105: the deleted line, read once, and the cookie gone so a reload shows the plain page.
  it("takes the deleted marker once and deletes it", async () => {
    const { doc } = page("", `${ACCOUNT_DELETED_COOKIE}=1`);
    const { signInNoticeOnce, takeSignInNotice } = await import("./ended-marker");
    expect(signInNoticeOnce()).toBe("deleted");
    expect(takeSignInNotice()).toEqual({ notice: "deleted", ended: false, signedOut: false });
    expect(doc.cookie).toBe(`${ACCOUNT_DELETED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
  });

  it("is set by the delete page after a lost reply as the unconfirmed value, for ten minutes", async () => {
    const { doc } = page("", "");
    const { markMaybeDeleted } = await import("./ended-marker");
    markMaybeDeleted();
    expect(doc.cookie).toBe(`${ACCOUNT_DELETED_COOKIE}=unconfirmed; Path=/; Max-Age=600; SameSite=Lax`);
  });

  // USE-265: the stopped value is the ended marker too, so this device's
  // import records go, and the cookie is deleted the same way.
  it("takes the stopped marker once: the stopped line, the ended marker reported, and the cookie deleted", async () => {
    const { replaced, doc } = page("?next=%2Fsettings", `${SESSION_ENDED_COOKIE}=stopped`);
    const { signInNoticeOnce, takeSignInNotice } = await import("./ended-marker");
    expect(signInNoticeOnce()).toBe("stopped");
    expect(takeSignInNotice()).toEqual({ notice: "stopped", ended: true, signedOut: false });
    expect(doc.cookie).toBe(`${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
    expect(replaced).toEqual([]);
    expect(signInNoticeOnce()).toBe("stopped");
  });

  it("reports no ended marker, and no line, for a marker of any other value", async () => {
    page("", `${SESSION_ENDED_COOKIE}=other`);
    const { takeSignInNotice } = await import("./ended-marker");
    expect(takeSignInNotice()).toEqual({ notice: null, ended: false, signedOut: false });
  });

  it("reports no ended marker when there is none", async () => {
    page("?google=cancelled", "");
    const { takeSignInNotice } = await import("./ended-marker");
    expect(takeSignInNotice()).toEqual({ notice: "cancelled", ended: false, signedOut: false });
  });

  it("leaves the address alone when it has no marker", async () => {
    const { replaced } = page("?next=%2Fsettings", `${SESSION_ENDED_COOKIE}=1`);
    const { takeSignInNotice } = await import("./ended-marker");
    expect(takeSignInNotice()).toEqual({ notice: "ended", ended: true, signedOut: false });
    expect(replaced).toEqual([]);
  });

  // Secure follows the mode, not the page's scheme: a `__Host-` deletion
  // without it is refused, and the name and its attributes must not disagree.
  it.each(["https:", "http:"])("in production, deletes the __Host- marker with Secure on an %s page", async (protocol) => {
    const { doc } = page("", "__Host-tuckaway-session-ended=1", protocol);
    const { takeSignInNotice } = await markerIn("production");
    expect(takeSignInNotice().notice).toBe("ended");
    expect(doc.cookie).toBe("__Host-tuckaway-session-ended=; Path=/; Max-Age=0; SameSite=Lax; Secure");
  });

  it("in production, deletes the __Host- marker's stopped value the same way", async () => {
    const { doc } = page("", "__Host-tuckaway-session-ended=stopped");
    const { takeSignInNotice } = await markerIn("production");
    expect(takeSignInNotice()).toEqual({ notice: "stopped", ended: true, signedOut: false });
    expect(doc.cookie).toBe("__Host-tuckaway-session-ended=; Path=/; Max-Age=0; SameSite=Lax; Secure");
  });

  it("in development, deletes the plain marker without Secure", async () => {
    const { doc } = page("", "tuckaway-session-ended=1", "http:");
    const { takeSignInNotice } = await markerIn("development");
    expect(takeSignInNotice().notice).toBe("ended");
    expect(doc.cookie).toBe("tuckaway-session-ended=; Path=/; Max-Age=0; SameSite=Lax");
  });

  // USE-162: the sign-out route's value of the same cookie. It asks for no
  // line, is reported so the page clears the import records, and is removed.
  it("takes the sign-out marker once, shows no line for it, and deletes it", async () => {
    const { doc } = page("", `${SESSION_ENDED_COOKIE}=out`);
    const { signInNoticeOnce, takeSignInNotice } = await import("./ended-marker");
    expect(signInNoticeOnce()).toBeNull();
    expect(takeSignInNotice()).toEqual({ notice: null, ended: false, signedOut: true });
    expect(doc.cookie).toBe(`${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`);
  });

  it("does not read any other value of the cookie as either marker", async () => {
    const { doc } = page("", `${SESSION_ENDED_COOKIE}=outx; other=out`);
    const { hasEndedMarker, hasSignOutMarker, takeSignInNotice } = await import("./ended-marker");
    expect(hasEndedMarker(doc.cookie)).toBe(false);
    expect(hasSignOutMarker(doc.cookie)).toBe(false);
    expect(takeSignInNotice()).toEqual({ notice: null, ended: false, signedOut: false });
    expect(doc.cookie).toBe(`${SESSION_ENDED_COOKIE}=outx; other=out`);
  });
});
