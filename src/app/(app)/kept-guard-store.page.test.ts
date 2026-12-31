import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SESSION_ENDED_COOKIE } from "@/lib/auth/marker-cookies";
import { FakeIndexedDb } from "@/lib/import/fake-indexed-db";
import { type FakeCache, FakeCacheStorage } from "@/lib/share/fake-caches";
import { allOf, FIRST, keepFor, type Kept, remember, REMEMBERED, SECOND } from "@/lib/share/fake-kept";
import { forgetSignedIn } from "@/lib/share/sign-out";
import { SHARE_CACHE } from "@/lib/share/store";

import { KeptGuard } from "./kept-guard";

// What a page drawn for an account leaves on this phone, in a browser with no
// share worker, so the page does the work by itself (USE-389). With a worker:
// src/lib/share/sw.test.ts, and tests/built/sign-out-empties.test.ts.

let device: FakeIndexedDb;
let cache: FakeCache;
let first: Kept;
let second: Kept;

beforeEach(async () => {
  const storage = new FakeCacheStorage();
  device = new FakeIndexedDb();
  cache = await storage.open(SHARE_CACHE);
  first = await keepFor(cache, FIRST, Date.now());
  second = await keepFor(cache, SECOND, Date.now());
  await remember(cache, FIRST);
  device.imports.set("a", { importId: "a" });
  vi.stubGlobal("caches", storage);
  vi.stubGlobal("indexedDB", device.asFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = `${SESSION_ENDED_COOKIE}=; Path=/; Max-Age=0`;
});

const mark = (value = "1") => (document.cookie = `${SESSION_ENDED_COOKIE}=${value}; Path=/`);

async function drawnFor(account: string) {
  render(createElement(KeptGuard, { account: Promise.resolve(account) }));
  await act(async () => {});
}

it("with a marker there, the account's own things go before the marker does", async () => {
  mark();
  await drawnFor(FIRST);
  await vi.waitFor(() => expect(document.cookie).toBe(""));
  expect(cache.paths()).toEqual([REMEMBERED, second.record].sort());
  expect(device.imports.size).toBe(0);
});

it("with a marker there after \"Sign in again\", which forgets the account, nothing of the account's goes", async () => {
  await forgetSignedIn();
  mark();
  await drawnFor(FIRST);
  await vi.waitFor(() => expect(document.cookie).toBe(""));
  expect(cache.paths()).toEqual([REMEMBERED, ...allOf(first), second.record].sort());
});

it("with the sign-out marker there instead, as when another tab was signed out meanwhile, everything goes but the records", async () => {
  await forgetSignedIn();
  mark("out");
  await drawnFor(FIRST);
  await vi.waitFor(() => expect(document.cookie).toBe(""));
  expect(cache.paths()).toEqual([REMEMBERED, first.record, second.record].sort());
});

it("on a phone with no store of ours yet, and a worker that is still being installed, the account is remembered", async () => {
  await caches.delete(SHARE_CACHE);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { serviceWorker: { getRegistration: async () => ({ active: null }) } }));
  await drawnFor(FIRST);
  await vi.waitFor(async () => expect(await caches.has(SHARE_CACHE)).toBe(true));
  await vi.waitFor(async () => expect(((await caches.open(SHARE_CACHE)) as unknown as FakeCache).paths()).toEqual([REMEMBERED]));
});

it("with no marker there, only the other account's things go", async () => {
  await drawnFor(FIRST);
  await vi.waitFor(() => expect(cache.paths()).toEqual([REMEMBERED, ...allOf(first), second.record].sort()));
  expect(device.imports.size).toBe(1);
});
