import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import { config } from "./proxy";

const runsOn = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });

describe("the proxy matcher", () => {
  it.each(["/_next/static/chunks/app.js", "/_next/static/chunks/app.js?dpl=a%20b", "/_next/static/media/font.woff2", "/_next/image", "/_next/image?url=%2Fa.png&w=64&q=75", "/favicon.ico", "/apple-icon.png", "/apple-icon.png?abc123"])(
    "skips the framework asset %s",
    (url) => {
      expect(runsOn(url)).toBe(false);
    },
  );

  it.each(["/manifest.webmanifest", "/sw.js", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/icons/icon-monochrome-512.png"])("skips the installable app's file %s", (url) => {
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
  ])("runs on %s", (url) => {
    expect(runsOn(url)).toBe(true);
  });
});
