import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import { config } from "./proxy";

const runsOn = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });

/** Every address pattern the app has, read from the route files, so a new route is covered without being listed. */
function routePatterns(): string[] {
  const root = fileURLToPath(new URL("./app", import.meta.url));
  const found: string[] = [];
  const walk = (folder: string, path: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const group = entry.name.startsWith("(") && entry.name.endsWith(")");
        walk(`${folder}/${entry.name}`, group ? path : `${path}/${entry.name}`);
      } else if (/^(page|route)\.[jt]sx?$/.test(entry.name)) {
        found.push(path || "/");
      }
    }
  };
  walk(root, "");
  return found.sort();
}

// The addresses `next dev` (Turbopack) gives the sign-in page's files, as the
// page writes them: "[", "]" and "@" escaped by encodeURIComponent (USE-79).
// The last is how `next dev --webpack` names a page's file under [id].
const DEV_FILES = [
  "/_next/static/chunks/%5Broot-of-the-server%5D__0gneo_kbjjwid._.css",
  "/_next/static/chunks/%5Broot-of-the-server%5D__12v7-sp1golt4._.js",
  "/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
  "/_next/static/chunks/%5Bnext%5D_internal_font_google_geist_52676262_module_css_1igg3k2-ikub5._.single.css",
  "/_next/static/chunks/1d-e_%40swc_helpers_cjs_0vr8oi4o5ewcf._.js",
  "/_next/static/chunks/app/items/%5Bid%5D/page.js",
];
const SKIPPED_ESCAPES = ["%5B", "%5D", "%40"];
const hex = (byte: number) => byte.toString(16).padStart(2, "0");

describe("the proxy matcher", () => {
  it.each(["/_next/static/chunks/app.js", "/_next/static/chunks/app.js?dpl=a%20b", "/_next/static/media/font.woff2", "/_next/image", "/_next/image?url=%2Fa.png&w=64&q=75", "/favicon.ico", "/apple-icon.png", "/apple-icon.png?abc123"])(
    "skips the framework asset %s",
    (url) => {
      expect(runsOn(url)).toBe(false);
    },
  );

  it.each(DEV_FILES)("skips the development file %s", (url) => {
    expect(runsOn(url)).toBe(false);
  });

  // Every escape there is, in both cases: only the three that file addresses
  // hold are skipped. Any other, decodable or not, still reaches the proxy.
  it.each(Array.from({ length: 256 }, (_, byte) => [hex(byte).toUpperCase(), hex(byte)]).flat())("skips a /_next/static/ address with %%%s only if it is one of the three", (code) => {
    const escape = `%${code}`;
    expect(runsOn(`/_next/static/chunks/a${escape}b.js`)).toBe(!SKIPPED_ESCAPES.includes(escape));
  });

  it.each(["/manifest.webmanifest", "/sw.js", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/icons/icon-monochrome-512.png"])("skips the installable app's file %s", (url) => {
    expect(runsOn(url)).toBe(false);
  });

  it.each(["/.well-known/assetlinks.json", "/.well-known/assetlinks.json?x=1"])("skips the Android app's Digital Asset Links file %s", (url) => {
    expect(runsOn(url)).toBe(false);
  });

  // USE-119: the signed-out sign-in page shows Google's G.
  it.each(["/google-g-light.png", "/google-g-dark.png", "/google-g-light.png?x=1"])("skips Google's G for the sign-in page, %s", (url) => {
    expect(runsOn(url)).toBe(false);
  });

  it.each([
    "/",
    "/sign-in",
    "/items/1",
    "/items/x.png",
    "/logo.svg",
    "/api/items",
    "/export",
    "/api/export",
    "/api/export/items",
    "/api/export/links",
    "/_next/staticfoo",
    "/_next/static",
    "/_next/static-files/x",
    "/_next/imagefoo",
    "/_next/image/extra",
    "/_next/data/build/index.json",
    "/favicon.icoX",
    "/favicon.ico/extra",
    "/favicon.icon",
    "/faviconXico",
    "/x/_next/static/a.js",
    "/x/favicon.ico",
    // No built file has a percent sign; an undecodable one would get a bare 500 without the proxy.
    "/_next/static/%zz",
    "/_next/static/%",
    "/_next/static/chunks/%E0%A4%A",
    "/_next/static/%41",
    "/_next/static/chunks/a%2Fb.js",
    // Only %5B, %5D and %40 are skipped, upper case, each a whole escape, and only under /_next/static/.
    "/_next/static/%5b",
    "/_next/static/%5d.js",
    "/_next/static/%5B%zz",
    "/_next/static/%5B%",
    "/_next/static/%5",
    "/_next/static/%%5B",
    "/_next/static/%5B%2F",
    "/_next/static/%5B%2E%2E",
    "/_next/static/%5B%5C",
    "/_next/static/%5Bx%5D%41",
    "/_next/static/chunks/%5Broot%5D.js%E0%A4%A",
    "/_next/static%5B/x.js",
    "/_next/static%40",
    "/_next/staticfoo%5B",
    "/_next/%5Bstatic%5D/x.js",
    "/_next/image%5B",
    "/x/_next/static/%5Bx%5D.js",
    "/%5B_next%5D/static/x.js",
    // The installable app's files are skipped by exact name only.
    "/sw.jsx",
    "/x/sw.js",
    "/sw.js/x",
    "/sw.js/",
    "/swXjs",
    "/manifest.webmanifestx",
    "/x/manifest.webmanifest",
    "/manifest.webmanifest/x",
    "/icons",
    "/icons/",
    "/icons/a/b.png",
    "/icons/%41.png",
    "/icons/x.png/y",
    "/icons/X.png",
    "/icons/.png",
    "/icons/x.pngx",
    "/icons/nothing.png",
    "/icons/icon-193.png",
    "/icons/icon-192.png/x",
    "/icons/icon-192.pngx",
    "/x/icons/icon-192.png",
    "/icons/icon-monochrome-192.png",
    "/icons/icon-monochrome-512.pngx",
    // The Apple touch icon is skipped by exact name only, like the favicon.
    "/apple-icon.pngx",
    "/apple-icon.png/x",
    "/apple-icon.jpg",
    "/apple-iconXpng",
    "/x/apple-icon.png",
    "/apple-touch-icon.png",
    "/share",
    "/share-target",
    "/share?id=x",
    // Google's G is skipped by exact name only (USE-119).
    "/google-g-light.pngx",
    "/google-g-light.png/x",
    "/google-g-light.png/",
    "/google-g-light.jpg",
    "/google-g-lightXpng",
    "/google-g-blue.png",
    "/google-g-.png",
    "/google-g-Light.png",
    "/x/google-g-light.png",
    "/sign-in/google-g-light.png",
    "/google-g-light%2Epng",
    "/%67oogle-g-light.png",
    "/sign-in/google",
    "/sign-in/google/callback",
    // The Digital Asset Links file is skipped by exact address only (USE-74).
    "/.well-known/assetlinks.jsonX",
    "/.well-known/assetlinks.jsonx",
    "/.well-known/assetlinks.json/",
    "/.well-known/assetlinks.json/x",
    "/.well-known/assetlinks.json.bak",
    "/.well-known/assetlinksXjson",
    "/.well-known/Assetlinks.json",
    "/.well-known/assetlinks.JSON",
    "/.well-known/other.json",
    "/.well-known/security.txt",
    "/.well-known/apple-app-site-association",
    "/.well-known",
    "/.well-known/",
    "/.well-known/x/assetlinks.json",
    "/x/.well-known/assetlinks.json",
    "/Xwell-known/assetlinks.json",
    "/well-known/assetlinks.json",
    "/assetlinks.json",
    "/%2Ewell-known/assetlinks.json",
    "/%2ewell-known/assetlinks.json",
    "/.well-known/assetlinks%2Ejson",
    "/.well-known/assetlinks%2ejson",
    "/.well-known%2Fassetlinks.json",
    "/.well-known/%61ssetlinks.json",
    "/.well%2Dknown/assetlinks.json",
  ])("runs on %s", (url) => {
    expect(runsOn(url)).toBe(true);
  });
});

// Routes the matcher skips on purpose, by exact address. Each reads no
// session and no data; the tests above pin the skip.
const UNGATED_ROUTES = new Set(["/.well-known/assetlinks.json"]);

describe("the proxy matcher on every route of the app", () => {
  const patterns = routePatterns().filter((pattern) => !UNGATED_ROUTES.has(pattern));
  // A parameter filled with a plain value, with each escape that is skipped
  // under /_next/static/, and with one that is not.
  const values = ["0b0e7c0a-41c5-4f4e-8d57-0d9f6f0e7a11", "%5Bx%5D", "%40x", "x%5D", "%41"];
  const addresses = [
    ...new Set(
      patterns.flatMap((pattern) =>
        values.flatMap((value) => {
          const filled = pattern.replace(/\[\[?\.{0,3}[^\]]+\]\]?/g, value);
          return [filled, `${filled === "/" ? "" : filled}/${value}`];
        }),
      ),
    ),
  ];

  it("reads the pages and endpoints of the app, and leaves out only the routes skipped on purpose", () => {
    expect(routePatterns().filter((pattern) => UNGATED_ROUTES.has(pattern))).toEqual([...UNGATED_ROUTES]);
    expect(patterns).toEqual(
      expect.arrayContaining(["/", "/sign-in", "/sign-in/app-code", "/items/[id]", "/settings", "/export", "/import", "/share", "/share-target", "/api/[[...rest]]", "/api/items/[id]", "/api/capture"]),
    );
  });

  it.each(addresses)("runs on %s", (url) => {
    expect(runsOn(url)).toBe(true);
  });
});
