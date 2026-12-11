import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { madeUpContentKey, makeContentKey } from "../../../scripts/content-key.mjs";
import { ContentKeyError, contentKeyLogLine } from "./errors";
import { readMainKey } from "./main-key";

// The one reader of the main key (USE-134). This file and main-key.ts are
// the only ones under src/ that may name its two settings.

type Env = Record<string, string | undefined>;
const env = (made: { key: string; check: string }, more: Env = {}): Env => ({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: made.check, ...more });

/** The code readMainKey refuses these settings with, or null when it takes them. */
function refusal(settings: Env): string | null {
  try {
    readMainKey(settings);
    return null;
  } catch (error) {
    if (error instanceof ContentKeyError) return error.code;
    throw error;
  }
}

let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => quiet.mockRestore());

describe("the main key", () => {
  it("opens a key and check value made by the owner's script, in production", () => {
    const made = makeContentKey("k1");
    const main = readMainKey(env(made, { VERCEL_ENV: "production" }));
    expect(main.kekId).toBe("k1");
    expect(main.key.type).toBe("secret");
    expect(main.key.symmetricKeySize).toBe(32);
    // The bytes were wiped after the key object was made, and the object kept its own copy.
    expect(main.key.export().equals(Buffer.from(made.key.slice(3), "base64url"))).toBe(true);
  });

  it("takes any key id from k1 to k999", () => {
    for (const id of ["k1", "k42", "k999"]) expect(readMainKey(env(makeContentKey(id))).kekId).toBe(id);
  });

  it("takes a made-up key (k0) anywhere but production", () => {
    const made = madeUpContentKey();
    for (const vercelEnv of [undefined, "preview", "development", ""]) {
      expect(readMainKey(env(made, { VERCEL_ENV: vercelEnv })).kekId).toBe("k0");
    }
    expect(refusal(env(made, { VERCEL_ENV: "production" }))).toBe("made_up_key");
  });

  it("ignores blanks and a line break around either setting", () => {
    const made = makeContentKey("k1");
    expect(readMainKey({ CONTENT_KEY: ` ${made.key}\n`, CONTENT_KEY_CHECK: `\t${made.check}\r\n` }).kekId).toBe("k1");
  });

  it("reads the settings again only when they change", () => {
    const first = makeContentKey("k1");
    const second = makeContentKey("k1");
    const one = readMainKey(env(first));
    expect(readMainKey(env(first))).toBe(one);
    const two = readMainKey(env(second));
    expect(two).not.toBe(one);
    expect(two.key.equals(one.key)).toBe(false);
  });

  describe("is refused, with its code", () => {
    const made = makeContentKey("k1");
    const [id, encoded] = made.key.split(".");

    it.each([
      ["no key", { CONTENT_KEY_CHECK: made.check }],
      ["an empty key", { CONTENT_KEY: "", CONTENT_KEY_CHECK: made.check }],
      ["a key of blanks", { CONTENT_KEY: " \n ", CONTENT_KEY_CHECK: made.check }],
    ])("missing: %s", (_name, settings) => {
      expect(refusal(settings)).toBe("missing");
    });

    // The last character carries two bits that must be zero: "A" and "B" differ only there.
    const last = encoded.at(-1)!;
    const twin = "AEIMQUYcgkosw048".includes(last) ? String.fromCharCode(last.charCodeAt(0) + 1) : null;

    it.each([
      ["no id", encoded],
      ["an id of four digits", `k1000.${encoded}`],
      ["an id in capitals", `K1.${encoded}`],
      ["a character short", `${id}.${encoded.slice(1)}`],
      ["a character over", `${id}.${encoded}A`],
      ["a blank inside", `${id}.${encoded.slice(0, 20)} ${encoded.slice(21)}`],
      ["the paper form, in blocks", `${id}. ${encoded.match(/.{1,4}/g)!.join(" ")}`],
      ["plain base64's characters", `${id}.${encoded.slice(0, 41)}+/`],
      ["base64 padding", `${id}.${encoded}=`],
      ...(twin ? ([["the same bytes written another way", `${id}.${encoded.slice(0, -1)}${twin}`]] as [string, string][]) : []),
    ])("malformed: %s", (_name, key) => {
      expect(refusal({ CONTENT_KEY: key, CONTENT_KEY_CHECK: made.check })).toBe("malformed");
    });

    it("check_missing: a key with no check value", () => {
      expect(refusal({ CONTENT_KEY: made.key })).toBe("check_missing");
      expect(refusal({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: " " })).toBe("check_missing");
    });

    it.each([
      ["made with another key of the same id", makeContentKey("k1").check],
      ["with one character changed", `${made.check.slice(0, 10)}${made.check[10] === "A" ? "B" : "A"}${made.check.slice(11)}`],
      ["cut short", made.check.slice(0, -4)],
      ["with no id", made.check.slice(3)],
      ["not base64url", `k1.${"!".repeat(40)}`],
      ["the key itself", made.key],
    ])("check_failed: a check value %s", (_name, check) => {
      expect(refusal({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: check })).toBe("check_failed");
    });

    it("ids_differ: the check value of a key with another id", () => {
      expect(refusal({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: makeContentKey("k2").check })).toBe("ids_differ");
      // The same bytes cannot pass for another id: the id is inside the check's binding.
      expect(refusal({ CONTENT_KEY: `k2.${encoded}`, CONTENT_KEY_CHECK: `k2.${made.check.slice(3)}` })).toBe("check_failed");
    });

    it("made_up_key: k0 in production, even with its own check value", () => {
      expect(refusal(env(madeUpContentKey(), { VERCEL_ENV: "production" }))).toBe("made_up_key");
    });
  });
});

describe("the log line", () => {
  it("is written once per code in a process, and holds no value from the settings", async () => {
    // A process of its own: the modules, and the codes already written, start afresh.
    vi.resetModules();
    const fresh = await import("./main-key");
    const { ContentKeyError: FreshError } = await import("./errors");
    const lines: string[] = [];
    quiet.mockImplementation((line: unknown) => void lines.push(String(line)));
    const made = makeContentKey("k1");
    const other = makeContentKey("k1");
    const wrong = { CONTENT_KEY: other.key, CONTENT_KEY_CHECK: made.check };
    for (let request = 0; request < 3; request += 1) expect(() => fresh.readMainKey(wrong)).toThrow(FreshError);
    expect(() => fresh.readMainKey({ CONTENT_KEY_CHECK: made.check })).toThrow(FreshError);
    expect(lines).toEqual([contentKeyLogLine("check_failed"), contentKeyLogLine("missing")]);
    for (const value of [made.key, made.check, other.key, other.key.slice(3), made.check.slice(3)]) {
      for (const line of lines) expect(line).not.toContain(value);
    }
    // A good key writes nothing.
    fresh.readMainKey(env(made));
    expect(lines).toHaveLength(2);
  });

  it("is not written for a good key", async () => {
    vi.resetModules();
    const fresh = await import("./main-key");
    fresh.readMainKey(env(makeContentKey("k3")));
    expect(quiet).not.toHaveBeenCalled();
  });
});

describe("what the owner's script makes (scripts/content-key.mjs)", () => {
  it("opens here, for every id it accepts, and its made-up key is k0", () => {
    for (const id of ["k1", "k2", "k999"]) expect(refusal(env(makeContentKey(id), { VERCEL_ENV: "production" }))).toBeNull();
    expect(madeUpContentKey().key).toMatch(/^k0\.[A-Za-z0-9_-]{43}$/);
  });

  it("is a new key every time", () => {
    const keys = new Set(Array.from({ length: 20 }, () => makeContentKey("k1").key));
    expect(keys.size).toBe(20);
  });
});
