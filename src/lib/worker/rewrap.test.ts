import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { newWrappedCandidate, openAccountKey, type WrappedKey } from "@/lib/crypto";

import { makeContentKey } from "../../../scripts/content-key.mjs";
import { mainKeySettings, setMainKey, wrongNextKeys, type MainKeySettings } from "../../../tests/content-key-env";
import { createWorkerLogger } from "./log";
import type { RewrapQueue } from "./queue";
import { REWRAP_LIMIT, runRewrapLane } from "./rewrap";

// Moving account keys to the next main key (USE-142, threat 236), with the
// app's own crypto: the run's made-up main key (k0) and a made-up next key
// (k2), made here in memory. The database's side, the compare-and-set and
// who may call it, is in tests/db/rewrap.test.ts; this is the lane around it.

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const next = makeContentKey("k2");
let before: MainKeySettings;

beforeEach(() => {
  before = mainKeySettings();
  setMainKey({ ...before, nextKey: next.key, nextCheck: next.check });
});
afterEach(() => setMainKey(before));

/** A table of account keys in memory, with the database's compare-and-set. */
function memoryKeys(count: number, overrides: Partial<RewrapQueue> = {}) {
  // Made under the main key alone, as before the next key was set.
  const rows = new Map<string, WrappedKey>();
  const plain = { ...before };
  setMainKey(plain);
  for (let n = 1; n <= count; n += 1) rows.set(ID(n), newWrappedCandidate(ID(n)));
  setMainKey({ ...plain, nextKey: next.key, nextCheck: next.check });
  const calls: string[] = [];
  const queue: RewrapQueue = {
    async accountKeysToRewrap(kekId, limit) {
      calls.push(`list ${kekId} ${limit}`);
      return [...rows].filter(([, row]) => row.kekId === kekId).map(([id]) => id).slice(0, limit);
    },
    async accountKeyForRewrap(userId) {
      calls.push("read");
      const row = rows.get(userId);
      return row ? { kekId: row.kekId, wrapped: Buffer.from(row.wrapped) } : null;
    },
    async rewrapAccountKey(userId, old, moved) {
      calls.push("write");
      const row = rows.get(userId);
      if (!row || row.kekId !== old.kekId || !row.wrapped.equals(old.wrapped) || moved.kekId === old.kekId) return false;
      rows.set(userId, moved);
      return true;
    },
    ...overrides,
  };
  return { queue, rows, calls };
}

function lane(queue: RewrapQueue, options: { open?: () => boolean; limit?: number } = {}) {
  const written: string[] = [];
  const run = runRewrapLane({ queue, log: createWorkerLogger((line) => void written.push(line)), now: () => 0 }, { open: options.open ?? (() => true), limit: options.limit });
  return { run, written };
}

/** Every row opens for its account, with what the settings now hold. */
function allOpen(rows: Map<string, WrappedKey>) {
  for (const [id, row] of rows) expect(openAccountKey(id, row).userId).toBe(id);
}

describe("the rewrap lane", () => {
  it("moves every account's key to the next main key, one account per call, and logs counts only", async () => {
    const keys = memoryKeys(3);
    const sealed = [...keys.rows].map(([id, row]) => openAccountKey(id, row).seal("items.user_note", ID(99), `note of ${id}`));
    const { run, written } = lane(keys.queue);
    expect(await run).toEqual({ rewrapped: 3, skipped: 0, more: false });
    expect(keys.calls).toEqual([`list k0 ${REWRAP_LIMIT + 1}`, "read", "write", "read", "write", "read", "write"]);
    expect([...keys.rows.values()].map((row) => row.kekId)).toEqual(["k2", "k2", "k2"]);
    // The same account keys: what each sealed before still opens.
    [...keys.rows].forEach(([id, row], n) => expect(openAccountKey(id, row).open("items.user_note", ID(99), sealed[n]).toString()).toBe(`note of ${id}`));
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0])).toEqual({ source: "worker", event: "rewrap", outcome: "ok", rewrapped: 3, skipped: 0, more: false, ms: 0 });
    for (const id of keys.rows.keys()) expect(written[0]).not.toContain(id);
  });

  it("moves at most 50 in a run, and says when more are left", async () => {
    const keys = memoryKeys(REWRAP_LIMIT + 2);
    const first = lane(keys.queue);
    expect(REWRAP_LIMIT).toBe(50);
    expect(await first.run).toEqual({ rewrapped: 50, skipped: 0, more: true });
    const second = lane(keys.queue);
    expect(await second.run).toEqual({ rewrapped: 2, skipped: 0, more: false });
    expect([...keys.rows.values()].every((row) => row.kekId === "k2")).toBe(true);
  });

  it("does nothing, and writes nothing, with no next key", async () => {
    const keys = memoryKeys(2);
    setMainKey(before);
    const { run, written } = lane(keys.queue);
    expect(await run).toEqual({ rewrapped: 0, skipped: 0, more: false });
    expect(keys.calls).toEqual([]);
    expect(written).toEqual([]);
  });

  // The "Done when": a wrong next key stops the change before any account key is rewrapped.
  it.each(wrongNextKeys(mainKeySettings()))("rewraps nothing, and asks the database nothing, with $name", async ({ settings }) => {
    const keys = memoryKeys(2);
    const stored = new Map(keys.rows);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      setMainKey(settings);
      const { run, written } = lane(keys.queue);
      expect(await run).toEqual({ rewrapped: 0, skipped: 0, more: false });
      expect(keys.calls).toEqual([]);
      expect(written).toEqual([]);
      expect(keys.rows).toEqual(stored);
    } finally {
      quiet.mockRestore();
    }
  });

  it("does nothing when the run's window is closed, and stops before the next account once it closes", async () => {
    const closed = memoryKeys(2);
    expect(await lane(closed.queue, { open: () => false }).run).toEqual({ rewrapped: 0, skipped: 0, more: false });
    expect(closed.calls).toEqual([]);

    let open = true;
    const keys = memoryKeys(3, {});
    const write = keys.queue.rewrapAccountKey;
    keys.queue.rewrapAccountKey = async (...args) => {
      open = false;
      return write(...args);
    };
    expect(await lane(keys.queue, { open: () => open }).run).toEqual({ rewrapped: 1, skipped: 0, more: true });
  });

  it("goes on after an account that fails, and leaves that one as it was", async () => {
    const keys = memoryKeys(3);
    // Another account's row in the second account's place: it does not open for this one.
    keys.rows.set(ID(2), keys.rows.get(ID(1))!);
    const { run, written } = lane(keys.queue);
    expect(await run).toEqual({ rewrapped: 2, skipped: 1, more: false });
    expect(keys.rows.get(ID(2))?.kekId).toBe("k0");
    expect(JSON.parse(written[0])).toMatchObject({ outcome: "rewrap_failed", rewrapped: 2, skipped: 1 });
  });

  it("counts a row that changed between the read and the write as not moved, and one gone or moved meanwhile as nothing", async () => {
    const keys = memoryKeys(3);
    const read = keys.queue.accountKeyForRewrap;
    keys.queue.accountKeyForRewrap = async (userId) => {
      const row = await read(userId);
      if (userId === ID(1)) keys.rows.delete(userId);
      if (userId === ID(2)) keys.rows.set(userId, newWrappedCandidate(userId));
      return row;
    };
    const listed = keys.queue.accountKeysToRewrap;
    keys.queue.accountKeysToRewrap = async (kekId, limit) => [...(await listed(kekId, limit)), ID(7)];
    const { run, written } = lane(keys.queue);
    expect(await run).toEqual({ rewrapped: 1, skipped: 2, more: false });
    expect(JSON.parse(written[0])).toMatchObject({ outcome: "ok" });
    expect(keys.rows.has(ID(1))).toBe(false);
  });

  it("ends quietly when the listing fails", async () => {
    const keys = memoryKeys(1, {
      async accountKeysToRewrap() {
        throw new Error("queue rewrap_list failed");
      },
    });
    const { run, written } = lane(keys.queue);
    expect(await run).toEqual({ rewrapped: 0, skipped: 0, more: false });
    expect(JSON.parse(written[0])).toMatchObject({ outcome: "list_failed", rewrapped: 0 });
    expect(keys.rows.get(ID(1))?.kekId).toBe("k0");
  });

  // Stopped halfway, then run again: every account opens at every point.
  it("leaves every account readable when it stops halfway, and running it again finishes the job", async () => {
    const keys = memoryKeys(4);
    const write = keys.queue.rewrapAccountKey;
    let writes = 0;
    keys.queue.rewrapAccountKey = async (...args) => {
      writes += 1;
      if (writes === 2) throw new Error("queue rewrap_write failed");
      return write(...args);
    };
    const first = await lane(keys.queue, { limit: 3 }).run;
    expect(first).toEqual({ rewrapped: 2, skipped: 1, more: true });
    expect(new Set([...keys.rows.values()].map((row) => row.kekId))).toEqual(new Set(["k0", "k2"]));
    allOpen(keys.rows);
    keys.queue.rewrapAccountKey = write;
    expect(await lane(keys.queue).run).toEqual({ rewrapped: 2, skipped: 0, more: false });
    expect([...keys.rows.values()].every((row) => row.kekId === "k2")).toBe(true);
    allOpen(keys.rows);
    // After the switch, with the next key as the main key and no next key, every account opens.
    setMainKey({ key: next.key, check: next.check });
    allOpen(keys.rows);
  });

  it("never throws, even when the queue breaks its contract", async () => {
    const keys = memoryKeys(1, {
      accountKeysToRewrap: (() => {
        throw new Error("not a promise");
      }) as never,
    });
    await expect(lane(keys.queue).run).resolves.toEqual({ rewrapped: 0, skipped: 0, more: false });
  });
});
