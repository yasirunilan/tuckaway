import { createHash } from "node:crypto";

import type { CopyBlock } from "./dump";

// What goes in the bucket (USE-47, decision 154): one object per account, per
// item and per stored image, each under a name that tells B2 nothing.

export const OBJECT_KINDS = ["account", "item", "file"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

const NAME_LABEL = "tuckaway-backup-name:1";
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** RFC 4648 base32 in lower case, without padding. */
export function base32(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(buffer << (5 - bits)) & 31];
  return out;
}

/**
 * An object's name: `o/` and base32 of SHA-256 over the label, the age
 * recipient, the kind, the account's id and the item's id. The same object
 * always has the same name, so a new copy is a new version of it; B2 sees
 * neither id. A new age key gives every object a new name.
 */
export function objectName(recipient: string, kind: ObjectKind, userId: string, itemId: string | null): string {
  if ((kind === "account") !== (itemId === null)) throw new RangeError("An account object has no item, and every other object has one.");
  const digest = createHash("sha256").update([NAME_LABEL, recipient, kind, userId, itemId ?? ""].join("\n"), "utf8").digest();
  return `o/${base32(digest)}`;
}

export const OBJECT_NAME = /^o\/[a-z2-7]{52}$/;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The first line of every rows object: what it is, and how to load it by hand. */
export const PAYLOAD_HEADER = [
  "-- Tuckaway backup object, format 1 (USE-47). COPY blocks for psql.",
  "-- Load into a project at the same migration, in one transaction, after",
  "-- SET session_replication_role = replica (README, \"Restoring by hand\").",
  "SET client_encoding = 'UTF8';",
  "SET standard_conforming_strings = on;",
  "SET datestyle = 'ISO, YMD';",
  "SET timezone = 'UTC';",
].join("\n");

/**
 * The text of a rows object: the header, then one COPY block for each table
 * with rows, Postgres's own output kept as it is between the COPY line and
 * the `\.` that ends it. Postgres escapes every data line, so no stored
 * text can end a block early.
 */
export function payloadText(blocks: readonly CopyBlock[]): string {
  const parts = [PAYLOAD_HEADER, ""];
  for (const block of blocks) {
    if (block.data === "") continue;
    const [schema, table] = block.table.split(".");
    parts.push(`COPY ${quoteIdent(schema)}.${quoteIdent(table)} (${block.columns.map(quoteIdent).join(", ")}) FROM stdin;`);
    parts.push(`${block.data}\\.`);
    parts.push("");
  }
  return parts.join("\n");
}

/** SHA-256 in hex, as the snapshot and the bookkeeping keep it. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
