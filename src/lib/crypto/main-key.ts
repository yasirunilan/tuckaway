import "server-only";

import { createSecretKey, type KeyObject } from "node:crypto";

import { open } from "./envelope";
import { ContentKeyError, reportContentKeyRefused } from "./errors";
import { CHECK_PLAINTEXT, checkAad, KEK_ID_PATTERN } from "./fields";

// The one reader of the main key (USE-134, decisions 119 and 120). Two
// settings, set for Production only on Vercel (README, "The content key"):
//
//   CONTENT_KEY        k<id>.<43 base64url characters>: the key's id and its
//                      32 random bytes. Type Secret. The database never sees it.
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
// While the main key is being replaced (USE-142, decision 141), two more
// settings sit beside these, with the same forms:
//
//   CONTENT_KEY_NEXT        the new main key. Type Secret.
//   CONTENT_KEY_NEXT_CHECK  its own check value. Not secret.
//
// The next key is checked exactly as the main key is, and must have another
// id. Any fault in it refuses all content work, as a fault in the main key
// does: a next key with no check value, a check value with no next key, or
// one that does not open, never lets anything be wrapped under it. Both left
// blank is no next key.
//
// A lint rule (eslint-rules/content-key-read.mjs) keeps these names, and
// this module, out of every other file. Nothing outside src/lib/crypto/ gets
// a main key: account-key.ts wraps and unwraps with them, and hands out only
// an account's key.

export type MainKey = { readonly kekId: string; readonly key: KeyObject };
/** The main key, and the key replacing it when one is set. */
export type MainKeys = { readonly main: MainKey; readonly next: MainKey | null };

/** The id of a made-up key: for `next dev` and tests. Refused in production. */
export const MADE_UP_KEK_ID = "k0";

const KEY_FORMAT = new RegExp(`^(${KEK_ID_PATTERN})\\.([A-Za-z0-9_-]{43})$`);
const CHECK_FORMAT = new RegExp(`^(${KEK_ID_PATTERN})\\.([A-Za-z0-9_-]+)$`);

type Settings = {
  key: string | undefined;
  check: string | undefined;
  nextKey: string | undefined;
  nextCheck: string | undefined;
  vercelEnv: string | undefined;
};

// The settings last read and what they gave, so a request costs a comparison
// of five strings. Changed settings are read again.
let last: { settings: Settings; outcome: MainKeys | ContentKeyError } | undefined;

const same = (a: Settings, b: Settings) =>
  a.key === b.key && a.check === b.check && a.nextKey === b.nextKey && a.nextCheck === b.nextCheck && a.vercelEnv === b.vercelEnv;

/**
 * The main key and the next one, or `ContentKeyError`, which is also written
 * to the log once per process (./errors.ts). `env` is for tests; the app
 * reads its own.
 */
export function readMainKeys(env: Record<string, string | undefined> = process.env): MainKeys {
  const settings: Settings = {
    key: env.CONTENT_KEY,
    check: env.CONTENT_KEY_CHECK,
    nextKey: env.CONTENT_KEY_NEXT,
    nextCheck: env.CONTENT_KEY_NEXT_CHECK,
    vercelEnv: env.VERCEL_ENV,
  };
  if (!last || !same(last.settings, settings)) last = { settings, outcome: parse(settings) };
  const { outcome } = last;
  if (outcome instanceof ContentKeyError) {
    reportContentKeyRefused(outcome.code);
    throw new ContentKeyError(outcome.code);
  }
  return outcome;
}

/** The main key alone, refused as `readMainKeys` refuses it: a fault in the next key refuses this too. */
export function readMainKey(env: Record<string, string | undefined> = process.env): MainKey {
  return readMainKeys(env).main;
}

// The main key's codes; the next key's are the same with `next_` before them.
type PairCode = "missing" | "malformed" | "check_missing" | "check_failed" | "ids_differ" | "made_up_key";

function parse({ key, check, nextKey, nextCheck, vercelEnv }: Settings): MainKeys | ContentKeyError {
  const main = parsePair(key, check, vercelEnv);
  if (typeof main === "string") return new ContentKeyError(main);
  if ((nextKey?.trim() ?? "") === "" && (nextCheck?.trim() ?? "") === "") return { main, next: null };
  const next = parsePair(nextKey, nextCheck, vercelEnv);
  if (typeof next === "string") return new ContentKeyError(`next_${next}`);
  if (next.kekId === main.kekId) return new ContentKeyError("next_same_id");
  return { main, next };
}

function parsePair(key: string | undefined, check: string | undefined, vercelEnv: string | undefined): MainKey | PairCode {
  const keyText = key?.trim() ?? "";
  if (keyText === "") return "missing";
  const keyParts = KEY_FORMAT.exec(keyText);
  if (!keyParts) return "malformed";
  const [, kekId, encoded] = keyParts;
  const bytes = Buffer.from(encoded, "base64url");
  // 43 characters hold 258 bits: the last two must be zero, so there is
  // exactly one way to write the 32 bytes, and a changed character is never
  // read as the same key.
  const canonical = bytes.length === 32 && bytes.toString("base64url") === encoded;
  const keyObject = canonical ? createSecretKey(bytes) : null;
  bytes.fill(0);
  if (!keyObject) return "malformed";
  if (kekId === MADE_UP_KEK_ID && vercelEnv === "production") return "made_up_key";

  const checkText = check?.trim() ?? "";
  if (checkText === "") return "check_missing";
  const checkParts = CHECK_FORMAT.exec(checkText);
  if (!checkParts) return "check_failed";
  const [, checkKekId, sealedText] = checkParts;
  if (checkKekId !== kekId) return "ids_differ";
  const sealed = Buffer.from(sealedText, "base64url");
  if (sealed.toString("base64url") !== sealedText) return "check_failed";
  try {
    if (!open(keyObject, sealed, checkAad(kekId)).equals(Buffer.from(CHECK_PLAINTEXT, "utf8"))) return "check_failed";
  } catch {
    return "check_failed";
  }
  return { kekId, key: keyObject };
}
