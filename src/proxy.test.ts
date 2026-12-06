import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import { config } from "./proxy";

const runsOn = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });

describe("the proxy matcher", () => {
  it.each(["/_next/static/chunks/app.js", "/_next/static/chunks/app.js?dpl=a%20b", "/_next/static/media/font.woff2", "/_next/image", "/_next/image?url=%2Fa.png&w=64&q=75", "/favicon.ico"])(
    "skips the framework asset %s",
    (url) => {
      expect(runsOn(url)).toBe(false);
    },
  );

  it.each([
    "/",
    "/sign-in",
    "/items/1",
    "/items/x.png",
    "/logo.svg",
    "/api/items",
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
  ])("runs on %s", (url) => {
    expect(runsOn(url)).toBe(true);
  });
});
