import { describe, expect, it } from "vitest";

import { appendPage, listFor, rowsOf, setMore, startList } from "./list-state";
import { toListItem, type ItemsPage, type ListItem } from "./summary";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

function note(text: string): ListItem {
  return toListItem({ id: crypto.randomUUID(), kind: "note", status: "ready", sourceUrl: null, note: text, skipAi: true, createdAt: "2026-12-05T11:00:00+00:00", title: null });
}

const page = (texts: string[], nextCursor: string | null = null): ItemsPage => ({ items: texts.map(note), nextCursor });

describe("the list held in the browser", () => {
  it("starts from the first page", () => {
    const first = page(["a", "b"], "c1");
    expect(startList(ALICE, first)).toEqual({ owner: ALICE, loaded: first.items, nextCursor: "c1", more: "idle" });
  });

  it("adds a later page below and shows a repeated item once", () => {
    const first = page(["a", "b"], "c1");
    const second: ItemsPage = { items: [first.items[1], note("c")], nextCursor: null };
    const list = appendPage(setMore(startList(ALICE, first), ALICE, "loading"), ALICE, second);
    expect(list.loaded.map((item) => item.title)).toEqual(["a", "b", "c"]);
    expect(list).toMatchObject({ nextCursor: null, more: "idle" });
  });

  it("keeps what is held for the same account when its first page is sent again", () => {
    const held = appendPage(startList(ALICE, page(["a"], "c1")), ALICE, page(["b"]));
    expect(listFor(held, ALICE, page(["fresh"]))).toBe(held);
  });

  // The fault QA found: the list was filled for one account once and then
  // drawn for whoever signed in next.
  it("draws only the new account's first page when the account changes (threat 51)", () => {
    const alices = appendPage(startList(ALICE, page(["alice one", "alice two"], "c1")), ALICE, page(["alice three"], "c2"));
    const bobsFirst = page(["bob one"], "bob-cursor");

    const drawn = listFor(alices, BOB, bobsFirst);
    expect(drawn).toEqual({ owner: BOB, loaded: bobsFirst.items, nextCursor: "bob-cursor", more: "idle" });
    expect(JSON.stringify(drawn)).not.toContain("alice");
    expect(JSON.stringify(rowsOf(drawn, []))).not.toContain("alice");
  });

  it("drops a page that arrives for an account no longer shown", () => {
    const bobs = startList(BOB, page(["bob one"], "c"));
    expect(appendPage(bobs, ALICE, page(["alice late"]))).toBe(bobs);
    expect(setMore(bobs, ALICE, "signed_out")).toBe(bobs);
  });

  it("puts what was saved in this visit first, and an item in both places once", () => {
    const list = startList(ALICE, page(["old"]));
    const fresh = note("fresh");
    expect(rowsOf(list, [fresh, list.loaded[0]]).map((item) => item.title)).toEqual(["fresh", "old"]);
  });

  it("records that the session ended, apart from a failure", () => {
    const list = startList(ALICE, page(["a"], "c"));
    expect(setMore(list, ALICE, "signed_out").more).toBe("signed_out");
    expect(setMore(list, ALICE, "failed").more).toBe("failed");
  });
});
