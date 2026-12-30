import { describe, expect, it } from "vitest";

import { clearOtherAccounts, type ImportRecord, type RecordStore } from "./manifest";
import { batchReducer, entryFor, newBatch, type Batch } from "./state";
import { createRecordWriter, markSignedOut, signedOutSince, type MarkerStore } from "./writer";

// Two tabs of one browser share the records (IndexedDB) and the marker
// (local storage). Tab A runs an import; tab B signs out on purpose, or the
// session simply ends. The rule (the coordinator's decision of 6 December
// 2026, threat 106): an explicit "Sign out" leaves no record, whatever tab A
// does afterwards; an ended session alone keeps it, so the same account can
// carry the import on after signing in again.

const ALICE = "11111111-1111-4111-8111-111111111111";

function sharedBrowser() {
  const rows = new Map<string, ImportRecord>();
  const records: RecordStore = {
    all: async () => [...rows.values()],
    put: async (record) => void rows.set(record.importId, structuredClone(record)),
    delete: async (importId) => void rows.delete(importId),
    clear: async () => rows.clear(),
  };
  const values = new Map<string, string>();
  const markers: MarkerStore = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) };
  return { rows, records, markers };
}

function batch(): Batch {
  const entries = [0, 1, 2].map((index) => entryFor({ name: `f${index}.png`, size: index + 1, lastModified: index }, crypto.randomUUID()));
  return newBatch(crypto.randomUUID(), false, 1000, entries);
}

/** "Sign out" in a tab, as the settings page does it. */
async function signOut(browser: ReturnType<typeof sharedBrowser>, at: number) {
  markSignedOut(at, browser.markers);
  await browser.records.clear();
}

describe("the import record across two tabs", () => {
  it("is gone after Sign out in tab B, even when tab A then learns it was signed out and writes", async () => {
    const browser = sharedBrowser();
    const tabA = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    let state = batch();
    tabA.write(state);
    await tabA.settled();
    expect(browser.rows.size).toBe(1);

    await signOut(browser, 3000);
    // Tab A's next request gets a 401; it records the pause as it would.
    state = batchReducer(state, { type: "signed_out" });
    tabA.write(state);
    tabA.write(batchReducer(state, { type: "pause" }));
    await tabA.settled();
    expect(browser.rows.size).toBe(0);
    expect(tabA.ended()).toBe(true);
  });

  it("is gone even when tab A asked to write just before the sign-out and the write runs after it", async () => {
    const browser = sharedBrowser();
    const tabA = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    tabA.write(batch());
    // The marker is set before tab A's queued write has run.
    markSignedOut(3000, browser.markers);
    await tabA.settled();
    await browser.records.clear();
    expect(browser.rows.size).toBe(0);
  });

  it("is kept when the session only ended, so the same account can carry the import on", async () => {
    const browser = sharedBrowser();
    const tabA = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    const state = batchReducer(batch(), { type: "signed_out" });
    tabA.write(state);
    await tabA.settled();
    expect([...browser.rows.keys()]).toEqual([state.importId]);
    // Signing in again as the same account keeps it: only another account's page clears it.
    await clearOtherAccounts(browser.records, ALICE);
    expect(browser.rows.size).toBe(1);
  });

  it("writes again in a page opened after a later sign-in", async () => {
    const browser = sharedBrowser();
    await signOut(browser, 3000);
    const later = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 4000, now: () => 5000, markers: browser.markers });
    later.write(batch());
    await later.settled();
    expect(browser.rows.size).toBe(1);
    expect(signedOutSince(4000, browser.markers)).toBe(false);
  });

  it("never writes again after the owner is done with the import", async () => {
    const browser = sharedBrowser();
    const tab = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    const state = batch();
    tab.write(state);
    await tab.drop(state.importId);
    tab.write(state);
    await tab.settled();
    expect(browser.rows.size).toBe(0);
  });

  // USE-149: a kept import is not carried on after "Sign out" on this device,
  // whoever is signed in now; the owner's own drop is not a sign-out.
  it("says whether this device signed out since the page started the import", async () => {
    const browser = sharedBrowser();
    const tab = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    markSignedOut(500, browser.markers);
    expect(tab.signedOut()).toBe(false);
    await tab.drop(batch().importId);
    expect(tab.ended()).toBe(true);
    expect(tab.signedOut()).toBe(false);
    await signOut(browser, 3000);
    expect(tab.signedOut()).toBe(true);
  });

  it("writes nothing for a tab now signed in to another account", async () => {
    const browser = sharedBrowser();
    const tab = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    tab.write(batchReducer(batch(), { type: "account_changed" }));
    await tab.settled();
    expect(browser.rows.size).toBe(0);
  });
});

// USE-149: the record says whether another tab ended an import only once this
// page's own write has landed. Before then, carrying the import on doesn't ask it.
describe("whether this page's write of the record has landed", () => {
  it("is false before any write, and true once one lands", async () => {
    const browser = sharedBrowser();
    const tab = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    expect(tab.wrote()).toBe(false);
    tab.write(batch());
    await tab.settled();
    expect(tab.wrote()).toBe(true);
    expect(browser.rows.size).toBe(1);
  });

  it("stays false when every write fails, or there is no store at all", async () => {
    const browser = sharedBrowser();
    const failing: RecordStore = { ...browser.records, put: async () => Promise.reject(new Error("quota")) };
    const tab = createRecordWriter({ records: failing, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    tab.write(batch());
    tab.write(batch());
    await tab.settled();
    expect(tab.wrote()).toBe(false);
    const nowhere = createRecordWriter({ records: null, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    nowhere.write(batch());
    await nowhere.settled();
    expect(nowhere.wrote()).toBe(false);
  });

  it("stays false when the write was a delete, after a sign-out on this device", async () => {
    const browser = sharedBrowser();
    const tab = createRecordWriter({ records: browser.records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    markSignedOut(1500, browser.markers);
    tab.write(batch());
    await tab.settled();
    expect(tab.wrote()).toBe(false);
  });
});

// USE-155: the import waits for a save to be in the record before it sends
// the next image, so a write says when it has ended.
describe("a write that is waited for", () => {
  /** A store whose writes land when the test says so. */
  function slowly() {
    const browser = sharedBrowser();
    const waiting: (() => void)[] = [];
    const put = browser.records.put;
    const records: RecordStore = {
      ...browser.records,
      put: async (record) => {
        await new Promise<void>((resolve) => waiting.push(resolve));
        await put(record);
      },
    };
    const tab = createRecordWriter({ records, owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers });
    return { ...browser, tab, waiting };
  }
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const savedIn = (record: ImportRecord | undefined) => record?.entries.filter((entry) => entry.state === "saved").length;

  it("resolves once it has landed, and one waiting its turn takes the newest batch, so two writes carry four", async () => {
    const { tab, rows, waiting } = slowly();
    const none = batch();
    const one = batchReducer(none, { type: "saved", index: 0 });
    const two = batchReducer(one, { type: "saved", index: 1 });
    const three = batchReducer(two, { type: "saved", index: 2 });
    const ended: string[] = [];
    void tab.write(none).then(() => ended.push("none"));
    await turn();
    for (const [name, state] of [["one", one], ["two", two], ["three", three]] as const) void tab.write(state).then(() => ended.push(name));
    await turn();
    expect(waiting).toHaveLength(1);
    expect(ended).toEqual([]);

    waiting.shift()!();
    await turn();
    expect(ended).toEqual(["none"]);
    expect(savedIn(rows.get(none.importId))).toBe(0);
    expect(waiting).toHaveLength(1);

    waiting.shift()!();
    await turn();
    expect(ended).toEqual(["none", "one", "two", "three"]);
    expect(savedIn(rows.get(none.importId))).toBe(3);
    expect(waiting).toHaveLength(0);
  });

  it("resolves too when it fails, when there is no store, and once the import was dropped", async () => {
    const browser = sharedBrowser();
    const options = { owner: ALICE, openedAt: 1000, now: () => 2000, markers: browser.markers };
    const failing = createRecordWriter({ ...options, records: { ...browser.records, put: async () => Promise.reject(new Error("quota")) } });
    await expect(failing.write(batch())).resolves.toBeUndefined();
    await expect(createRecordWriter({ ...options, records: null }).write(batch())).resolves.toBeUndefined();
    const dropped = createRecordWriter({ ...options, records: browser.records });
    const state = batch();
    await dropped.drop(state.importId);
    await expect(dropped.write(state)).resolves.toBeUndefined();
    expect(browser.rows.size).toBe(0);
  });
});
