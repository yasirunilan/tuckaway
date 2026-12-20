import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FakeStore } from "./fake-store";

// The stand-in for the bucket: B2's versions, hide markers, the README's
// lifecycle rules and the 30-day lock, as the run and the restore rely on them.

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 18);

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder(): string {
  const made = mkdtempSync(path.join(tmpdir(), "tuckaway-fake-b2-"));
  folders.push(made);
  return made;
}

describe("the fake bucket", () => {
  it("keeps every version, lists each visible name's newest one, and hides with a marker", async () => {
    let now = T0;
    const store = new FakeStore({ now: () => now });
    const first = (await store.put("o/a", new Uint8Array([1]))).versionId;
    now += 1000;
    const second = (await store.put("o/a", new Uint8Array([2, 2]))).versionId;
    const other = (await store.put("o/b", new Uint8Array([3]))).versionId;

    expect([...(await store.list("o/"))]).toEqual([
      ["o/a", { versionId: second, size: 2, uploadedAt: T0 + 1000 }],
      ["o/b", { versionId: other, size: 1, uploadedAt: T0 + 1000 }],
    ]);
    expect((await store.list("runs/")).size).toBe(0);

    await store.hide("o/a");
    expect([...(await store.list("o/")).keys()]).toEqual(["o/b"]);
    expect(store.versionsOf("o/a").map((version) => version.action)).toEqual(["hide", "upload", "upload"]);
    // A hidden version can still be read by its id, as in B2.
    expect([...store.download(first)!]).toEqual([1]);
    // Hiding again, or a name never stored, adds nothing.
    await store.hide("o/a");
    await store.hide("o/none");
    expect(store.versionsOf("o/a")).toHaveLength(3);
    expect(store.versionsOf("o/none")).toEqual([]);
  });

  it("deletes an o/ version 30 days after it was replaced or hidden, and never one still locked", async () => {
    let now = T0;
    const store = new FakeStore({ now: () => now });
    const first = (await store.put("o/a", new Uint8Array([1]))).versionId;
    now = T0 + DAY;
    const second = (await store.put("o/a", new Uint8Array([2]))).versionId;

    store.runLifecycle(T0 + 30 * DAY);
    expect(store.versionsOf("o/a").map((version) => version.fileId)).toEqual([second, first]);
    store.runLifecycle(T0 + 31 * DAY);
    expect(store.versionsOf("o/a").map((version) => version.fileId)).toEqual([second]);
    expect(store.download(first)).toBeNull();

    now = T0 + 31 * DAY;
    await store.hide("o/a");
    store.runLifecycle(T0 + 60 * DAY);
    expect(store.latest("o/a")?.action).toBe("hide");
    store.runLifecycle(T0 + 61 * DAY);
    // The version and then its marker, so nothing of the name is left.
    expect(store.versionsOf("o/a")).toEqual([]);
  });

  it("keeps a hidden version uploaded a moment ago until its 30-day lock ends", async () => {
    const store = new FakeStore({ now: () => T0 });
    await store.put("o/a", new Uint8Array([1]));
    await store.hide("o/a");

    store.runLifecycle(T0 + 29 * DAY);
    expect(store.versionsOf("o/a")).toHaveLength(2);
    store.runLifecycle(T0 + 30 * DAY);
    expect(store.versionsOf("o/a")).toEqual([]);
  });

  it("hides a snapshot 30 days after its upload and deletes it a day later", async () => {
    const store = new FakeStore({ now: () => T0 });
    await store.put("runs/20261218T000000Z.age", new Uint8Array([1]));

    store.runLifecycle(T0 + 29 * DAY);
    expect((await store.list("runs/")).size).toBe(1);
    store.runLifecycle(T0 + 30 * DAY);
    expect((await store.list("runs/")).size).toBe(0);
    expect(store.versionsOf("runs/20261218T000000Z.age").map((version) => version.action)).toEqual(["hide", "upload"]);
    store.runLifecycle(T0 + 31 * DAY);
    expect(store.versionsOf("runs/20261218T000000Z.age")).toEqual([]);
  });

  it("keeps the bucket in a folder that a new store reads back, and refuses a folder that holds something else", async () => {
    const dir = folder();
    const store = new FakeStore({ dir, now: () => T0 });
    const { versionId } = await store.put("o/a", new Uint8Array([7, 8, 9]));

    const again = new FakeStore({ dir });
    expect([...again.download(versionId)!]).toEqual([7, 8, 9]);
    expect([...(await again.list("o/")).keys()]).toEqual(["o/a"]);
    expect(JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8"))).toMatchObject({ format: "tuckaway-fake-b2", version: 1 });
    const second = (await again.put("o/a", new Uint8Array([1]))).versionId;
    expect(second).not.toBe(versionId);

    const other = folder();
    writeFileSync(path.join(other, "index.json"), JSON.stringify({ format: "something else", version: 1, versions: [] }));
    expect(() => new FakeStore({ dir: other })).toThrow();
  });
});
