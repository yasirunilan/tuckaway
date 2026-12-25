import { gzipSync } from "node:zlib";

import { Encrypter } from "age-encryption";

// Every object is encrypted on the server with age (age-encryption 0.4.0, by
// age's author), to the owner's public key, before it leaves (decision 154,
// threat 140). The private key is made and kept by the owner, off every
// server; the restore tool and `age -d` read what this writes. age checks
// integrity, so a changed or cut object fails to decrypt.
//
// Rows are gzipped first. A stored image is not: it is already sealed with
// its account's key (USE-140), which nothing compresses.

// A post-quantum hybrid recipient (ML-KEM-768 with X25519), the kind
// `age-keygen` makes by default today, or a native X25519 one, which
// `age-keygen -pq=false` and an older age make (USE-335). Bech32's alphabet
// has no b, i, o or 1.
const X25519 = /^age1[02-9ac-hj-np-z]{58}$/;
const HYBRID = /^age1pq1[02-9ac-hj-np-z]{100,4000}$/;

/** Whether a setting is an age recipient this version can encrypt to. */
export function isAgeRecipient(value: string): boolean {
  if (!X25519.test(value) && !HYBRID.test(value)) return false;
  try {
    new Encrypter().addRecipient(value);
    return true;
  } catch {
    return false;
  }
}

async function encrypt(recipient: string, bytes: Uint8Array): Promise<Uint8Array> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter.encrypt(bytes);
}

/** A rows object or a snapshot: gzipped, then encrypted. */
export function sealText(recipient: string, text: string): Promise<Uint8Array> {
  return encrypt(recipient, gzipSync(Buffer.from(text, "utf8"), { level: 6 }));
}

/** A snapshot's stored bytes (manifest.ts, `provenSnapshot`): gzipped, then encrypted, as rows are. */
export function sealSnapshot(recipient: string, bytes: Uint8Array): Promise<Uint8Array> {
  return encrypt(recipient, gzipSync(bytes, { level: 6 }));
}

/** A stored image's bytes, as they are in storage, encrypted. */
export function sealFileCopy(recipient: string, bytes: Uint8Array): Promise<Uint8Array> {
  return encrypt(recipient, bytes);
}
