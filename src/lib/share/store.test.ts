import { beforeEach, describe, expect, it } from "vitest";

import { FakeCache } from "./fake-caches";
import { allOf, FIRST, holdFor, keepFor, keepRecord, keepShare, type Kept, leaveNote, NOTE, remember, REMEMBERED, SECOND, shareId, shareOf } from "./fake-kept";
import { dismissRecord, dropHeld, dropOthers, emptyAccount, forgetAccount, isAccountId, keepsShares, keptOf, metaKey, pruneShares, recordKey, shareState, takeNote } from "./store";

// What signing out and in do to what a phone keeps to be saved later
// (USE-389), and what home and Settings read of it (USE-402). Cleaning by age
// and number is tested in inbox.test.ts and sw.test.ts.

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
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

// USE-402.
describe("what is kept for an account", () => {
  const recordsOf = async (account: string) => [...(await keptOf(asCache(), account)).records.keys()].sort();
  const waitingFor = async (account: string) => (await keptOf(asCache(), account)).waiting;

  it("is its own shares and records, and never another's or no one's", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await keepRecord(cache, 3, SECOND, NOW);
    expect(await waitingFor(FIRST)).toBe(2);
    expect(await waitingFor(SECOND)).toBe(1);
    expect(await recordsOf(FIRST)).toEqual([first.record, recordKey(shareId(2))].map((key) => key.replace("/share/record/", "")).sort());
    expect(await recordsOf(SECOND)).toEqual([second.record, recordKey(shareId(3))].map((key) => key.replace("/share/record/", "")).sort());
    const other = "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f";
    expect(await keptOf(asCache(), other)).toEqual({ waiting: 0, records: new Map() });
  });

  it("counts a share once, with or without a file, and none that asks \"Save or Discard\", even one that names the account", async () => {
    await cache.put(metaKey(HELD), Response.json({ id: HELD, receivedAt: NOW, text: "a made-up share", account: FIRST }));
    expect(await waitingFor(FIRST)).toBe(1);
    await cache.delete(first.share[1]);
    expect(await waitingFor(FIRST)).toBe(0);
  });

  it("is gone with a sign-out, and all but the records with another account's sign-in", async () => {
    await dropOthers(asCache(), SECOND);
    expect(await waitingFor(FIRST)).toBe(0);
    expect(await recordsOf(FIRST)).toHaveLength(1);
    await emptyAccount(asCache(), FIRST, true);
    expect(await recordsOf(FIRST)).toEqual([]);
    expect(await waitingFor(SECOND)).toBe(1);
  });
});

describe("a line that is dismissed", () => {
  it("is marked in its record, with all else as it was", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { cause: "refused" });
    const before = await (await cache.match(recordKey(shareId(1))))!.json();
    await cache.put(recordKey(shareId(1)), Response.json({ ...before, somethingNewer: { made: "up" } }));
    await dismissRecord(asCache(), shareId(1));
    expect(await (await cache.match(recordKey(shareId(1))))!.json()).toEqual({ ...before, somethingNewer: { made: "up" }, dismissed: true });
  });

  it("writes nothing where there is no record, as after a sign-out, or one that can't be read", async () => {
    const paths = cache.paths();
    await dismissRecord(asCache(), shareId(1));
    expect(cache.paths()).toEqual(paths);
    await cache.put(recordKey(shareId(1)), new Response("not JSON"));
    await dismissRecord(asCache(), shareId(1));
    expect(await (await cache.match(recordKey(shareId(1))))!.text()).toBe("not JSON");
  });
});

describe("the record of a share", () => {
  const cleanings: [string, (now: number) => Promise<void>][] = [
    ["the cleaning at a page or a share", (now) => pruneShares(asCache(), () => now, 3, () => now)],
    ["the clearing at the sign-in page", (now) => dropHeld(asCache(), now)],
  ];

  it.each(cleanings)("goes once the time it is kept until has come, whoever's it is, whatever it says and however old its share: %s", async (_what, clean) => {
    const until = NOW + 6 * DAY;
    await keepRecord(cache, 1, FIRST, NOW, { until });
    await keepRecord(cache, 2, SECOND, NOW, { until, state: "saved", cause: null });
    await keepRecord(cache, 3, SECOND, NOW, { until, dismissed: true });
    await keepRecord(cache, 4, FIRST, NOW - 30 * DAY, { until });
    await keepRecord(cache, 5, FIRST, NOW, { until: until + 1 });
    const own = [1, 2, 3, 4, 5].map((n) => recordKey(shareId(n)));
    await clean(until - 1);
    expect(cache.paths()).toEqual(expect.arrayContaining(own));
    await clean(until);
    expect(cache.paths().filter((key) => own.includes(key))).toEqual([own[4]]);
  });

  it.each(cleanings)("stays when it says no time that this version knows: %s", async (_what, clean) => {
    await cache.put(recordKey(shareId(1)), Response.json({ account: FIRST, made: "up" }));
    await cache.put(recordKey(shareId(2)), Response.json({ account: FIRST, until: "tomorrow" }));
    await cache.put(recordKey(shareId(3)), Response.json({ account: FIRST, sharedAt: NOW }));
    await clean(NOW + 700 * DAY);
    expect(cache.paths()).toEqual(expect.arrayContaining([1, 2, 3].map((n) => recordKey(shareId(n)))));
  });
});

describe("an account's id", () => {
  it("is a UUID in lower case and nothing else", () => {
    expect(isAccountId(FIRST)).toBe(true);
    for (const value of [undefined, null, 1, "", "account", FIRST.toUpperCase(), ` ${FIRST}`, `${FIRST}/x`, FIRST.replaceAll("-", ""), [FIRST]]) expect(isAccountId(value), String(value)).toBe(false);
  });
});

// USE-403: what the sign-in pages read, which are drawn for no account.
describe("one share, by its id", () => {
  it("is kept, held or gone, whosever it is", async () => {
    expect(await shareState(asCache(), shareOf(FIRST))).toBe("kept");
    expect(await shareState(asCache(), shareOf(SECOND))).toBe("kept");
    expect(await shareState(asCache(), HELD)).toBe("held");
    expect(await shareState(asCache(), "5fab4d3f-7e91-4ba2-9fb0-2e3f4a5b6c7d")).toBe("gone");
  });

  it("can't be told from a description that can't be read, and is held when it doesn't say that it waits", async () => {
    for (const stored of ["not JSON", "null", '"a made-up note"', "7"]) {
      await cache.put(metaKey(HELD), new Response(stored));
      expect(await shareState(asCache(), HELD)).toBe("unknown");
    }
    await cache.put(metaKey(HELD), Response.json({ waitingSince: null }));
    expect(await shareState(asCache(), HELD)).toBe("held");
  });

  it("is told from its description alone: the file is never read", async () => {
    const asked: string[] = [];
    const watched = { match: async (key: string) => (asked.push(key), cache.match(key)) } as unknown as Cache;
    await shareState(watched, shareOf(FIRST));
    expect(asked).toEqual([metaKey(shareOf(FIRST))]);
  });
});

describe("whether a phone keeps any share", () => {
  beforeEach(() => cache.entries.clear());

  it("is no with none, and with only what it already has today: shares that ask, items from home and who is signed in", async () => {
    expect(await keepsShares(asCache())).toBe(false);
    await holdFor(cache, HELD, NOW);
    await remember(cache, FIRST);
    await cache.put(first.home, new Response("a made-up note"));
    expect(await keepsShares(asCache())).toBe(false);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["a kept share", () => cache.put(first.share[1], Response.json({ waitingSince: NOW }))],
    ["the record of one", () => cache.put(first.record, Response.json({}))],
    ["a sign-out's note", () => leaveNote(cache, { count: 0, why: "ended" })],
  ])("is yes with %s, beside the others", async (_what, put) => {
    await holdFor(cache, HELD, NOW);
    await put();
    expect(await keepsShares(asCache())).toBe(true);
  });
});

describe("a sign-out's note", () => {
  const note = { count: 2, why: "ended" };

  it("is read once, and nothing else goes with it", async () => {
    const before = cache.paths();
    await leaveNote(cache, note);
    expect(await takeNote(asCache())).toEqual(note);
    expect(await takeNote(asCache())).toBeNull();
    expect(cache.paths()).toEqual(before);
  });

  it("goes to one of two pages that ask at the same moment", async () => {
    await leaveNote(cache, note);
    const both = await Promise.all([takeNote(asCache()), takeNote(asCache())]);
    expect(both.filter((found) => found !== null)).toEqual([note]);
  });

  it("goes once someone is signed in, also the same account, and stays at everything else", async () => {
    await leaveNote(cache, note);
    await emptyAccount(asCache(), FIRST, true);
    await forgetAccount(asCache());
    expect(cache.paths()).toContain(NOTE);
    await remember(cache, FIRST);
    await dropOthers(asCache(), FIRST);
    expect(cache.paths()).not.toContain(NOTE);
  });
});
