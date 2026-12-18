import { createSecretKey } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { madeUpContentKey, makeContentKey } from "../../../scripts/content-key.mjs";
import { seal } from "./envelope";
import { wrongNextKeys } from "../../../tests/content-key-env";
import { ContentKeyError, contentKeyLogLine } from "./errors";
import { readMainKey, readMainKeys } from "./main-key";

// The one reader of the main key (USE-134). This file and main-key.ts are
// the only ones under src/ that may name its two settings.

type Env = Record<string, string | undefined>;
const env = (made: { key: string; check: string }, more: Env = {}): Env => ({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: made.check, ...more });

/**
 * A check value for the bytes of `keyText`, under any id. Sealed here from
 * the documented binding, because the app's own refuses an id that is not in
 * its form (USE-153).
 */
function checkUnder(keyText: string, id: string): string {
  const bytes = Buffer.from(keyText.split(".")[1], "base64url");
  const sealed = seal(createSecretKey(bytes), Buffer.from("tuckaway content key check 1", "utf8"), Buffer.from(`tuckaway:1:content-key-check:${id}`, "utf8"));
  return `${id}.${sealed.toString("base64url")}`;
}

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
    // The bytes were wiped after the key object was made. Node 26 copies them
    // into the object, so it still holds the key.
    expect(main.key.export().equals(Buffer.from(made.key.slice(3), "base64url"))).toBe(true);
  });

  it("takes any key id from k1 to k999", () => {
    for (const id of ["k1", "k42", "k999"]) expect(readMainKey(env(makeContentKey(id))).kekId).toBe(id);
  });

  it("takes a check value sealed by this file's own helper, so the refusals below that use it are about the id", () => {
    const made = makeContentKey("k1");
    expect(readMainKey({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: checkUnder(made.key, "k1") }).kekId).toBe("k1");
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
      ["an id with a leading zero", `k01.${encoded}`],
      ["zero written twice", `k00.${encoded}`],
      ["an id of three digits, two of them leading zeros", `k001.${encoded}`],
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

    // Before USE-153 a k01 key with its own check value was taken, as a key
    // other than k1 that reads as k1 (decision 124).
    it.each(["k00", "k01", "k001"])("malformed: a key with the id %s and its own check value, in production too", (id) => {
      const settings = { CONTENT_KEY: `${id}.${encoded}`, CONTENT_KEY_CHECK: checkUnder(made.key, id) };
      expect(refusal(settings)).toBe("malformed");
      expect(refusal({ ...settings, VERCEL_ENV: "production" })).toBe("malformed");
    });

    it("malformed: a made-up key with zero written another way, so production takes no made-up key", () => {
      const madeUp = madeUpContentKey();
      for (const id of ["k00", "k000"]) {
        const settings = { CONTENT_KEY: `${id}.${madeUp.key.slice(3)}`, CONTENT_KEY_CHECK: checkUnder(madeUp.key, id), VERCEL_ENV: "production" };
        expect(refusal(settings), id).toBe("malformed");
      }
    });

    // The reader stays strict: the owner's tools take the whole line, the app does not.
    it("malformed: the whole line pasted as the value, as the key file holds it", () => {
      expect(refusal({ CONTENT_KEY: `CONTENT_KEY=${made.key}`, CONTENT_KEY_CHECK: made.check })).toBe("malformed");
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
      // The id in another form is not the check value's form (USE-153). It
      // was ids_differ before, against a key of id k1.
      ["whose id has a leading zero, sealed for that id with this key", checkUnder(made.key, "k01")],
    ])("check_failed: a check value %s", (_name, check) => {
      expect(refusal({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: check })).toBe("check_failed");
    });

    it("check_failed: a check value with one character over, which decoding would drop", () => {
      const over = `${made.check}A`;
      // The extra character decodes to nothing, so the sealed bytes are the
      // right ones and only the check that they are written the one way
      // refuses this value.
      expect(Buffer.from(over.slice(3), "base64url").equals(Buffer.from(made.check.slice(3), "base64url"))).toBe(true);
      expect(refusal({ CONTENT_KEY: made.key, CONTENT_KEY_CHECK: over })).toBe("check_failed");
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

// Replacing the main key (USE-142, decision 141): CONTENT_KEY_NEXT and its
// own check value, read beside the main key's two settings.
type NextSettings = { nextKey?: string; nextCheck?: string; key?: string; check?: string; vercelEnv?: string };
const withNext = (settings: NextSettings): Env => ({
  CONTENT_KEY: settings.key,
  CONTENT_KEY_CHECK: settings.check,
  CONTENT_KEY_NEXT: settings.nextKey,
  CONTENT_KEY_NEXT_CHECK: settings.nextCheck,
  VERCEL_ENV: settings.vercelEnv,
});

describe("the next main key", () => {
  const main = makeContentKey("k1");
  const next = makeContentKey("k2");

  it("is read with its own check value, beside the main key, in production too", () => {
    const keys = readMainKeys(withNext({ key: main.key, check: main.check, nextKey: next.key, nextCheck: next.check, vercelEnv: "production" }));
    expect(keys.main.kekId).toBe("k1");
    expect(keys.next?.kekId).toBe("k2");
    expect(keys.next?.key.export().equals(Buffer.from(next.key.slice(3), "base64url"))).toBe(true);
    expect(keys.next?.key.equals(keys.main.key)).toBe(false);
  });

  it("is none when both of its settings are unset or blank", () => {
    expect(readMainKeys(env(main)).next).toBeNull();
    expect(readMainKeys({ ...env(main), CONTENT_KEY_NEXT: " ", CONTENT_KEY_NEXT_CHECK: "\n" }).next).toBeNull();
  });

  it("may have a lower id than the main key: only its being another id matters", () => {
    const keys = readMainKeys(withNext({ key: next.key, check: next.check, nextKey: main.key, nextCheck: main.check }));
    expect([keys.main.kekId, keys.next?.kekId]).toEqual(["k2", "k1"]);
  });

  it("is checked only after the main key: a wrong main key gives the main key's code", () => {
    expect(refusal(withNext({ key: main.key, check: makeContentKey("k1").check, nextKey: next.key, nextCheck: "k2.x" }))).toBe("check_failed");
  });

  it.each(wrongNextKeys({ key: main.key, check: main.check }))("refuses $name with $code, and readMainKey with it", ({ code, settings }) => {
    expect(refusal(withNext(settings))).toBe(code);
    // The main key alone is refused too: nothing may be made or opened while either is wrong.
    expect(() => readMainKey(withNext(settings))).toThrow(new ContentKeyError(code as never));
  });

  it("refuses a next key written another way: an id with a leading zero, or the whole line", () => {
    expect(refusal(withNext({ key: main.key, check: main.check, nextKey: `k02.${next.key.slice(3)}`, nextCheck: checkUnder(next.key, "k02") }))).toBe("next_malformed");
    expect(refusal(withNext({ key: main.key, check: main.check, nextKey: `CONTENT_KEY_NEXT=${next.key}`, nextCheck: next.check }))).toBe("next_malformed");
  });

  it("reads the settings again when only the next key changes", () => {
    const first = readMainKeys(env(main));
    expect(first.next).toBeNull();
    const second = readMainKeys(withNext({ key: main.key, check: main.check, nextKey: next.key, nextCheck: next.check }));
    expect(second.next?.kekId).toBe("k2");
    expect(refusal(withNext({ key: main.key, check: main.check, nextKey: next.key }))).toBe("next_check_missing");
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

  it("names the next key's settings for a fault in the next key, once per code, and holds no value", async () => {
    vi.resetModules();
    const fresh = await import("./main-key");
    const lines: string[] = [];
    quiet.mockImplementation((line: unknown) => void lines.push(String(line)));
    const main = makeContentKey("k1");
    const next = makeContentKey("k2");
    const wrong = { ...env(main), CONTENT_KEY_NEXT: next.key, CONTENT_KEY_NEXT_CHECK: makeContentKey("k2").check };
    for (let request = 0; request < 3; request += 1) expect(() => fresh.readMainKeys(wrong)).toThrow();
    expect(lines).toEqual([contentKeyLogLine("next_check_failed")]);
    expect(lines[0]).toBe(
      'content_key refused: next_check_failed. Saving is refused until CONTENT_KEY_NEXT and CONTENT_KEY_NEXT_CHECK are corrected or removed (README, "Replacing the main key").',
    );
    for (const value of [main.key, next.key, next.key.slice(3), wrong.CONTENT_KEY_NEXT_CHECK.slice(3)]) expect(lines[0]).not.toContain(value);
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

  // The script writes the formats again, so the two must take the same ids
  // (USE-153, decision 124).
  it("takes exactly the ids the reader takes: k0 to k999 are made and opened, and both refuse the others", () => {
    for (let n = 0; n <= 999; n += 1) expect(readMainKey(env(makeContentKey(`k${n}`))).kekId).toBe(`k${n}`);
    const made = makeContentKey("k1");
    for (const id of ["k00", "k01", "k001", "k010", "k1000"]) {
      expect(() => makeContentKey(id), id).toThrow("no leading zero");
      expect(refusal({ CONTENT_KEY: `${id}.${made.key.slice(3)}`, CONTENT_KEY_CHECK: checkUnder(made.key, id) }), id).toBe("malformed");
    }
  });

  it("is a new key every time", () => {
    const keys = new Set(Array.from({ length: 20 }, () => makeContentKey("k1").key));
    expect(keys.size).toBe(20);
  });
});
