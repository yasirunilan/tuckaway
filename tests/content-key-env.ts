import { createCipheriv, randomBytes } from "node:crypto";

import { madeUpContentKey, makeContentKey } from "../scripts/content-key.mjs";

// The content main key's settings for tests (USE-134). Only src/lib/crypto/
// may name them in the app's code (eslint-rules/content-key-read.mjs), so a
// test elsewhere that needs the key wrong or missing sets it through here.
// Every key made here is made up, in memory, for this run only.

/**
 * The two settings, the next main key's two while it is being replaced
 * (USE-142), and VERCEL_ENV. `undefined` removes a setting.
 */
export type MainKeySettings = { key?: string; check?: string; nextKey?: string; nextCheck?: string; vercelEnv?: string };

const NAMES = {
  key: "CONTENT_KEY",
  check: "CONTENT_KEY_CHECK",
  nextKey: "CONTENT_KEY_NEXT",
  nextCheck: "CONTENT_KEY_NEXT_CHECK",
  vercelEnv: "VERCEL_ENV",
} as const;

export function mainKeySettings(): MainKeySettings {
  return {
    key: process.env.CONTENT_KEY,
    check: process.env.CONTENT_KEY_CHECK,
    nextKey: process.env.CONTENT_KEY_NEXT,
    nextCheck: process.env.CONTENT_KEY_NEXT_CHECK,
    vercelEnv: process.env.VERCEL_ENV,
  };
}

export function setMainKey(settings: MainKeySettings): void {
  for (const field of Object.keys(NAMES) as (keyof MainKeySettings)[]) {
    const value = settings[field];
    if (value === undefined) delete process.env[NAMES[field]];
    else process.env[NAMES[field]] = value;
  }
}

/** A new made-up key (id k0) and its check value, set for this process. */
export function setMadeUpMainKey(): void {
  const made = madeUpContentKey();
  setMainKey({ key: made.key, check: made.check });
}

/** Run `run` with these settings, then put back the ones before. */
export async function withMainKey<T>(settings: MainKeySettings, run: () => T | Promise<T>): Promise<T> {
  const before = mainKeySettings();
  setMainKey(settings);
  try {
    return await run();
  } finally {
    setMainKey(before);
  }
}

/**
 * A key and its check value under any id, sealed here from the documented
 * format: the owner's script refuses to make one whose id is in another form.
 */
export function pairUnder(id: string): { key: string; check: string } {
  const bytes = randomBytes(32);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", bytes, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(`tuckaway:1:content-key-check:${id}`, "utf8"));
  const body = Buffer.concat([cipher.update("tuckaway content key check 1", "utf8"), cipher.final()]);
  const sealed = Buffer.concat([Buffer.of(1), nonce, cipher.getAuthTag(), body]);
  return { key: `${id}.${bytes.toString("base64url")}`, check: `${id}.${sealed.toString("base64url")}` };
}

/**
 * The faults a deployment's settings can have, each with what shows it and the
 * code it gives. The first stays first: tests/db/sealed-descriptions.test.ts
 * takes it as its wrong key.
 */
export function wrongMainKeys(): { name: string; code: string; settings: MainKeySettings }[] {
  const right = makeContentKey("k1");
  const other = makeContentKey("k1");
  const otherId = makeContentKey("k2");
  const madeUp = madeUpContentKey();
  // Zero written another way is not an id at all (USE-153), so no spelling
  // of a made-up key passes in production. The pair is sealed under k00
  // itself, so only the id rule refuses it, and it comes before the other
  // malformed case: the refusal's line is written once per process, and a
  // test that counts it would otherwise find the other case's (USE-160).
  const writtenK00 = pairUnder("k00");
  return [
    { name: "a check value made with another key", code: "check_failed", settings: { key: other.key, check: right.check } },
    { name: "no key", code: "missing", settings: { check: right.check } },
    { name: "an empty key", code: "missing", settings: { key: " \n", check: right.check } },
    { name: "a made-up key written k00, in production", code: "malformed", settings: { ...writtenK00, vercelEnv: "production" } },
    { name: "a key cut short", code: "malformed", settings: { key: right.key.slice(0, -1), check: right.check } },
    { name: "no check value", code: "check_missing", settings: { key: right.key } },
    { name: "the check value of another key id", code: "ids_differ", settings: { key: right.key, check: otherId.check } },
    { name: "a made-up key in production", code: "made_up_key", settings: { key: madeUp.key, check: madeUp.check, vercelEnv: "production" } },
  ];
}

/**
 * The faults the next main key's settings can have (USE-142), each beside
 * `main`, the main key's own settings, with the code it gives. Each refuses
 * all content work, as a wrong main key does.
 */
export function wrongNextKeys(main: MainKeySettings): { name: string; code: string; settings: MainKeySettings }[] {
  const right = makeContentKey("k2");
  const other = makeContentKey("k2");
  const otherId = makeContentKey("k3");
  const mainId = main.key?.split(".")[0] ?? "k0";
  const sameId = makeContentKey(mainId);
  const madeUp = madeUpContentKey();
  const production = makeContentKey("k1");
  return [
    { name: "a next check value made with another key", code: "next_check_failed", settings: { ...main, nextKey: other.key, nextCheck: right.check } },
    { name: "a next check value and no next key", code: "next_missing", settings: { ...main, nextCheck: right.check } },
    { name: "a next key cut short", code: "next_malformed", settings: { ...main, nextKey: right.key.slice(0, -1), nextCheck: right.check } },
    { name: "a next key and no next check value", code: "next_check_missing", settings: { ...main, nextKey: right.key } },
    { name: "the next check value of another key id", code: "next_ids_differ", settings: { ...main, nextKey: right.key, nextCheck: otherId.check } },
    { name: "a next key with the main key's id", code: "next_same_id", settings: { ...main, nextKey: sameId.key, nextCheck: sameId.check } },
    // Production refuses a made-up main key first, so this one's main key is a real-looking one.
    {
      name: "a made-up next key in production",
      code: "next_made_up_key",
      settings: { key: production.key, check: production.check, nextKey: madeUp.key, nextCheck: madeUp.check, vercelEnv: "production" },
    },
  ];
}
