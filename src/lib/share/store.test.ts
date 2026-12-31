import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Choose, EVERY_ORDER, inEveryOrder } from "./every-order";
import { FakeCache } from "./fake-caches";
import { allOf, FIRST, holdFor, keepFor, keepRecord, keepShare, type Kept, leaveNote, NOTE, notesOf, pathsOf, remember, REMEMBERED, SECOND, shareId, shareOf } from "./fake-kept";
import {
  describeShare,
  dismissRecord,
  drop,
  dropHeld,
  emptyAccount,
  ENDED_FOR_MS,
  endOverdue,
  finishShare,
  forgetAccount,
  isAccountId,
  keepsShares,
  KEPT_FOR_MS,
  keptOf,
  keptShares,
  MAX_AGE_MS,
  MAX_AHEAD_MS,
  MAX_KEPT,
  mayBeTidied,
  metaKey,
  pruneShares,
  readShare,
  recordKey,
  rememberedAccount,
  shareNow,
  type ShareEnd,
  shareState,
  signedIn,
  type SignOutReason,
  takeNote,
  waitingFor,
} from "./store";

// What signing out and in do to what a phone keeps to be saved later
// (USE-389), what home and Settings read of it (USE-402), and how a share that
// waits is kept and ends (USE-404). Cleaning by age and number is tested in
// inbox.test.ts and sw.test.ts.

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
const stored = async (key: string) => (await cache.match(key))?.json();

// Why it is over changes nothing of what goes while an account is known, only the note.
describe.each<SignOutReason>(["signed_out", "ended", "stopped", "deleted"])("a session that is over: %s", (why) => {
  const left = (...keys: string[]) => sorted(...keys, ...(why === "deleted" ? [] : [NOTE]));

  it("empties the remembered account: its shares, their records, its items from home and that it was signed in here", async () => {
    await remember(cache, FIRST);
    await emptyAccount(asCache(), null, why, NOW);
    expect(pathsOf(cache)).toEqual(left(...allOf(second)));
  });

  it("goes by the remembered account, not by the page's: a page left open may be another account's", async () => {
    await remember(cache, FIRST);
    await emptyAccount(asCache(), SECOND, why, NOW);
    expect(pathsOf(cache)).toEqual(left(...allOf(second)));
  });

  it("goes by the page's account when the phone remembers none", async () => {
    await emptyAccount(asCache(), FIRST, why, NOW);
    expect(pathsOf(cache)).toEqual(left(...allOf(second)));
  });

  it("takes what a phone remembers for none when it can't be read, and removes it", async () => {
    await cache.put(REMEMBERED, new Response("not JSON"));
    await emptyAccount(asCache(), FIRST, why, NOW);
    expect(pathsOf(cache)).toEqual(left(...allOf(second)));
    await cache.put(REMEMBERED, Response.json({ account: "../first" }));
    await emptyAccount(asCache(), null, "ended", NOW);
    expect(pathsOf(cache)).toEqual(left(...allOf(second)));
  });

  it("takes an account that isn't written as one for none", async () => {
    await cache.put(second.home, new Response("made up", { headers: { "x-tuckaway-account": SECOND.toUpperCase() } }));
    await emptyAccount(asCache(), FIRST, why, NOW);
    expect(pathsOf(cache)).toEqual(left(...second.share, second.record));
  });
});

// As after "Sign in again", when the session ends before the phone remembers the account again.
describe("a session that is over, with no account known", () => {
  it.each<SignOutReason>(["signed_out", "stopped", "deleted"])("for certain (%s): everything kept goes, whichever account it names, but the records that name one, and no note is left", async (why) => {
    await emptyAccount(asCache(), null, why, NOW);
    expect(cache.paths()).toEqual(sorted(first.record, second.record));
  });

  it("the same when what the phone remembers can't be read", async () => {
    await cache.put(REMEMBERED, new Response("not JSON"));
    await emptyAccount(asCache(), null, "signed_out", NOW);
    expect(cache.paths()).toEqual(sorted(first.record, second.record));
  });

  it("not for certain: only what names no account goes, because the same person may be coming back", async () => {
    await emptyAccount(asCache(), null, "ended", NOW);
    expect(cache.paths()).toEqual(sorted(...allOf(first), ...allOf(second)));
  });
});

describe("another account that signs in", () => {
  it("lets go of the first's shares and items from home, and keeps the records", async () => {
    await remember(cache, FIRST);
    await signedIn(asCache(), SECOND, NOW);
    expect(cache.paths()).toEqual(sorted(REMEMBERED, first.record, nobody.record, ...allOf(second)));
    expect(await stored(REMEMBERED)).toEqual({ account: SECOND });
  });

  it("then signs out, and the first's records stay", async () => {
    await signedIn(asCache(), SECOND, NOW);
    await emptyAccount(asCache(), SECOND, "deleted", NOW);
    expect(cache.paths()).toEqual(sorted(first.record));
  });

  it("the same account signed in again lets go of nothing of its own", async () => {
    await remember(cache, FIRST);
    await signedIn(asCache(), FIRST, NOW);
    expect(cache.paths()).toEqual(sorted(REMEMBERED, ...allOf(first), second.record, nobody.record));
  });

  it("is all that is written on a phone that keeps nothing", async () => {
    cache = new FakeCache();
    await signedIn(asCache(), FIRST, NOW);
    expect(cache.paths()).toEqual([REMEMBERED]);
    expect(await rememberedAccount(asCache())).toBe(FIRST);
  });

  // USE-404: so that its own account can be told, on this phone, that they were never saved.
  it("ends each of the first's shares that still waited, for 7 days from now, and nothing shared is left", async () => {
    cache = new FakeCache();
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await keepShare(cache, 2, SECOND, NOW);
    await signedIn(asCache(), SECOND, NOW);
    expect(cache.paths()).toEqual([metaKey(shareId(2)), recordKey(shareId(1)), REMEMBERED].sort());
    expect(await stored(recordKey(shareId(1)))).toEqual({ id: shareId(1), account: FIRST, kind: "note", sharedAt: NOW - 1000, state: "ended", cause: "account_changed", until: NOW + 7 * DAY, dismissed: false });
  });
});

describe("the same person signing in again", () => {
  it("only stops remembering who was signed in", async () => {
    await remember(cache, FIRST);
    await forgetAccount(asCache());
    expect(cache.paths()).toEqual(sorted(...allOf(first), ...allOf(second), ...allOf(nobody)));
    // So the ended marker, set by a reply on the way, empties nobody's.
    await emptyAccount(asCache(), null, "ended", NOW);
    expect(cache.paths()).toEqual(sorted(...allOf(first), ...allOf(second)));
  });
});

describe("a share that asks \"Save or Discard\"", () => {
  it("is left alone by all three", async () => {
    await remember(cache, FIRST);
    await signedIn(asCache(), SECOND, NOW);
    await emptyAccount(asCache(), null, "signed_out", NOW);
    await forgetAccount(asCache());
    await emptyAccount(asCache(), null, "stopped", NOW);
    expect(cache.paths()).toContain(metaKey(HELD));
  });
});

// USE-402.
describe("what is kept for an account", () => {
  const recordsOf = async (account: string) => [...(await keptOf(asCache(), account)).records.keys()].sort();
  const howMany = async (account: string) => (await keptOf(asCache(), account)).waiting;

  it("is its own shares and records, and never another's or no one's", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await keepRecord(cache, 3, SECOND, NOW);
    expect(await howMany(FIRST)).toBe(2);
    expect(await howMany(SECOND)).toBe(1);
    expect(await recordsOf(FIRST)).toEqual([first.record, recordKey(shareId(2))].map((key) => key.replace("/share/record/", "")).sort());
    expect(await recordsOf(SECOND)).toEqual([second.record, recordKey(shareId(3))].map((key) => key.replace("/share/record/", "")).sort());
    const other = "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f";
    expect(await keptOf(asCache(), other)).toEqual({ waiting: 0, records: new Map() });
  });

  it("counts a share once, with or without a file, and none that asks \"Save or Discard\", even one that names the account", async () => {
    await cache.put(metaKey(HELD), Response.json({ id: HELD, receivedAt: NOW, text: "a made-up share", account: FIRST }));
    expect(await howMany(FIRST)).toBe(1);
    await cache.delete(first.share[1]);
    expect(await howMany(FIRST)).toBe(0);
  });

  it("is gone with a sign-out, and all but the records with another account's sign-in", async () => {
    await signedIn(asCache(), SECOND, NOW);
    expect(await howMany(FIRST)).toBe(0);
    expect(await recordsOf(FIRST)).toHaveLength(1);
    await forgetAccount(asCache());
    await emptyAccount(asCache(), FIRST, "ended", NOW);
    expect(await recordsOf(FIRST)).toEqual([]);
    expect(await howMany(SECOND)).toBe(1);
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

  it("is what several say together: their counts, and the strongest reason, whichever was left last", async () => {
    for (const [last, ...others] of [["ended", "stopped", "signed_out"], ["signed_out", "ended", "stopped"], ["stopped", "signed_out", "ended"]]) {
      for (const [n, why] of [...others, last].entries()) await leaveNote(cache, { count: n + 1, why });
      expect(await takeNote(asCache()), `${last} last`).toEqual({ count: 6, why: "stopped" });
      expect(await notesOf(cache)).toEqual([]);
    }
  });

  it.each(["not JSON", "null", '{"count":"4","why":"ended"}', '{"why":"stopped"}', '{"count":4}', '{"count":4,"why":"made up"}'])("doesn't count one that can't be read, which goes too: %s", async (unknown) => {
    await leaveNote(cache, unknown);
    expect(await takeNote(asCache())).toBeNull();
    expect(pathsOf(cache)).not.toContain(NOTE);
    for (const each of [unknown, note, unknown]) await leaveNote(cache, each);
    expect(await takeNote(asCache())).toEqual(note);
    expect(pathsOf(cache)).not.toContain(NOTE);
  });

  it("goes once someone is signed in, also the same account, with every other, and stays at everything else", async () => {
    await leaveNote(cache, note);
    await leaveNote(cache, note);
    await emptyAccount(asCache(), FIRST, "ended", NOW);
    await forgetAccount(asCache());
    expect(pathsOf(cache)).toContain(NOTE);
    await remember(cache, FIRST);
    await signedIn(asCache(), FIRST, NOW);
    expect(pathsOf(cache)).not.toContain(NOTE);
  });
});

// USE-404: what the sign-in page is left to say.
describe("the note that a sign-out leaves", () => {
  beforeEach(async () => {
    cache = new FakeCache();
    await remember(cache, FIRST);
  });

  const empty = (why: SignOutReason, page: string | null = null) => emptyAccount(asCache(), page, why, NOW);

  /** Three that weren't saved, one that was, and one of another account. */
  async function keepSome() {
    await keepShare(cache, 1, FIRST, NOW);
    await keepShare(cache, 2, FIRST, NOW);
    await keepRecord(cache, 3, FIRST, NOW);
    await keepRecord(cache, 4, FIRST, NOW, { state: "saved", cause: null });
    await keepShare(cache, 5, SECOND, NOW);
    await keepRecord(cache, 6, SECOND, NOW);
  }

  it.each<SignOutReason>(["signed_out", "ended", "stopped"])("says how many shares of the account went unsaved, and why: %s", async (why) => {
    await keepSome();
    await empty(why);
    expect(await notesOf(cache)).toEqual([{ count: 3, why }]);
  });

  it.each<[SignOutReason, unknown[]]>([
    ["signed_out", []],
    ["ended", [{ count: 0, why: "ended" }]],
    ["stopped", [{ count: 0, why: "stopped" }]],
    ["deleted", []],
  ])("with nothing unsaved, is left only for one who didn't sign out here: %s", async (why, notes) => {
    await keepRecord(cache, 1, FIRST, NOW, { state: "saved", cause: null });
    await empty(why);
    expect(await notesOf(cache)).toEqual(notes);
  });

  it("isn't left after a deletion, and every one that is there goes", async () => {
    await keepSome();
    await leaveNote(cache, { count: 1, why: "ended" });
    await leaveNote(cache, { count: 0, why: "ended" });
    await empty("deleted");
    expect(await notesOf(cache)).toEqual([]);
  });

  it.each<SignOutReason>(["signed_out", "ended", "stopped", "deleted"])("isn't left when nothing says whose session it was: %s", async (why) => {
    await cache.delete(REMEMBERED);
    await keepSome();
    await empty(why);
    expect(await notesOf(cache)).toEqual([]);
  });

  it("goes by the page's account when the phone remembers none", async () => {
    await cache.delete(REMEMBERED);
    await keepSome();
    await empty("ended", SECOND);
    expect(await notesOf(cache)).toEqual([{ count: 2, why: "ended" }]);
  });

  it("is there before the phone forgets whose session it was: a worker stopped in between has left it, and the next emptying couldn't", async () => {
    await keepSome();
    const notesThen: unknown[][] = [];
    const remove = cache.delete.bind(cache);
    vi.spyOn(cache, "delete").mockImplementation(async (key) => {
      if (key === REMEMBERED) notesThen.push(await notesOf(cache));
      return remove(key);
    });
    await empty("ended");
    expect(notesThen).toEqual([[{ count: 3, why: "ended" }]]);
    expect(await stored(REMEMBERED)).toBeUndefined();
  });

  it("counts no line that was dismissed, none whose item was saved and deleted since, and none whose time is up", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { dismissed: true });
    await keepRecord(cache, 2, FIRST, NOW, { cause: "deleted" });
    await keepRecord(cache, 3, FIRST, NOW, { until: NOW });
    await keepRecord(cache, 4, FIRST, NOW, { until: NOW + 1 });
    await empty("ended");
    expect(await notesOf(cache)).toEqual([{ count: 1, why: "ended" }]);
  });

  it("counts a share that has its record already once, by what the record says", async () => {
    for (const [n, state] of [[1, "saved"], [2, "ended"]] as const) {
      await keepShare(cache, n, FIRST, NOW);
      await keepRecord(cache, n, FIRST, NOW, { state, cause: state === "saved" ? null : "refused" });
    }
    await empty("ended");
    expect(await notesOf(cache)).toEqual([{ count: 1, why: "ended" }]);
    expect(pathsOf(cache)).toEqual([NOTE]);
  });

  it("goes by the record also when that is found before the share", async () => {
    for (const [n, state] of [[1, "saved"], [2, "ended"]] as const) {
      await keepRecord(cache, n, FIRST, NOW, { state, cause: state === "saved" ? null : "refused" });
      await keepShare(cache, n, FIRST, NOW);
    }
    await empty("ended");
    expect(await notesOf(cache)).toEqual([{ count: 1, why: "ended" }]);
    expect(pathsOf(cache)).toEqual([NOTE]);
  });

  it("says it for two emptyings together, whichever comes first: their counts, and the stronger reason", async () => {
    for (const [one, other, why] of [["stopped", "ended", "stopped"], ["ended", "stopped", "stopped"], ["signed_out", "ended", "ended"], ["ended", "signed_out", "ended"]] as const) {
      cache = new FakeCache();
      await keepShare(cache, 1, FIRST, NOW);
      await empty(one, FIRST);
      await keepShare(cache, 2, FIRST, NOW);
      await empty(other, FIRST);
      expect(await takeNote(asCache()), `${one}, ${other}`).toEqual({ count: 2, why });
    }
  });

  it("says each share once when the worker and a page empty the phone at the same moment", async () => {
    await keepSome();
    await Promise.all([empty("ended"), empty("ended", FIRST)]);
    expect(await takeNote(asCache())).toEqual({ count: 3, why: "ended" });
  });

  it("isn't needed for the phone to forget who was signed in: with nothing more to be written, as on a full phone, the shares and the account are gone", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    const full = new DOMException("made up", "QuotaExceededError");
    const put = vi.spyOn(cache, "put").mockRejectedValue(full);
    await expect(empty("ended")).rejects.toBe(full);
    expect(put).toHaveBeenCalledTimes(1);
    expect(cache.paths()).toEqual([]);
  });

  describe("with the phone emptied twice at the same moment, in every order of their steps", EVERY_ORDER, () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** Empties the phone for each reason, all at once. Each waits for its turn at every call to Cache Storage, and `choose` says whose it is. */
    async function emptyTogether(reasons: SignOutReason[], choose: Choose): Promise<void> {
      const waits = new Map<number, () => void>();
      let busy = reasons.length;
      let allWait = () => {};
      const rests = () => {
        busy -= 1;
        if (busy === 0) allWait();
      };
      const emptyings = reasons.map(async (why, i) => {
        const inTurn = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A) => {
          await new Promise<void>((resolve) => {
            waits.set(i, resolve);
            rests();
          });
          return call.apply(cache, args);
        };
        const seen = { keys: inTurn(cache.keys), match: inTurn(cache.match), put: inTurn(cache.put), delete: inTurn(cache.delete) };
        // The page's own account, as in a page that asks: the other may have deleted the one the phone remembers.
        await emptyAccount(seen as unknown as Cache, FIRST, why, NOW).finally(rests);
      });
      for (;;) {
        if (busy > 0) await new Promise<void>((resolve) => (allWait = resolve));
        if (waits.size === 0) break;
        const [next, go] = [...waits].sort(([one], [other]) => one - other)[choose(waits.size)];
        waits.delete(next);
        busy += 1;
        go();
      }
      await Promise.all(emptyings);
    }

    it.each<[SignOutReason, SignOutReason, SignOutReason]>([
      ["ended", "ended", "ended"],
      ["ended", "signed_out", "ended"],
      ["stopped", "ended", "stopped"],
      ["ended", "stopped", "stopped"],
    ])("says one share once, and the stronger reason: %s and %s", async (one, other, why) => {
      const said: Record<string, number> = {};
      const orders = await inEveryOrder(async (choose) => {
        cache = new FakeCache();
        await remember(cache, FIRST);
        await keepShare(cache, 1, FIRST, NOW);
        await emptyTogether([one, other], choose);
        const note = JSON.stringify(await takeNote(asCache()));
        const end = `${note}, ${cache.paths().length} left`;
        said[end] = (said[end] ?? 0) + 1;
      });
      expect(said).toEqual({ [`${JSON.stringify({ count: 1, why })}, 0 left`]: orders });
      expect(orders).toBeGreaterThan(1000);
    });
  });
});

describe("a share that is dropped", () => {
  it("goes with everything under its address, also what this version doesn't know, and no other share with it", async () => {
    await cache.put(`/share/inbox/${HELD}/made-up`, new Response("made up"));
    await cache.put(`/share/inbox/${shareOf(FIRST)}/smaller/1`, new Response("made up"));
    await drop(asCache(), [HELD]);
    expect(cache.paths().filter((key) => key.includes(HELD))).toEqual([]);
    expect(cache.paths()).toContain(`/share/inbox/${shareOf(FIRST)}/smaller/1`);
    await emptyAccount(asCache(), FIRST, "deleted", NOW);
    expect(cache.paths().filter((key) => key.includes(shareOf(FIRST)))).toEqual([]);
  });
});

// USE-404, with the owner's limits of 30 December 2026.
describe("a kept share that is over", () => {
  const ID = shareId(1);
  const finish = (end: ShareEnd, now = NOW) => finishShare(asCache(), ID, end, now);

  beforeEach(() => {
    cache = new FakeCache();
  });

  it("may be one of 10, waits 24 hours, and is told of for 7 days", () => {
    expect([MAX_KEPT, KEPT_FOR_MS, ENDED_FOR_MS]).toEqual([10, DAY, 7 * DAY]);
  });

  it.each<[ShareEnd, number]>([
    [{ state: "saved", cause: null }, NOW - 1000 + DAY],
    [{ state: "ended", cause: "deleted" }, NOW - 1000 + DAY],
    [{ state: "ended", cause: "refused" }, NOW + 7 * DAY],
    [{ state: "ended", cause: "expired" }, NOW + 7 * DAY],
  ])("leaves a record of %o, and nothing that was shared", async (end, until) => {
    await keepShare(cache, 1, FIRST, NOW - 1000);
    await cache.put(`/share/inbox/${ID}/file`, new Response("made up"));
    await finish(end);
    expect(cache.paths()).toEqual([recordKey(ID)]);
    expect(await stored(recordKey(ID))).toEqual({ id: ID, account: FIRST, kind: "note", sharedAt: NOW - 1000, ...end, until, dismissed: false });
  });

  it("keeps the record it has, whatever comes after: dismissing it, or finding it again, never moves its time", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await finish({ state: "ended", cause: "refused" });
    await dismissRecord(asCache(), ID);
    await keepShare(cache, 1, FIRST, NOW);
    await finish({ state: "ended", cause: "expired" }, NOW + DAY);
    expect(await stored(recordKey(ID))).toMatchObject({ cause: "refused", until: NOW + 7 * DAY, dismissed: true });
    expect(cache.paths()).toEqual([recordKey(ID)]);
  });

  it("has its record before anything goes, so that a worker stopped in between loses none: the next look only deletes", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    vi.spyOn(cache, "delete").mockRejectedValueOnce(new Error("stopped here"));
    await expect(finish({ state: "ended", cause: "refused" })).rejects.toThrow("stopped here");
    expect(cache.paths()).toEqual([metaKey(ID), recordKey(ID)]);
    const before = await stored(recordKey(ID));
    expect(await endOverdue(asCache(), NOW + DAY - 1)).toEqual([{ id: ID, state: "ended" }]);
    expect(cache.paths()).toEqual([recordKey(ID)]);
    expect(await stored(recordKey(ID))).toEqual(before);
  });

  it("only goes when it names no account or no kind: there is no one to tell", async () => {
    await cache.put(metaKey(ID), Response.json({ id: ID, receivedAt: NOW, waitingSince: NOW, kind: "note" }));
    await cache.put(metaKey(shareId(2)), Response.json({ id: shareId(2), receivedAt: NOW, waitingSince: NOW, account: FIRST }));
    await finish({ state: "ended", cause: "other" });
    await finishShare(asCache(), shareId(2), { state: "ended", cause: "other" }, NOW);
    expect(cache.paths()).toEqual([]);
  });
});

describe("shares that have waited their time", () => {
  beforeEach(() => {
    cache = new FakeCache();
  });

  it("end after 24 hours from when they were shared, and not a moment before", async () => {
    await keepShare(cache, 1, FIRST, NOW - DAY);
    await keepShare(cache, 2, SECOND, NOW - DAY + 1);
    expect(await endOverdue(asCache(), NOW)).toEqual([{ id: shareId(1), state: "ended" }]);
    expect(cache.paths()).toEqual([metaKey(shareId(2)), recordKey(shareId(1))]);
    expect(await stored(recordKey(shareId(1)))).toMatchObject({ cause: "expired", until: NOW + 7 * DAY });
  });

  // Tuckaway wasn't opened for longer than the 7 days: the line still shows, from when the phone finds it.
  it("are told of for 7 days from when the phone finds them, however long after", async () => {
    await keepShare(cache, 1, FIRST, NOW - 8 * DAY);
    await pruneShares(asCache(), () => NOW, 3, () => NOW);
    await endOverdue(asCache(), NOW);
    expect(await stored(recordKey(shareId(1)))).toMatchObject({ sharedAt: NOW - 8 * DAY, until: NOW + 7 * DAY });
    await pruneShares(asCache(), () => NOW + 7 * DAY - 1, 3, () => NOW);
    expect(cache.paths()).toEqual([recordKey(shareId(1))]);
    await pruneShares(asCache(), () => NOW + 7 * DAY, 3, () => NOW);
    expect(cache.paths()).toEqual([]);
  });

  it("end too when they are dated further ahead than a clock just put right explains, or not at all", async () => {
    await keepShare(cache, 1, FIRST, NOW + MAX_AHEAD_MS + 1);
    await keepShare(cache, 2, FIRST, NOW + MAX_AHEAD_MS);
    await cache.put(metaKey(shareId(3)), Response.json({ id: shareId(3), receivedAt: "today", waitingSince: NOW, account: FIRST, kind: "link" }));
    expect((await endOverdue(asCache(), NOW)).map(({ id }) => id)).toEqual([shareId(1), shareId(3)]);
    expect(await stored(recordKey(shareId(1)))).toMatchObject({ cause: "other" });
    expect(await stored(recordKey(shareId(3)))).toMatchObject({ cause: "other", sharedAt: NOW });
  });

  it("leave one that is on its way to the server, whose answer says what becomes of it", async () => {
    await keepShare(cache, 1, FIRST, NOW - DAY);
    expect(await endOverdue(asCache(), NOW, shareId(1))).toEqual([]);
    expect(cache.paths()).toEqual([metaKey(shareId(1))]);
  });

  it("of which one was saved just before the worker was stopped, say so", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 1, FIRST, NOW, { state: "saved", cause: null, until: NOW + DAY });
    expect(await endOverdue(asCache(), NOW)).toEqual([{ id: shareId(1), state: "saved" }]);
    expect(cache.paths()).toEqual([recordKey(shareId(1))]);
  });

  it("never are those that ask \"Save or Discard\"", async () => {
    await holdFor(cache, HELD, NOW - 2 * DAY);
    expect(await endOverdue(asCache(), NOW)).toEqual([]);
    expect(cache.paths()).toEqual([metaKey(HELD)]);
  });
});

// What the worker asks once it has marked a share (USE-404); keeping.test.ts goes through the orders in which that matters.
describe("whether a tidying may have taken a share just before it was kept", () => {
  it.each([
    ["one that arrives now", 0, false],
    ["one of exactly 10 minutes", MAX_AGE_MS, false],
    ["one past that", MAX_AGE_MS + 1, true],
    ["one dated ahead, however little", -1, true],
  ])("is told for %s", (_what, age, told) => {
    expect(mayBeTidied(NOW - age, NOW)).toBe(told);
  });
});

describe("the shares that wait for an account", () => {
  it("are its own, the oldest first, and never one described in a way this version doesn't know", async () => {
    cache = new FakeCache();
    await keepShare(cache, 1, FIRST, NOW);
    await keepShare(cache, 2, FIRST, NOW - 1000);
    await keepShare(cache, 3, SECOND, NOW - 2000);
    await cache.put(metaKey(shareId(4)), Response.json({ id: shareId(4), receivedAt: NOW, waitingSince: NOW, account: FIRST, kind: "made-up", title: "", text: "", url: "", problem: null }));
    await holdFor(cache, HELD, NOW);
    expect((await waitingFor(asCache(), FIRST)).map(({ id }) => id)).toEqual([shareId(2), shareId(1)]);
    // It still takes one of the ten places.
    expect([...(await keptShares(asCache())).keys()].sort()).toEqual([1, 2, 3, 4].map(shareId));
  });
});

describe("one share as it is stored", () => {
  const share = { id: HELD, receivedAt: NOW, title: "a", text: "b", url: "c", problem: null, fileType: null };

  it("is read field by field", async () => {
    await cache.put(metaKey(HELD), Response.json({ ...share, account: FIRST, openedAt: NOW + 1, autoSave: true, waitingSince: NOW + 2, kind: "link", more: { made: "up" } }));
    expect(await readShare(asCache(), HELD)).toEqual({ ...share, account: FIRST, openedAt: NOW + 1, autoSave: true, kind: "link" });
    await cache.put(metaKey(HELD), Response.json({ ...share, account: "../first", openedAt: "now", autoSave: "yes", kind: "link" }));
    expect(await readShare(asCache(), HELD)).toEqual({ ...share, account: null, openedAt: null, autoSave: false, kind: null });
  });

  it.each<[string, unknown]>([
    ["no JSON", null],
    ["a note alone", "a made-up note"],
    ["no time", { ...share, receivedAt: null }],
    ["no text", { ...share, text: undefined }],
    ["a problem it doesn't know", { ...share, problem: "made-up" }],
    ["kept as something it doesn't know", { ...share, waitingSince: NOW, kind: "made-up" }],
  ])("isn't read with %s", async (_what, description) => {
    await cache.put(metaKey(HELD), description === null ? new Response("not JSON") : Response.json(description));
    expect(await readShare(asCache(), HELD)).toBeNull();
  });

  it("is added to without losing what this version doesn't know, and never written back once it is gone", async () => {
    await cache.put(metaKey(HELD), Response.json({ ...share, more: { made: "up" } }));
    await describeShare(asCache(), HELD, { waitingSince: NOW });
    expect(await stored(metaKey(HELD))).toEqual({ ...share, more: { made: "up" }, waitingSince: NOW });
    await drop(asCache(), [HELD]);
    await describeShare(asCache(), HELD, { waitingSince: NOW });
    expect(await stored(metaKey(HELD))).toBeUndefined();
  });
});

describe("what a page opened for a share is told", () => {
  const now = (id: string, account: string | null = FIRST, at = NOW) => shareNow(asCache(), id, account, at);

  beforeEach(() => {
    cache = new FakeCache();
  });

  it("is new until a page has shown it, and then that it asks, for ten minutes", async () => {
    await holdFor(cache, HELD, NOW);
    expect(await now(HELD)).toEqual({ state: "new" });
    await describeShare(asCache(), HELD, { openedAt: NOW });
    expect(await now(HELD)).toEqual({ state: "asks" });
    expect(await now(HELD, null, NOW + MAX_AGE_MS)).toEqual({ state: "asks" });
    expect(await now(HELD, null, NOW + MAX_AGE_MS + 1)).toEqual({ state: "nothing" });
  });

  it("is that it waits, also when its account isn't signed in just now or it is described in a way this version doesn't know", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    expect(await now(shareId(1))).toEqual({ state: "kept" });
    expect(await now(shareId(1), null)).toEqual({ state: "kept" });
    await cache.put(metaKey(shareId(2)), Response.json({ waitingSince: NOW, receivedAt: NOW, account: FIRST, made: "up" }));
    expect(await now(shareId(2))).toEqual({ state: "kept" });
  });

  it("is that its time is up, before the worker has ended it", async () => {
    await keepShare(cache, 1, FIRST, NOW - DAY);
    expect(await now(shareId(1))).toEqual({ state: "ended", cause: "expired" });
  });

  it("is what its record says, whatever is left of the share", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 1, FIRST, NOW, { state: "saved", cause: null });
    await keepRecord(cache, 2, FIRST, NOW, { cause: "daily_limit" });
    await keepRecord(cache, 3, FIRST, NOW, { cause: "made-up" });
    expect(await now(shareId(1))).toEqual({ state: "saved" });
    expect(await now(shareId(2))).toEqual({ state: "ended", cause: "daily_limit" });
    expect(await now(shareId(3))).toEqual({ state: "ended", cause: "other" });
  });

  it("is nothing of a share that is gone, whose item was deleted since, whose record's time is up, or that is another account's", async () => {
    await keepRecord(cache, 1, FIRST, NOW, { cause: "deleted" });
    await keepRecord(cache, 2, FIRST, NOW, { until: NOW });
    await keepRecord(cache, 3, SECOND, NOW);
    await keepShare(cache, 4, SECOND, NOW);
    for (const n of [1, 2, 3, 4, 5]) expect(await now(shareId(n)), String(n)).toEqual({ state: "nothing" });
    expect(await now(shareId(3), null)).toEqual({ state: "nothing" });
  });
});
