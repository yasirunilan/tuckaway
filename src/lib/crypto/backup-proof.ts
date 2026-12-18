import "server-only";

import { createHmac, hkdfSync, type KeyObject } from "node:crypto";

import { readMainKeys } from "./main-key";

// The proof on each daily backup snapshot (USE-47, decision 162). age hides a
// snapshot, but anyone with the public recipient and the writer key, or
// Backblaze itself, could store one that decrypts. So each snapshot carries an
// HMAC-SHA-256 tag over its name and its exact bytes, with a key derived from
// the main key, and the restore tool (scripts/backup-restore.mjs) checks it with
// the owner's main-key file before it uses anything the snapshot says. A
// snapshot names every object by version, size and SHA-256, so a proven one
// proves them all.
//
// The key is HKDF-SHA-256 of the main key, with the salt the account keys use
// and an `info` of its own, so it is apart from every other use of the main
// key. It never leaves this module: only the key's id and the tag do.

const HKDF_SALT = "tuckaway:1";
const PROOF_KEY_BYTES = 32;
/** What the tag covers before the name, with the snapshot format's version. */
const LABEL = "tuckaway:1:backup-snapshot:2\n";

/**
 * The tag, base64url without padding (43 characters), for a snapshot stored
 * as `name` whose bytes are `body`, proved with the main key `key` named
 * `kekId`. The restore tool makes the same tag the same way.
 */
export function snapshotProofTag(key: KeyObject, kekId: string, name: string, body: Uint8Array): string {
  const proofKey = Buffer.from(hkdfSync("sha256", key, HKDF_SALT, `backup-snapshot:${kekId}`, PROOF_KEY_BYTES));
  try {
    return createHmac("sha256", proofKey).update(LABEL, "utf8").update(name, "utf8").update("\n", "utf8").update(body).digest("base64url");
  } finally {
    proofKey.fill(0);
  }
}

/**
 * The proof for a snapshot: the id of the main key it was made with and the
 * tag. Made with the key new account keys are wrapped with, the next main key
 * while one is set (USE-142), so a snapshot made while the main key is replaced
 * is proved by the key its newest accounts need. Throws `ContentKeyError` when
 * either main key cannot be used.
 */
export function proveBackupSnapshot(name: string, body: Uint8Array): { kekId: string; tag: string } {
  const { main, next } = readMainKeys();
  const proving = next ?? main;
  return { kekId: proving.kekId, tag: snapshotProofTag(proving.key, proving.kekId, name, body) };
}
