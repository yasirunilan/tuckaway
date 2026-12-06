import { afterEach, describe, expect, it, vi } from "vitest";

import { hasEndedMarker, SESSION_ENDED_COOKIE, SESSION_ENDED_COOKIE_OPTIONS, signInNotice, SIGNED_OUT_EVERYWHERE_PATH, withoutNoticeParam } from "./ended-marker";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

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

  it("does not take a look-alike cookie for the marker", () => {
    for (const cookie of [`${SESSION_ENDED_COOKIE}=0`, `${SESSION_ENDED_COOKIE}=`, `x${SESSION_ENDED_COOKIE}=1`, `${SESSION_ENDED_COOKIE}x=1`, `${SESSION_ENDED_COOKIE}=11`]) {
      expect(hasEndedMarker(cookie), cookie).toBe(false);
    }
  });

  it("removes only its own parameter from the address", () => {
    expect(withoutNoticeParam("?signed_out=everywhere")).toBe("");
    expect(withoutNoticeParam("?next=%2Fsettings&signed_out=everywhere")).toBe("?next=%2Fsettings");
    expect(withoutNoticeParam("?next=%2Fsettings")).toBeNull();
    expect(withoutNoticeParam("")).toBeNull();
  });

  it("sets a marker that holds no data, lasts ten minutes, and that page scripts can delete", () => {
    expect(SESSION_ENDED_COOKIE_OPTIONS).toMatchObject({ path: "/", maxAge: 600, sameSite: "lax", httpOnly: false });
  });
});

describe("takeSignInNotice", () => {
  function page(search: string, cookie: string) {
    const replaced: string[] = [];
    const doc = { cookie };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", {
      location: { search, pathname: "/sign-in", hash: "", protocol: "https:" },
      history: { state: { kept: true }, replaceState: (_state: unknown, _unused: string, url: string) => replaced.push(url) },
    });
    return { replaced, doc };
  }

  it("reads once, then removes the cookie and the parameter, and keeps its answer for the rest of the document", async () => {
    const { replaced, doc } = page("?next=%2F&signed_out=everywhere", `${SESSION_ENDED_COOKIE}=1`);
    const { signInNoticeOnce, takeSignInNotice } = await import("./ended-marker");
    expect(signInNoticeOnce()).toBe("everywhere");
    expect(takeSignInNotice()).toBe("everywhere");
    expect(doc.cookie).toBe(`${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure`);
    expect(replaced).toEqual(["/sign-in?next=%2F"]);
    // A later read in the same document gets the first answer.
    expect(signInNoticeOnce()).toBe("everywhere");
  });

  it("leaves the address alone when it has no marker", async () => {
    const { replaced } = page("?next=%2Fsettings", `${SESSION_ENDED_COOKIE}=1`);
    const { takeSignInNotice } = await import("./ended-marker");
    expect(takeSignInNotice()).toBe("ended");
    expect(replaced).toEqual([]);
  });
});
