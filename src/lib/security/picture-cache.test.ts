import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CLEAR_CACHE_PATH, CACHE_CLEAR_HEADER, clearPicturesIfMarked, handleClearCache, hasPicturesMarker, PICTURES_CACHED_COOKIE, PICTURES_CACHED_COOKIE_OPTIONS, picturesMarkerDeletion } from "./picture-cache";

// The background clear of the browser's picture cache (USE-173, threat 208,
// threat 244): the marker, the endpoint, and the browser's call.

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The module as a build of this mode has it: the marker's name is fixed when it loads. */
async function moduleIn(mode: "production" | "development") {
  vi.stubEnv("NODE_ENV", mode);
  vi.resetModules();
  return import("./picture-cache");
}

const BASE = "https://tuckaway.example";
const MARKER = `${PICTURES_CACHED_COOKIE}=1`;

function call(headers: Record<string, string>, method = "POST") {
  return handleClearCache(new Request(`${BASE}${CLEAR_CACHE_PATH}`, { method, headers }));
}

const fromPage = { host: "tuckaway.example", origin: BASE, "sec-fetch-site": "same-origin", cookie: `theme=dark; ${MARKER}` };
const cleared = (reply: Response) => reply.headers.get(CACHE_CLEAR_HEADER);

describe("the marker", () => {
  it("is __Host- and Secure in production, and plain in development", async () => {
    const production = await moduleIn("production");
    expect(production.PICTURES_CACHED_COOKIE).toBe("__Host-tuckaway-pictures-cached");
    expect(production.PICTURES_CACHED_COOKIE_OPTIONS.secure).toBe(true);
    expect(production.picturesMarkerDeletion()).toBe("__Host-tuckaway-pictures-cached=; Path=/; Max-Age=0; SameSite=Lax; Secure");
    const development = await moduleIn("development");
    expect(development.PICTURES_CACHED_COOKIE).toBe("tuckaway-pictures-cached");
    expect(development.PICTURES_CACHED_COOKIE_OPTIONS.secure).toBe(false);
    expect(development.picturesMarkerDeletion()).toBe("tuckaway-pictures-cached=; Path=/; Max-Age=0; SameSite=Lax");
  });

  it("lasts 400 days on the whole site, Lax, and readable by the page that deletes it", () => {
    expect(PICTURES_CACHED_COOKIE_OPTIONS).toMatchObject({ path: "/", maxAge: 34_560_000, sameSite: "lax", httpOnly: false });
  });

  it("is found only with its exact value", () => {
    expect(hasPicturesMarker(MARKER)).toBe(true);
    expect(hasPicturesMarker(`a=b;  ${MARKER} ; c=d`)).toBe(true);
    for (const cookie of [null, undefined, "", `${PICTURES_CACHED_COOKIE}=0`, `${PICTURES_CACHED_COOKIE}=`, `x${MARKER}`, `${MARKER}1`, `__Host-x${MARKER}`]) expect(hasPicturesMarker(cookie), String(cookie)).toBe(false);
  });
});

describe("POST /api/session/clear-cache", () => {
  it('asks the browser to empty the cache, 204 and no-store, for a POST from the app\'s own page that carries the marker', () => {
    const reply = call(fromPage);
    expect(reply.status).toBe(204);
    expect(cleared(reply)).toBe('"cache"');
    expect(reply.headers.get("cache-control")).toBe("no-store");
  });

  it("asks nothing without the marker, or with an Authorization header of any kind: 204, no-store", () => {
    for (const headers of <Record<string, string>[]>[
      { ...fromPage, cookie: "theme=dark" },
      { ...fromPage, cookie: `${PICTURES_CACHED_COOKIE}=0` },
      { host: "tuckaway.example", origin: BASE, "sec-fetch-site": "same-origin" },
      { ...fromPage, authorization: "Bearer tk_x" },
      { ...fromPage, authorization: "Basic eDp5" },
    ]) {
      const reply = call(headers);
      expect(reply.status).toBe(204);
      expect(cleared(reply)).toBeNull();
      expect(reply.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("refuses another site's request, or one with no Origin, 403 with no header", () => {
    for (const headers of <Record<string, string>[]>[
      { ...fromPage, origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      { ...fromPage, "sec-fetch-site": "same-site", origin: "https://other.tuckaway.example" },
      { ...fromPage, "sec-fetch-site": "cross-site" },
      { cookie: MARKER },
      { cookie: MARKER, "sec-fetch-site": "same-origin" },
      { ...fromPage, origin: "null" },
    ]) {
      const reply = call(headers);
      expect(reply.status, JSON.stringify(headers)).toBe(403);
      expect(cleared(reply)).toBeNull();
      expect(reply.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("answers any other method 405 with Allow: POST and no header", () => {
    for (const method of ["GET", "PUT", "DELETE"]) {
      const reply = call(fromPage, method);
      expect(reply.status).toBe(405);
      expect(reply.headers.get("allow")).toBe("POST");
      expect(cleared(reply)).toBeNull();
      expect(reply.headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("the sign-in page's call", () => {
  /** A browser whose cookie jar is `cookie`, recording what the page writes to it. */
  function browser(cookie: string, reply: () => Promise<Response>) {
    const written: string[] = [];
    const fetches: [string, RequestInit | undefined][] = [];
    vi.stubGlobal("document", {
      get cookie() {
        return cookie;
      },
      set cookie(line: string) {
        written.push(line);
      },
    });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      fetches.push([url, init]);
      return reply();
    });
    return { written, fetches };
  }

  it("sends exactly one POST to the endpoint with the default credentials, and deletes the marker after a 2xx", async () => {
    const { written, fetches } = browser(`theme=dark; ${MARKER}`, async () => new Response(null, { status: 204 }));
    await clearPicturesIfMarked();
    expect(fetches).toEqual([[CLEAR_CACHE_PATH, { method: "POST" }]]);
    // Not "omit" or "include": Chrome ignores the header when the request could not carry cookies.
    expect(fetches[0][1]).not.toHaveProperty("credentials");
    expect(written).toEqual([picturesMarkerDeletion()]);
  });

  it("deletes the marker only once the reply has come, which Chrome gives only after the clear", async () => {
    let answer: (reply: Response) => void = () => {};
    const { written } = browser(MARKER, () => new Promise((resolve) => (answer = resolve)));
    const running = clearPicturesIfMarked();
    await Promise.resolve();
    expect(written).toEqual([]);
    answer(new Response(null, { status: 204 }));
    await running;
    expect(written).toEqual([picturesMarkerDeletion()]);
  });

  it.each([403, 404, 500])("keeps the marker after a %i, so the next signed-out sign-in page tries again", async (status) => {
    const { written, fetches } = browser(MARKER, async () => new Response(null, { status }));
    await clearPicturesIfMarked();
    expect(fetches).toHaveLength(1);
    expect(written).toEqual([]);
  });

  it("keeps the marker when the request fails, and does not throw", async () => {
    const { written } = browser(MARKER, () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(clearPicturesIfMarked()).resolves.toBeUndefined();
    expect(written).toEqual([]);
  });

  it("sends nothing when this browser has shown no picture", async () => {
    for (const cookie of ["", "theme=dark", `${PICTURES_CACHED_COOKIE}=0`]) {
      const { written, fetches } = browser(cookie, async () => new Response(null, { status: 204 }));
      await clearPicturesIfMarked();
      expect(fetches, cookie).toEqual([]);
      expect(written).toEqual([]);
    }
  });
});

// Threat 244: Chrome holds a reply that carries the header until its clear is
// done, about 30 seconds in a long-used profile, and Next.js copies a
// redirect target's headers onto a server action's reply. So nothing else in
// src/ may send it: not the proxy, a page, an action or another handler.
describe("the header", () => {
  const SRC = path.join(process.cwd(), "src");
  const ALLOWED = new Set([path.join(SRC, "lib/security/picture-cache.ts"), path.join(SRC, "lib/security/picture-cache.test.ts")]);

  function files(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(folder, entry.name);
      return entry.isDirectory() ? files(full) : /\.(ts|tsx|js|mjs|cjs|json)$/.test(entry.name) ? [full] : [];
    });
  }

  it("is named nowhere in src/ but this module and its tests, in any case or spelling", () => {
    const all = files(SRC);
    // Fails closed: the folder is read and holds the module itself.
    expect(all.length).toBeGreaterThan(100);
    expect(all).toContain(path.join(SRC, "lib/security/picture-cache.ts"));
    const naming = all.filter((file) => !ALLOWED.has(file) && /clear[-_\s]?site[-_\s]?data/i.test(readFileSync(file, "utf8")));
    expect(naming).toEqual([]);
  });

  it("is sent from the endpoint, so the module really does hold it", () => {
    expect(readFileSync(path.join(SRC, "lib/security/picture-cache.ts"), "utf8")).toContain('"Clear-Site-Data"');
  });
});
