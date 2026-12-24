import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { madeUpContentKey, makeContentKey } from "../scripts/content-key.mjs";
import { describeBuildKey, findBuildKeys, NO_KEY } from "./built/build-key";

// How the built app's leak test learns the key the build read (USE-153): it
// may search only for a made-up key, and it never shows any other. Every key
// here is made up, in a temporary folder that is removed afterwards.

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "tuckaway-build-key-"));
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

const write = (file: string, text: string) => writeFileSync(path.join(folder, file), text);
const describedIn = () => describeBuildKey(findBuildKeys(folder));

/** Every way the test could leak `key`: its text, its body, any 8 characters of the body, and its bytes as hex and base64. */
function leaks(key: string): string[] {
  const body = key.slice(key.indexOf(".") + 1);
  const bytes = Buffer.from(body, "base64url");
  const runs = Array.from({ length: body.length - 7 }, (_, at) => body.slice(at, at + 8));
  return [key, body, ...runs, bytes.toString("hex"), bytes.toString("base64")];
}

describe("the key a build read, for the leak test", () => {
  it("is refused when it is not a made-up key, and the message names only the file and the key's id", () => {
    const real = makeContentKey("k1");
    write(".env.local", `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nCONTENT_KEY=${real.key}\nCONTENT_KEY_CHECK=${real.check}\n`);
    const described = describedIn();
    expect(described).toEqual({
      ok: false,
      message:
        ".env.local sets CONTENT_KEY, and it is not a made-up key (id k1). This test runs only on a build made with a made-up key, and never shows the key. " +
        "Move that key out of the repository's env files, then run pnpm content-key:new --made-up --out .env.local and pnpm build.",
    });
  });

  it.each(["k1", "k2", "k999"])("holds no part of a %s key, in the message or anywhere in what it returns", (id) => {
    const real = makeContentKey(id);
    write(".env.local", `CONTENT_KEY=${real.key}\n`);
    const described = describedIn();
    expect(described.ok).toBe(false);
    const everything = JSON.stringify(described);
    for (const leak of leaks(real.key)) expect(everything).not.toContain(leak);
  });

  it("gives a made-up key, the one the build read, to search for", () => {
    const madeUp = madeUpContentKey();
    write(".env.local", `CONTENT_KEY=${madeUp.key}\nCONTENT_KEY_CHECK=${madeUp.check}\n`);
    expect(describedIn()).toEqual({ ok: true, key: madeUp.key });
  });

  it.each([
    ["a value that is not a key", "not-a-key-at-all"],
    ["a key's body with no id", makeContentKey("k1").key.slice(3)],
    ["an id of four digits", `k1000.${makeContentKey("k1").key.slice(3)}`],
  ])("names no id for %s: it is not in the key's form", (_name, value) => {
    write(".env", `CONTENT_KEY=${value}\n`);
    const described = describedIn();
    expect(described.ok).toBe(false);
    expect(described.ok ? "" : described.message).toContain(".env sets CONTENT_KEY, and it is not a made-up key (not in the key's form).");
    expect(JSON.stringify(described)).not.toContain(value);
  });

  it("names the id of a made-up key that is cut short, and nothing of the rest", () => {
    const cut = madeUpContentKey().key.slice(0, -1);
    write(".env.local", `CONTENT_KEY=${cut}\n`);
    const described = describedIn();
    expect(described.ok ? "" : described.message).toContain("(id k0)");
    for (const leak of leaks(cut)) expect(JSON.stringify(described)).not.toContain(leak);
  });

  it("reads every env file, in the order Next.js does for a production build, and searches for the first one's key", () => {
    const keys = Object.fromEntries([".env.production.local", ".env.local", ".env.production", ".env"].map((file) => [file, madeUpContentKey().key]));
    const order = Object.keys(keys);
    for (const [at, file] of [...order].reverse().entries()) {
      write(file, `CONTENT_KEY=${keys[file]}\n`);
      // The files written so far, in Next.js's order: the build takes the first one's key.
      const set = order.slice(order.length - 1 - at);
      expect(findBuildKeys(folder), file).toEqual(set.map((name) => ({ file: name, value: keys[name] })));
      expect(describedIn(), file).toEqual({ ok: true, key: keys[file] });
    }
    // A file without the setting is passed over.
    write(".env.production.local", "OTHER=1\n");
    expect(findBuildKeys(folder).map(({ file }) => file)).toEqual([".env.local", ".env.production", ".env"]);
    expect(describedIn()).toEqual({ ok: true, key: keys[".env.local"] });
  });

  // USE-160: only the first file that set the key was read, so a real key in
  // a later one went unnoticed, though the docs say any env file.
  it.each([".env.production", ".env"])("is refused for a real key in %s, after the made-up key the build read", (later) => {
    const madeUp = madeUpContentKey();
    const real = makeContentKey("k1");
    write(".env.local", `CONTENT_KEY=${madeUp.key}\nCONTENT_KEY_CHECK=${madeUp.check}\n`);
    write(later, `CONTENT_KEY=${real.key}\nCONTENT_KEY_CHECK=${real.check}\n`);
    const described = describedIn();
    expect(described).toEqual({
      ok: false,
      message:
        `${later} sets CONTENT_KEY, and it is not a made-up key (id k1). This test runs only on a build made with a made-up key, and never shows the key. ` +
        "Move that key out of the repository's env files, then run pnpm content-key:new --made-up --out .env.local and pnpm build.",
    });
    for (const leak of leaks(real.key)) expect(JSON.stringify(described)).not.toContain(leak);
  });

  it("says how to build with a made-up key when no env file sets one, as before", () => {
    expect(findBuildKeys(folder)).toEqual([]);
    expect(describedIn()).toEqual({ ok: false, message: NO_KEY });
    expect(NO_KEY).toBe("Build with a made-up content key: `pnpm content-key:new --made-up --out .env.local`, then `pnpm build`");
  });
});
