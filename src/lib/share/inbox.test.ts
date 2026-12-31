import { describe, expect, it } from "vitest";

import { breakFile, FakeCacheStorage } from "./fake-caches";
import { clearInbox, deleteEntry, fileKey, isHeld, isShareId, markOpened, MAX_AGE_MS, MAX_AHEAD_MS, metaKey, pruneInbox, readEntry, SHARE_CACHE } from "./inbox";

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

  it("returns nothing for a picture whose file isn't there, whatever words came with it, and leaves its description", async () => {
    const { storage, cache } = await withEntries([ID, { text: "shot.png", fileCount: 1, fileType: "image/png", fileSize: 3 }]);
    expect(await readEntry(storage.asCacheStorage(), ID)).toBeNull();
    expect(cache.paths()).toEqual([metaKey(ID)]);
  });

  it("reads a picture at once, so that a save doesn't need the stored file any more, and keeps its type (USE-404)", async () => {
    const { storage, cache } = await withEntries([ID, { fileCount: 1, fileType: "image/png", fileSize: 3 }, new Blob(["abc"], { type: "image/png" })]);
    const stored = (await cache.match(fileKey(ID)))!;
    const blob = await stored.blob();
    let reads = 0;
    const read = blob.arrayBuffer.bind(blob);
    Object.assign(blob, { arrayBuffer: () => ((reads += 1), read()) });
    const match = cache.match.bind(cache);
    cache.match = async (key) => (key === fileKey(ID) ? Object.assign(new Response(), { blob: async () => blob }) : match(key));
    const file = (await readEntry(storage.asCacheStorage(), ID))!.file!;
    expect(reads).toBe(1);
    expect(file).not.toBe(blob);
    expect(file.type).toBe("image/png");
    expect(await file.text()).toBe("abc");
    expect(reads).toBe(1);
  });

  it("returns nothing for a picture that can't be read, and leaves what is stored to its ten minutes (USE-404)", async () => {
    const { storage, cache } = await withEntries([ID, { fileCount: 1, fileType: "image/png", fileSize: 3 }, new Blob(["abc"])]);
    breakFile(cache, fileKey(ID));
    expect(await readEntry(storage.asCacheStorage(), ID)).toBeNull();
    expect(cache.paths()).toEqual([metaKey(ID), fileKey(ID)].sort());
  });

  it("returns a refused picture, whose file was never stored, so the page can say why", async () => {
    const refused = { problem: "too_large", fileCount: 1, fileType: "image/png", fileSize: 60_000_000 };
    const { storage } = await withEntries([ID, refused]);
    expect(await readEntry(storage.asCacheStorage(), ID)).toEqual({ meta: meta(ID, refused), file: null });
  });

  it("returns nothing when there is no inbox", async () => {
    expect(await readEntry(new FakeCacheStorage().asCacheStorage(), ID)).toBeNull();
  });
});

describe("handling a share", () => {
  it("marks it as shown, keeping everything else", async () => {
    const { storage } = await withEntries([ID, {}]);
    await markOpened(storage.asCacheStorage(), ID, NOW + 5, false);
    expect((await readEntry(storage.asCacheStorage(), ID))?.meta).toEqual({ ...meta(ID), openedAt: NOW + 5 });
  });

  it("writes whether it was to be saved without asking, once: a later look never changes that (USE-404)", async () => {
    const { storage, cache } = await withEntries([ID, {}], [OTHER, {}]);
    const autoSave = async (id: string) => (await (await cache.match(metaKey(id)))!.json()).autoSave;
    await markOpened(storage.asCacheStorage(), ID, NOW + 5, false);
    await markOpened(storage.asCacheStorage(), ID, NOW + 6, true);
    expect(await autoSave(ID)).toBe(false);
    await markOpened(storage.asCacheStorage(), OTHER, NOW + 5, true);
    await markOpened(storage.asCacheStorage(), OTHER, NOW + 6, false);
    expect(await autoSave(OTHER)).toBe(true);
  });

  it("doesn't bring back a share that went at a sign-out just before it is marked", async () => {
    const { storage, cache } = await withEntries([ID, {}]);
    await clearInbox(storage.asCacheStorage(), NOW);
    await markOpened(storage.asCacheStorage(), ID, NOW + 5, true);
    expect(cache.paths()).toEqual([]);
  });

  it("deletes its description and its file, and nothing else", async () => {
    const { storage, cache } = await withEntries([ID, {}, new Blob(["a"])], [OTHER, {}]);
    expect(await isHeld(storage.asCacheStorage(), ID)).toBe(true);
    await deleteEntry(storage.asCacheStorage(), ID);
    expect(await isHeld(storage.asCacheStorage(), ID)).toBe(false);
    expect(cache.paths()).toEqual([metaKey(OTHER)]);
  });

  it("clears everything held on sign-out: old, new, unreadable, and what is no share", async () => {
    const { storage, cache } = await withEntries([ID, {}, new Blob(["a"])], [OTHER, { receivedAt: NOW - 100 * MAX_AGE_MS }]);
    const unreadable = "4f5b3c2e-6d80-4a91-8eaf-1d2e3f4a5b6c";
    await cache.put(metaKey(unreadable), new Response("no JSON"));
    await cache.put("/share/inbox/not-an-id/meta", new Response("x"));
    await clearInbox(storage.asCacheStorage(), NOW);
    expect(cache.paths()).toEqual([]);
  });

  it("makes no inbox on sign-out where there was none", async () => {
    const storage = new FakeCacheStorage();
    await clearInbox(storage.asCacheStorage(), NOW);
    expect(await storage.keys()).toEqual([]);
  });
});

// USE-388, USE-404: also one that a version after this one keeps in its own way.
describe("a share kept to be saved later", () => {
  const KEPT = "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40";

  async function withKept(kept: Record<string, unknown>) {
    const held = ["a", "b", "c", "d"].map((letter, i) => [`${letter.repeat(8)}-0000-4000-8000-000000000000`, { receivedAt: NOW - (4 - i) * 1000 }] as [string, Record<string, unknown>]);
    const { storage, cache } = await withEntries([ID, { receivedAt: NOW - MAX_AGE_MS - 1 }, new Blob(["old"])], ...held);
    await cache.put(metaKey(KEPT), Response.json(kept));
    await cache.put(fileKey(KEPT), new Response("a made-up picture"));
    await cache.put(`/share/record/${KEPT}`, Response.json({ made: "up" }));
    await cache.put("/share/state/account", Response.json({ made: "up" }));
    return { storage, cache, keys: [fileKey(KEPT), metaKey(KEPT), `/share/record/${KEPT}`, "/share/state/account"], newest: held.slice(1).map(([id]) => metaKey(id)) };
  }

  // The second is described in a way this version's own schema refuses.
  const KINDS: [string, Record<string, unknown>][] = [
    ["described as today", meta(KEPT, { receivedAt: NOW - 100 * MAX_AGE_MS, waitingSince: NOW - 100 * MAX_AGE_MS })],
    ["described as this version can't read", { waitingSince: "a made-up form", receivedAt: null }],
  ];

  it.each(KINDS)("is left alone by a page's cleaning, with its record and the remembered account (%s)", async (_what, kept) => {
    const { storage, cache, keys, newest } = await withKept(kept);
    await pruneInbox(storage.asCacheStorage(), () => NOW);
    // The three newest held shares stay beside it, and the rest go.
    expect(cache.paths()).toEqual([...keys, ...newest].sort());
  });

  it.each(KINDS)("is left alone when the sign-in page clears the held shares (%s)", async (_what, kept) => {
    const { storage, cache, keys } = await withKept(kept);
    await clearInbox(storage.asCacheStorage(), NOW);
    expect(cache.paths()).toEqual(keys);
  });

  it("stays kept when the share page has shown it, with what this version doesn't know", async () => {
    const kept = meta(KEPT, { receivedAt: NOW - 100 * MAX_AGE_MS, waitingSince: NOW - 100 * MAX_AGE_MS, unknown: { made: "up" } });
    const { storage, cache, keys, newest } = await withKept(kept);
    await markOpened(storage.asCacheStorage(), KEPT, NOW, true);
    expect(await (await cache.match(metaKey(KEPT)))!.json()).toEqual({ ...kept, openedAt: NOW });
    await pruneInbox(storage.asCacheStorage(), () => NOW);
    expect(cache.paths()).toEqual([...keys, ...newest].sort());
  });
});

// A later version keeps what was added on home and couldn't be saved in the
// same cache (USE-374, planned). Each entry says until when.
describe("an item from home that waits to be saved", () => {
  const AT_HOME = "5a6c4d3f-7e91-4ba2-8fb0-2e3f4a5b6c7d";
  const key = `/share/home/${AT_HOME}/item`;
  const until = (value: string | null) => new Response("a made-up item", { headers: value === null ? {} : { "x-tuckaway-until": value } });
  const CLEANINGS: [string, (storage: CacheStorage, now: number) => Promise<void>][] = [
    ["a page's cleaning", (storage, now) => pruneInbox(storage, () => now)],
    ["the sign-in page's", clearInbox],
  ];

  it.each(CLEANINGS)("stays through %s until its time, and goes after it", async (_what, clean) => {
    const { storage, cache } = await withEntries();
    await cache.put(key, until(String(NOW + 1000)));
    await clean(storage.asCacheStorage(), NOW);
    await clean(storage.asCacheStorage(), NOW + 999);
    expect(cache.paths()).toEqual([key]);
    expect(await (await cache.match(key))!.text()).toBe("a made-up item");
    await clean(storage.asCacheStorage(), NOW + 1000);
    expect(cache.paths()).toEqual([]);
  });

  it.each(CLEANINGS.flatMap(([what, clean]) => [null, "", "tomorrow", "Infinity"].map((value) => [what, value, clean] as const)))("goes at once in %s with no time that can be read (%j)", async (_what, value, clean) => {
    const { storage, cache } = await withEntries();
    await cache.put(key, until(value));
    await clean(storage.asCacheStorage(), NOW);
    expect(cache.paths()).toEqual([]);
  });

  it("doesn't count among the three shares", async () => {
    const ids = ["a", "b", "c"].map((letter) => `${letter.repeat(8)}-0000-4000-8000-000000000000`);
    const { storage, cache } = await withEntries(...ids.map((id) => [id, {}] as [string, Record<string, unknown>]));
    await cache.put(key, until(String(NOW + 1000)));
    await pruneInbox(storage.asCacheStorage(), () => NOW);
    expect(cache.paths()).toEqual([key, ...ids.map(metaKey)]);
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
      [OTHER, { receivedAt: NOW + MAX_AHEAD_MS + 1 }],
    );
    await cache.put("/share/inbox/not-an-id/meta", new Response("x"));
    await pruneInbox(storage.asCacheStorage(), () => NOW);
    expect(cache.paths()).toEqual([fileKey(ids[1]), metaKey(ids[1]), metaKey(ids[2]), metaKey(ids[3])].sort());
  });

  // The phone's clock may have been put right since the share arrived.
  it("keeps a share dated up to a minute ahead", async () => {
    const { storage, cache } = await withEntries([ID, { receivedAt: NOW + MAX_AHEAD_MS }]);
    await pruneInbox(storage.asCacheStorage(), () => NOW);
    expect(cache.paths()).toEqual([metaKey(ID)]);
  });

  it("makes no inbox where there was none", async () => {
    const storage = new FakeCacheStorage();
    await pruneInbox(storage.asCacheStorage(), () => NOW);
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
