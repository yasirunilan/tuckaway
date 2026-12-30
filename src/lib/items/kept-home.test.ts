import { beforeEach, describe, expect, it } from "vitest";

import { keptSearch, startSearch, type KeptSearch } from "@/lib/search/state";
import type { KeptShares } from "@/lib/share/kept";

import { forgetHome, homeShares, keepHome, keptHome, noteHomeLeft, noteHomeSearch, noteHomeShares, type Around } from "./kept-home";
import { startList, type ListState } from "./list-state";
import { resetOpened, type SeenRow } from "./opened";
import { toListItem } from "./summary";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

const row = (n: number) =>
  toListItem({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, kind: "note", status: "ready", sourceUrl: null, note: null, skipAi: true, createdAt: "2026-12-05T12:00:00+00:00", title: `Item ${n}` });
const listOf = (owner: string, ...ns: number[]): ListState => startList(owner, { items: ns.map(row), nextCursor: "after" });
const around = (owner: string): Around => ({ owner, importBacklog: null, budget: null, importPace: undefined, dataBudget: null });
const SEEN: ReadonlyMap<string, SeenRow> = new Map([[row(1).id, { status: "pending", title: "Not read yet", titleFrom: "note", site: null, notAnalyzed: false, unreadable: false, heading: "Note" }]]);
const search = (text: string): KeptSearch => keptSearch({ ...startSearch(ALICE), text });

beforeEach(() => resetOpened());

describe("home's kept copy", () => {
  it("is handed back to the account it was kept for, and to no other", () => {
    expect(keptHome(ALICE)).toBeNull();
    const list = listOf(ALICE, 2, 1);
    keepHome(ALICE, list, SEEN, around(ALICE));
    const kept = keptHome(ALICE);
    // The same objects as home's state, not copies of them.
    expect(kept?.list).toBe(list);
    expect(kept?.older).toBe(SEEN);
    expect(kept?.around).toEqual(around(ALICE));
    expect(kept?.search).toBeNull();
    expect(keptHome(BOB)).toBeNull();
  });

  it("is replaced by another account's list: the first account then gets nothing", () => {
    keepHome(ALICE, listOf(ALICE, 2, 1), SEEN, around(ALICE));
    keepHome(BOB, listOf(BOB, 9), new Map(), around(BOB));
    expect(keptHome(ALICE)).toBeNull();
    expect(keptHome(BOB)?.list.loaded.map((item) => item.title)).toEqual(["Item 9"]);
  });

  it('gives back a "Show more" still on its way as not asked, and every other state as it was', () => {
    const list = listOf(ALICE, 2, 1);
    keepHome(ALICE, { ...list, more: "loading" }, SEEN, around(ALICE));
    expect(keptHome(ALICE)?.list).toEqual(list);
    const slowDown = { retryAfter: 30, forTheDay: false, resetsAt: "2026-12-06T00:00:00.000Z", at: 0 };
    for (const more of ["failed", "signed_out", slowDown] as const) {
      const held = { ...list, more };
      keepHome(ALICE, held, SEEN, around(ALICE));
      expect(keptHome(ALICE)?.list).toBe(held);
    }
  });

  it("is emptied by forgetHome", () => {
    keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
    noteHomeSearch(ALICE, search("cats"));
    forgetHome();
    expect(keptHome(ALICE)).toBeNull();
  });

  // USE-402.
  describe("of the shares that wait on this phone", () => {
    const SHARES: KeptShares = { waiting: 2, ended: [] };

    it("is handed back to its account, with or without a list, and to no other", () => {
      expect(homeShares(ALICE)).toBeNull();
      noteHomeShares(ALICE, SHARES);
      expect(homeShares(ALICE)).toBe(SHARES);
      expect(homeShares(BOB)).toBeNull();
      expect(keptHome(ALICE)).toBeNull();
      keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
      noteHomeSearch(ALICE, search("cats"));
      expect(homeShares(ALICE)).toBe(SHARES);
      noteHomeShares(ALICE, { waiting: 1, ended: [] });
      expect(keptHome(ALICE)?.list.loaded.map((item) => item.title)).toEqual(["Item 1"]);
      expect(keptHome(ALICE)?.search).toEqual(search("cats"));
    });

    it.each([
      ["another account's list", () => keepHome(BOB, listOf(BOB, 9), new Map(), around(BOB))],
      ["another account's search", () => noteHomeSearch(BOB, search("dogs"))],
      ["another account's shares", () => noteHomeShares(BOB, { waiting: 1, ended: [] })],
      ["the page going out of date", () => forgetHome()],
    ])("is let go of by %s", (_what, happens) => {
      noteHomeShares(ALICE, SHARES);
      happens();
      expect(homeShares(ALICE)).toBeNull();
    });
  });

  // USE-249.
  describe("with its search", () => {
    it("keeps the search with the list of its account", () => {
      keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
      noteHomeSearch(ALICE, search("  Cats "));
      expect(keptHome(ALICE)?.search).toEqual(search("  Cats "));
      // Keeping the list again keeps the search.
      keepHome(ALICE, listOf(ALICE, 2, 1), SEEN, around(ALICE));
      expect(keptHome(ALICE)?.search).toEqual(search("  Cats "));
      expect(keptHome(BOB)).toBeNull();
    });

    it("hands back nothing for a search alone, without a list", () => {
      noteHomeSearch(ALICE, search("cats"));
      expect(keptHome(ALICE)).toBeNull();
    });

    it.each([
      ["the list", () => keepHome(BOB, listOf(BOB, 9), new Map(), around(BOB))],
      ["the search", () => noteHomeSearch(BOB, search("dogs"))],
    ])("holds none of the first account's search for a new account, whichever of its list and search comes first: %s", (_first, keepFirst) => {
      keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
      noteHomeSearch(ALICE, search("cats"));
      keepFirst();
      keepHome(BOB, listOf(BOB, 9), new Map(), around(BOB));
      const kept = keptHome(BOB);
      expect(kept?.list.owner).toBe(BOB);
      expect(kept?.search?.text ?? null).not.toBe("cats");
      expect(keptHome(ALICE)).toBeNull();
    });

    it("hands a new account none of the first account's list when the new account's search is noted first", () => {
      keepHome(ALICE, listOf(ALICE, 2, 1), SEEN, around(ALICE));
      noteHomeSearch(BOB, search("dogs"));
      // A search alone, with no list of that account's: nothing.
      expect(keptHome(BOB)).toBeNull();
      expect(keptHome(ALICE)).toBeNull();
      keepHome(BOB, listOf(BOB, 9), new Map(), around(BOB));
      expect(keptHome(BOB)?.list.loaded.map((item) => item.title)).toEqual(["Item 9"]);
      expect(keptHome(BOB)?.search).toEqual(search("dogs"));
    });

    it("says when home was left with it, until home is shown again (USE-326)", () => {
      keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
      noteHomeLeft(ALICE, 5);
      expect(keptHome(ALICE)?.search).toBeNull();
      noteHomeSearch(ALICE, search("cats"));
      noteHomeLeft(BOB, 6);
      expect(keptHome(ALICE)?.search?.leftAt).toBeUndefined();
      noteHomeLeft(ALICE, 7);
      expect(keptHome(ALICE)?.search).toEqual({ ...search("cats"), leftAt: 7 });
      noteHomeSearch(ALICE, search("cats"));
      expect(keptHome(ALICE)?.search?.leftAt).toBeUndefined();
      // Home that goes as the page is out of date brings nothing back.
      forgetHome();
      noteHomeLeft(ALICE, 8);
      expect(keptHome(ALICE)).toBeNull();
    });

    it("is dropped by forgetHome", () => {
      keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
      noteHomeSearch(ALICE, search("cats"));
      forgetHome();
      keepHome(ALICE, listOf(ALICE, 1), SEEN, around(ALICE));
      expect(keptHome(ALICE)?.search).toBeNull();
    });
  });
});
