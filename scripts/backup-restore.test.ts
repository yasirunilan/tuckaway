import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { armor, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { newWrappedCandidate } from "@/lib/crypto";
import { sealFileCopy, sealText } from "@/lib/worker/backup/crypt";
import { ACCOUNT_TABLES, AUTH_SOURCES, ITEM_TABLES } from "@/lib/worker/backup/dump";
import { FakeStore } from "@/lib/worker/backup/fake-store";
import { buildSnapshot, snapshotName, type SnapshotObject } from "@/lib/worker/backup/manifest";
import { objectName, PAYLOAD_HEADER as WRITTEN_HEADER, payloadText, sha256Hex, type ObjectKind } from "@/lib/worker/backup/objects";

import { mainKeySettings } from "../tests/content-key-env";
import {
  ACCOUNT_OBJECT_TABLES,
  byteaFromText,
  createB2Reader,
  decodeCopyField,
  imagePathFor,
  ITEM_OBJECT_TABLES,
  main,
  PAYLOAD_HEADER,
  parseArgs,
  parsePayload,
  readAgeIdentities,
  readMainKeys,
  Refused,
  unwrapsAccountKey,
} from "./backup-restore.mjs";
import { makeContentKey } from "./content-key.mjs";

// The restore tool (USE-47) against a backup the app's own modules wrote into
// a drill folder: the same folder format, header, encryption and snapshot as
// the scheduled run. The target project is a stand-in here; the real load
// into Postgres is tests/db/backup.test.ts and the README's drill. Every key,
// address and account is made up. The main key is the test run's made-up one
// (tests/content-key-setup.ts), which wraps the made-up accounts' keys.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const A3 = "00000000-0000-4000-8000-0000000000a3";
const B1 = "00000000-0000-4000-8000-0000000000b1";
const T0 = Date.UTC(2026, 11, 18, 1, 20);
const IMAGE = new Uint8Array(Array.from({ length: 300 }, (_, index) => (index * 7) % 256));
// Built here, so this file names the setting only as the key file does.
const KEY_NAME = ["CONTENT", "KEY"].join("_");

let identity: string;
let recipient: string;
const folders: string[] = [];

beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
});

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(path.join(tmpdir(), "tuckaway-restore-"));
  folders.push(made);
  return made;
}

const keyFileText = (key: string, check: string) => `# Tuckaway content key, made up for a test.\n${KEY_NAME}=${key}\n${KEY_NAME}_CHECK=${check}\n`;
const ageKeyText = (secret: string, publicKey: string) => `# created: 2026-12-18T01:20:00Z\n# public key: ${publicKey}\n${secret}\n`;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

type Fixture = { dir: string; store: FakeStore; names: Record<string, string>; ids: Record<string, string> };

/**
 * Two accounts as the run backs them up: A with a note, a picture and an item
 * it deleted after the item's object was made, and B with one link.
 * `change` may alter one object's rows before it is sealed.
 */
async function writeBackup(change: (kind: ObjectKind, user: string, item: string | null, text: string) => string = (_kind, _user, _item, text) => text): Promise<Fixture> {
  const dir = folder();
  const store = new FakeStore({ dir, now: () => T0 });
  const names: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const accounts: { user: string; objects: SnapshotObject[] }[] = [];
  const add = async (objects: SnapshotObject[], kind: ObjectKind, user: string, item: string | null, sealed: Uint8Array) => {
    const name = objectName(recipient, kind, user, item);
    const { versionId } = await store.put(name, sealed);
    names[`${kind}:${item ?? user}`] = name;
    ids[`${kind}:${item ?? user}`] = versionId;
    objects.push({ kind, item, name, versionId, sha256: sha256Hex(sealed), size: sealed.byteLength });
  };
  const rows = (kind: ObjectKind, user: string, item: string | null, blocks: { table: string; columns: string[]; data: string }[]) => sealText(recipient, change(kind, user, item, payloadText(blocks)));

  const items: Record<string, { id: string; image: boolean }[]> = {
    [A]: [
      { id: A1, image: false },
      { id: A2, image: true },
      { id: A3, image: false },
    ],
    [B]: [{ id: B1, image: false }],
  };
  for (const user of [A, B]) {
    const objects: SnapshotObject[] = [];
    const key = newWrappedCandidate(user);
    await add(
      objects,
      "account",
      user,
      null,
      await rows("account", user, null, [
        { table: "auth.users", columns: ["id", "email"], data: `${user}\t${user === A ? "a" : "b"}@example.com\n` },
        { table: "public.account_keys", columns: ["user_id", "kek_id", "wrapped"], data: `${user}\t${key.kekId}\t\\\\x${hex(key.wrapped)}\n` },
        { table: "public.item_deletions", columns: ["user_id", "item_id"], data: user === A ? `${A}\t${A3}\n` : "" },
        { table: "public.capture_tokens", columns: ["user_id", "label"], data: `${user}\tPhone\n` },
      ]),
    );
    for (const { id, image } of items[user]) {
      await add(
        objects,
        "item",
        user,
        id,
        await rows("item", user, id, [
          { table: "public.items", columns: ["id", "user_id", "file_path"], data: `${id}\t${user}\t${image ? `${user}/${id}.png` : "\\N"}\n` },
          { table: "public.jobs", columns: ["user_id", "item_id", "status"], data: `${user}\t${id}\trunning\n` },
        ]),
      );
      if (image) await add(objects, "file", user, id, await sealFileCopy(recipient, IMAGE));
    }
    accounts.push({ user, objects });
  }
  const snapshot = buildSnapshot({ at: new Date(T0), migration: "20261218150000", commit: null, accounts });
  await store.put(snapshotName(new Date(T0)), await sealText(recipient, JSON.stringify(snapshot)));
  return { dir, store, names, ids };
}

type Loaded = { accounts: { user: string; items: { id: string }[]; deleted: number }[]; bad: string[] };

/** A stand-in for the new project: what was checked, loaded and uploaded. */
function project({ notEmpty = false } = {}) {
  const calls: string[] = [];
  const uploads: { target: string; bytes: Uint8Array }[] = [];
  let loaded: Loaded | null = null;
  const target = () => ({
    check: async () => {
      calls.push("check");
      if (notEmpty) throw new Refused("target_not_empty", "The target project is not empty: it has accounts or items. Restore only into a new project.");
      return new Map();
    },
    load: async (prepared: Loaded) => {
      calls.push("load");
      loaded = prepared;
      return { tokens: 2, jobs: 3, cleanups: 0 };
    },
    end: async () => {
      calls.push("end");
    },
  });
  const uploader = () => async (where: string, bytes: Uint8Array) => {
    uploads.push({ target: where, bytes });
    return true;
  };
  return { calls, uploads, loaded: () => loaded, target, uploader };
}

type RunOptions = { mainKey?: { key: string; check: string }; ageKey?: string; extra?: string[]; dir: string; project?: ReturnType<typeof project> };

async function restore({ mainKey = mainKeySettings() as { key: string; check: string }, ageKey, extra = [], dir, project: stand = project() }: RunOptions) {
  const files = folder();
  writeFileSync(path.join(files, "main-key.txt"), keyFileText(mainKey.key, mainKey.check));
  writeFileSync(path.join(files, "age-key.txt"), ageKey ?? ageKeyText(identity, recipient));
  const out: string[] = [];
  const errors: string[] = [];
  const code = await main(
    ["--age-key", path.join(files, "age-key.txt"), "--main-key", path.join(files, "main-key.txt"), "--db", "postgresql://postgres:postgres@127.0.0.1:54322/postgres", "--api", "http://127.0.0.1:54321", "--from-dir", dir, ...extra],
    {
      env: { SUPABASE_SECRET_KEY: "made-up-secret-key" },
      log: (line: string) => out.push(line),
      error: (line: string) => errors.push(line),
      askPassphrase: async () => "made-up passphrase",
      target: stand.target,
      uploader: stand.uploader,
    },
  );
  return { code, out: out.join("\n"), errors: errors.join("\n"), project: stand };
}

describe("a restore from the drill's folder", () => {
  it("loads every account and item, leaves out the deleted one, uploads the image still sealed, and reports complete", async () => {
    const { dir } = await writeBackup();

    const run = await restore({ dir });

    expect(run.errors).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain("Main-key check passed.");
    expect(run.out).toContain("Loaded 2 of 2 accounts and 3 of 4 items (1 left out as deleted).");
    expect(run.out).toContain("Capture tokens revoked: 2. Jobs put back in the queue: 3.");
    expect(run.out).toContain("Images: 1 of 1 restored.");
    expect(run.out).toContain("Result: complete.");
    const loaded = run.project.loaded()!;
    expect(loaded.accounts.map((account) => [account.user, account.items.map((item) => item.id), account.deleted])).toEqual([
      [A, [A1, A2], 1],
      [B, [B1], 0],
    ]);
    expect(run.project.uploads).toEqual([{ target: `${A}/${A2}.png`, bytes: IMAGE }]);
    expect(run.project.calls).toEqual(["check", "load", "end"]);
  });

  it("prints counts and opaque names only: no account, address or key", async () => {
    const fixture = await writeBackup();
    const blob = path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]);
    writeFileSync(blob, Buffer.concat([readFileSync(blob), Buffer.from([0])]));

    const run = await restore({ dir: fixture.dir });

    const printed = `${run.out}\n${run.errors}`;
    for (const secret of [A, B, A1, A2, "example.com", mainKeySettings().key!, identity, "made-up-secret-key"]) expect(printed).not.toContain(secret);
    expect(printed).toContain(fixture.names[`item:${A1}`]);
  });

  it("refuses a main key that did not wrap the accounts' keys, with main_key_check_failed, having loaded nothing", async () => {
    const { dir } = await writeBackup();
    // The same id as the made-up key, so only the key itself is wrong.
    const other = makeContentKey(mainKeySettings().key!.split(".")[0]);

    const run = await restore({ dir, mainKey: other });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("main_key_check_failed");
    expect(run.out).not.toContain("Main-key check passed.");
    expect(run.out).not.toContain("Result: complete.");
    expect(run.project.calls).not.toContain("load");
    expect(run.project.uploads).toEqual([]);
  });

  it("refuses a main key with another id too", async () => {
    const { dir } = await writeBackup();
    const run = await restore({ dir, mainKey: makeContentKey("k7") });
    expect(run.code).toBe(1);
    expect(run.errors).toContain("main_key_check_failed");
    expect(run.project.calls).not.toContain("load");
  });

  it("refuses a key file whose check value belongs to another key, before it reads the backup", async () => {
    const { dir } = await writeBackup();
    const right = mainKeySettings();

    const run = await restore({ dir, mainKey: { key: right.key!, check: makeContentKey("k0").check } });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("main_key_check_failed");
    expect(run.project.calls).toEqual([]);
  });

  it("refuses another age key: the snapshot does not open, and nothing is loaded", async () => {
    const { dir } = await writeBackup();
    const other = await generateX25519Identity();

    const run = await restore({ dir, ageKey: ageKeyText(other, await identityToRecipient(other)) });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("The snapshot did not open");
    expect(run.project.calls).toEqual([]);
  });

  it("refuses a target that is not empty, and loads nothing", async () => {
    const { dir } = await writeBackup();
    const stand = project({ notEmpty: true });

    const run = await restore({ dir, project: stand });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("not empty");
    expect(stand.calls).toEqual(["check", "end"]);
  });

  it("reports incomplete, never complete, and names the object, when an item's copy is not what the snapshot names", async () => {
    const fixture = await writeBackup();
    const blob = path.join(fixture.dir, "blobs", fixture.ids[`item:${A1}`]);
    const bytes = readFileSync(blob);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(blob, bytes);

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(2);
    expect(run.out).toContain(`Missing or bad objects (1):\n${fixture.names[`item:${A1}`]}`);
    expect(run.out).toContain("Result: incomplete.");
    expect(run.out).not.toContain("Result: complete.");
    expect(run.project.loaded()!.accounts[0].items.map((item) => item.id)).toEqual([A2]);
  });

  it("leaves a whole account out when its account object is missing", async () => {
    const fixture = await writeBackup();
    rmSync(path.join(fixture.dir, "blobs", fixture.ids[`account:${A}`]));

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(2);
    expect(run.project.loaded()!.accounts.map((account) => account.user)).toEqual([B]);
    for (const key of [`account:${A}`, `item:${A1}`, `item:${A2}`, `item:${A3}`, `file:${A2}`]) expect(run.out).toContain(fixture.names[key]);
  });

  it("refuses an object whose rows name another account", async () => {
    const fixture = await writeBackup((kind, user, item, text) => (kind === "item" && item === A1 ? text.replace(`${A1}\t${A}`, `${A1}\t${B}`) : text));

    const run = await restore({ dir: fixture.dir });

    expect(run.code).toBe(2);
    expect(run.out).toContain(fixture.names[`item:${A1}`]);
    expect(run.project.loaded()!.accounts[0].items.map((item) => item.id)).toEqual([A2]);
  });

  it("lists the snapshots, oldest first, and restores the one --at names", async () => {
    const fixture = await writeBackup();
    const later = new Date(T0 + 6 * 60 * 60 * 1000);
    const empty = buildSnapshot({ at: later, migration: "20261218150000", commit: null, accounts: [] });
    await fixture.store.put(snapshotName(later), await sealText(recipient, JSON.stringify(empty)));

    const listed: string[] = [];
    expect(await main(["--list", "--from-dir", fixture.dir], { env: {}, log: (line: string) => listed.push(line), error: () => {} })).toBe(0);
    expect(listed).toEqual(["20261218T012000Z\n20261218T072000Z"]);

    const newest = await restore({ dir: fixture.dir });
    expect(newest.out).toContain("Snapshot 20261218T072000Z");
    expect(newest.out).toContain("Loaded 0 of 0 accounts");
    const chosen = await restore({ dir: fixture.dir, extra: ["--at", "20261218T012000Z"] });
    expect(chosen.code).toBe(0);
    expect(chosen.out).toContain("Loaded 2 of 2 accounts");
  });

  it("refuses a folder with no snapshot", async () => {
    const dir = folder();
    await new FakeStore({ dir }).put(objectName(recipient, "account", A, null), new Uint8Array([1]));

    const run = await restore({ dir });

    expect(run.code).toBe(1);
    expect(run.errors).toContain("no snapshot");
  });
});

describe("its parts", () => {
  it("read the header and the tables the run writes", () => {
    expect(PAYLOAD_HEADER).toBe(WRITTEN_HEADER);
    expect(Object.keys(ACCOUNT_OBJECT_TABLES).sort()).toEqual([...AUTH_SOURCES.map((source) => `auth.${source.table}`), ...ACCOUNT_TABLES.map((table) => `public.${table}`)].sort());
    expect(Object.keys(ITEM_OBJECT_TABLES).sort()).toEqual(Object.keys(ITEM_TABLES).map((table) => `public.${table}`).sort());
  });

  it("decode COPY's text format", () => {
    expect(decodeCopyField("\\N")).toBeNull();
    expect(decodeCopyField("plain")).toBe("plain");
    expect(decodeCopyField("a\\tb\\nc\\\\d")).toBe("a\tb\nc\\d");
    expect(decodeCopyField("\\101\\x42")).toBe("AB");
    expect(byteaFromText(decodeCopyField("\\\\x01ff"))).toEqual(Buffer.from([1, 255]));
    expect(byteaFromText("01ff")).toBeNull();
    expect(() => decodeCopyField("ends\\")).toThrow(Refused);
  });

  it.each([
    ["no header", "COPY \"public\".\"items\" (\"id\") FROM stdin;\n1\n\\.\n"],
    ["a table the object may not hold", `${PAYLOAD_HEADER}\n\nCOPY "public"."user_settings" ("user_id") FROM stdin;\n1\n\\.\n`],
    ["a table twice", `${PAYLOAD_HEADER}\n\nCOPY "public"."items" ("id") FROM stdin;\n1\n\\.\nCOPY "public"."items" ("id") FROM stdin;\n2\n\\.\n`],
    ["a row with a field too many", `${PAYLOAD_HEADER}\n\nCOPY "public"."items" ("id") FROM stdin;\n1\t2\n\\.\n`],
    ["a block with no end", `${PAYLOAD_HEADER}\n\nCOPY "public"."items" ("id") FROM stdin;\n1\n`],
    ["a statement that is not COPY", `${PAYLOAD_HEADER}\n\nDROP TABLE public.items;\n`],
  ])("refuse an object with %s", (_name, text) => {
    expect(() => parsePayload(text, ITEM_OBJECT_TABLES)).toThrow(Refused);
  });

  it("restore an image only to the app's own path for its item", () => {
    expect(imagePathFor(A, A2, `${A}/${A2}.png`)).toBe(`${A}/${A2}.png`);
    for (const wrong of [`${B}/${A2}.png`, `${A}/${A1}.png`, `${A}/${A2}.gif`, `${A}/../${A2}.png`, null]) expect(imagePathFor(A, A2, wrong)).toBeNull();
  });

  it("take its arguments only in full", () => {
    expect(parseArgs(["--list"])).toMatchObject({ list: true });
    expect(parseArgs(["--age-key", "a", "--main-key", "m1", "--main-key", "m2", "--db", "d", "--api", "x"])).toMatchObject({ ageKey: "a", mainKeys: ["m1", "m2"], db: "d", api: "x" });
    for (const wrong of [[], ["--age-key", "a"], ["--age-key", "--main-key", "m", "--db", "d", "--api", "x"], ["--age-key", "a", "--main-key", "m", "--db", "d", "--api", "x", "--at", "yesterday"], ["--what"]]) {
      expect(() => parseArgs(wrong)).toThrow(Refused);
    }
  });

  it("read an age key file as written, behind a passphrase, or armored", async () => {
    expect(await readAgeIdentities(Buffer.from(ageKeyText(identity, recipient)), async () => "unused")).toEqual([identity]);

    const encrypter = new Encrypter();
    encrypter.setPassphrase("made-up passphrase");
    encrypter.setScryptWorkFactor(10);
    const sealed = await encrypter.encrypt(ageKeyText(identity, recipient));
    expect(await readAgeIdentities(sealed, async () => "made-up passphrase")).toEqual([identity]);
    expect(await readAgeIdentities(Buffer.from(armor.encode(sealed)), async () => "made-up passphrase")).toEqual([identity]);
    await expect(readAgeIdentities(sealed, async () => "another passphrase")).rejects.toThrow(Refused);
    await expect(readAgeIdentities(Buffer.from("# no key here\n"), async () => "")).rejects.toThrow(Refused);
  });

  it("open an account key the app wrapped, for its own account only", () => {
    const right = mainKeySettings();
    const keys = readMainKeys([keyFileText(right.key!, right.check!)]);
    const { kekId, wrapped } = newWrappedCandidate(A);

    expect(unwrapsAccountKey(keys, kekId, A, Buffer.from(wrapped))).toBe(true);
    expect(unwrapsAccountKey(keys, kekId, B, Buffer.from(wrapped))).toBe(false);
    expect(unwrapsAccountKey(keys, "k9", A, Buffer.from(wrapped))).toBe(false);
    const changed = Buffer.from(wrapped);
    changed[40] ^= 1;
    expect(unwrapsAccountKey(keys, kekId, A, changed)).toBe(false);
  });
});

describe("the bucket, through B2 (fetch mocked: nothing leaves this process)", () => {
  const SETTINGS = { keyId: "005madeupkeyid0000000002", key: "K005MadeUpRestoreKeyValue00", bucket: "tuckaway-backups-test01" };
  const authorize = (capabilities = ["listBuckets", "listFiles", "readFiles"], apiUrl = "https://api005.backblazeb2.com") =>
    Response.json({ authorizationToken: "4_made_up", apiInfo: { storageApi: { apiUrl, downloadUrl: "https://f005.backblazeb2.com", allowed: { buckets: [{ id: "bucket01", name: SETTINGS.bucket }], capabilities, namePrefix: null } } } });

  function b2(answer: (url: URL) => Response) {
    const urls: URL[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      urls.push(url);
      return answer(url);
    }) as typeof fetch;
    return { urls, reader: createB2Reader(SETTINGS, fetchImpl) };
  }

  it("lists every version in pages, and downloads a version by its id with its SHA-1 checked", async () => {
    const pages = [
      { files: [{ fileName: "runs/20261218T012000Z.age", fileId: "4_z1", action: "upload", contentLength: 5, uploadTimestamp: 1 }], nextFileName: "runs/20261218T072000Z.age", nextFileId: "4_z2" },
      { files: [{ fileName: "runs/20261218T072000Z.age", fileId: "4_z2", action: "upload", contentLength: 5, uploadTimestamp: 2 }], nextFileName: null, nextFileId: null },
    ];
    const body = new Uint8Array([1, 2, 3, 4, 5]);
    const sha1 = createHash("sha1").update(body).digest("hex");
    const { urls, reader } = b2((url) => {
      if (url.pathname.endsWith("b2_authorize_account")) return authorize();
      if (url.pathname.endsWith("b2_list_file_versions")) return Response.json(pages.shift());
      if (url.searchParams.get("fileId") === "4_z1") return new Response(body, { headers: { "x-bz-content-sha1": sha1 } });
      return new Response(body, { headers: { "x-bz-content-sha1": "0".repeat(40) } });
    });

    expect((await reader.listVersions("runs/")).map((version: { fileId: string }) => version.fileId)).toEqual(["4_z1", "4_z2"]);
    expect([...(await reader.download("4_z1"))!]).toEqual([1, 2, 3, 4, 5]);
    expect(await reader.download("4_z2")).toBeNull();
    const lists = urls.filter((url) => url.pathname.endsWith("b2_list_file_versions"));
    expect(lists[1].searchParams.get("startFileName")).toBe("runs/20261218T072000Z.age");
    expect(lists[1].searchParams.get("startFileId")).toBe("4_z2");
    expect(urls.filter((url) => url.pathname.endsWith("b2_authorize_account"))).toHaveLength(1);
    // Never a call that changes the bucket.
    for (const url of urls) expect(url.pathname).not.toMatch(/upload|hide|delete|update/);
  });

  it("refuses a key that cannot read files, and an address that is not Backblaze's", async () => {
    await expect(b2(() => authorize(["listFiles"])).reader.listVersions("runs/")).rejects.toThrow(Refused);
    await expect(b2(() => authorize(undefined, "https://api.example.com")).reader.listVersions("runs/")).rejects.toThrow(Refused);
  });
});
