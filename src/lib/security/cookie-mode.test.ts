import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { hostCookieName } from "./cookie-mode";

// The one flag behind the `__Host-` prefix and `Secure` (USE-70, threat 185),
// and the guard that keeps every production build on it.

const ROOT = process.cwd();

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function secureIn(mode: string): Promise<boolean> {
  vi.stubEnv("NODE_ENV", mode);
  vi.resetModules();
  return (await import("./cookie-mode")).SECURE_COOKIES;
}

describe("the cookie mode", () => {
  it("is secure in a production build only", async () => {
    expect(await secureIn("production")).toBe(true);
    for (const mode of ["development", "test", ""]) expect(await secureIn(mode), mode).toBe(false);
  });

  it("prefixes a name exactly when the cookie is secure", () => {
    expect(hostCookieName("tuckaway-x", true)).toBe("__Host-tuckaway-x");
    expect(hostCookieName("tuckaway-x", false)).toBe("tuckaway-x");
  });
});

// `next build` writes NODE_ENV "development" into the bundle only for a
// development build. Such a build would run in production with no prefix and
// no `Secure` on its cookies, and nothing would show it.
describe("a production build is never a development build (threat 185)", () => {
  const why = "a development build turns off the __Host- prefix and Secure on the session cookie (threat 185)";

  it("next.config.ts does not allow development builds", async () => {
    const config = (await import("../../../next.config")).default;
    const experimental = (config.experimental ?? {}) as Record<string, unknown>;
    expect(Boolean(experimental.allowDevelopmentBuild), why).toBe(false);
    // Written out anywhere in the file, even where the object above would not show it.
    expect(readFileSync(path.join(ROOT, "next.config.ts"), "utf8"), why).not.toMatch(/allowDevelopmentBuild/);
  });

  it("no script and no deployment setting builds with --debug-prerender, which allows one", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    // The share worker is built first (USE-388), and then the app, by `next build`.
    expect(pkg.scripts.build).toMatch(/^node scripts\/build-share-worker\.mjs production && next build\b/);
    for (const [name, script] of Object.entries(pkg.scripts)) expect(script, `${name}: ${why}`).not.toMatch(/debug-prerender/);
    expect(readFileSync(path.join(ROOT, "vercel.json"), "utf8"), why).not.toMatch(/debug-prerender|allowDevelopmentBuild/);
  });
});
