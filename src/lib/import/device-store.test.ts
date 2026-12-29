import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearAllImportRecords, withStore } from "./device-store";
import { FakeIndexedDb } from "./fake-indexed-db";

// The store itself in a browser: tests/built/sign-out-empties.test.ts.

let device: FakeIndexedDb;

beforeEach(() => {
  device = new FakeIndexedDb();
  vi.stubGlobal("indexedDB", device.asFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("this device's import records", () => {
  it("are kept in one store, made the first time it is used", async () => {
    await withStore("readwrite", (store) => store.put({ importId: "a", made: "up" }));
    expect(await withStore("readonly", (store) => store.getAll())).toEqual([{ importId: "a", made: "up" }]);
    expect([...device.databases.keys()]).toEqual(["tuckaway-imports"]);
    // A browser refuses an older release a store that a newer version has opened.
    expect(new Set(device.versions)).toEqual(new Set([1]));
  });

  it("all go at once, whoever's", async () => {
    device.imports.set("a", { importId: "a" });
    device.imports.set("b", { importId: "b" });
    await clearAllImportRecords();
    expect(device.imports.size).toBe(0);
  });

  it("clearing never throws, with no store or with one that is refused", async () => {
    device.refusal = new Error("made up");
    await expect(clearAllImportRecords()).resolves.toBeUndefined();
    vi.stubGlobal("indexedDB", undefined);
    await expect(clearAllImportRecords()).resolves.toBeUndefined();
  });
});
