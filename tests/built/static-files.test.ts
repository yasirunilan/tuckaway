import { readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, inject, it } from "vitest";

// A signed-out visitor's sign-in page gets every file it names: its scripts,
// its styles and the fonts the styles name. Under `next dev` the proxy sent
// some of them to sign-in, because their addresses hold "%5B" ("[") or "%40"
// ("@") and the matcher skipped no /_next/static/ address with a percent sign
// (USE-79). A production build names no file that way; this checks that it
// still does not, and that the files it does name are served.
// Needs `pnpm build`.

const BASE = inject("builtApp");
const STATIC = path.join(process.cwd(), ".next", "static");
const FIXED_SCRIPT_POLICY = "script-src 'none'";

const get = (address: string) => fetch(new URL(address, BASE), { redirect: "manual" });

/** The /_next/ addresses a page or a style file names, as written there. */
function namedFiles(text: string, from: string): string[] {
  const attributes = [...text.matchAll(/(?:src|href)="(\/_next\/[^"]+)"/g)].map((match) => match[1]);
  const urls = [...text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((match) => new URL(match[1], new URL(from, BASE)).pathname);
  return [...attributes, ...urls.filter((address) => address.startsWith("/_next/"))].map((address) => address.replaceAll("&amp;", "&"));
}

function builtFiles(folder: string, prefix = ""): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? builtFiles(path.join(folder, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

describe("the files of the sign-in page, signed out", () => {
  it("are each served, none sent to sign-in", async () => {
    const page = await get("/sign-in");
    expect(page.status).toBe(200);
    const pending = namedFiles(await page.text(), "/sign-in");
    const seen = new Set<string>();
    const styles: string[] = [];
    while (pending.length > 0) {
      const address = pending.shift()!;
      if (seen.has(address)) continue;
      seen.add(address);
      const reply = await get(address);
      expect(reply.status, address).toBe(200);
      expect(reply.headers.get("location"), address).toBeNull();
      if (address.endsWith(".css")) {
        styles.push(address);
        pending.push(...namedFiles(await reply.text(), address));
      } else {
        await reply.arrayBuffer();
      }
    }
    // The page names scripts and styles, and the styles name fonts: the check
    // is not passing on an empty page.
    const files = [...seen];
    expect(files.some((address) => /^\/_next\/static\/chunks\/.+\.js$/.test(address))).toBe(true);
    expect(styles.length).toBeGreaterThan(0);
    expect(files.some((address) => /^\/_next\/static\/media\/.+\.woff2$/.test(address))).toBe(true);
  });
});

describe("the names of the built files", () => {
  // Letters, digits, "_", "-" and "." only, so no address of a built file has
  // a percent escape and none ever reached the proxy, before USE-79 or after.
  it("need no escape in an address", () => {
    const files = builtFiles(STATIC);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !/^[A-Za-z0-9_.\-/]+$/.test(file))).toEqual([]);
  });
});

describe("a /_next/static/ address with a percent escape, signed out", () => {
  // The built server matches the address as written, escapes and all, as the
  // unit tests of the matcher do.
  it.each(["/_next/static/chunks/%5Bno-such-file%5D.js", "/_next/static/chunks/a_%40no-such-file.js"])("%s is not seen by the proxy: Next.js's 404, with the fixed policy", async (address) => {
    const reply = await get(address);
    expect(reply.status).toBe(404);
    expect(reply.headers.get("content-security-policy")).toContain(FIXED_SCRIPT_POLICY);
    await reply.arrayBuffer();
  });

  it.each(["/_next/static/chunks/%41.js", "/_next/static/chunks/%5b.js", "/_next/static/%zz"])("%s is seen by the proxy and sent to sign-in", async (address) => {
    const reply = await get(address);
    expect(reply.status).toBe(307);
    expect(new URL(reply.headers.get("location") ?? "", BASE).pathname).toBe("/sign-in");
    expect(reply.headers.get("content-security-policy")).not.toContain(FIXED_SCRIPT_POLICY);
    await reply.arrayBuffer();
  });
});
