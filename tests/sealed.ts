import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

// The sealed format and word fingerprints, written again for tests from
// docs/ARCHITECTURE.md ("Content keys", "Word search on fingerprints")
// without the app's own module (USE-136), so a test can plant sealed rows
// the way the app writes them, and a mistake in the app's code is not
// repeated in the values it is tested with. Every key here
// is made up, in memory, for one run: the main key is the run's own made-up
// one (tests/content-key-setup.ts), and each account key is 32 random bytes.
// tests/sealed.test.ts checks this copy against src/lib/crypto/content.ts.
//
//   sealed value:  0x01 ‖ IV (12 bytes) ‖ tag (16 bytes) ‖ AES-256-GCM ciphertext
//   account key:   sealed with the main key, bound to tuckaway:1:account-key:<key id>:<user id>
//   content:       sealed with HKDF-SHA-256(account key, salt "tuckaway:1", info "content"),
//                  bound to tuckaway:1:<table>.<column>:<user id>:<item id>
//   fingerprint:   the first 4 bytes, signed, of HMAC-SHA-256 of <field letter>:<stem>
//                  under HKDF-SHA-256(account key, salt "tuckaway:1", info "search")
//   vector:        padded with zeros to the next power of two n, then three rounds of
//                  signs, order and a Hadamard transform over 1/sqrt(n), drawn from
//                  AES-256-CTR (zero IV) under HKDF-SHA-256(vector key, "tuckaway:1",
//                  "rotation:<n>"), the vector key HKDF-SHA-256(account key, "tuckaway:1", "vector")

/** A made-up account key, for one account. */
export type TestAccountKey = { userId: string; key: Buffer };

const VERSION = 0x01;

function sealWith(key: Uint8Array, plaintext: Uint8Array, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.of(VERSION), iv, cipher.getAuthTag(), body]);
}

function openWith(key: Uint8Array, sealed: Uint8Array, aad: string): Buffer {
  if (sealed.length < 29 || sealed[0] !== VERSION) throw new Error("not a sealed value");
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(1, 13), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(sealed.subarray(13, 29));
  return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]);
}

/** The run's main key: its id and its 32 bytes, from `k<id>.<base64url>`. */
function mainKey(text: string | undefined): { kekId: string; key: Buffer } {
  const parts = /^(k[0-9]{1,3})\.([A-Za-z0-9_-]{43})$/.exec(text?.trim() ?? "");
  if (!parts) throw new Error("tests/sealed.ts needs the run's made-up main key (tests/content-key-setup.ts).");
  return { kekId: parts[1], key: Buffer.from(parts[2], "base64url") };
}

/** A new made-up key for the account. */
export function madeUpAccountKey(userId: string): TestAccountKey {
  return { userId, key: randomBytes(32) };
}

/**
 * The account key wrapped as `account_keys` stores it, with the run's main
 * key unless `main` names another (`k<id>.<base64url>`).
 */
export function wrapAccountKey(account: TestAccountKey, main: string | undefined = process.env.CONTENT_KEY): { kekId: string; wrapped: Buffer } {
  const { kekId, key } = mainKey(main);
  return { kekId, wrapped: sealWith(key, account.key, `tuckaway:1:account-key:${kekId}:${account.userId}`) };
}

/** The account key inside a stored row, opened with the run's main key. Throws for another account's. */
export function unwrapAccountKey(userId: string, { kekId, wrapped }: { kekId: string; wrapped: Uint8Array }): TestAccountKey {
  return { userId, key: openWith(mainKey(process.env.CONTENT_KEY).key, wrapped, `tuckaway:1:account-key:${kekId}:${userId}`) };
}

function contentKey(account: TestAccountKey): Buffer {
  return Buffer.from(hkdfSync("sha256", account.key, "tuckaway:1", "content", 32));
}

/** `plaintext` (text as UTF-8, or bytes as they are) sealed for `field` of item `itemId`, with the account's key. */
export function sealContent(account: TestAccountKey, field: string, itemId: string, plaintext: string | Uint8Array): Buffer {
  const bytes = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
  return sealWith(contentKey(account), bytes, `tuckaway:1:${field}:${account.userId}:${itemId}`);
}

/** A tag list sealed for `field` of item `itemId`: the JSON of the list. */
export function sealTags(account: TestAccountKey, field: string, itemId: string, tags: readonly string[]): Buffer {
  return sealContent(account, field, itemId, JSON.stringify(tags));
}

/** The plaintext of a value sealed for `field` of item `itemId`. Throws when it does not open. */
export function openContent(account: TestAccountKey, field: string, itemId: string, sealed: Uint8Array): Buffer {
  return openWith(contentKey(account), sealed, `tuckaway:1:${field}:${account.userId}:${itemId}`);
}

/** A word stem's fingerprint in the field with this letter (USE-138). */
export function fingerprintOf(account: TestAccountKey, letter: string, stem: string): number {
  const key = Buffer.from(hkdfSync("sha256", account.key, "tuckaway:1", "search", 32));
  return createHmac("sha256", key).update(`${letter}:${stem}`, "utf8").digest().readInt32BE(0);
}

/**
 * The Hadamard transform of `values` (a power of two long), written as its
 * halves' transforms joined, not as the app's loop.
 */
function hadamardOf(values: number[]): number[] {
  if (values.length === 1) return values;
  const half = values.length / 2;
  const left = hadamardOf(values.slice(0, half));
  const right = hadamardOf(values.slice(half));
  return [...left.map((value, k) => value + right[k]), ...left.map((value, k) => value - right[k])];
}

/** `vector` scrambled with the account's rotation (USE-139), as the app stores it and searches with it. */
export function scrambleVector(account: TestAccountKey, vector: readonly number[]): number[] {
  let size = 1;
  while (size < vector.length) size *= 2;
  const vectorKey = Buffer.from(hkdfSync("sha256", account.key, "tuckaway:1", "vector", 32));
  const streamKey = Buffer.from(hkdfSync("sha256", vectorKey, "tuckaway:1", `rotation:${size}`, 32));
  // Enough of the keystream for three rounds even if every draw were skipped
  // a few times; the rest is never read.
  const stream = createCipheriv("aes-256-ctr", streamKey, Buffer.alloc(16)).update(Buffer.alloc(3 * size * 16 + 64));
  let at = 0;
  let current = [...vector, ...new Array<number>(size - vector.length).fill(0)];
  for (let round = 0; round < 3; round += 1) {
    const signs = [...stream.subarray(at, at + size)].map((byte) => (byte % 2 === 1 ? -1 : 1));
    at += size;
    const order = Array.from({ length: size }, (_, k) => k);
    for (let i = size - 1; i >= 1; i -= 1) {
      const bound = i + 1;
      const skipFrom = 2 ** 32 - (2 ** 32 % bound);
      let draw = stream.readUInt32BE(at);
      at += 4;
      while (draw >= skipFrom) {
        draw = stream.readUInt32BE(at);
        at += 4;
      }
      const j = draw % bound;
      [order[i], order[j]] = [order[j], order[i]];
    }
    const before = current;
    current = hadamardOf(order.map((from, k) => signs[k] * before[from])).map((value) => value / Math.sqrt(size));
  }
  return current;
}

/** Bytes as the database API takes a bytea: `\x` and lower-case hex. */
export function asBytea(bytes: Uint8Array): string {
  return `\\x${Buffer.from(bytes).toString("hex")}`;
}
