import { afterEach, describe, expect, it, vi } from "vitest";

import { ENDED_MARKER_VALUES, endedReasonOf, markerDeletions, markerNames, markerReason, SESSION_ENDED_COOKIE_OPTIONS, SESSION_ENDED_HEADER, SESSION_ENDED_VALUES } from "./marker-cookies";

// The two markers of a session that is over (USE-389). What the sign-in page
// says for each is tested in ended-marker.test.ts, and what the share worker
// does on them in src/lib/share/sw.test.ts.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const ENDED = "tuckaway-session-ended";
const DELETED = "tuckaway-account-deleted";

describe("the markers", () => {
  // A browser shows the share worker no cookie that script can't read, so with
  // `httpOnly` the worker would never hear of a sign-out, and nothing would say so.
  it("can be read by script, or the share worker hears of no sign-out", () => {
    expect(SESSION_ENDED_COOKIE_OPTIONS.httpOnly).toBe(false);
    for (const { options } of markerDeletions()) expect(options.httpOnly).toBe(false);
  });

  it("are these two names with these values, each for one reason, and nothing else", () => {
    expect(SESSION_ENDED_VALUES).toEqual({ ended: "1", stopped: "stopped", signed_out: "out" });
    expect(["1", "stopped", "out"].map((value) => markerReason(ENDED, value))).toEqual(["ended", "stopped", "signed_out"]);
    expect(["1", "unconfirmed"].map((value) => markerReason(DELETED, value))).toEqual(["deleted", "deleted"]);
    for (const [name, value] of [[ENDED, "unconfirmed"], [DELETED, "out"], [DELETED, "stopped"], [ENDED, ""], [ENDED, undefined], [undefined, "1"], ["tuckaway-auth-token", "1"], [`__Host-${ENDED}`, "1"], [ENDED.toUpperCase(), "1"]] as const) {
      expect(markerReason(name, value), `${name}=${value}`).toBeNull();
    }
  });

  it("the proxy's header has a name of the app's own, and its values are the proxy's two", () => {
    expect(SESSION_ENDED_HEADER).toBe("x-tuckaway-session-ended");
    expect(Object.values(ENDED_MARKER_VALUES)).toEqual(["1", "stopped"]);
    // A value that a newer server sends still says that the session is over.
    for (const [value, reason] of [["1", "ended"], ["stopped", "stopped"], ["made-up", "ended"]]) expect(endedReasonOf(new Headers({ [SESSION_ENDED_HEADER]: value })), value).toBe(reason);
    expect(endedReasonOf(new Headers())).toBeNull();
  });

  it("are both deleted with the attributes they are set with, in each mode", () => {
    expect(markerNames(true)).toEqual([`__Host-${ENDED}`, `__Host-${DELETED}`]);
    expect(markerNames(false)).toEqual([ENDED, DELETED]);
    for (const secure of [true, false]) {
      expect(markerDeletions(secure)).toEqual(markerNames(secure).map((name) => ({ name, value: "", options: { path: "/", sameSite: "lax", httpOnly: false, secure, maxAge: 0 } })));
    }
  });
});

describe("removing them from a page", () => {
  /** `document.cookie` as a browser has it: reading lists what is there, writing changes one. */
  function page(cookies: string) {
    const written: string[] = [];
    vi.stubGlobal("document", {
      get cookie() {
        return cookies;
      },
      set cookie(line: string) {
        written.push(line);
      },
    });
    return written;
  }

  it("deletes each that is there, whatever its value, and no other cookie", async () => {
    const { removeMarkers } = await import("./marker-cookies");
    const written = page(`theme=dark; ${ENDED}=out; tuckaway-list-look=1; ${DELETED}=unconfirmed`);
    removeMarkers();
    expect(written).toEqual([`${ENDED}=; Path=/; Max-Age=0; SameSite=Lax`, `${DELETED}=; Path=/; Max-Age=0; SameSite=Lax`]);
  });

  it("tells why the session is over, and with both there the certain one's reason", async () => {
    const { reasonHere } = await import("./marker-cookies");
    for (const [cookies, why] of [
      [`${ENDED}=out`, "signed_out"],
      [`theme=dark; ${ENDED}=stopped`, "stopped"],
      [`theme=out; ${ENDED}=1`, "ended"],
      [`${DELETED}=1`, "deleted"],
      [`${DELETED}=unconfirmed; ${ENDED}=1`, "deleted"],
      [`${ENDED}=1; ${DELETED}=1`, "deleted"],
    ]) {
      page(cookies);
      expect(reasonHere(), cookies).toBe(why);
    }
  });

  it("writes nothing when neither is there, or for a value that is no marker", async () => {
    const { reasonHere, removeMarkers } = await import("./marker-cookies");
    for (const cookies of ["", "theme=dark", `x${ENDED}=1`, `${ENDED}=outx`, `${ENDED}=out=1`]) {
      const written = page(cookies);
      expect(reasonHere(), cookies).toBeNull();
      removeMarkers();
      expect(written, cookies).toEqual([]);
    }
  });

  // Secure follows the mode, not the page's scheme: a `__Host-` deletion
  // without it is refused, and the name and its attributes must not disagree.
  it("in production, deletes the __Host- names with Secure, and leaves the plain ones", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { removeMarkers } = await import("./marker-cookies");
    const written = page(`__Host-${ENDED}=stopped; ${ENDED}=1; __Host-${DELETED}=1`);
    removeMarkers();
    expect(written).toEqual([`__Host-${ENDED}=; Path=/; Max-Age=0; SameSite=Lax; Secure`, `__Host-${DELETED}=; Path=/; Max-Age=0; SameSite=Lax; Secure`]);
  });
});
