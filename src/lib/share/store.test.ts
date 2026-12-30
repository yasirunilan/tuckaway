import { beforeEach, describe, expect, it } from "vitest";

import { FakeCache } from "./fake-caches";
import { allOf, FIRST, keepFor, type Kept, remember, REMEMBERED, SECOND } from "./fake-kept";
import { dropOthers, emptyAccount, forgetAccount, isAccountId, metaKey } from "./store";

// What signing out and in do to what a phone keeps to be saved later
// (USE-389). Cleaning by age and number is tested in inbox.test.ts and
// sw.test.ts.

const NOW = 1_800_000_000_000;
const HELD = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

let cache: FakeCache;
let first: Kept;
let second: Kept;
let nobody: Kept;
const asCache = () => cache as unknown as Cache;

beforeEach(async () => {
  cache = new FakeCache();
  first = await keepFor(cache, FIRST, NOW);
  second = await keepFor(cache, SECOND, NOW);
  nobody = await keepFor(cache, null, NOW);
  // A share that asks "Save or Discard" now, which names no account and is let go by its own rules.
  await cache.put(metaKey(HELD), Response.json({ id: HELD, receivedAt: NOW, text: "a made-up share" }));
});

const sorted = (...keys: string[]) => [...keys, metaKey(HELD)].sort();

// Whether it is over for certain changes nothing while an account is known.
describe.each([true, false])("a session that is over, for certain: %s", (over) => {
  it("empties the remembered account: its shares, their records, its items from home and that it was signed in here", async () => {
    await remember(cache, FIRST);
    await emptyAccount(asCache(), null, over);
    expect(cache.paths()).toEqual(sorted(...allOf(second)));
  });

  it("goes by the remembered account, not by the page's: a page left open may be another account's", async () => {
    await remember(cache, FIRST);
    await emptyAccount(asCache(), SECOND, over);
    expect(cache.paths()).toEqual(sorted(...allOf(second)));
  });

  it("goes by the page's account when the phone remembers none", async () => {
    await emptyAccount(asCache(), FIRST, over);
    expect(cache.paths()).toEqual(sorted(...allOf(second)));
  });

  it("takes what a phone remembers for none when it can't be read, and removes it", async () => {
    await cache.put(REMEMBERED, new Response("not JSON"));
    await emptyAccount(asCache(), FIRST, over);
    expect(cache.paths()).toEqual(sorted(...allOf(second)));
    await cache.put(REMEMBERED, Response.json({ account: "../first" }));
    await emptyAccount(asCache(), null, false);
    expect(cache.paths()).toEqual(sorted(...allOf(second)));
  });

  it("takes an account that isn't written as one for none", async () => {
    await cache.put(second.home, new Response("made up", { headers: { "x-tuckaway-account": SECOND.toUpperCase() } }));
    await emptyAccount(asCache(), FIRST, over);
    expect(cache.paths()).toEqual(sorted(...second.share, second.record));
  });
});

// As after "Sign in again", when the session ends before the phone remembers the account again.
describe("a session that is over, with no account known", () => {
  it("for certain: everything kept goes, whichever account it names, but the records that name one", async () => {
    await emptyAccount(asCache(), null, true);
    expect(cache.paths()).toEqual(sorted(first.record, second.record));
  });

  it("the same when what the phone remembers can't be read", async () => {
    await cache.put(REMEMBERED, new Response("not JSON"));
    await emptyAccount(asCache(), null, true);
    expect(cache.paths()).toEqual(sorted(first.record, second.record));
  });

  it("not for certain: only what names no account goes, because the same person may be coming back", async () => {
    await emptyAccount(asCache(), null, false);
    expect(cache.paths()).toEqual(sorted(...allOf(first), ...allOf(second)));
  });
});

describe("another account that signs in", () => {
  it("lets go of the first's shares and items from home, and of its being signed in, and keeps the records", async () => {
    await remember(cache, FIRST);
    await dropOthers(asCache(), SECOND);
    expect(cache.paths()).toEqual(sorted(first.record, nobody.record, ...allOf(second)));
  });

  it("then signs out, and the first's records stay", async () => {
    await dropOthers(asCache(), SECOND);
    await emptyAccount(asCache(), SECOND, true);
    expect(cache.paths()).toEqual(sorted(first.record));
  });

  it("the same account signed in again lets go of nothing of its own", async () => {
    await remember(cache, FIRST);
    await dropOthers(asCache(), FIRST);
    expect(cache.paths()).toEqual(sorted(REMEMBERED, ...allOf(first), second.record, nobody.record));
  });

  it("writes nothing", async () => {
    cache = new FakeCache();
    await dropOthers(asCache(), FIRST);
    expect(cache.paths()).toEqual([]);
  });
});

describe("the same person signing in again", () => {
  it("only stops remembering who was signed in", async () => {
    await remember(cache, FIRST);
    await forgetAccount(asCache());
    expect(cache.paths()).toEqual(sorted(...allOf(first), ...allOf(second), ...allOf(nobody)));
    // So the ended marker, set by a reply on the way, empties nobody's.
    await emptyAccount(asCache(), null, false);
    expect(cache.paths()).toEqual(sorted(...allOf(first), ...allOf(second)));
  });
});

describe("a share that asks \"Save or Discard\"", () => {
  it("is left alone by all three", async () => {
    await remember(cache, FIRST);
    await dropOthers(asCache(), SECOND);
    await emptyAccount(asCache(), null, true);
    await forgetAccount(asCache());
    await emptyAccount(asCache(), null, true);
    expect(cache.paths()).toContain(metaKey(HELD));
  });
});

describe("an account's id", () => {
  it("is a UUID in lower case and nothing else", () => {
    expect(isAccountId(FIRST)).toBe(true);
    for (const value of [undefined, null, 1, "", "account", FIRST.toUpperCase(), ` ${FIRST}`, `${FIRST}/x`, FIRST.replaceAll("-", ""), [FIRST]]) expect(isAccountId(value), String(value)).toBe(false);
  });
});
