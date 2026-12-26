import { createSecretKey } from "node:crypto";

import { generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { makeContentKey } from "../../../../scripts/content-key.mjs";
import { mainKeySettings, withMainKey } from "../../../../tests/content-key-env";
import { snapshotProofTag } from "../../crypto/backup-proof";
import type { LogFields } from "../log";

import { DumpError, type BackupDatabase } from "./dump";
import { FakeStore } from "./fake-store";
import { SNAPSHOT_FORMAT, snapshotName, type Snapshot } from "./manifest";
import { PING_TIMEOUT_MS, sendBackupPing } from "./notify";
import { objectName, PAYLOAD_HEADER } from "./objects";
import { accountDue, alertPings, BACKUP_LIMITS, BACKUP_OUTCOMES, EXPECTED_OUTCOMES, runBackup, type BackupDeps, type BackupOutcome } from "./run";
import { READ_SIGN_IN_VERSION } from "./sign-in-version";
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
let pings: { kind: string; outcome: BackupOutcome; triggers?: string }[];

/** A made-up deployment of two accounts, A with a note and a picture, B with a link, and an empty bucket. */
function freshDeployment() {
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
}

beforeEach(freshDeployment);

function deps(overrides: Partial<BackupDeps> = {}): BackupDeps {
  return {
    recipient,
    commit: "abc1234",
    store,
    database,
    queue: books,
    log: (fields) => lines.push(fields),
    now: () => now,
    // The version the team last read, unless a test says otherwise (USE-290).
    signInVersion: async () => "ok",
    ping: async (kind, outcome, triggers) => {
      pings.push(triggers === undefined ? { kind, outcome } : { kind, outcome, triggers });
      return "ok";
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
    listVersions: (prefix) => store.listVersions(prefix),
  };
}

/** The newest snapshot as stored: its name, its two lines, and its JSON's bytes. */
async function storedSnapshot(): Promise<{ name: string; format: string; proof: string; body: Buffer }> {
  const listed = await store.list("runs/");
  const [name, version] = [...listed].sort(([a], [b]) => a.localeCompare(b)).at(-1)!;
  const text = Buffer.from(await openObject(identity, store.download(version.versionId)!));
  const first = text.indexOf(0x0a);
  const second = text.indexOf(0x0a, first + 1);
  return { name, format: text.subarray(0, first).toString("utf8"), proof: text.subarray(first + 1, second).toString("utf8"), body: text.subarray(second + 1) };
}

async function latestSnapshot(): Promise<Snapshot> {
  return JSON.parse((await storedSnapshot()).body.toString("utf8"));
}

/** A main key's id and bytes, from its setting's text. */
function keyOf(text: string) {
  const [kekId, encoded] = text.split(".");
  return { kekId, key: createSecretKey(Buffer.from(encoded, "base64url")) };
}

describe("a first run", () => {
  it("uploads every object of every account, records it, writes the snapshot and pings success", async () => {
    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", accounts: 2, departed: 0, left: 0, uploaded: 6, hidden: 0, snapshot: true });
    // Two accounts, three items, one image.
    expect(world.books.size).toBe(6);
    expect((await store.list("o/")).size).toBe(6);
    expect((await store.list("runs/")).size).toBe(1);
    expect(pings).toEqual([{ kind: "success", outcome: "ok", triggers: "ok" }]);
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
    expect(snapshot).toMatchObject({ format: SNAPSHOT_FORMAT, version: 2, migration: "20261218150000", commit: "abc1234", createdAt: new Date(T0).toISOString() });
    expect(snapshot.counts).toMatchObject({ accounts: 2, items: 3, files: 1, objects: 6 });
    const listed = snapshot.accounts.flatMap((account) => account.objects.map((object) => [object.name, object.versionId] as const));
    expect(new Map(listed)).toEqual(new Map([...world.books.values()].map((row) => [row.name, row.versionId])));
  });

  // USE-335: the kind of key today's age-keygen makes.
  it("to a post-quantum age key, seals every object and the snapshot so that its private key opens them, and a classic key doesn't", async () => {
    const pq = await generateHybridIdentity();
    const pqRecipient = await identityToRecipient(pq);
    expect(pqRecipient.startsWith("age1pq1")).toBe(true);

    expect(await runBackup(deps({ recipient: pqRecipient }))).toMatchObject({ outcome: "ok", accounts: 2, uploaded: 6, snapshot: true });
    expect(world.books.size).toBe(6);
    for (const row of world.books.values()) {
      expect(row.name).toBe(objectName(pqRecipient, row.kind, row.userId, row.itemId));
      const stored = store.download(row.versionId)!;
      const plain = Buffer.from(await openObject(pq, stored, row.kind !== "file"));
      if (row.kind === "file") expect([...plain]).toEqual([1, 2, 3, 4]);
      else expect(plain.toString("utf8").startsWith(`${PAYLOAD_HEADER}\n\n`)).toBe(true);
      await expect(openObject(identity, stored, row.kind !== "file")).rejects.toThrow();
    }
    const [[, version]] = [...(await store.list("runs/"))];
    const text = Buffer.from(await openObject(pq, store.download(version.versionId)!)).toString("utf8");
    expect(text.split("\n")[0].startsWith(SNAPSHOT_FORMAT)).toBe(true);
    const snapshot: Snapshot = JSON.parse(text.split("\n").slice(2).join("\n"));
    expect(snapshot.counts).toMatchObject({ accounts: 2, items: 3, files: 1, objects: 6 });
  });
});

describe("the snapshot's proof (decision 162)", () => {
  it("stores the format's line, the proof's line and the JSON, the tag made with the main key over the name and those exact bytes", async () => {
    await runBackup(deps());

    const { name, format, proof, body } = await storedSnapshot();
    expect(name).toBe(snapshotName(new Date(T0)));
    expect(format).toBe("tuckaway-backup-snapshot 2");
    const { kekId, key } = keyOf(mainKeySettings().key!);
    expect(proof).toBe(`proof ${kekId} ${snapshotProofTag(key, kekId, name, body)}`);
    expect(proof).toMatch(/^proof k0 [A-Za-z0-9_-]{43}$/);
    expect(JSON.parse(body.toString("utf8"))).toMatchObject({ version: 2 });
  });

  it("is made with the next main key while one is set", async () => {
    const k1 = makeContentKey("k1");
    const k2 = makeContentKey("k2");

    await withMainKey({ key: k1.key, check: k1.check, nextKey: k2.key, nextCheck: k2.check }, () => runBackup(deps()));

    const { name, proof, body } = await storedSnapshot();
    const next = keyOf(k2.key);
    expect(proof).toBe(`proof k2 ${snapshotProofTag(next.key, "k2", name, body)}`);
  });

  it("ends config_error naming content_key, before it reads any account or calls the store, when the main key cannot be used", async () => {
    const k1 = makeContentKey("k1");

    for (const settings of [{}, { key: k1.key, check: makeContentKey("k1").check }, { key: k1.key, check: k1.check, nextKey: k1.key, nextCheck: k1.check }]) {
      lines = [];
      pings = [];
      const result = await withMainKey(settings, () => runBackup(deps()));

      expect(result).toMatchObject({ outcome: "config_error", setting: "content_key", accounts: 0, uploaded: 0, snapshot: false });
      // Nor are the triggers read (USE-246): the ping has no field.
      expect(result.triggers).toBeUndefined();
      expect(pings).toEqual([{ kind: "fail", outcome: "config_error" }]);
      expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "config_error", setting: "content_key" });
    }
    expect(world.calls).toEqual([]);
    expect(store.calls).toEqual([]);
    expect(store.names()).toEqual([]);
  });

  it("stores no snapshot larger than the restore tool takes, and ends snapshot_too_large with /fail", async () => {
    for (const limits of [{ snapshotTextBytes: 200 }, { snapshotStoredBytes: 200 }]) {
      pings = [];
      now += DAY;
      const result = await runBackup(deps(), { ...BACKUP_LIMITS, ...limits });

      expect(result).toMatchObject({ outcome: "snapshot_too_large", snapshot: false });
      expect(pings).toEqual([{ kind: "fail", outcome: "snapshot_too_large", triggers: "ok" }]);
    }
    expect(store.calls.filter((call) => call.name.startsWith("runs/") && call.op === "put")).toEqual([]);

    now += DAY;
    expect(await runBackup(deps())).toMatchObject({ outcome: "ok", snapshot: true });
  });
});

describe("the check under runs/ (decision 162): an alarm, never a repair", () => {
  /** A first run's snapshot, then a day later, with `meddle` done 10 minutes after it, the next run. */
  async function nextRunAfter(meddle: (first: string) => void) {
    await runBackup(deps());
    const first = snapshotName(new Date(T0));
    now += 10 * 60_000;
    meddle(first);
    now += DAY;
    pings = [];
    store.calls.length = 0;
    const result = await runBackup(deps());
    return { result, alarms: lines.at(-1)!.alarms };
  }
  const changedUnderRuns = () => store.calls.filter((call) => call.name.startsWith("runs/") && call.op !== "list" && call.op !== "listVersions");

  it.each([
    ["a snapshot replaced with other contents", (first: string) => void store.uploadAsOther(first, new Uint8Array([1, 2, 3])), "runs_replaced"],
    ["a snapshot hidden before its 30 days", (first: string) => store.hideAsOther(first), "runs_hidden_early"],
    ["a name that isn't a snapshot's", () => void store.uploadAsOther("runs/latest.age", new Uint8Array([1])), "runs_bad_name"],
    ["a stamp ahead of the clock", () => void store.uploadAsOther(snapshotName(new Date(now + DAY + HOUR)), new Uint8Array([1])), "runs_stamp_ahead"],
    ["an upload long after its stamp", () => void store.uploadAsOther(snapshotName(new Date(now - HOUR)), new Uint8Array([1])), "runs_upload_time"],
  ])("finds %s: tampered, /fail, its own snapshot still stored, and nothing else changed under runs/", async (_what, meddle, alarm) => {
    const { result, alarms } = await nextRunAfter(meddle);

    expect(result).toMatchObject({ outcome: "tampered", snapshot: true, repaired: 0 });
    expect(alarms?.split(",")).toContain(alarm);
    expect(pings).toEqual([{ kind: "fail", outcome: "tampered", triggers: "ok" }]);
    expect(changedUnderRuns()).toEqual([{ op: "put", name: snapshotName(new Date(now)) }]);
  });

  it("finds more versions than one listing reads", async () => {
    await runBackup(deps());
    now += 10 * 60_000;
    for (let i = 0; i < 5_000; i++) store.uploadAsOther(snapshotName(new Date(T0)), new Uint8Array([7]));
    now += DAY;

    expect(await runBackup(deps())).toMatchObject({ outcome: "tampered", snapshot: true });
    expect(lines.at(-1)!.alarms?.split(",")).toContain("runs_too_many");
  });

  it.each([
    ["the same snapshot uploaded again, as a retry does", (first: string) => void store.uploadAsOther(first, store.download(store.latest(first)!.fileId)!)],
    ["the runs' own snapshots", () => {}],
  ])("lets %s be", async (_what, meddle) => {
    const { result, alarms } = await nextRunAfter(meddle);

    expect(result).toMatchObject({ outcome: "ok", snapshot: true });
    expect(alarms).toBeUndefined();
    expect(pings).toEqual([{ kind: "success", outcome: "ok", triggers: "ok" }]);
  });

  it("lets the lifecycle's hide at 30 days be", async () => {
    await runBackup(deps());
    now += 30 * DAY + HOUR;
    store.runLifecycle(now);
    expect(store.latest(snapshotName(new Date(T0)))?.action).toBe("hide");

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", snapshot: true });
    expect(lines.at(-1)!.alarms).toBeUndefined();
  });

  it("keeps a failure's own outcome over the alarm, and still logs the alarm", async () => {
    await runBackup(deps());
    now += 10 * 60_000;
    store.uploadAsOther(snapshotName(new Date(T0)), new Uint8Array([1]));
    now += DAY;
    pings = [];
    const capped: BackupStore = {
      put: (name, bytes) => (name.startsWith("runs/") ? Promise.reject(new StoreError("cap_or_denied")) : store.put(name, bytes)),
      hide: (name) => store.hide(name),
      list: (prefix) => store.list(prefix),
      listVersions: (prefix) => store.listVersions(prefix),
    };

    const result = await runBackup(deps({ store: capped }));

    expect(result.outcome).toBe("store_error");
    expect(lines.at(-1)).toMatchObject({ outcome: "store_error", errorCode: "cap_or_denied", alarms: "runs_replaced" });
    expect(pings).toEqual([{ kind: "fail", outcome: "store_error", triggers: "ok" }]);
  });
});

describe("the trigger check (USE-246, decision 217): its own field, never the backup's outcome", () => {
  const NONE = { accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false };
  const GOOGLE = "google_identity_allowed";
  const missing = (name: string) => {
    expect(database.triggerRows.some((row) => row.name === name)).toBe(true);
    database.triggerRows = database.triggerRows.filter((row) => row.name !== name);
  };
  const turnedOff = (name: string) => {
    expect(database.triggerRows.some((row) => row.name === name)).toBe(true);
    database.triggerRows = database.triggerRows.map((row) => (row.name === name ? { ...row, enabled: "D" } : row));
  };
  /** A store whose every upload B2 refuses, after the account list and the check: the run ends store_error. */
  const capped = (): BackupStore => ({
    put: () => Promise.reject(new StoreError("cap_or_denied")),
    hide: (name) => store.hide(name),
    list: (prefix) => store.list(prefix),
    listVersions: (prefix) => store.listVersions(prefix),
  });
  /** The ping as notify.ts sends it, through a fetch that keeps each request: where it went and its body. */
  function pingThrough(sent: { url: string; body: string }[]): BackupDeps["ping"] {
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), body: String(init?.body) });
      return new Response("OK");
    }) as typeof fetch;
    return async (kind, outcome, triggers) => {
      pings.push(triggers === undefined ? { kind, outcome } : { kind, outcome, triggers });
      return sendBackupPing(new URL("https://hc-ping.example.com/made-up-check"), kind, outcome, { triggers, fetchImpl });
    };
  }
  /** The route answers 200 for an expected outcome and 500 for the rest (src/app/api/backup/run/route.ts, route.test.ts). */
  const routeStatus = (outcome: BackupOutcome) => (EXPECTED_OUTCOMES.has(outcome) ? 200 : 500);
  /** The database, with a trigger read that never answers: cut off at the time it is given, as dump.ts does, and the times given. */
  function stalledTriggers(given: (number | undefined)[], accountsDone?: () => void): BackupDatabase {
    return {
      accounts: async () => {
        const found = await database.accounts();
        accountsDone?.();
        return found;
      },
      newestMigration: () => database.newestMigration(),
      readAccount: (userId, pick) => database.readAccount(userId, pick),
      triggers: async (withinMs) => {
        given.push(withinMs);
        now += withinMs ?? 120_000;
        throw new DumpError("deadline");
      },
      close: () => database.close(),
    };
  }

  it.each<[backup: "ok" | "store_error", triggers: "ok" | "missing", kind: string, status: number]>([
    ["ok", "ok", "success", 200],
    ["ok", "missing", "fail", 200],
    ["store_error", "ok", "fail", 500],
    ["store_error", "missing", "fail", 500],
  ])("with the backup %s and the triggers %s: pings %s, the backup's outcome first, and the route answers %i", async (backup, state, kind, status) => {
    if (state === "missing") missing(GOOGLE);
    const field = state === "ok" ? "ok" : `missing:${GOOGLE}`;
    const sent: { url: string; body: string }[] = [];

    const result = await runBackup(deps({ ping: pingThrough(sent), ...(backup === "store_error" ? { store: capped() } : {}) }));

    // The backup's own outcome, whatever the triggers are.
    expect(result.outcome).toBe(backup);
    expect(result.triggers).toBe(field);
    expect(routeStatus(result.outcome)).toBe(status);
    expect(sent).toEqual([{ url: `https://hc-ping.example.com/made-up-check${kind === "fail" ? "/fail" : ""}`, body: `outcome=${backup}\ntriggers=${field}` }]);
    const line = lines.at(-1)!;
    expect(line).toMatchObject({ event: "backup_run", outcome: backup, triggers: field });
    expect(Object.keys(line).slice(0, 3)).toEqual(["event", "outcome", "triggers"]);
    if (backup === "ok") {
      // The same work and counts as with every trigger as listed.
      expect(result).toEqual({ outcome: "ok", triggers: field, signInVersion: "ok", accounts: 2, departed: 0, left: 0, uploaded: 6, hidden: 0, strays: 0, repaired: 0, snapshot: true });
      expect(world.books.size).toBe(6);
    } else {
      expect(line.errorCode).toBe("cap_or_denied");
    }
  });

  it("never lets one of the four read as another", async () => {
    const seen = new Map<string, string>();
    for (const backup of ["ok", "store_error"] as const) {
      for (const state of ["ok", "missing"] as const) {
        freshDeployment();
        if (state === "missing") missing(GOOGLE);
        const sent: { url: string; body: string }[] = [];
        const result = await runBackup(deps({ ping: pingThrough(sent), ...(backup === "store_error" ? { store: capped() } : {}) }));
        // What the email shows, the line's two fields and the route's status: each combination its own.
        const shown = JSON.stringify([sent.map((ping) => [ping.url, ping.body]), lines.at(-1)!.outcome, lines.at(-1)!.triggers, routeStatus(result.outcome)]);
        expect(seen.has(shown), `${backup} with ${state} reads as ${seen.get(shown)}`).toBe(false);
        seen.set(shown, `${backup} with ${state}`);
        // A failed backup never says ok, and a backup that worked never says a failure code.
        expect(sent.map((ping) => ping.body.split("\n")[0])).toEqual([`outcome=${backup}`]);
        expect(EXPECTED_OUTCOMES.has(result.outcome)).toBe(backup === "ok");
      }
    }
    expect(seen.size).toBe(4);
  });

  it("reads them once a run, right after the account list", async () => {
    await runBackup(deps());

    expect(world.calls.slice(0, 2)).toEqual(["accounts", "triggers"]);
    expect(world.calls.filter((call) => call === "triggers")).toHaveLength(1);
    // The snapshot pass reads the account list again, and not the triggers.
    expect(world.calls.filter((call) => call === "accounts")).toHaveLength(2);
  });

  it("pings /fail for partial with a trigger wrong, with partial on the first line, and nothing for partial with them ok", async () => {
    const limits = { ...BACKUP_LIMITS, newAccountUntilMs: 0 };
    const without = await runBackup(deps(), limits);
    expect(without).toMatchObject({ outcome: "partial", triggers: "ok" });
    expect(pings).toEqual([]);
    turnedOff(GOOGLE);
    const sent: { url: string; body: string }[] = [];

    const result = await runBackup(deps({ ping: pingThrough(sent) }), limits);

    expect(result).toEqual({ ...without, triggers: `changed:${GOOGLE}` });
    expect(routeStatus(result.outcome)).toBe(200);
    expect(sent).toEqual([{ url: "https://hc-ping.example.com/made-up-check/fail", body: `outcome=partial\ntriggers=changed:${GOOGLE}` }]);
  });

  it("pings /fail for already_done with a trigger wrong, so a run started by hand after a fix says whether they are back", async () => {
    await runBackup(deps());
    now += 6 * HOUR;
    pings = [];
    const listed = database.triggerRows;
    missing("items_no_multipart");

    expect(await runBackup(deps())).toEqual({ outcome: "already_done", triggers: "missing:items_no_multipart", signInVersion: "ok", ...NONE });
    expect(pings).toEqual([{ kind: "fail", outcome: "already_done", triggers: "missing:items_no_multipart" }]);

    database.triggerRows = listed;
    pings = [];
    expect(await runBackup(deps())).toEqual({ outcome: "already_done", triggers: "ok", signInVersion: "ok", ...NONE });
    expect(pings).toEqual([]);
  });

  it.each(["ok", "missing"] as const)("keeps tampered, which asks for a new writer key at once, with the triggers %s", async (state) => {
    await runBackup(deps());
    now += 10 * 60_000;
    store.uploadAsOther(snapshotName(new Date(T0)), new Uint8Array([1]));
    now += DAY;
    pings = [];
    if (state === "missing") missing("removal_needs_code");
    const field = state === "ok" ? "ok" : "missing:removal_needs_code";

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "tampered", triggers: field, snapshot: true });
    expect(lines.at(-1)).toMatchObject({ outcome: "tampered", triggers: field, alarms: "runs_replaced" });
    expect(pings).toEqual([{ kind: "fail", outcome: "tampered", triggers: field }]);
  });

  it("doesn't check when the account list can't be read: db_error pings /fail with its line alone", async () => {
    database.failNext = new Error("list failed");
    const sent: { url: string; body: string }[] = [];

    const result = await runBackup(deps({ ping: pingThrough(sent) }));

    expect(result).toEqual({ outcome: "db_error", ...NONE });
    expect(world.calls).toEqual(["accounts"]);
    expect(lines.at(-1)!.triggers).toBeUndefined();
    expect(sent).toEqual([{ url: "https://hc-ping.example.com/made-up-check/fail", body: "outcome=db_error" }]);
  });

  it("is unreadable when the read fails, which pings /fail like a missing trigger, and the backup goes on with the same counts", async () => {
    database.failTriggers = new Error(`trigger read failed for ${A}`);

    const result = await runBackup(deps());

    expect(result).toEqual({ outcome: "ok", triggers: "unreadable", signInVersion: "ok", accounts: 2, departed: 0, left: 0, uploaded: 6, hidden: 0, strays: 0, repaired: 0, snapshot: true });
    expect(pings).toEqual([{ kind: "fail", outcome: "ok", triggers: "unreadable" }]);
    expect(JSON.stringify(lines)).not.toContain(A);
  });

  it("gives the read 10 seconds of its own: cut off there, it is unreadable, and the backup goes on", async () => {
    const given: (number | undefined)[] = [];

    const result = await runBackup(deps({ database: stalledTriggers(given) }));

    expect(given).toEqual([10_000]);
    expect(result).toMatchObject({ outcome: "ok", triggers: "unreadable", accounts: 2, uploaded: 6, snapshot: true });
    expect(lines.at(-1)!.ms).toBe(10_000);
    expect(pings).toEqual([{ kind: "fail", outcome: "ok", triggers: "unreadable" }]);
  });

  it("gives the read only the time the run has left, and the run still ends at its hard stop", async () => {
    const given: (number | undefined)[] = [];
    const late = stalledTriggers(given, () => {
      now = T0 + BACKUP_LIMITS.hardStopMs - 4_000;
    });

    const result = await runBackup(deps({ database: late }));

    expect(given).toEqual([4_000]);
    expect(result).toMatchObject({ outcome: "timeout", triggers: "unreadable" });
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "timeout", triggers: "unreadable", ms: BACKUP_LIMITS.hardStopMs });
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout", triggers: "unreadable" }]);
  });
});

describe("the sign-in service's version (USE-290, decision 229): told once a UTC day, never in place of a failed backup", () => {
  const MOVED = `moved:${READ_SIGN_IN_VERSION}->v2.201.0`;
  const GOOGLE = "google_identity_allowed";
  const CHECK = "https://hc-ping.example.com/made-up-check";
  /** A first run's result with every trigger as listed. */
  const DONE = { outcome: "ok", triggers: "ok", accounts: 2, departed: 0, left: 0, uploaded: 6, hidden: 0, strays: 0, repaired: 0, snapshot: true } as const;
  type Sent = { url: string; body: string };
  const kindOf = (sent: Sent) => (sent.url.endsWith("/fail") ? "fail" : "success");
  const field = (value: string): BackupDeps["signInVersion"] => async () => value;
  const body = (outcome: string, triggers: string, version: string) => `outcome=${outcome}\ntriggers=${triggers}\nsignInVersion=${version}`;
  /** The pings as notify.ts sends them, through a fetch that keeps each request and gives `answer`'s reply. */
  function pingThrough(sent: Sent[], answer: (request: Sent) => Response = () => new Response("OK")): BackupDeps["ping"] {
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = { url: String(input), body: String(init?.body) };
      sent.push(request);
      return answer(request);
    }) as typeof fetch;
    return (kind, outcome, triggers, signInVersion) => sendBackupPing(new URL(CHECK), kind, outcome, { triggers, signInVersion, fetchImpl });
  }
  /** A store whose every upload B2 refuses, after the account list and the two reads: the run ends store_error. */
  const capped = (): BackupStore => ({
    put: () => Promise.reject(new StoreError("cap_or_denied")),
    hide: (name) => store.hide(name),
    list: (prefix) => store.list(prefix),
    listVersions: (prefix) => store.listVersions(prefix),
  });
  const routeStatus = (outcome: BackupOutcome) => (EXPECTED_OUTCOMES.has(outcome) ? 200 : 500);
  /** One of A's items deleted now: A is due again, so the next run writes a snapshot. */
  const dueAgain = () => world.deleteItem(A, A1);

  describe("which pings, in which order (the plan's section 3, test 7)", () => {
    it("sends today's one ping when the version is the one the team read, with the field on a third line", async () => {
      const sent: Sent[] = [];

      const result = await runBackup(deps({ ping: pingThrough(sent) }));

      expect(result).toEqual({ ...DONE, signInVersion: "ok" });
      expect(sent).toEqual([{ url: CHECK, body: body("ok", "ok", "ok") }]);
    });

    it.each([MOVED, `moved:${READ_SIGN_IN_VERSION}->v2.199.0`, "unreadable", "not_a_version"])(
      "pings /fail and then success, both with %s, at the UTC day's first snapshot, and the route answers 200",
      async (version) => {
        const sent: Sent[] = [];

        const result = await runBackup(deps({ signInVersion: field(version), ping: pingThrough(sent) }));

        expect(result).toEqual({ ...DONE, signInVersion: version });
        expect(routeStatus(result.outcome)).toBe(200);
        expect(sent).toEqual([
          { url: `${CHECK}/fail`, body: body("ok", "ok", version) },
          { url: CHECK, body: body("ok", "ok", version) },
        ]);
      },
    );

    it("pings success alone at a later snapshot the same UTC day", async () => {
      await runBackup(deps({ signInVersion: field(MOVED) }));
      now += 6 * HOUR;
      dueAgain();
      const sent: Sent[] = [];

      const result = await runBackup(deps({ signInVersion: field(MOVED), ping: pingThrough(sent) }));

      expect(result).toMatchObject({ outcome: "ok", signInVersion: MOVED, snapshot: true });
      expect(sent).toEqual([{ url: CHECK, body: body("ok", "ok", MOVED) }]);
    });

    it("pings /fail alone, as before, when a trigger is wrong too", async () => {
      database.triggerRows = database.triggerRows.filter((row) => row.name !== GOOGLE);
      const sent: Sent[] = [];

      const result = await runBackup(deps({ signInVersion: field(MOVED), ping: pingThrough(sent) }));

      expect(result).toMatchObject({ outcome: "ok", triggers: `missing:${GOOGLE}`, signInVersion: MOVED });
      expect(sent).toEqual([{ url: `${CHECK}/fail`, body: body("ok", `missing:${GOOGLE}`, MOVED) }]);
    });

    it("pings /fail alone for a failed backup, with the backup's outcome first, and the route answers 500", async () => {
      const sent: Sent[] = [];

      const result = await runBackup(deps({ signInVersion: field(MOVED), store: capped(), ping: pingThrough(sent) }));

      expect(result).toMatchObject({ outcome: "store_error", triggers: "ok", signInVersion: MOVED });
      expect(routeStatus(result.outcome)).toBe(500);
      expect(sent).toEqual([{ url: `${CHECK}/fail`, body: body("store_error", "ok", MOVED) }]);
    });

    it("pings nothing for partial or already_done, as before", async () => {
      const sent: Sent[] = [];
      const ping = pingThrough(sent);

      expect(await runBackup(deps({ signInVersion: field(MOVED), ping }), { ...BACKUP_LIMITS, newAccountUntilMs: 0 })).toMatchObject({ outcome: "partial", signInVersion: MOVED });
      freshDeployment();
      await runBackup(deps());
      now += 6 * HOUR;
      expect(await runBackup(deps({ signInVersion: field(MOVED), ping }))).toMatchObject({ outcome: "already_done", signInVersion: MOVED });

      expect(sent).toEqual([]);
    });

    it("doesn't read the version when the account list can't be read: db_error pings /fail with its line alone", async () => {
      database.failNext = new Error("list failed");
      let asked = 0;
      const sent: Sent[] = [];

      const result = await runBackup(
        deps({
          signInVersion: async () => {
            asked += 1;
            return MOVED;
          },
          ping: pingThrough(sent),
        }),
      );

      expect(result.signInVersion).toBeUndefined();
      expect(asked).toBe(0);
      expect(sent).toEqual([{ url: `${CHECK}/fail`, body: "outcome=db_error" }]);
    });

    it("logs the field straight after triggers, with the backup's outcome first", async () => {
      await runBackup(deps({ signInVersion: field(MOVED) }));

      expect(Object.keys(lines.at(-1)!).slice(0, 4)).toEqual(["event", "outcome", "triggers", "signInVersion"]);
      expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "ok", triggers: "ok", signInVersion: MOVED });
    });

    it("decides every outcome as the table does", () => {
      // The table, row by row, written out on its own.
      const table = (outcome: BackupOutcome, triggers: string | undefined, version: string | undefined, today: boolean): string[] => {
        if (!EXPECTED_OUTCOMES.has(outcome)) return ["fail"];
        if (triggers !== undefined && triggers !== "ok") return ["fail"];
        if (outcome !== "ok" || triggers !== "ok") return [];
        return version !== undefined && version !== "ok" && !today ? ["fail", "success"] : ["success"];
      };
      let pairs = 0;
      for (const outcome of BACKUP_OUTCOMES) {
        for (const triggers of [undefined, "ok", `missing:${GOOGLE}`, "unreadable"]) {
          for (const signInVersion of [undefined, "ok", MOVED, "unreadable", "not_a_version"]) {
            for (const snapshotToday of [false, true]) {
              const kinds = alertPings({ outcome, triggers, signInVersion, snapshotToday });
              expect(kinds, JSON.stringify({ outcome, triggers, signInVersion, snapshotToday })).toEqual(table(outcome, triggers, signInVersion, snapshotToday));
              if (kinds.length === 2) pairs += 1;
            }
          }
        }
      }
      // Only `ok`, with the triggers `ok`, a version other than `ok`, and no snapshot earlier that day.
      expect(pairs).toBe(3);
    });
  });

  it("sends the pair one after the other: the success ping starts only once the /fail has answered (test 8)", async () => {
    const started: string[] = [];
    let answer: ((value: "ok") => void) | undefined;
    const ping: BackupDeps["ping"] = async (kind) => {
      started.push(kind);
      if (kind === "fail") return new Promise<"ok">((resolve) => (answer = resolve));
      return "ok";
    };

    const running = runBackup(deps({ signInVersion: field(MOVED), ping }));

    await vi.waitFor(() => expect(started).toEqual(["fail"]));
    // Time enough for a success ping that didn't wait to start.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toEqual(["fail"]);
    answer!("ok");
    expect(await running).toMatchObject({ outcome: "ok", signInVersion: MOVED });
    expect(started).toEqual(["fail", "success"]);
  });

  describe("the pair's success ping, tried again once (test 9)", () => {
    it("is sent again once when it fails, and not a third time", async () => {
      const sent: Sent[] = [];

      const result = await runBackup(deps({ signInVersion: field(MOVED), ping: pingThrough(sent, (request) => new Response(null, { status: kindOf(request) === "fail" ? 200 : 503 })) }));

      expect(result.outcome).toBe("ok");
      expect(sent.map(kindOf)).toEqual(["fail", "success", "success"]);
      expect(sent.map((request) => request.body)).toEqual(Array.from({ length: 3 }, () => body("ok", "ok", MOVED)));
    });

    it.each<[number, string[]]>([
      [BACKUP_LIMITS.pingRetryEndMs - PING_TIMEOUT_MS, ["fail", "success", "success"]],
      [BACKUP_LIMITS.pingRetryEndMs - PING_TIMEOUT_MS + 1, ["fail", "success"]],
    ])("is sent again only if the second try can end by 285 seconds: the first failed at %i ms", async (failedAt, kinds) => {
      expect(BACKUP_LIMITS.pingRetryEndMs).toBe(285_000);
      const started: string[] = [];
      const ping: BackupDeps["ping"] = async (kind) => {
        started.push(kind);
        if (kind === "fail") return "ok";
        now = T0 + failedAt;
        return "failed";
      };

      await runBackup(deps({ signInVersion: field(MOVED), ping }));

      expect(started).toEqual(kinds);
    });

    it("is the only ping ever tried again", async () => {
      const started: string[] = [];
      const failing: BackupDeps["ping"] = async (kind) => {
        started.push(kind);
        return "failed";
      };

      // A success alone, with the version the team read.
      await runBackup(deps({ ping: failing }));
      expect(started).toEqual(["success"]);

      // A /fail alone, for a failed backup with the version moved.
      freshDeployment();
      started.length = 0;
      await runBackup(deps({ signInVersion: field(MOVED), store: capped(), ping: failing }));
      expect(started).toEqual(["fail"]);

      // The pair's own /fail: not tried again, and the success ping still follows it.
      freshDeployment();
      started.length = 0;
      await runBackup(deps({ signInVersion: field(MOVED), ping: failing }));
      expect(started).toEqual(["fail", "success", "success"]);
    });
  });

  describe("at most once a UTC day, at its first snapshot (test 10)", () => {
    it.each<[string, number, string[]]>([
      ["00:00:00 UTC of the run's day", Date.UTC(2026, 11, 18, 0, 0, 0), ["success"]],
      ["23:59:59 UTC the day before", Date.UTC(2026, 11, 17, 23, 59, 59), ["fail", "success"]],
    ])("after a snapshot written at %s, pings %j", async (_when, at, kinds) => {
      now = at;
      expect(await runBackup(deps({ signInVersion: field(MOVED) }))).toMatchObject({ outcome: "ok", snapshot: true });
      now = T0;
      dueAgain();
      const sent: Sent[] = [];

      expect(await runBackup(deps({ signInVersion: field(MOVED), ping: pingThrough(sent) }))).toMatchObject({ outcome: "ok", snapshot: true });

      expect((await store.list("runs/")).size).toBe(2);
      expect(sent.map(kindOf)).toEqual(kinds);
    });

    it("tells a move after the day's first snapshot at the next day's first", async () => {
      await runBackup(deps());
      now += 6 * HOUR;
      dueAgain();
      const sent: Sent[] = [];

      await runBackup(deps({ signInVersion: field(MOVED), ping: pingThrough(sent) }));
      expect(sent.map(kindOf)).toEqual(["success"]);

      // 01:20 UTC the next day: B, finished a day ago, is due.
      now = T0 + DAY;
      sent.length = 0;
      expect(await runBackup(deps({ signInVersion: field(MOVED), ping: pingThrough(sent) }))).toMatchObject({ outcome: "ok", snapshot: true });
      expect(sent.map(kindOf)).toEqual(["fail", "success"]);
    });
  });

  describe("the backup is untouched (test 11)", () => {
    it.each<[string, BackupDeps["signInVersion"], string]>([
      ["the version the team read", field("ok"), "ok"],
      ["a moved version", field(MOVED), MOVED],
      ["a read that failed", field("unreadable"), "unreadable"],
      [
        "a read that throws",
        async () => {
          throw new Error(`read failed for ${A}`);
        },
        "unreadable",
      ],
      ["an answer not in the field's fixed form", field(`moved:${READ_SIGN_IN_VERSION}-><b>${A}</b>`), "unreadable"],
    ])("with %s: the same outcome, counts and route status, and only the field's fixed form", async (_what, read, expected) => {
      const result = await runBackup(deps({ signInVersion: read }));

      expect(result).toEqual({ ...DONE, signInVersion: expected });
      expect(routeStatus(result.outcome)).toBe(200);
      expect(world.books.size).toBe(6);
      expect(JSON.stringify([result, lines])).not.toContain(A);
    });

    it("gives the read 5 seconds of its own: cut off there, it is unreadable, and the backup goes on", async () => {
      const given: number[] = [];
      const stalled: BackupDeps["signInVersion"] = async (withinMs) => {
        given.push(withinMs);
        now += withinMs;
        return "unreadable";
      };

      const result = await runBackup(deps({ signInVersion: stalled }));

      expect(given).toEqual([5_000]);
      expect(result).toEqual({ ...DONE, signInVersion: "unreadable" });
      expect(lines.at(-1)!.ms).toBe(5_000);
    });

    it("gives it the run's time left, if less, from the same moment as the triggers, and the run still ends at its hard stop", async () => {
      const given = { triggers: [] as (number | undefined)[], version: [] as number[] };
      const late: BackupDatabase = {
        accounts: async () => {
          const found = await database.accounts();
          now = T0 + BACKUP_LIMITS.hardStopMs - 3_000;
          return found;
        },
        newestMigration: () => database.newestMigration(),
        readAccount: (userId, pick) => database.readAccount(userId, pick),
        triggers: async (withinMs) => {
          given.triggers.push(withinMs);
          now += withinMs ?? 0;
          throw new DumpError("deadline");
        },
        close: () => database.close(),
      };
      const read: BackupDeps["signInVersion"] = async (withinMs) => {
        given.version.push(withinMs);
        return MOVED;
      };

      const result = await runBackup(deps({ database: late, signInVersion: read }));

      expect(given).toEqual({ triggers: [3_000], version: [3_000] });
      expect(result).toMatchObject({ outcome: "timeout", triggers: "unreadable", signInVersion: MOVED });
      expect(lines.at(-1)).toMatchObject({ outcome: "timeout", ms: BACKUP_LIMITS.hardStopMs });
      expect(pings).toEqual([{ kind: "fail", outcome: "timeout", triggers: "unreadable" }]);
    });
  });

  it("never hides a failed backup: against a model of Healthchecks, a failure later the same day still emails (line 5, test 12)", async () => {
    // Healthchecks as its source reads (decision 229): up or down, a change of
    // state on any ping that changes it, and one email for each change, with
    // the body of the ping that made it.
    const healthchecks = { status: "up" as "up" | "down", emails: [] as { state: "DOWN" | "UP"; body: string }[] };
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const next = String(input).endsWith("/fail") ? "down" : "up";
      if (next !== healthchecks.status) {
        healthchecks.status = next;
        healthchecks.emails.push({ state: next === "down" ? "DOWN" : "UP", body: String(init?.body) });
      }
      return new Response("OK");
    }) as typeof fetch;
    const ping: BackupDeps["ping"] = (kind, outcome, triggers, signInVersion) => sendBackupPing(new URL(CHECK), kind, outcome, { triggers, signInVersion, fetchImpl });

    // The day's first run that writes a snapshot, with the version moved: the owner is told, and the check ends up.
    expect(await runBackup(deps({ signInVersion: field(MOVED), ping }))).toMatchObject({ outcome: "ok", snapshot: true });
    expect(healthchecks.emails).toEqual([
      { state: "DOWN", body: body("ok", "ok", MOVED) },
      { state: "UP", body: body("ok", "ok", MOVED) },
    ]);
    expect(healthchecks.status).toBe("up");

    // Six hours later, the same UTC day, the backup fails: the owner hears of it, as on any other day.
    now += 6 * HOUR;
    const broken: BackupStore = { ...capped(), list: () => Promise.reject(new StoreError("cap_or_denied")) };
    expect(await runBackup(deps({ signInVersion: field(MOVED), store: broken, ping }))).toMatchObject({ outcome: "store_error", signInVersion: MOVED });
    expect(healthchecks.emails).toHaveLength(3);
    expect(healthchecks.emails.at(-1)).toEqual({ state: "DOWN", body: body("store_error", "ok", MOVED) });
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
    // The account list, and the triggers it reads at every run (USE-246).
    expect(world.calls).toEqual(["accounts", "triggers"]);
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
    expect(pings.at(-1)).toEqual({ kind: "success", outcome: "ok", triggers: "ok" });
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

describe("a copy after a deletion (USE-178, decision 196)", () => {
  const MINUTE = 60_000;
  const state = (checkedAt: number | null, deletedAt: number | null) => ({ userId: A, departed: false, checkedAt, deletedAt });

  it("makes an account due when one of its items was deleted after five minutes before its last copy, and not before", () => {
    const at = T0 + DAY;
    expect(BACKUP_LIMITS.deletionOverlapMs).toBe(5 * MINUTE);
    // Copied an hour ago, and an item deleted since.
    expect(accountDue(state(at - HOUR, at - 30 * MINUTE), at, BACKUP_LIMITS)).toBe(true);
    // Deleted while the run was copying it.
    expect(accountDue(state(at - HOUR, at - HOUR - 2 * MINUTE), at, BACKUP_LIMITS)).toBe(true);
    expect(accountDue(state(at - HOUR, at - HOUR - 5 * MINUTE), at, BACKUP_LIMITS)).toBe(false);
    expect(accountDue(state(at - HOUR, at - 2 * HOUR), at, BACKUP_LIMITS)).toBe(false);
    expect(accountDue(state(at - HOUR, null), at, BACKUP_LIMITS)).toBe(false);
    // As before: never finished, or finished 20 hours ago.
    expect(accountDue(state(null, null), at, BACKUP_LIMITS)).toBe(true);
    expect(accountDue(state(at - 20 * HOUR, null), at, BACKUP_LIMITS)).toBe(true);
  });

  it("copies only that account at the next run, and the snapshot it writes no longer names the item (cross-account)", async () => {
    await runBackup(deps());
    const itemName = objectName(recipient, "item", A, A1);
    const bNames = names(B).map((name) => [name, store.latest(name)!.fileId]);
    now += 2 * HOUR;
    world.deleteItem(A, A1);
    database.reads.length = 0;

    const result = await runBackup(deps());

    expect(result).toMatchObject({ outcome: "ok", accounts: 1, departed: 0, left: 0, uploaded: 1, hidden: 1, snapshot: true });
    // A alone is read: its tombstone changed its own object, and its item's name is hidden.
    expect(database.reads).toEqual([A]);
    expect(store.latest(itemName)?.action).toBe("hide");
    for (const [name, fileId] of bNames) expect(store.latest(name)?.fileId).toBe(fileId);
    const snapshot = await latestSnapshot();
    expect(snapshot.createdAt).toBe(new Date(now).toISOString());
    const items = Object.fromEntries(snapshot.accounts.map((account) => [account.user, account.objects.filter((object) => object.kind === "item").map((object) => object.item)]));
    expect(items).toEqual({ [A]: [A2], [B]: [B1] });
    expect(pings.at(-1)).toEqual({ kind: "success", outcome: "ok", triggers: "ok" });
  });

  it("copies an account whose item was deleted while a run copied it once more, and then no more", async () => {
    await runBackup(deps());
    // Two minutes before the run that finished it: the run may have read the item.
    world.users.get(A)!.deletedAt = T0 - 2 * MINUTE;
    now += HOUR;
    database.reads.length = 0;

    expect(await runBackup(deps())).toMatchObject({ outcome: "ok", accounts: 1, snapshot: true });
    expect(database.reads).toEqual([A]);

    now += HOUR;
    database.reads.length = 0;
    expect((await runBackup(deps())).outcome).toBe("already_done");
    expect(database.reads).toEqual([]);
  });

  it("still answers already_done when nothing is due and no tombstone is newer than five minutes before its account's last copy", async () => {
    await runBackup(deps());
    world.users.get(A)!.deletedAt = T0 - 10 * MINUTE;
    now += 6 * HOUR;
    world.calls.length = 0;

    expect((await runBackup(deps())).outcome).toBe("already_done");
    // The account list, and the triggers it reads at every run (USE-246).
    expect(world.calls).toEqual(["accounts", "triggers"]);
  });

  it("runs as before the owner pushes the migration: with the list's older shape, a deletion waits for the daily copy, with the same log line", async () => {
    database.shape = "before";
    await runBackup(deps());
    now += 2 * HOUR;
    world.deleteItem(A, A1);
    world.calls.length = 0;
    pings = [];

    const result = await runBackup(deps());

    expect(result.outcome).toBe("already_done");
    expect(world.calls).toEqual(["accounts", "triggers"]);
    expect(pings).toEqual([]);
    expect(lines.at(-1)).toEqual({ event: "backup_run", outcome: "already_done", triggers: "ok", signInVersion: "ok", accounts: 0, departed: 0, left: 0, uploaded: 0, hidden: 0, strays: 0, repaired: 0, snapshot: false, ms: 0 });

    // The daily copy takes it, as before.
    now = T0 + 20 * HOUR;
    expect(await runBackup(deps())).toMatchObject({ outcome: "ok", accounts: 2, hidden: 1, snapshot: true });
    expect((await latestSnapshot()).accounts.find((account) => account.user === A)!.objects.some((object) => object.item === A1)).toBe(false);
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
    expect(pings).toEqual([{ kind: "fail", outcome: "tampered", triggers: "ok" }]);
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
    const failing: BackupStore = {
      put: () => Promise.reject(new StoreError("cap_or_denied")),
      hide: (name) => store.hide(name),
      list: (prefix) => store.list(prefix),
      listVersions: (prefix) => store.listVersions(prefix),
    };

    const result = await runBackup(deps({ store: failing }));

    expect(result.outcome).toBe("store_error");
    expect(world.calls).toContain(`file:${A}`);
    expect(world.egress).toBe(world.calls.filter((call) => call.startsWith("read:")).length * 100 + 4);
  });

  it("starts no account after 185 seconds, stays under 300, and the next run finishes", async () => {
    // Each upload takes 80 seconds.
    const slow = slowStore(80_000);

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

  it("ends QA's case, uploads of 79 seconds, with its log line long before Vercel's 300 seconds, and the next runs finish", async () => {
    // The third upload ends at 237, after the copy limit (225): nothing more starts.
    const result = await runBackup(deps({ store: slowStore(79_000) }), { ...BACKUP_LIMITS, concurrency: 1 });

    expect(result).toMatchObject({ outcome: "partial", uploaded: 3, snapshot: false });
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "partial", ms: 237_000 });
    let runs = 1;
    let next = result;
    while (next.outcome !== "ok") {
      now += 6 * HOUR;
      next = await runBackup(deps({ store: slowStore(79_000) }), { ...BACKUP_LIMITS, concurrency: 1 });
      expect(lines.at(-1)!.ms).toBeLessThanOrEqual(285_000);
      expect(++runs).toBeLessThan(6);
    }
  });

  it("cuts an upload off at the hard stop, then logs timeout and pings /fail before Vercel's 300 seconds", async () => {
    // Each upload takes 74 seconds. The fourth starts at 222, before the copy
    // limit (225), and would end at 296, past the hard stop (270).
    const result = await runBackup(deps({ store: slowStore(74_000) }), { ...BACKUP_LIMITS, concurrency: 1 });

    expect(result).toMatchObject({ outcome: "timeout", uploaded: 3, snapshot: false });
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "timeout", ms: BACKUP_LIMITS.hardStopMs });
    expect(BACKUP_LIMITS.hardStopMs).toBe(270_000);
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout", triggers: "ok" }]);

    now += 6 * HOUR;
    expect(await runBackup(deps())).toMatchObject({ outcome: "ok", snapshot: true });
  });

  /** The database, with each read given the time left, and `slow` reads that never answer: cut off there, as dump.ts does. */
  function stalledDatabase(slow: (call: string) => boolean): BackupDatabase {
    const stall = async <T>(call: string, withinMs: number | undefined, read: () => Promise<T>): Promise<T> => {
      if (!slow(call)) return read();
      now += withinMs ?? 120_000;
      throw new DumpError("deadline");
    };
    return {
      accounts: (withinMs) => stall("accounts", withinMs, () => database.accounts()),
      newestMigration: (withinMs) => stall("migration", withinMs, () => database.newestMigration()),
      readAccount: (userId, pick, withinMs) => stall(`read:${userId}`, withinMs, () => database.readAccount(userId, pick)),
      triggers: (withinMs) => stall("triggers", withinMs, () => database.triggers()),
      close: () => database.close(),
    };
  }

  it.each([
    // Before the trigger check: no field.
    ["the account list", (call: string) => call === "accounts", {}],
    ["an account's rows", (call: string) => call === `read:${A}`, { triggers: "ok" }],
    ["the newest migration", (call: string) => call === "migration", { triggers: "ok" }],
  ])("ends timeout, logged and pinged /fail by 285 seconds, when a read of %s never answers", async (_what, slow, field) => {
    const result = await runBackup(deps({ database: stalledDatabase(slow) }));

    expect(result.outcome).toBe("timeout");
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "timeout", ms: BACKUP_LIMITS.hardStopMs });
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout", ...field }]);
  });

  it("ends timeout, not storage_error, when an image read never answers: it is cut off at the hard stop", async () => {
    // The rows are read 30 ms before the hard stop, so the image read that follows is cut off in 30 ms.
    database.during = () => {
      now = T0 + BACKUP_LIMITS.hardStopMs - 30;
    };
    books.readFileForBackup = (_owner, _path, { signal }) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => {
          now = T0 + BACKUP_LIMITS.hardStopMs;
          reject(signal!.reason);
        });
      });

    const result = await runBackup(deps(), { ...BACKUP_LIMITS, copyUntilMs: BACKUP_LIMITS.hardStopMs, newAccountUntilMs: BACKUP_LIMITS.hardStopMs });

    expect(result.outcome).toBe("timeout");
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "timeout", ms: BACKUP_LIMITS.hardStopMs });
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout", triggers: "ok" }]);
  });

  it("counts the image bytes a copy read before the hard stop cut it off, and still ends by 285 seconds (QA's finding 2)", async () => {
    database.during = () => {
      now = T0 + BACKUP_LIMITS.hardStopMs - 30;
    };
    // 4,096 bytes arrive, then nothing more until the read is cut off.
    books.readFileForBackup = (_owner, _path, { signal, tally }) =>
      new Promise((_resolve, reject) => {
        tally(4_096);
        signal!.addEventListener("abort", () => {
          now = T0 + BACKUP_LIMITS.hardStopMs;
          reject(signal!.reason);
        });
      });
    // The count after the hard stop is a bookkeeping call: it has its own 5 seconds.
    const count = books.countBackupRead.bind(books);
    books.countBackupRead = async (owner, bytes) => {
      if (now >= T0 + BACKUP_LIMITS.hardStopMs) now += 5_000;
      return count(owner, bytes);
    };

    const result = await runBackup(deps(), { ...BACKUP_LIMITS, copyUntilMs: BACKUP_LIMITS.hardStopMs, newAccountUntilMs: BACKUP_LIMITS.hardStopMs });

    expect(result.outcome).toBe("timeout");
    // Every account's rows read, and the 4,096 image bytes.
    expect(world.egress).toBe(world.calls.filter((call) => call.startsWith("read:")).length * 100 + 4_096);
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "timeout", ms: BACKUP_LIMITS.hardStopMs + 5_000 });
    expect(lines.at(-1)!.ms).toBeLessThanOrEqual(285_000);
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout", triggers: "ok" }]);
  });

  it("ends by 285 seconds when a bookkeeping call is still going on at the hard stop", async () => {
    // The rows are read at 268; counting them is a bookkeeping call of 5 seconds, which ends at 273.
    const count = books.countBackupRead.bind(books);
    database.during = () => {
      now = T0 + 268_000;
    };
    books.countBackupRead = async (owner, bytes) => {
      now += 5_000;
      return count(owner, bytes);
    };

    const result = await runBackup(deps(), { ...BACKUP_LIMITS, newAccountUntilMs: BACKUP_LIMITS.hardStopMs });

    expect(result.outcome).toBe("timeout");
    expect(lines.at(-1)!.ms).toBe(273_000);
    expect(lines.at(-1)!.ms).toBeLessThanOrEqual(285_000);
    expect(pings).toEqual([{ kind: "fail", outcome: "timeout", triggers: "ok" }]);
  });

  it("counts its limits from when the request arrived", async () => {
    // Seven accounts, each read taking 45 seconds.
    for (const id of ["c", "d", "e", "f", "0"]) world.addAccount(`00000000-0000-4000-8000-00000000000${id}`);
    const started: number[] = [];
    database.during = () => {
      started.push(now - T0);
      now += 45_000;
    };

    // The request arrived 20 seconds before the run began: no account after 165 seconds of the run's own time.
    const late = await runBackup(deps({ startedAt: T0 - 20_000 }));

    expect(late.outcome).toBe("partial");
    expect(Math.max(...started)).toBeLessThanOrEqual(165_000);
    expect(started).toEqual([0, 45_000, 90_000, 135_000]);

    // Counted from the run's own start, a fifth account would have started at 180 seconds.
    expect(Math.max(...started) + 45_000).toBeLessThan(BACKUP_LIMITS.newAccountUntilMs);
  });
});

describe("failures", () => {
  it("ends store_error with B2's 403 as cap_or_denied, and pings /fail", async () => {
    const capped: BackupStore = {
      put: async () => Promise.reject(new StoreError("cap_or_denied")),
      hide: (name) => store.hide(name),
      list: (prefix) => store.list(prefix),
      listVersions: (prefix) => store.listVersions(prefix),
    };

    const result = await runBackup(deps({ store: capped }));

    expect(result.outcome).toBe("store_error");
    expect(lines.at(-1)).toMatchObject({ event: "backup_run", outcome: "store_error", errorCode: "cap_or_denied" });
    expect(pings).toEqual([{ kind: "fail", outcome: "store_error", triggers: "ok" }]);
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
