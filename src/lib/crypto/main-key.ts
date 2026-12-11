import "server-only";

import { createSecretKey, type KeyObject } from "node:crypto";

import { open } from "./envelope";
import { ContentKeyError, reportContentKeyRefused } from "./errors";
import { CHECK_PLAINTEXT, checkAad, KEK_ID_PATTERN } from "./fields";

// The one reader of the main key (USE-134, decisions 119 and 120). Two
// settings, set for Production only on Vercel (README, "The content key"):
//
//   CONTENT_KEY        k<id>.<43 base64url characters>: the key's id and its
//                      32 random bytes. Sensitive. The database never sees it.
//   CONTENT_KEY_CHECK  k<id>.<a sealed value>: a fixed text sealed with that
//                      key when it was made. Not secret.
//
// The id has one written form (./fields.ts): k0, or k1 to k999 with no
// leading zero. Any other spelling, k01 or k00 among them, is malformed.
//
// Before any account key is made or opened, the check value is opened with the
// key. A key that is missing, mistyped, cut short, a local one, or changed
// later while the check stays as it was, fails here, and nothing is made with
// it. Only a wrong key pasted together with its own check value gets through;
// every existing account key then fails to open instead.
//
// A lint rule (eslint-rules/content-key-read.mjs) keeps these two names, and
// this module, out of every other file. Nothing outside src/lib/crypto/ gets
// the key: account-key.ts wraps and unwraps with it, and hands out only an
// account's key.

export type MainKey = { readonly kekId: string; readonly key: KeyObject };

/** The id of a made-up key: for `next dev` and tests. Refused in production. */
export const MADE_UP_KEK_ID = "k0";

const KEY_FORMAT = new RegExp(`^(${KEK_ID_PATTERN})\\.([A-Za-z0-9_-]{43})$`);
const CHECK_FORMAT = new RegExp(`^(${KEK_ID_PATTERN})\\.([A-Za-z0-9_-]+)$`);

type Settings = { key: string | undefined; check: string | undefined; vercelEnv: string | undefined };

// The settings last read and what they gave, so a request costs a comparison
// of three strings. Changed settings are read again.
let last: { settings: Settings; outcome: MainKey | ContentKeyError } | undefined;

const same = (a: Settings, b: Settings) => a.key === b.key && a.check === b.check && a.vercelEnv === b.vercelEnv;

/**
 * The main key, or `ContentKeyError`, which is also written to the log once
 * per process (./errors.ts). `env` is for tests; the app reads its own.
 */
export function readMainKey(env: Record<string, string | undefined> = process.env): MainKey {
  const settings: Settings = { key: env.CONTENT_KEY, check: env.CONTENT_KEY_CHECK, vercelEnv: env.VERCEL_ENV };
  if (!last || !same(last.settings, settings)) last = { settings, outcome: parse(settings) };
  const { outcome } = last;
  if (outcome instanceof ContentKeyError) {
    reportContentKeyRefused(outcome.code);
    throw new ContentKeyError(outcome.code);
  }
  return outcome;
}

function parse({ key, check, vercelEnv }: Settings): MainKey | ContentKeyError {
  const keyText = key?.trim() ?? "";
  if (keyText === "") return new ContentKeyError("missing");
  const keyParts = KEY_FORMAT.exec(keyText);
  if (!keyParts) return new ContentKeyError("malformed");
  const [, kekId, encoded] = keyParts;
  const bytes = Buffer.from(encoded, "base64url");
  // 43 characters hold 258 bits: the last two must be zero, so there is
  // exactly one way to write the 32 bytes, and a changed character is never
  // read as the same key.
  const canonical = bytes.length === 32 && bytes.toString("base64url") === encoded;
  const keyObject = canonical ? createSecretKey(bytes) : null;
  bytes.fill(0);
  if (!keyObject) return new ContentKeyError("malformed");
  if (kekId === MADE_UP_KEK_ID && vercelEnv === "production") return new ContentKeyError("made_up_key");

  const checkText = check?.trim() ?? "";
  if (checkText === "") return new ContentKeyError("check_missing");
  const checkParts = CHECK_FORMAT.exec(checkText);
  if (!checkParts) return new ContentKeyError("check_failed");
  const [, checkKekId, sealedText] = checkParts;
  if (checkKekId !== kekId) return new ContentKeyError("ids_differ");
  const sealed = Buffer.from(sealedText, "base64url");
  if (sealed.toString("base64url") !== sealedText) return new ContentKeyError("check_failed");
  try {
    if (!open(keyObject, sealed, checkAad(kekId)).equals(Buffer.from(CHECK_PLAINTEXT, "utf8"))) return new ContentKeyError("check_failed");
  } catch {
    return new ContentKeyError("check_failed");
  }
  return { kekId, key: keyObject };
}
