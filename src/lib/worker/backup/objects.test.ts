import { gunzipSync } from "node:zlib";

import { Decrypter, generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, describe, expect, it } from "vitest";

import { isAgeRecipient, sealFileCopy, sealSnapshot, sealText } from "./crypt";
import { buildSnapshot, provenSnapshot, snapshotName, snapshotStamp } from "./manifest";
import { base32, OBJECT_NAME, objectName, PAYLOAD_HEADER, payloadText, sha256Hex } from "./objects";

// What goes in the bucket: names that tell B2 nothing, the rows' COPY text,
// age encryption to the owner's key, and the snapshot.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const ITEM = "00000000-0000-4000-8000-0000000000a1";

let identity: string;
let recipient: string;
let other: string;
let otherRecipient: string;
beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
  other = await generateX25519Identity();
  otherRecipient = await identityToRecipient(other);
});

async function open(withIdentity: string, bytes: Uint8Array): Promise<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(withIdentity);
  return decrypter.decrypt(bytes);
}

describe("object names", () => {
  it("are RFC 4648 base32, lower case without padding", () => {
    const vectors: [string, string][] = [
      ["", ""],
      ["f", "my"],
      ["fo", "mzxq"],
      ["foo", "mzxw6"],
      ["foob", "mzxw6yq"],
      ["fooba", "mzxw6ytb"],
      ["foobar", "mzxw6ytboi"],
    ];
    for (const [input, output] of vectors) expect(base32(new TextEncoder().encode(input))).toBe(output);
  });

  it("are the same for the same object, and differ by age key, kind, account and item", () => {
    const name = objectName(recipient, "item", A, ITEM);
    expect(name).toMatch(OBJECT_NAME);
    expect(objectName(recipient, "item", A, ITEM)).toBe(name);
    // Another key of its own: a copy of this one with its last character
    // replaced is this same key whenever that character was already the new one.
    expect(otherRecipient).not.toBe(recipient);
    const others = [objectName(otherRecipient, "item", A, ITEM), objectName(recipient, "file", A, ITEM), objectName(recipient, "item", B, ITEM), objectName(recipient, "account", A, null)];
    expect(new Set([name, ...others]).size).toBe(5);
  });

  it("hold no part of either id", () => {
    const name = objectName(recipient, "item", A, ITEM);
    for (const part of [...A.split("-"), ...ITEM.split("-")].filter((piece) => piece.length >= 4)) expect(name).not.toContain(part);
  });

  it("refuse an account object with an item, and an item object without one", () => {
    expect(() => objectName(recipient, "account", A, ITEM)).toThrow(RangeError);
    expect(() => objectName(recipient, "item", A, null)).toThrow(RangeError);
  });
});

describe("a rows object's text", () => {
  it("is the header, then one COPY block per table with rows, each ended by \\.", () => {
    const text = payloadText([
      { table: "public.items", columns: ["id", "user_id"], data: `${ITEM}\t${A}\n` },
      { table: "public.jobs", columns: ["id"], data: "" },
      { table: 'auth.odd"name', columns: ['a"b'], data: "x\n" },
    ]);

    expect(text.startsWith(`${PAYLOAD_HEADER}\n\n`)).toBe(true);
    expect(text).toContain(`COPY "public"."items" ("id", "user_id") FROM stdin;\n${ITEM}\t${A}\n\\.\n`);
    expect(text).not.toContain('"jobs"');
    expect(text).toContain('COPY "auth"."odd""name" ("a""b") FROM stdin;\nx\n\\.\n');
  });
});

describe("age encryption", () => {
  it("seals rows gzipped and opens with the owner's identity only", async () => {
    const sealed = await sealText(recipient, "rows of one account");

    expect(Buffer.from(gunzipSync(await open(identity, sealed))).toString("utf8")).toBe("rows of one account");
    await expect(open(other, sealed)).rejects.toThrow();
    expect(Buffer.from(sealed).toString("latin1")).not.toContain("rows of one account");
  });

  it("seals an image's bytes as they are, and a cut or changed copy does not open", async () => {
    const bytes = new Uint8Array(5000).map((_, index) => index % 251);
    const sealed = await sealFileCopy(recipient, bytes);

    expect([...(await open(identity, sealed))]).toEqual([...bytes]);
    await expect(open(identity, sealed.slice(0, sealed.length - 10))).rejects.toThrow();
    const changed = sealed.slice();
    changed[changed.length - 20] ^= 1;
    await expect(open(identity, changed)).rejects.toThrow();
  });

  it("takes only a public key it can encrypt to", async () => {
    expect(isAgeRecipient(recipient)).toBe(true);
    expect(isAgeRecipient(await identityToRecipient(await generateHybridIdentity()))).toBe(true);
    for (const wrong of ["", identity, recipient.toUpperCase(), `${recipient}x`, "age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", "ssh-ed25519 AAAA"]) expect(isAgeRecipient(wrong)).toBe(false);
  });
});

describe("the snapshot", () => {
  it("is named by its time to the second, in UTC", () => {
    expect(snapshotName(new Date(Date.UTC(2026, 11, 18, 1, 20, 5, 678)))).toBe("runs/20261218T012005Z.age");
  });

  it("counts what it names", () => {
    const object = (kind: "account" | "item" | "file", item: string | null, size: number) => ({ kind, item, name: objectName(recipient, kind, A, item), versionId: `v-${kind}`, sha256: sha256Hex(new Uint8Array([size])), size });
    const snapshot = buildSnapshot({
      at: new Date(Date.UTC(2026, 11, 18)),
      migration: "20261218150000",
      commit: null,
      accounts: [{ user: A, objects: [object("account", null, 10), object("item", ITEM, 20), object("file", ITEM, 30)] }],
    });

    expect(snapshot).toMatchObject({ format: "tuckaway-backup-snapshot", version: 2, createdAt: "2026-12-18T00:00:00.000Z", counts: { accounts: 1, items: 1, files: 1, objects: 3, bytes: 60 } });
  });

  it("gives its time back from its name, and nothing for a name no run makes", () => {
    expect(snapshotStamp("runs/20261218T012005Z.age")).toBe(Date.UTC(2026, 11, 18, 1, 20, 5));
    for (const name of [
      "runs/20261218T012005Z.age.x",
      "runs/20261318T012005Z.age",
      "runs/20260230T000000Z.age",
      "runs/20261218T012060Z.age",
      "runs/20261218t012005z.age",
      "o/20261218T012005Z.age",
      "runs/latest.age",
    ]) {
      expect(snapshotStamp(name)).toBeNull();
    }
  });

  it("is stored as its format's line, its proof's line and its JSON as given, then gzipped and encrypted", async () => {
    const body = Buffer.from('{"x":1}', "utf8");
    const text = provenSnapshot("runs/20261218T030000Z.age", body);
    const [format, proof] = text.toString("utf8").split("\n");

    expect(format).toBe("tuckaway-backup-snapshot 2");
    // The test run's made-up main key (tests/content-key-setup.ts).
    expect(proof).toMatch(/^proof k0 [A-Za-z0-9_-]{43}$/);
    expect(text.subarray(text.byteLength - body.byteLength)).toEqual(body);
    const decrypter = new Decrypter();
    decrypter.addIdentity(identity);
    expect(gunzipSync(await decrypter.decrypt(await sealSnapshot(recipient, text)))).toEqual(text);
  });
});
