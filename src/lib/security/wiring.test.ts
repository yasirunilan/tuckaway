import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { fixedSecurityHeaders, storageOrigin, StorageOriginError } from "./headers";

// Where the policy is attached. The proxy sends it with a nonce on what it
// handles; next.config.ts sends the fixed form and the companions on every
// path, which is what reaches the files the proxy never sees. A route-by-route
// check against the built app is in tests/built/.

const ROOT = process.cwd();
const SETTING = "NEXT_PUBLIC_SUPABASE_URL";
const before = process.env[SETTING];

afterEach(() => {
  if (before === undefined) delete process.env[SETTING];
  else process.env[SETTING] = before;
  vi.resetModules();
});

async function loadConfig() {
  vi.resetModules();
  return (await import("../../../next.config")).default;
}

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : [];
  });
}

describe("next.config.ts", () => {
  it("sends the fixed policy and the companions on every path, in one rule", async () => {
    process.env[SETTING] = "https://abcdefgh.supabase.co";
    const config = await loadConfig();
    const rules = await config.headers!();
    expect(rules).toEqual([
      { source: "/:path*", headers: fixedSecurityHeaders({ storageOrigin: "https://abcdefgh.supabase.co", development: false }) },
    ]);
  });

  it("builds without a storage origin when the setting is unset", async () => {
    delete process.env[SETTING];
    const config = await loadConfig();
    const [rule] = await config.headers!();
    expect(rule.headers).toEqual(fixedSecurityHeaders({ storageOrigin: null, development: false }));
  });

  it("refuses to load with a storage setting that cannot be used", async () => {
    process.env[SETTING] = "http://storage.example.org";
    // A fresh module graph has its own copy of the error class, so it is matched by name.
    await expect(loadConfig()).rejects.toMatchObject({ name: new StorageOriginError("x").name, message: expect.stringContaining(`${SETTING} is not a usable storage address`) });
  });

  it("reads the same setting the proxy reads", () => {
    expect(readFileSync(path.join(ROOT, "next.config.ts"), "utf8")).toContain(`storageOrigin(process.env.${SETTING})`);
    expect(readFileSync(path.join(ROOT, "src/lib/supabase/env.ts"), "utf8")).toContain(`process.env.${SETTING}`);
    expect(storageOrigin("http://127.0.0.1:54321")).toBe("http://127.0.0.1:54321");
  });
});

describe("the one place each part is made", () => {
  const files = [...sourceFiles(path.join(ROOT, "src")), path.join(ROOT, "next.config.ts")].map((file) => [path.relative(ROOT, file), readFileSync(file, "utf8")] as const);

  // The second named exception: the export's bookmarks.html (USE-46) is a
  // file the owner downloads and may open from disk, never served by the
  // server, so it carries one fixed policy of its own that lets it load and
  // run nothing (threat 118), pinned in src/lib/export/bookmarks.test.ts.
  it("writes directives in src/lib/security/headers.ts only, and the export's bookmarks file", () => {
    const writing = files.filter(([, text]) => /\b(script-src|default-src|frame-ancestors)\b/.test(text)).map(([file]) => file);
    expect(writing.sort()).toEqual(["src/lib/export/bookmarks.ts", "src/lib/security/headers.ts"]);
    const policies = files.find(([file]) => file === "src/lib/export/bookmarks.ts")![1].match(/(?:default|script|frame)-[a-z-]*[^"`]*/g);
    expect(policies).toEqual(["default-src 'none'"]);
  });

  // The share worker's offline page is built on the device and never served
  // by the server, so it carries a fixed policy of its own. It is made in
  // headers.ts with the rest since USE-388, and pinned in
  // src/lib/share/sw.test.ts. public/sw.js, which git ignores, is that worker
  // as built from src/lib/share/worker/, so a copy of the policy is in it.
  it("writes directives in no file of public/ that is in the repository", () => {
    const writing = sourceFiles(path.join(ROOT, "public"))
      .filter((file) => /\b(script-src|default-src|frame-ancestors|style-src)\b/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(ROOT, file));
    expect(writing.filter((file) => file !== "public/sw.js")).toEqual([]);
    expect(files.filter(([, text]) => /offlinePagePolicy\(/.test(text)).map(([file]) => file).sort()).toEqual(["src/lib/security/headers.ts", "src/lib/share/worker/offline-page.ts"]);
  });

  it("makes the per-request policy and its nonce in src/proxy.ts only", () => {
    expect(files.filter(([, text]) => /contentSecurityPolicy\(/.test(text)).map(([file]) => file).sort()).toEqual(["src/lib/security/headers.ts", "src/proxy.ts"]);
    expect(files.filter(([, text]) => /getRandomValues|randomBytes|randomUUID/.test(text) && /nonce/i.test(text)).map(([file]) => file)).toEqual(["src/proxy.ts"]);
  });

  it("attaches the fixed headers from next.config.ts only", () => {
    expect(files.filter(([, text]) => /fixedSecurityHeaders\(/.test(text)).map(([file]) => file).sort()).toEqual(["next.config.ts", "src/lib/security/headers.ts"]);
  });

  it("draws no style attribute or <style> element anywhere, which style-src 'self' would refuse", () => {
    const styled = files.filter(([file, text]) => file.endsWith(".tsx") && /\sstyle=\{|<style[\s>]/.test(text)).map(([file]) => file);
    expect(styled).toEqual([]);
  });

  it("has an error page of its own, since Next.js's styles itself inline", () => {
    const page = files.find(([file]) => file === "src/app/global-error.tsx");
    expect(page?.[1]).toContain('from "./document"');
  });

  it("sets the companion headers nowhere else", () => {
    const setting = files.filter(([, text]) => /X-Frame-Options|Referrer-Policy|Permissions-Policy|X-Content-Type-Options/i.test(text)).map(([file]) => file);
    expect(setting).toEqual(["src/lib/security/headers.ts"]);
  });
});
