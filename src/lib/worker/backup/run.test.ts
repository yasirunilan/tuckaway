import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { LogFields } from "../log";

import { FakeStore } from "./fake-store";
import { SNAPSHOT_FORMAT, type Snapshot } from "./manifest";
import { objectName, PAYLOAD_HEADER } from "./objects";
import { BACKUP_LIMITS, runBackup, type BackupDeps, type BackupOutcome } from "./run";
import { StoreError, type BackupStore } from "./store";
import { FakeBooks, FakeDatabase, openObject, World } from "./testing";

// The run against a made-up deployment (./testing.ts) and the versioned fake
// bucket (./fake-store.ts): no database, no B2. The database's side, with the
// real role and functions, is tests/db/backup.test.ts.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const B1 = "00000000-0000-4000-8000-0000000000b1";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 18, 1, 20);

let identity: string;
let recipient: string;
beforeAll(async () => {
  identity = await generateX25519Identity();
  recipient = await identityToRecipient(identity);
});

let now: number;
let world: World;
let store: FakeStore;
let database: FakeDatabase;
let books: FakeBooks;
let lines: LogFields[];
let pings: { kind: string; outcome: BackupOutcome }[];

beforeEach(() => {
  now = T0;
  world = new World(() => now);
  store = new FakeStore({ now: () => now });
  database = new FakeDatabase(world);
  books = new FakeBooks(world);
  lines = [];
  pings = [];
  const a = world.addAccount(A);
  a.items.set(A1, { text: "a note" });
  a.items.set(A2, { text: "a picture", image: { path: `${A}/${A2}.png`, version: "v1", bytes: new Uint8Array([1, 2, 3, 4]) } });
  world.addAccount(B).items.set(B1, { text: "b's link" });
});

function deps(overrides: Partial<BackupDeps> = {}): BackupDeps {
  return {
    recipient,
    commit: "abc1234",
    store,
    database,
    queue: books,
    log: (fields) => lines.push(fields),
    now: () => now,
    ping: async (kind, outcome) => {
      pings.push({ kind, outcome });
    },
    ...overrides,
  };
}

const names = (userId: string) => [...world.books.values()].filter((row) => row.userId === userId).map((row) => row.name);

/**
 * Slow storage: each upload takes `ms`. Given less time than that, an upload
 * is cut off when the time is up and answers `deadline`, as b2.ts does.
 */
function slowStore(ms: number): BackupStore {
  return {
    put: async (name, bytes, withinMs = Infinity) => {
      if (withinMs < ms) {
        now += withinMs;
        throw new StoreError("deadline");
      }
      now += ms;
      return store.put(name, bytes);
    },
    hide: (name) => store.hide(name),
    list: (prefix) => store.list(prefix),
  };
}

async function latestSnapshot(): Promise<Snapshot> {
  const listed = await store.list("runs/");
  const newest = [...listed].sort(([a], [b]) => a.localeCompare(b)).at(-1)!;
  return JSON.parse(Buffer.from(await openObject(identity, store.download(newest[1].versionId)!)).toString("utf8"));
}

describe("a first run", () => {
  it("uploads every object of every account, records it, writes the snapshot and pings success", async () => {
    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", accounts: 2, departed: 0, left: 0, uploaded: 6, hidden: 0, snapshot: true });
    // Two accounts, three items, one image.
    expect(world.books.size).toBe(6);
    expect((await store.list("o/")).size).toBe(6);
    expect((await store.list("runs/")).size).toBe(1);
    expect(pings).toEqual([{ kind: "success", outcome: "ok" }]);
    for (const row of world.books.values()) {
      expect(row.name).toBe(objectName(recipient, row.kind, row.userId, row.itemId));
      expect(store.latest(row.name)?.fileId).toBe(row.versionId);
    }
  });

  it("stores rows as COPY text, gzipped and encrypted, and an image's bytes encrypted as they are", async () => {
    await runBackup(deps());

    const item = world.books.get(objectName(recipient, "item", A, A1))!;
    const text = Buffer.from(await openObject(identity, store.download(item.versionId)!)).toString("utf8");
    expect(text.startsWith(`${PAYLOAD_HEADER}\n\n`)).toBe(true);
    expect(text).toContain(`COPY "public"."items" ("user_id", "text") FROM stdin;\n${A}\ta note\n\\.\n`);
    const file = world.books.get(objectName(recipient, "file", A, A2))!;
    expect([...(await openObject(identity, store.download(file.versionId)!, false))]).toEqual([1, 2, 3, 4]);
    // Nothing in the bucket names an account or an item.
    for (const name of store.names()) expect(name).not.toMatch(/[0-9a-f]{8}-/);
  });

  it("names every object, with the version recorded, in the snapshot", async () => {
    await runBackup(deps());

    const snapshot = await latestSnapshot();
    expect(snapshot).toMatchObject({ format: SNAPSHOT_FORMAT, version: 1, migration: "20261218150000", commit: "abc1234" });
    expect(snapshot.counts).toMatchObject({ accounts: 2, items: 3, files: 1, objects: 6 });
    const listed = snapshot.accounts.flatMap((account) => account.objects.map((object) => [object.name, object.versionId] as const));
    expect(new Map(listed)).toEqual(new Map([...world.books.values()].map((row) => [row.name, row.versionId])));
  });
});

describe("the runs after it", () => {
  it("answer already_done within 20 hours, read no account and ping nothing", async () => {
    await runBackup(deps());
    now += 6 * HOUR;
    world.calls.length = 0;
    pings = [];

    const result = await runBackup(deps());

    expect(result.outcome).toBe("already_done");
    expect(world.calls).toEqual(["accounts"]);
    expect(pings).toEqual([]);
  });

  it("upload only what changed the next day, and write a new snapshot", async () => {
    await runBackup(deps());
    now += DAY;
    world.users.get(A)!.items.get(A1)!.text = "a note, corrected";
    const before = world.books.get(objectName(recipient, "item", A, A1))!.versionId;

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", accounts: 2, uploaded: 1, hidden: 0, snapshot: true });
    expect(world.books.get(objectName(recipient, "item", A, A1))!.versionId).not.toBe(before);
    expect((await store.list("runs/")).size).toBe(2);
  });

  it("copy an image again when storage's record of it changed", async () => {
    await runBackup(deps());
    now += DAY;
    world.users.get(A)!.items.get(A2)!.image!.version = "v2";
    world.calls.length = 0;

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", uploaded: 1 });
    expect(world.calls.filter((call) => call.startsWith("file:"))).toEqual([`file:${A}`]);
  });

  it("take an account finished within a minute of the snapshot as in it, and one finished later as not", async () => {
    await runBackup(deps());
    // The database's clock a little ahead of the bucket's.
    for (const row of world.books.values()) if (row.kind === "account") row.checkedAt = now + 30_000;
    now += HOUR;
    expect((await runBackup(deps())).outcome).toBe("already_done");

    for (const row of world.books.values()) if (row.kind === "account") row.checkedAt = now - 30 * 60_000;
    now += HOUR;
    expect(await runBackup(deps())).toMatchObject({ outcome: "ok", accounts: 0, snapshot: true });
  });

  it("write the snapshot a run before them could not finish", async () => {
    await runBackup(deps(), { ...BACKUP_LIMITS, snapshotUntilMs: -1 });
    expect((await store.list("runs/")).size).toBe(0);
    now += 6 * HOUR;

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", accounts: 0, uploaded: 0, snapshot: true });
    expect(pings.at(-1)).toEqual({ kind: "success", outcome: "ok" });
  });
});

describe("deletion by hiding (test 20)", () => {
  it("hides a deleted item's names, never uploads them empty, and leaves B alone", async () => {
    await runBackup(deps());
    const itemName = objectName(recipient, "item", A, A2);
    const fileName = objectName(recipient, "file", A, A2);
    const bNames = names(B).map((name) => [name, store.latest(name)!.fileId]);
    now += DAY;
    world.users.get(A)!.items.delete(A2);

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", uploaded: 0, hidden: 2 });
    expect(store.latest(itemName)?.action).toBe("hide");
    expect(store.latest(fileName)?.action).toBe("hide");
    expect(store.versionsOf(itemName).filter((version) => version.action === "upload")).toHaveLength(1);
    expect(world.books.has(itemName)).toBe(false);
    for (const [name, fileId] of bNames) expect(store.latest(name)?.fileId).toBe(fileId);

    // B2's lifecycle rule removes a hidden name's versions 30 days later.
    store.runLifecycle(now + 31 * DAY);
    expect(store.versionsOf(itemName)).toEqual([]);
    expect(store.versionsOf(fileName)).toEqual([]);
    for (const [name] of bNames) expect(store.latest(name)?.action).toBe("upload");
  });

  it("hides every name of a deleted account on the next run, forgets them, and leaves B alone", async () => {
    await runBackup(deps());
    const aNames = names(A);
    now += 2 * HOUR;
    world.users.delete(A);

    const result = await runBackup(deps());

    expect(result).toMatchObject({ departed: 1, hidden: aNames.length, uploaded: 0 });
    for (const name of aNames) expect(store.latest(name)?.action).toBe("hide");
    expect(names(A)).toEqual([]);
    expect(names(B)).toHaveLength(2);
    // Gone from the next snapshot.
    expect((await latestSnapshot()).accounts.map((account) => account.user)).toEqual([B]);
  });
});

describe("the tamper check (test 19)", () => {
  it("uploads again, on the same run, a name hidden, missing or replaced by someone else, and pings /fail", async () => {
    await runBackup(deps());
    now += 10 * 60 * 1000;
    const hidden = objectName(recipient, "item", B, B1);
    const replaced = objectName(recipient, "item", A, A1);
    const missing = objectName(recipient, "file", A, A2);
    store.hideAsOther(hidden);
    store.uploadAsOther(replaced, new Uint8Array([9, 9, 9]));
    store.removeAsOther(missing);
    now += DAY;
    pings = [];

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "tampered", repaired: 3, snapshot: true });
    expect(pings).toEqual([{ kind: "fail", outcome: "tampered" }]);
    for (const name of [hidden, replaced, missing]) {
      const latest = store.latest(name)!;
      expect(latest.action).toBe("upload");
      expect(latest.fileId).toBe(world.books.get(name)!.versionId);
    }
    // The snapshot names what is there now.
    const snapshot = await latestSnapshot();
    for (const object of snapshot.accounts.flatMap((account) => account.objects)) expect(store.latest(object.name)?.fileId).toBe(object.versionId);
  });

  it("hides a name nobody recorded once it is an hour old, without calling it tampering", async () => {
    await runBackup(deps());
    const stray = `o/${"a".repeat(52)}`;
    store.uploadAsOther(stray, new Uint8Array([1]));
    now += DAY;

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", strays: 1 });
    expect(store.latest(stray)?.action).toBe("hide");
  });

  it("takes a version uploaded since the run started for a run going on at the same time", async () => {
    await runBackup(deps());
    now += DAY;
    const name = objectName(recipient, "item", B, B1);
    database.during = (userId) => {
      if (userId === B) store.uploadAsOther(name, new Uint8Array([7]));
    };

    const result = await runBackup(deps());

    expect(result.outcome).toBe("ok");
  });
});

describe("limits", () => {
  it("lets image copies wait at 90% of the free egress, copies the rows, and ends partial", async () => {
    world.egress = 0.9 * 5_000_000_000;

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "partial", snapshot: false });
    expect(result.left).toBeGreaterThan(0);
    expect(world.books.has(objectName(recipient, "file", A, A2))).toBe(false);
    expect(world.books.has(objectName(recipient, "item", A, A2))).toBe(true);
    expect(world.books.has(objectName(recipient, "item", B, B1))).toBe(true);
    expect(pings).toEqual([]);

    world.egress = 0;
    now += 6 * HOUR;
    const next = await runBackup(deps());
    expect(next).toMatchObject({ outcome: "ok", uploaded: 1, snapshot: true });
  });

  it("counts every byte it read into the egress estimate: the rows, and an image even when its copy then fails", async () => {
    await runBackup(deps());
    // Each made-up account's rows are 100 bytes; A's one image is 4.
    expect(world.egress).toBe(2 * 100 + 4);

    world.egress = 0;
    world.calls.length = 0;
    world.users.get(A)!.items.get(A2)!.image!.version = "v2";
    now += DAY;
    const failing: BackupStore = { put: () => Promise.reject(new StoreError("cap_or_denied")), hide: (name) => store.hide(name), list: (prefix) => store.list(prefix) };

    const result = await runBackup(deps({ store: failing }));

    expect(result.outcome).toBe("store_error");
    expect(world.calls).toContain(`file:${A}`);
    expect(world.egress).toBe(world.calls.filter((call) => call.startsWith("read:")).length * 100 + 4);
  });

  it("starts no account after 200 seconds, stays under 300, and the next run finishes", async () => {
    // Each upload takes 90 seconds.
    const slow = slowStore(90_000);

    const first = await runBackup(deps({ store: slow }), { ...BACKUP_LIMITS, concurrency: 1 });

    expect(first.outcome).toBe("partial");
    expect(first.left).toBeGreaterThan(0);
    expect(lines.at(-1)!.ms).toBeLessThan(300_000);
    let runs = 1;
    let result = first;
    while (result.outcome !== "ok") {
      now += 6 * HOUR;
      result = await runBackup(deps({ store: slow }), { ...BACKUP_LIMITS, concurrency: 1 });
      expect(lines.at(-1)!.ms).toBeLessThan(300_000);
      expect(++runs).toBeLessThan(6);
    }
    expect(world.books.size).toBe(6);
    expect(result.snapshot).toBe(true);
  });

  it("cuts an upload off at the hard stop, then logs timeout and pings /fail before Vercel's 300 seconds", async () => {
    // QA's case: each upload takes 79 seconds. The fourth starts at 237,
    // before the copy limit (240), and would end at 316, after Vercel had
    // stopped the run with no log line and no alert.
    const result = await runBackup(deps({ store: slowStore(79_000) }), { ...BACKUP_LIMITS, concurrency: 1 });

    expect(result).toMatchObject({ outcome: "timeout", uploaded: 3, snapshot: false });
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "timeout", ms: BACKUP_LIMITS.hardStopMs });
    expect(BACKUP_LIMITS.hardStopMs).toBeLessThan(300_000);
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout" }]);

    now += 6 * HOUR;
    expect(await runBackup(deps())).toMatchObject({ outcome: "ok", snapshot: true });
  });
});

describe("failures", () => {
  it("ends store_error with B2's 403 as cap_or_denied, and pings /fail", async () => {
    const capped: BackupStore = { ...store, put: async () => Promise.reject(new StoreError("cap_or_denied")), hide: (name) => store.hide(name), list: (prefix) => store.list(prefix) };

    const result = await runBackup(deps({ store: capped }));

    expect(result.outcome).toBe("store_error");
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "store_error", errorCode: "cap_or_denied" });
    expect(pings).toEqual([{ kind: "fail", outcome: "store_error" }]);
  });

  it("ends db_error when the account list cannot be read, and pings /fail", async () => {
    database.failNext = new Error(`row ${A} failed`);

    const result = await runBackup(deps());

    expect(result.outcome).toBe("db_error");
    expect(pings).toEqual([{ kind: "fail", outcome: "db_error" }]);
  });

  it("records nothing for an account deleted after the list was read", async () => {
    const list = database.accounts.bind(database);
    database.accounts = async () => {
      const found = await list();
      world.users.delete(A);
      return found;
    };

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", accounts: 1 });
    expect(names(A)).toEqual([]);
    expect((await latestSnapshot()).accounts.map((account) => account.user)).toEqual([B]);
  });
});

it("names every object anew under a new age key, and hides the old names", async () => {
  await runBackup(deps());
  const old = [...world.books.keys()];
  const next = await identityToRecipient(await generateX25519Identity());
  now += DAY;

  const result = await runBackup(deps({ recipient: next }));

  expect(result).toMatchObject({ outcome: "ok", uploaded: 6, hidden: 6 });
  for (const name of old) expect(store.latest(name)?.action).toBe("hide");
  for (const row of world.books.values()) expect(row.name).toBe(objectName(next, row.kind, row.userId, row.itemId));
});

it("logs one line of counts and fixed codes: no account, item, name, version or address", async () => {
  await runBackup(deps());
  world.users.delete(A);
  now += DAY;
  await runBackup(deps());
  database.failNext = new Error(`row ${B} failed at ${objectName(recipient, "account", B, null)}`);
  await runBackup(deps());

  expect(lines.map((line) => line.event)).toEqual(["backup_run", "backup_run", "backup_run"]);
  const text = JSON.stringify(lines);
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  expect(text).not.toContain("o/");
  expect(text).not.toContain("runs/");
  expect(text).not.toContain("fake_f");
  expect(text).not.toContain(recipient);
});
