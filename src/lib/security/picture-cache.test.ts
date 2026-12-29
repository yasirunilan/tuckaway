import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CLEAR_CACHE_PATH, clearPicturesIfMarked, handleClearCache, hasPicturesMarker, PICTURES_CACHED_COOKIE, PICTURES_CACHED_COOKIE_OPTIONS, picturesMarkerDeletion } from "./picture-cache";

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
// Named here, as the module no longer exports it (USE-267).
const cleared = (reply: Response) => reply.headers.get("Clear-Site-Data");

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
// redirect target's headers onto a server action's reply. So nothing else may
// send it: not the proxy, a page, an action, another handler, Next.js's or
// Vercel's settings, or the service worker.
//
// What these tests see (USE-267): the name in any file of src/ and public/
// (only pictures and fonts are skipped, so .mts, .cts, .jsx and any other
// kind are read) and in next.config.ts and vercel.json; in any case; with
// escapes such as \x2d or \u0043 decoded; and built from parts, as long as
// "clear", "site" and "data" come in that order with at most 16 letters
// between them, as in "Clear" + "-Site-Data", ["Clear", "Site", "Data"].join("-")
// or a template. The module exports no value that holds the name, and only
// the endpoint's route uses the function that sends it. Nothing outside the
// tests imports or re-exports the route module itself, as a second route
// holding only "export { POST } from" its path would, by an @/ or a relative
// path, in an import, an export, import() or require(), with or without a
// comment before the path (QA's findings on USE-267).
//
// What they can't see: a name computed while the app runs, from character
// codes, base64, a reversed or shuffled string, or a value read from
// settings, the database or the network; parts further apart or out of
// order; `handleClearCache` reached by a name computed while the app runs;
// the route module reached by a path computed while the app runs or written
// with a ${} part, by a path alias other than @/, or through a link on disk;
// another path sent to the endpoint by a rewrite, which imports nothing; and
// anything outside these files, such as a dependency or the hosting
// dashboard.
describe("the header", () => {
  const ROOT = process.cwd();
  const SRC = path.join(ROOT, "src");
  const MODULE = path.join(SRC, "lib/security/picture-cache.ts");
  const ALLOWED = new Set([MODULE, path.join(SRC, "lib/security/picture-cache.test.ts")]);
  const ROUTE = path.join(SRC, "app", CLEAR_CACHE_PATH, "route.ts");
  // Pictures and fonts hold no code. Every other file is read, whatever its kind.
  const SKIPPED = /\.(png|ico|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf)$/i;
  // Where else a reply can be given a header.
  const SETTINGS = ["next.config.ts", "next.config.mjs", "next.config.js", "vercel.json", "vercel.ts"].map((name) => path.join(ROOT, name));

  function files(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(folder, entry.name);
      return entry.isDirectory() ? files(full) : SKIPPED.test(entry.name) ? [] : [full];
    });
  }

  /** Whether `text` names the header, as a whole name or built from parts (see above). */
  function namesTheHeader(text: string): boolean {
    const decoded = text.replace(/\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (_escape, long?: string, four?: string, two?: string) =>
      String.fromCodePoint(Number.parseInt(long ?? four ?? two ?? "", 16)),
    );
    return /clear[a-z]{0,16}site[a-z]{0,16}data/.test(decoded.replace(/[^a-z]/gi, "").toLowerCase());
  }

  /** The modules `text` (from `file`) imports or re-exports by path, without their extensions: `@/` is src/, and a package is left out. */
  function importedPaths(file: string, text: string): string[] {
    // Space or a comment may stand between the word, a bracket and the path.
    return [...text.matchAll(/\b(?:from|import|require)(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*\(?(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*(["'`])([^"'`\n]+)\1/g)].flatMap(([, , spec]) => {
      const full = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(file), spec) : null;
      return full === null ? [] : [full.replace(/\.[cm]?[jt]sx?$/, "")];
    });
  }
  const importsTheRoute = (file: string, text: string) => importedPaths(file, text).includes(ROUTE.replace(/\.ts$/, ""));
  const isTest = (file: string) => /\.test\.[cm]?[jt]sx?$/.test(file);

  function scanned(): string[] {
    const all = [...files(SRC), ...files(path.join(ROOT, "public")), ...SETTINGS.filter((file) => existsSync(file))];
    // Fails closed: the folders are read, and hold the module, the endpoint's route, every kind of code file there is now, and the settings.
    expect(all.length).toBeGreaterThan(100);
    expect(all).toEqual(expect.arrayContaining([MODULE, ROUTE, path.join(ROOT, "next.config.ts"), path.join(ROOT, "vercel.json"), path.join(SRC, "lib/share/worker/index.ts"), path.join(ROOT, "public/manifest.webmanifest")]));
    for (const kind of [".ts", ".tsx", ".css", ".json"]) expect(all.some((file) => file.endsWith(kind)), kind).toBe(true);
    return all;
  }

  it("is told apart from other words: the ways of writing it that QA found, and words that only come near it", () => {
    for (const text of [
      'headers.set("Clear-Site-Data", x)',
      "'clear-site-data'",
      "CLEAR_SITE_DATA",
      '"Clear" + "-Site-Data"',
      '"Clear-" + "Site" + "-" + "Data"',
      '["Clear", "Site", "Data"].join("-")',
      "`Clear-${'Site'}-Data`",
      'const a = "Clear";\nconst second = "-Site";\nconst c = "-Data";\nheaders[a + second + c] = v;',
      '"Clear\\x2dSite\\x2dData"',
      '"\\u0043lear-Site-Data"',
      '"\\u{43}lear-\\u{53}ite-Data"',
    ])
      expect(namesTheHeader(text), text).toBe(true);
    for (const text of ["Cache-Control: no-store", "clear the cache", "this site's pictures", "site data", "data, site, clear", '"Clear" + someVeryLongVariableNameBetween + "Site-Data"'])
      expect(namesTheHeader(text), text).toBe(false);
  });

  it("is named nowhere but this module and its tests, in any kind of file, case or spelling, whole or in parts", () => {
    const naming = scanned().filter((file) => !ALLOWED.has(file) && namesTheHeader(readFileSync(file, "utf8")));
    expect(naming).toEqual([]);
  });

  it("is held by no value the module exports, so importing one can't send it", async () => {
    const exported: Record<string, unknown> = await import("./picture-cache");
    const holding = Object.entries(exported).filter(([, value]) => typeof value !== "function" && namesTheHeader(JSON.stringify(value) ?? ""));
    expect(holding).toEqual([]);
    // Fails closed: the module's values are read.
    expect(Object.keys(exported)).toEqual(expect.arrayContaining(["CLEAR_CACHE_PATH", "PICTURES_CACHED_COOKIE", "handleClearCache"]));
    // The name it used to export.
    expect(exported).not.toHaveProperty("CACHE_CLEAR_HEADER");
  });

  it("is sent only by the endpoint's route: nothing else in these files names the function that sends it, or the constant", () => {
    const naming = (name: string) => scanned().filter((file) => !ALLOWED.has(file) && new RegExp(`\\b${name}\\b`).test(readFileSync(file, "utf8")));
    expect(naming("handleClearCache")).toEqual([ROUTE]);
    expect(naming("CACHE_CLEAR_HEADER")).toEqual([]);
  });

  it("finds the route module imported or re-exported by any path, and not a look-alike or the endpoint's address", () => {
    const other = path.join(SRC, "app/api/other/route.ts");
    for (const [file, text] of [
      [other, 'export { POST } from "@/app/api/session/clear-cache/route";'],
      [other, "export * from '@/app/api/session/clear-cache/route.ts';"],
      [other, 'import { POST } from "../session/clear-cache/route";\nexport { POST };'],
      [other, 'import type { POST } from "../session/clear-cache/route";'],
      [path.join(SRC, "proxy.ts"), 'const { POST } = await import(\n  "./app/api/session/clear-cache/route"\n);'],
      [path.join(SRC, "app/api/session/clear-cache/again.ts"), 'const { POST } = require("./route.js");'],
      [other, 'export { POST } from /* the endpoint */ "@/app/api/session/clear-cache/route";'],
      [other, 'export { POST } from // the endpoint\n  "@/app/api/session/clear-cache/route";'],
      [other, 'const { POST } = await import(/* webpackIgnore: true */ "../session/clear-cache/route");'],
    ])
      expect(importsTheRoute(file, text), text).toBe(true);
    for (const [file, text] of [
      [other, 'export { GET } from "@/app/api/session/clear-cache-later/route";'],
      [other, 'export { POST } from "../worker/run/route";'],
      [other, 'const ADDRESS = "/api/session/clear-cache";'],
      [other, 'import { CLEAR_CACHE_PATH } from "@/lib/security/picture-cache";'],
      [other, '// copied from "./route" in the clear-cache folder'],
    ])
      expect(importsTheRoute(file, text), text).toBe(false);
  });

  it("is sent only by the endpoint's route: nothing outside the tests imports or re-exports the route module", () => {
    const importing = scanned().filter((file) => !isTest(file) && importsTheRoute(file, readFileSync(file, "utf8")));
    expect(importing).toEqual([]);
  });

  it("is sent from the endpoint, so the module really does hold it", () => {
    expect(readFileSync(MODULE, "utf8")).toContain('"Clear-Site-Data"');
  });
});
