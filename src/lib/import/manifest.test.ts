import { describe, expect, it } from "vitest";

import { clearOtherAccounts, entriesOf, findImport, readUnfinished, recordOf, RECORD_MAX_AGE_MS, type ImportRecord, type RecordStore } from "./manifest";
import { batchReducer, entryFor, matchChosen, MAX_FILES, newBatch, type Batch, type BatchAction } from "./state";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-06T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function memoryStore(): RecordStore & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return {
    rows,
    all: async () => [...rows.values()],
    put: async (record) => void rows.set(record.importId, structuredClone(record)),
    delete: async (importId) => void rows.delete(importId),
    clear: async () => rows.clear(),
  };
}

function batch(createdAt = NOW): Batch {
  const entries = [0, 1, 2].map((index) => entryFor({ name: `shot ${index}.png`, size: 10 + index, lastModified: 1_700_000_000_000 + index }, crypto.randomUUID()));
  return newBatch(crypto.randomUUID(), false, createdAt, entries);
}

const SAVE_FIRST: BatchAction[] = [
  { type: "preparing", index: 0 },
  { type: "uploading", index: 0 },
  { type: "saved", index: 0 },
];
const saveAll: BatchAction[] = [0, 1, 2].flatMap((index): BatchAction[] => [
  { type: "preparing", index },
  { type: "uploading", index },
  { type: "saved", index },
]);

describe("the device's record of an import", () => {
  it("keeps names, sizes, dates, item ids and states, and never anything of the image", () => {
    const b = batch();
    const record = recordOf(ALICE, b, NOW);
    expect(Object.keys(record.entries[0]).sort()).toEqual(["failedOrder", "itemId", "lastModified", "name", "reason", "size", "state"]);
    expect(JSON.stringify(record)).not.toMatch(/blob|data:|arrayBuffer/i);
  });

  it("writes a file that was on its way as waiting", () => {
    const b = batchReducer(batch(), { type: "preparing", index: 1 });
    expect(recordOf(ALICE, b, NOW).entries[1].state).toBe("waiting");
  });

  it("offers the signed-in account's unfinished import, and never another account's", async () => {
    const store = memoryStore();
    const bobs = recordOf(BOB, batch(), NOW);
    await store.put(bobs);
    expect((await readUnfinished(store, ALICE, NOW)).record).toBeNull();
    // Reading as Alice does not delete Bob's record: only his own sign-out or another sign-in does.
    expect(store.rows.has(bobs.importId)).toBe(true);
    const alices = recordOf(ALICE, batch(), NOW);
    await store.put(alices);
    expect((await readUnfinished(store, ALICE, NOW)).record?.importId).toBe(alices.importId);
  });

  it("forgets a record 7 days after this device last worked on it", async () => {
    const store = memoryStore();
    const old = recordOf(ALICE, batch(NOW - RECORD_MAX_AGE_MS - 1), NOW - RECORD_MAX_AGE_MS - 1);
    const otherOld = recordOf(BOB, batch(NOW - 8 * DAY), NOW - 8 * DAY);
    await store.put(old);
    await store.put(otherOld);
    expect((await readUnfinished(store, ALICE, NOW)).record).toBeNull();
    expect(store.rows.size).toBe(0);
  });

  it("counts the 7 days from the last continuation, so a daily limit can carry an import on for longer (USE-102)", async () => {
    const store = memoryStore();
    // Started 8 days ago, carried on yesterday.
    const continued = recordOf(ALICE, batch(NOW - 8 * DAY), NOW - DAY);
    await store.put(continued);
    expect((await readUnfinished(store, ALICE, NOW)).record?.importId).toBe(continued.importId);
    // Not worked on for more than 7 days: gone, whenever it started.
    expect((await readUnfinished(store, ALICE, NOW + 6 * DAY + 1)).record).toBeNull();
    expect(store.rows.size).toBe(0);
  });

  it("keeps an import a limit stopped, with what was held back as not imported (USE-102)", async () => {
    const store = memoryStore();
    const plan = { room: 1, stop: { outcome: "daily_limit", limit: 50, resetsAt: "2026-12-07T00:00:00.000Z" } as const };
    const b = newBatch(crypto.randomUUID(), false, NOW, batch().entries, false, plan);
    const limited = SAVE_FIRST.reduce(batchReducer, b);
    expect(limited.phase).toBe("limited");
    const record = recordOf(ALICE, limited, NOW);
    expect(record.entries.map((entry) => entry.state)).toEqual(["saved", "waiting", "waiting"]);
    await store.put(record);
    const found = (await readUnfinished(store, ALICE, NOW + DAY)).record;
    expect(found?.importId).toBe(b.importId);
    // Chosen again the next day: the same item ids, and the saved one skipped.
    const match = matchChosen(entriesOf(found!), b.entries.map((entry) => ({ ...entry, type: "image/png" })));
    expect(match).toMatchObject({ alreadySaved: 1 });
    expect([...match.toImport.keys()]).toEqual([1, 2]);
  });

  it("forgets a record that says it was written far in the future", async () => {
    const store = memoryStore();
    await store.put(recordOf(ALICE, batch(NOW), NOW + RECORD_MAX_AGE_MS + DAY));
    expect((await readUnfinished(store, ALICE, NOW)).record).toBeNull();
  });

  it("deletes a record with nothing left to do quietly, and one that cannot be read with a word to the screen", async () => {
    const store = memoryStore();
    await store.put(recordOf(ALICE, saveAll.reduce(batchReducer, batch()), NOW));
    expect(await readUnfinished(store, ALICE, NOW)).toEqual({ record: null, unreadable: false });
    store.rows.set("junk", { importId: "junk", account: ALICE, entries: "nope" });
    expect(await readUnfinished(store, ALICE, NOW)).toEqual({ record: null, unreadable: true });
    expect(store.rows.size).toBe(0);
  });

  it("reports a record of more than 1,000 files as unreadable, never as a smaller import", async () => {
    const store = memoryStore();
    const big = recordOf(ALICE, batch(), NOW);
    big.entries = Array.from({ length: MAX_FILES + 1 }, () => ({ ...big.entries[0], itemId: crypto.randomUUID() }));
    await store.put(big);
    expect(await readUnfinished(store, ALICE, NOW)).toEqual({ record: null, unreadable: true });
  });

  it("does not report another account's unreadable record", async () => {
    const store = memoryStore();
    store.rows.set("junk", { importId: "junk", account: BOB, entries: "nope" });
    expect(await readUnfinished(store, ALICE, NOW)).toEqual({ record: null, unreadable: false });
  });

  it("offers the newest when there are two", async () => {
    const store = memoryStore();
    const older = recordOf(ALICE, batch(NOW - DAY), NOW);
    const newer = recordOf(ALICE, batch(NOW - 1000), NOW);
    await store.put(newer);
    await store.put(older);
    expect((await readUnfinished(store, ALICE, NOW)).record?.importId).toBe(newer.importId);
  });

  it("drops every other account's record when an account's page is drawn", async () => {
    const store = memoryStore();
    const alices = recordOf(ALICE, batch(), NOW);
    await store.put(alices);
    await store.put(recordOf(BOB, batch(), NOW));
    await clearOtherAccounts(store, ALICE);
    expect([...store.rows.keys()]).toEqual([alices.importId]);
  });

  it("carries on with the same item ids, and skips a file already saved", async () => {
    const store = memoryStore();
    const first = SAVE_FIRST.reduce(batchReducer, batch());
    const record: ImportRecord = recordOf(ALICE, first, NOW);
    await store.put(record);
    const read = (await readUnfinished(store, ALICE, NOW)).record!;
    const entries = entriesOf(read);
    expect(entries.map((entry) => entry.itemId)).toEqual(record.entries.map((entry) => entry.itemId));
    const chosen = entries.map((entry) => ({ name: entry.name, size: entry.size, lastModified: entry.lastModified, type: "image/png" }));
    const match = matchChosen(entries, chosen);
    // The saved file is skipped: it is not among the files to send.
    expect(match.alreadySaved).toBe(1);
    expect([...match.toImport.keys()]).toEqual([1, 2]);
  });
});

// A kept import is carried on only while the device holds its record, read
// just then (USE-149): another tab may have discarded, finished or stopped it
// meanwhile. A record that doesn't parse fails; a device that can't read its
// records says so apart, since then the record can't tell either way.
describe("what the device holds of one import", () => {
  const OTHER_ID = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";

  it("holds the account's unfinished import, and not once it is gone", async () => {
    const store = memoryStore();
    const record = recordOf(ALICE, SAVE_FIRST.reduce(batchReducer, batch()), NOW);
    await store.put(record);
    expect(await findImport(store, ALICE, record.importId)).toBe("held");
    await store.delete(record.importId);
    expect(await findImport(store, ALICE, record.importId)).toBe("gone");
  });

  it("does not hold an import with nothing left to do, nor another account's", async () => {
    const store = memoryStore();
    const done = recordOf(ALICE, saveAll.reduce(batchReducer, batch()), NOW);
    const bobs = recordOf(BOB, batch(), NOW);
    await store.put(done);
    await store.put(bobs);
    expect(await findImport(store, ALICE, done.importId)).toBe("gone");
    expect(await findImport(store, ALICE, bobs.importId)).toBe("gone");
  });

  it("doesn't hold it when its record doesn't parse", async () => {
    const store = memoryStore();
    store.rows.set(OTHER_ID, { importId: OTHER_ID, account: ALICE, entries: "nope" });
    expect(await findImport(store, ALICE, OTHER_ID)).toBe("unreadable");
  });

  // The coordinator's decision for USE-149's last round: with nowhere
  // reliable to keep the record, the device can't say, and says so apart.
  it("can't say when the read fails or there is no store", async () => {
    const failing: RecordStore = { ...memoryStore(), all: async () => Promise.reject(new Error("blocked")) };
    expect(await findImport(failing, ALICE, OTHER_ID)).toBe("unavailable");
    expect(await findImport(null, ALICE, OTHER_ID)).toBe("unavailable");
  });

  it("only reads, and looks at no other import's record", async () => {
    const store = memoryStore();
    const record = recordOf(ALICE, SAVE_FIRST.reduce(batchReducer, batch()), NOW);
    await store.put(record);
    // Another import's record that can't be read is left for the import page's next read.
    store.rows.set(OTHER_ID, { importId: OTHER_ID, account: ALICE, entries: "nope" });
    expect(await findImport(store, ALICE, record.importId)).toBe("held");
    expect(store.rows.size).toBe(2);
    // The account's other unfinished import holds nothing of this one.
    expect(await findImport(store, ALICE, "0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a")).toBe("gone");
  });
});

// A summary shown again and Settings' line read the record too, but can't
// say that one couldn't be read: they leave it for the import page (USE-149).
describe("a read that keeps a record that can't be read", () => {
  it("neither deletes nor reports it, and still finds the account's unfinished import", async () => {
    const store = memoryStore();
    store.rows.set("junk", { importId: "junk", account: ALICE, entries: "nope" });
    const record = recordOf(ALICE, batch(), NOW);
    await store.put(record);
    const kept = await readUnfinished(store, ALICE, NOW, { keepUnreadable: true });
    expect(kept.record?.importId).toBe(record.importId);
    expect(kept.unreadable).toBe(false);
    expect(store.rows.has("junk")).toBe(true);
    // The import page's read deletes it, and says so.
    expect((await readUnfinished(store, ALICE, NOW)).unreadable).toBe(true);
    expect(store.rows.has("junk")).toBe(false);
  });
});

describe("the record of an import whose analysis was stopped (USE-54)", () => {
  it("keeps that it was stopped, and reads a record written before USE-54 as not stopped", async () => {
    const store = memoryStore();
    const stopped = batchReducer(batchReducer(batch(), SAVE_FIRST[0]), { type: "analysis_stopped" });
    await store.put(recordOf(ALICE, stopped, NOW));
    expect((await readUnfinished(store, ALICE, NOW)).record?.analysisStopped).toBe(true);

    const older = memoryStore();
    const before: Partial<ImportRecord> = recordOf(ALICE, batch(), NOW);
    delete before.analysisStopped;
    await older.put(before as ImportRecord);
    const found = await readUnfinished(older, ALICE, NOW);
    expect(found.unreadable).toBe(false);
    expect(found.record).not.toBeNull();
    expect(found.record?.analysisStopped).toBeUndefined();
  });
});
