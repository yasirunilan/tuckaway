import { describe, expect, it } from "vitest";

import type { SaveResult } from "@/lib/save/client";

import type { ImportRecord, RecordStore } from "./manifest";
import { createDriver, createImportStore, LANES } from "./run";
import { countsOf, entryFor, newBatch } from "./state";
import { createRecordWriter } from "./writer";

// How far this device's record may be behind the server when a tab closes
// (USE-155). A tab can close at any moment, so the record is compared with
// what the server stored after every step of an import, over many orders of
// those steps: a file made ready, stored by the server, answered, a write of
// the record landing, and the person pausing and carrying on. The record may
// lack the images on their way, one for each lane, and nothing else, and it
// never holds an image that the server doesn't have.

const OWNER = "11111111-1111-4111-8111-111111111111";

/** The same numbers for the same seed, from 0 up to 1 (mulberry32). */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Everything that has been let go on runs before this is back. */
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** One import of `count` images, whose steps are taken in the order that `seed` gives. */
async function run(count: number, seed: number) {
  const random = numbers(seed);
  const stored = new Set<string>();
  let row: ImportRecord | null = null;
  const steps: (() => void)[] = [];
  /** Something under way, which ends when its step is taken. */
  const later = <T>(end: () => T) => new Promise<T>((resolve) => steps.push(() => resolve(end())));

  const records: RecordStore = {
    all: async () => (row ? [row] : []),
    put: (record) => {
      const copy = structuredClone(record);
      return later(() => void (row = copy));
    },
    delete: async () => void (row = null),
    clear: async () => void (row = null),
  };
  const writer = createRecordWriter({ records, owner: OWNER, openedAt: 1000, now: () => 2000, markers: null });
  const files = Array.from({ length: count }, (_, index) => new Blob([`${index}`]));
  const store = createImportStore(newBatch(crypto.randomUUID(), true, 1000, files.map((_, index) => entryFor({ name: `f${index}.png`, size: 1, lastModified: index }, crypto.randomUUID()))));
  // As the batch view does: written at once as the phase changes, and not at all while the import isn't sending.
  let mayWrite = true;
  let phase = store.get().phase;
  store.subscribe(() => {
    if (store.get().phase === phase) return;
    phase = store.get().phase;
    if (mayWrite) void writer.write(store.get());
    if (phase !== "running") mayWrite = false;
  });
  const driver = createDriver(store, files, {
    prepare: () => later(() => ({ ok: true, image: { blob: new Blob(["small"]), contentType: "image/webp", width: 1, height: 1, small: null } })),
    // Stored first, and answered later: a tab can close in between.
    save: async ({ id }) => {
      await later(() => stored.add(id));
      return later((): SaveResult => ({ outcome: "saved", skipAi: true }));
    },
    sleep: async () => {},
    mayUpload: () => true,
    recorded: () => (mayWrite ? writer.write(store.get()) : Promise.resolve()),
  });
  driver.start();

  let mostBehind = 0;
  for (let taken = 0; taken < count * 20; taken += 1) {
    await turn();
    const recorded = new Set(row ? (row as ImportRecord).entries.filter((entry) => entry.state === "saved").map((entry) => entry.itemId) : []);
    const ahead = [...recorded].filter((id) => !stored.has(id));
    if (ahead.length > 0) throw new Error(`seed ${seed}, step ${taken}: the record holds ${ahead.length} that the server doesn't have`);
    const behind = [...stored].filter((id) => !recorded.has(id)).length;
    if (behind > LANES) throw new Error(`seed ${seed}, step ${taken}: the record is behind by ${behind}`);
    mostBehind = Math.max(mostBehind, behind);

    const now = store.get().phase;
    if (now === "paused" && (steps.length === 0 || random() < 0.2)) {
      mayWrite = true;
      store.dispatch({ type: "resume" });
      driver.start();
    } else if (now === "running" && random() < 0.05) store.dispatch({ type: "pause" });
    else if (steps.length > 0) steps.splice(Math.floor(random() * steps.length), 1)[0]();
    else if (now === "finished") break;
  }
  return { store, mostBehind, recorded: row as ImportRecord | null };
}

describe("the device's record is behind by at most one image a lane, and never ahead (USE-155)", () => {
  it("in 300 orders of an import's steps, with pauses among them", async () => {
    let mostBehind = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const { store, mostBehind: behind, recorded } = await run(6, seed);
      mostBehind = Math.max(mostBehind, behind);
      // Every one of them got to its end, and the record with it.
      expect(countsOf(store.get().entries), `seed ${seed}`).toMatchObject({ saved: 6, left: 0 });
      expect(recorded?.entries.filter((entry) => entry.state === "saved"), `seed ${seed}`).toHaveLength(6);
    }
    // The bound is met, so these orders do close a tab at the worst moment.
    expect(mostBehind).toBe(LANES);
  });
});
