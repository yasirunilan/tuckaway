import { describe, expect, it } from "vitest";

import { appendPage, listFor, rowsOf, setMore, startList, withFirstPage } from "./list-state";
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
  it("draws only the new account's first page when the account changes (threat 53)", () => {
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

// Home shown again asks for its first page again (USE-154).
describe("the first page read again", () => {
  /** A note saved `n` minutes after noon: the higher the number, the newer. */
  const at = (n: number, id: string = crypto.randomUUID()): ListItem => ({ ...note(`note ${n}`), id, createdAt: `2026-12-05T12:${String(n).padStart(2, "0")}:00+00:00` });
  const pageOf = (items: ListItem[], nextCursor: string | null): ItemsPage => ({ items, nextCursor });
  const titles = (list: { loaded: ListItem[] }) => list.loaded.map((item) => item.title);
  const [n1, n2, n3, n4, n5, n6, n7] = [1, 2, 3, 4, 5, 6, 7].map((n) => at(n));

  it("shows what was saved, changed and deleted meanwhile", () => {
    const held = startList(ALICE, pageOf([n4, n3, n2], null));
    const list = withFirstPage(held, ALICE, pageOf([n5, { ...n4, title: "changed" }, n2], null));
    expect(titles(list)).toEqual(["note 5", "changed", "note 2"]);
  });

  it("keeps the rows further down, from Show more, and where the next page starts", () => {
    const held = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3, n2], "after 2"));
    // 6 is new, 4 was deleted; the page now ends at 5.
    const list = withFirstPage(setMore(held, ALICE, "failed"), ALICE, pageOf([n6, n5], "after 5"));
    expect(titles(list)).toEqual(["note 6", "note 5", "note 4", "note 3", "note 2"]);
    expect(list).toMatchObject({ nextCursor: "after 2", more: "failed" });
    // A row deleted within the page's stretch goes; those below it stay.
    expect(titles(withFirstPage(held, ALICE, pageOf([n5, n3], "after 3")))).toEqual(["note 5", "note 3", "note 2"]);
  });

  it("starts over from a page that ends above every row held, so none between is missed", () => {
    const held = appendPage(startList(ALICE, pageOf([n3, n2], "after 2")), ALICE, pageOf([n1], null));
    const list = withFirstPage(setMore(held, ALICE, "loading"), ALICE, pageOf([n7, n6], "after 6"));
    expect(titles(list)).toEqual(["note 7", "note 6"]);
    expect(list).toMatchObject({ nextCursor: "after 6", more: "idle" });
  });

  it("holds the whole page when nothing is held below it, with where the next one starts", () => {
    const list = withFirstPage(startList(ALICE, pageOf([n2, n1], null)), ALICE, pageOf([n3, n2, n1], "after 1"));
    expect(titles(list)).toEqual(["note 3", "note 2", "note 1"]);
    expect(list.nextCursor).toBe("after 1");
    expect(titles(withFirstPage(startList(ALICE, pageOf([], null)), ALICE, pageOf([n1], "after 1")))).toEqual(["note 1"]);
  });

  it("is the whole list when there is no next page, or no row at all", () => {
    const held = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3], null));
    expect(titles(withFirstPage(held, ALICE, pageOf([n5], null)))).toEqual(["note 5"]);
    expect(titles(withFirstPage(held, ALICE, pageOf([], null)))).toEqual([]);
  });

  it("tells rows of the same moment apart by their id, and reads a time however it is written", () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const [c, b, a] = [3, 2, 1].map((n) => at(9, id(n)));
    const held = appendPage(startList(ALICE, pageOf([c, b], "after b")), ALICE, pageOf([{ ...a, title: "below" }], null));
    expect(withFirstPage(held, ALICE, pageOf([c, b], "after b")).loaded.map((item) => item.id)).toEqual([c.id, b.id, a.id]);
    // The same moment with a fraction or another offset is not another place.
    const written = { ...b, createdAt: "2026-12-05T13:09:00.000000+01:00" };
    expect(withFirstPage(held, ALICE, pageOf([c, written], "after b")).loaded.map((item) => item.id)).toEqual([c.id, b.id, a.id]);
  });

  it("never mixes in rows held for another account", () => {
    const alices = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3], null));
    expect(withFirstPage(alices, BOB, pageOf([n5], "b"))).toEqual(startList(BOB, pageOf([n5], "b")));
  });
});
