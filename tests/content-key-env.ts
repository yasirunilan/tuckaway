import { madeUpContentKey, makeContentKey } from "../scripts/content-key.mjs";

// The content main key's settings for tests (USE-134). Only src/lib/crypto/
// may name them in the app's code (eslint-rules/content-key-read.mjs), so a
// test elsewhere that needs the key wrong or missing sets it through here.
// Every key made here is made up, in memory, for this run only.

/** The two settings and VERCEL_ENV. `undefined` removes a setting. */
export type MainKeySettings = { key?: string; check?: string; vercelEnv?: string };

const NAMES = { key: "CONTENT_KEY", check: "CONTENT_KEY_CHECK", vercelEnv: "VERCEL_ENV" } as const;

export function mainKeySettings(): MainKeySettings {
  return { key: process.env.CONTENT_KEY, check: process.env.CONTENT_KEY_CHECK, vercelEnv: process.env.VERCEL_ENV };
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

/** The faults a deployment's settings can have, each with what shows it and the code it gives. */
export function wrongMainKeys(): { name: string; code: string; settings: MainKeySettings }[] {
  const right = makeContentKey("k1");
  const other = makeContentKey("k1");
  const otherId = makeContentKey("k2");
  const madeUp = madeUpContentKey();
  return [
    { name: "a check value made with another key", code: "check_failed", settings: { key: other.key, check: right.check } },
    { name: "no key", code: "missing", settings: { check: right.check } },
    { name: "an empty key", code: "missing", settings: { key: " \n", check: right.check } },
    { name: "a key cut short", code: "malformed", settings: { key: right.key.slice(0, -1), check: right.check } },
    { name: "no check value", code: "check_missing", settings: { key: right.key } },
    { name: "the check value of another key id", code: "ids_differ", settings: { key: right.key, check: otherId.check } },
    { name: "a made-up key in production", code: "made_up_key", settings: { key: madeUp.key, check: madeUp.check, vercelEnv: "production" } },
    // Zero written another way is not an id at all (USE-153), so no spelling of a made-up key passes in production.
    {
      name: "a made-up key written k00, in production",
      code: "malformed",
      settings: { key: `k00.${madeUp.key.slice(3)}`, check: `k00.${madeUp.check.slice(3)}`, vercelEnv: "production" },
    },
  ];
}
