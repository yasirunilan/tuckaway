import { describe, expect, it } from "vitest";

import { FakeCacheStorage } from "./fake-caches";
import { clearInbox, deleteEntry, fileKey, isHeld, isShareId, markOpened, MAX_AGE_MS, metaKey, pruneInbox, readEntry, SHARE_CACHE } from "./inbox";

const ID = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
const OTHER = "1c8e2b0d-3a5f-4d6e-9b7c-8a9b0c1d2e3f";
const NOW = 1_800_000_000_000;

const meta = (id: string, part: Record<string, unknown> = {}) => ({
  id,
  receivedAt: NOW,
  title: "",
  text: "https://example.com/",
  url: "",
  problem: null,
  fileType: null,
  fileSize: null,
  fileCount: 0,
  ...part,
});

async function withEntries(...entries: [string, Record<string, unknown>, Blob?][]) {
  const storage = new FakeCacheStorage();
  const cache = await storage.open(SHARE_CACHE);
  for (const [id, part, file] of entries) {
    await cache.put(metaKey(id), Response.json(meta(id, part)));
    if (file) await cache.put(fileKey(id), new Response(file));
  }
  return { storage, cache };
}

describe("reading a share", () => {
  it("returns its description and its file", async () => {
    const { storage } = await withEntries([ID, { fileCount: 1, fileType: "image/png", fileSize: 3 }, new Blob(["abc"])]);
    const entry = await readEntry(storage.asCacheStorage(), ID);
    expect(entry?.meta).toEqual(meta(ID, { fileCount: 1, fileType: "image/png", fileSize: 3 }));
    expect(await entry?.file?.text()).toBe("abc");
  });

  it.each([
    ["an id of another shape", "../x"],
    ["an id in capitals", ID.toUpperCase()],
    ["an id with nothing stored", OTHER],
  ])("returns nothing for %s", async (_what, id) => {
    const { storage } = await withEntries([ID, {}]);
    expect(await readEntry(storage.asCacheStorage(), id)).toBeNull();
  });

  it.each([
    ["a description for another id", { id: OTHER }],
    ["a problem the page does not know", { problem: "exploded" }],
    ["text over the worker's limit", { text: "a".repeat(100_001) }],
    ["a date that is not a number", { receivedAt: "yesterday" }],
  ])("returns nothing for %s", async (_what, part) => {
    const { storage } = await withEntries([ID, part]);
    expect(await readEntry(storage.asCacheStorage(), ID)).toBeNull();
  });

  it("returns nothing when there is no inbox", async () => {
    expect(await readEntry(new FakeCacheStorage().asCacheStorage(), ID)).toBeNull();
  });
});

describe("handling a share", () => {
  it("marks it as shown, keeping everything else", async () => {
    const { storage } = await withEntries([ID, {}]);
    const entry = (await readEntry(storage.asCacheStorage(), ID))!;
    await markOpened(storage.asCacheStorage(), entry.meta, NOW + 5);
    expect((await readEntry(storage.asCacheStorage(), ID))?.meta).toEqual({ ...meta(ID), openedAt: NOW + 5 });
  });

  it("deletes its description and its file, and nothing else", async () => {
    const { storage, cache } = await withEntries([ID, {}, new Blob(["a"])], [OTHER, {}]);
    expect(await isHeld(storage.asCacheStorage(), ID)).toBe(true);
    await deleteEntry(storage.asCacheStorage(), ID);
    expect(await isHeld(storage.asCacheStorage(), ID)).toBe(false);
    expect(cache.paths()).toEqual([metaKey(OTHER)]);
  });

  it("clears the whole inbox on sign-out", async () => {
    const { storage } = await withEntries([ID, {}], [OTHER, {}]);
    await clearInbox(storage.asCacheStorage());
    expect(await storage.keys()).toEqual([]);
  });
});

describe("pruning", () => {
  it("keeps the newest three that are under ten minutes old", async () => {
    const ids = ["a", "b", "c", "d"].map((letter) => `${letter.repeat(8)}-0000-4000-8000-000000000000`);
    const { storage, cache } = await withEntries(
      [ids[0], { receivedAt: NOW - 4000 }],
      [ids[1], { receivedAt: NOW - 3000 }, new Blob(["b"])],
      [ids[2], { receivedAt: NOW - 2000 }],
      [ids[3], { receivedAt: NOW - 1000 }],
      [ID, { receivedAt: NOW - MAX_AGE_MS - 1 }, new Blob(["old"])],
      [OTHER, { receivedAt: NOW + 1000 }],
    );
    await cache.put("/share/inbox/not-an-id/meta", new Response("x"));
    await pruneInbox(storage.asCacheStorage(), NOW);
    expect(cache.paths()).toEqual([fileKey(ids[1]), metaKey(ids[1]), metaKey(ids[2]), metaKey(ids[3])].sort());
  });

  it("makes no inbox where there was none", async () => {
    const storage = new FakeCacheStorage();
    await pruneInbox(storage.asCacheStorage(), NOW);
    expect(await storage.keys()).toEqual([]);
  });
});

describe("share ids", () => {
  it("are version 4 UUIDs in lower case, as crypto.randomUUID makes them", () => {
    expect(isShareId(crypto.randomUUID())).toBe(true);
    expect(isShareId(ID)).toBe(true);
    for (const value of [ID.toUpperCase(), `${ID}x`, "", null, 7, "00000000-0000-0000-0000-000000000000"]) expect(isShareId(value)).toBe(false);
  });
});
