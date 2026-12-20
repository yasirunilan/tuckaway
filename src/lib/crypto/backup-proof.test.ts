import { createSecretKey } from "node:crypto";

import { describe, expect, it } from "vitest";

import { makeContentKey } from "../../../scripts/content-key.mjs";
import { withMainKey } from "../../../tests/content-key-env";

import { proveBackupSnapshot, snapshotProofTag } from "./backup-proof";
import { ContentKeyError } from "./errors";

// The proof on a backup snapshot (USE-47, decision 162). The fixed vector is
// also in scripts/backup-restore.test.ts, so the app's proof and the restore
// tool's check cannot drift apart. Every key here is made up.

const VECTOR = {
  /** A made-up main key, k1: the bytes 0 to 31. */
  mainKey: Buffer.from(Array.from({ length: 32 }, (_, index) => index)),
  kekId: "k1",
  name: "runs/20261218T030000Z.age",
  body: '{"x":1}',
  tag: "wSH6leOygN6Kvm5Zou7heYh3oZ8cIU_wXJ5o-g0xPEM",
};

const tagOf = (kekId: string, name: string, body: string) => snapshotProofTag(createSecretKey(VECTOR.mainKey), kekId, name, Buffer.from(body, "utf8"));
const keyBytes = (setting: string) => createSecretKey(Buffer.from(setting.split(".")[1], "base64url"));

describe("a backup snapshot's proof", () => {
  it("gives the fixed vector's tag", () => {
    expect(tagOf(VECTOR.kekId, VECTOR.name, VECTOR.body)).toBe(VECTOR.tag);
  });

  it("covers the name, every byte and the main key's id", () => {
    expect(tagOf(VECTOR.kekId, "runs/20261219T030000Z.age", VECTOR.body)).not.toBe(VECTOR.tag);
    expect(tagOf(VECTOR.kekId, VECTOR.name, '{"x":2}')).not.toBe(VECTOR.tag);
    expect(tagOf(VECTOR.kekId, VECTOR.name, `${VECTOR.body} `)).not.toBe(VECTOR.tag);
    expect(tagOf("k2", VECTOR.name, VECTOR.body)).not.toBe(VECTOR.tag);
  });

  it("is made with the main key, or with the next one while it is set", async () => {
    const k1 = makeContentKey("k1");
    const k2 = makeContentKey("k2");
    const body = Buffer.from(VECTOR.body, "utf8");

    const alone = await withMainKey({ key: k1.key, check: k1.check }, () => proveBackupSnapshot(VECTOR.name, body));
    expect(alone).toEqual({ kekId: "k1", tag: snapshotProofTag(keyBytes(k1.key), "k1", VECTOR.name, body) });

    const replacing = await withMainKey({ key: k1.key, check: k1.check, nextKey: k2.key, nextCheck: k2.check }, () => proveBackupSnapshot(VECTOR.name, body));
    expect(replacing).toEqual({ kekId: "k2", tag: snapshotProofTag(keyBytes(k2.key), "k2", VECTOR.name, body) });
  });

  it("proves nothing when a main key cannot be used", async () => {
    const k2 = makeContentKey("k2");
    await withMainKey({}, () => {
      expect(() => proveBackupSnapshot(VECTOR.name, Buffer.from(VECTOR.body))).toThrow(ContentKeyError);
    });
    await withMainKey({ key: makeContentKey("k1").key, check: makeContentKey("k1").check }, () => {
      expect(() => proveBackupSnapshot(VECTOR.name, Buffer.from(VECTOR.body))).toThrow(ContentKeyError);
    });
    await withMainKey({ key: k2.key, check: k2.check, nextKey: k2.key }, () => {
      expect(() => proveBackupSnapshot(VECTOR.name, Buffer.from(VECTOR.body))).toThrow(ContentKeyError);
    });
  });
});
