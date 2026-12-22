import { describe, expect, it } from "vitest";

import { appendPage, listFor, readsOn, rowsOf, setMore, startList, withFirstPage } from "./list-state";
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
    expect(startList(ALICE, first)).toEqual({ owner: ALICE, loaded: first.items, nextCursor: "c1", more: "idle", settled: false, sent: new Set(first.items.map((item) => item.id)) });
    // Known to be whole only when the server said that no imported image waits.
    expect(startList(ALICE, { ...first, importBacklog: null }).settled).toBe(true);
    expect(startList(ALICE, { ...first, importBacklog: { waiting: 1, total: 1, latest: "2026-12-05T11:00:00+00:00" } }).settled).toBe(false);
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
    expect(drawn).toEqual({ owner: BOB, loaded: bobsFirst.items, nextCursor: "bob-cursor", more: "idle", settled: false, sent: new Set([bobsFirst.items[0].id]) });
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
  /** A page read while no imported image waited. */
  const pageOf = (items: ListItem[], nextCursor: string | null) => ({ items, nextCursor, importBacklog: null });
  const BACKLOG = { waiting: 1, total: 2, latest: "2026-12-05T12:00:00+00:00" };
  const titles = (list: { loaded: ListItem[] }) => list.loaded.map((item) => item.title);
  const [n1, n2, n3, n4, n5, n6, n7] = [1, 2, 3, 4, 5, 6, 7].map((n) => at(n));

  it("shows what was saved, changed and deleted meanwhile", () => {
    const held = startList(ALICE, pageOf([n4, n3, n2], null));
    const list = withFirstPage(held, ALICE, pageOf([n5, { ...n4, title: "changed" }, n2], null), "back");
    expect(titles(list)).toEqual(["note 5", "changed", "note 2"]);
  });

  it("keeps the rows further down, from Show more, and where the next page starts", () => {
    const held = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3, n2], "after 2"));
    // 6 is new, 4 was deleted; the page now ends at 5.
    const list = withFirstPage(setMore(held, ALICE, "failed"), ALICE, pageOf([n6, n5], "after 5"), "back");
    expect(titles(list)).toEqual(["note 6", "note 5", "note 4", "note 3", "note 2"]);
    expect(list).toMatchObject({ nextCursor: "after 2", more: "failed" });
    // A row deleted within the page's stretch goes; those below it stay.
    expect(titles(withFirstPage(held, ALICE, pageOf([n5, n3], "after 3"), "back"))).toEqual(["note 5", "note 3", "note 2"]);
  });

  it("starts over from a page that ends above every row held, so none between is missed", () => {
    const held = appendPage(startList(ALICE, pageOf([n3, n2], "after 2")), ALICE, pageOf([n1], null));
    const list = withFirstPage(setMore(held, ALICE, "loading"), ALICE, pageOf([n7, n6], "after 6"), "back");
    expect(titles(list)).toEqual(["note 7", "note 6"]);
    expect(list).toMatchObject({ nextCursor: "after 6", more: "idle" });
  });

  // An imported image joins the list at the time it was uploaded, once it is
  // read: not at the top, and perhaps below the page (QA's round 1).
  it.each([
    ["waited", { importBacklog: BACKLOG }],
    ["were not known", { importBacklog: undefined }],
  ])("from a link, starts over where a row may have come in among the rows below the page, as imported images %s when they were read", (_what, read) => {
    const held = appendPage(startList(ALICE, { ...pageOf([n7, n6], "after 6"), ...read }), ALICE, pageOf([n2, n1], null));
    const page = pageOf([n7, n6, n5], "after 5");
    expect(readsOn(held, ALICE, page)).toBe(true);
    const list = withFirstPage(held, ALICE, page, "link");
    // 4 and 3 may be missing above 2.
    expect(titles(list)).toEqual(["note 7", "note 6", "note 5"]);
    expect(list.nextCursor).toBe("after 5");
    // None waits now, so the next time nothing can have come in below.
    expect(readsOn(list, ALICE, pageOf([n7, n6], "after 6"))).toBe(false);
    expect(titles(withFirstPage(list, ALICE, pageOf([n7, n6], "after 6"), "back"))).toEqual(["note 7", "note 6", "note 5"]);
  });

  // QA's round 2: the row the person had opened was gone after Back.
  it("after Back, keeps every row below the page although a row may have come in among them, and knows that one may be missing", () => {
    const held = appendPage(startList(ALICE, { ...pageOf([n7, n6], "after 6"), importBacklog: BACKLOG }), ALICE, pageOf([n2, n1], "after 1"));
    const list = withFirstPage(held, ALICE, pageOf([n7, n6, n5], "after 5"), "back");
    expect(titles(list)).toEqual(["note 7", "note 6", "note 5", "note 2", "note 1"]);
    expect(list.nextCursor).toBe("after 1");
    // None waits any more, but 4 and 3 may have come in before that.
    expect(list.settled).toBe(false);
    // So a link to home starts over, and shows them.
    expect(titles(withFirstPage(list, ALICE, pageOf([n7, n6, n5], "after 5"), "link"))).toEqual(["note 7", "note 6", "note 5"]);
    // Read again as far as it goes, it is whole.
    expect(withFirstPage(list, ALICE, pageOf([n7, n6, n5, n4, n3, n2, n1], "after 1"), "back").settled).toBe(true);
  });

  it.each(["back", "link"] as const)("keeps the rows below the page when nothing can have come in among them (%s)", (by) => {
    const held = appendPage(startList(ALICE, pageOf([n3, n2], "after 2")), ALICE, pageOf([n1], null));
    const list = withFirstPage(held, ALICE, pageOf([n4, n3], "after 3"), by);
    expect(titles(list)).toEqual(["note 4", "note 3", "note 2", "note 1"]);
    expect(list.settled).toBe(true);
  });

  it("has nothing to read on for when the page reaches every row held, or the rows are another account's", () => {
    const held = startList(ALICE, { ...pageOf([n5, n4, n3], null), importBacklog: BACKLOG });
    expect(readsOn(held, ALICE, pageOf([n5, n4], "after 4"))).toBe(true);
    expect(readsOn(held, ALICE, pageOf([n5, n4, n3], "after 3"))).toBe(false);
    expect(readsOn(held, ALICE, pageOf([n5, n4], null))).toBe(false);
    expect(readsOn(held, ALICE, pageOf([], null))).toBe(false);
    expect(readsOn(held, BOB, pageOf([n5, n4], "after 4"))).toBe(false);
    expect(readsOn({ ...held, settled: true }, ALICE, pageOf([n5, n4], "after 4"))).toBe(false);
  });

  it.each([true, false])("reads on when so much was saved that the page ends above every row held (settled: %s)", (settled) => {
    const held = { ...startList(ALICE, pageOf([n4, n3], null)), settled };
    expect(readsOn(held, ALICE, pageOf([n7, n6], "after 6"))).toBe(true);
    // Not when it is the whole list, or when no row is held.
    expect(readsOn(held, ALICE, pageOf([n7, n6], null))).toBe(false);
    expect(readsOn({ ...held, loaded: [] }, ALICE, pageOf([n7, n6], "after 6"))).toBe(false);
  });

  it("knows from the newest page whether a row may still come in, also after Show more", () => {
    const held = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3], null));
    expect(held.settled).toBe(true);
    const list = withFirstPage(held, ALICE, { ...pageOf([n6, n5], "after 5"), importBacklog: BACKLOG }, "back");
    expect(titles(list)).toEqual(["note 6", "note 5", "note 4", "note 3"]);
    expect(list.settled).toBe(false);
  });

  it("holds the whole page when nothing is held below it, with where the next one starts", () => {
    const list = withFirstPage(startList(ALICE, pageOf([n2, n1], null)), ALICE, pageOf([n3, n2, n1], "after 1"), "back");
    expect(titles(list)).toEqual(["note 3", "note 2", "note 1"]);
    expect(list.nextCursor).toBe("after 1");
    expect(titles(withFirstPage(startList(ALICE, pageOf([], null)), ALICE, pageOf([n1], "after 1"), "back"))).toEqual(["note 1"]);
  });

  it("is the whole list when there is no next page, or no row at all", () => {
    const held = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3], null));
    expect(titles(withFirstPage(held, ALICE, pageOf([n5], null), "back"))).toEqual(["note 5"]);
    expect(titles(withFirstPage(held, ALICE, pageOf([], null), "back"))).toEqual([]);
  });

  it("tells rows of the same moment apart by their id, and reads a time however it is written", () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const [c, b, a] = [3, 2, 1].map((n) => at(9, id(n)));
    const held = appendPage(startList(ALICE, pageOf([c, b], "after b")), ALICE, pageOf([{ ...a, title: "below" }], null));
    expect(withFirstPage(held, ALICE, pageOf([c, b], "after b"), "back").loaded.map((item) => item.id)).toEqual([c.id, b.id, a.id]);
    // The same moment with a fraction or another offset is not another place.
    const written = { ...b, createdAt: "2026-12-05T13:09:00.000000+01:00" };
    expect(withFirstPage(held, ALICE, pageOf([c, written], "after b"), "back").loaded.map((item) => item.id)).toEqual([c.id, b.id, a.id]);
  });

  // QA's round 2: a note saved in this visit came first, above newer items.
  describe("with items saved in this visit", () => {
    const saved = (item: ListItem): ListItem => ({ ...item, status: "pending", title: "saved here" });
    const drawn = (list: Parameters<typeof rowsOf>[0], added: ListItem[]) => rowsOf(list, added).map((item) => item.title);

    it("leaves one that belongs below the page to the rest of the list", () => {
      const added = [saved(n3)];
      const page = pageOf([n7, n6], "after 6");
      for (const by of ["back", "link"] as const) {
        const list = withFirstPage(startList(ALICE, pageOf([n2, n1], null)), ALICE, page, by, added);
        expect(drawn(list, added)).toEqual(["note 7", "note 6"]);
        expect(drawn(appendPage(list, ALICE, pageOf([n5, n4, n3], null)), added)).toEqual(["note 7", "note 6", "note 5", "note 4", "note 3"]);
        // Deleted in another tab meanwhile, it does not come back at the top.
        expect(drawn(appendPage(list, ALICE, pageOf([n5, n4], null)), added)).toEqual(["note 7", "note 6", "note 5", "note 4"]);
      }
      // Also when home is made again, with what was saved before.
      expect(drawn(startList(ALICE, page, added), added)).toEqual(["note 7", "note 6"]);
    });

    it("leaves one that the server has sent to the server from then on, however it was sent", () => {
      const added = [saved(n3)];
      const start = startList(ALICE, pageOf([n2, n1], "after 1"));
      expect(drawn(start, added)).toEqual(["saved here", "note 2", "note 1"]);
      const sent = [withFirstPage(start, ALICE, pageOf([n3, n2], "after 2"), "back", added), appendPage(start, ALICE, pageOf([n3], null)), startList(ALICE, pageOf([n3], null), added)];
      for (const list of sent) {
        expect(drawn(list, added)).not.toContain("saved here");
        // Not in the next page, so deleted in another tab.
        expect(drawn(withFirstPage(list, ALICE, pageOf([n2, n1], null), "back", added), added)).toEqual(["note 2", "note 1"]);
        // The list starts over, and this device's clock is ahead.
        const ahead = [{ ...added[0], createdAt: "2026-12-05T13:30:00.000Z" }];
        expect(drawn(withFirstPage(list, ALICE, pageOf([n7, n6], "after 6"), "link", ahead), ahead)).toEqual(["note 7", "note 6"]);
      }
    });

    it("keeps one that the server has not sent yet at the top", () => {
      // After Back, saved once home had asked: the page is not told of it.
      const list = withFirstPage(startList(ALICE, pageOf([n2, n1], null)), ALICE, pageOf([n4, n3], "after 3"), "back", []);
      expect(drawn(list, [saved(n5)])).toEqual(["saved here", "note 4", "note 3"]);
      expect(drawn(withFirstPage(startList(ALICE, pageOf([n2, n1], null)), ALICE, pageOf([n4, n3], "after 3"), "link", [saved(n5)]), [saved(n5)])).toEqual([
        "saved here",
        "note 4",
        "note 3",
      ]);
      // Also one with an earlier time, when there is no further page it could be on.
      expect(drawn(startList(ALICE, pageOf([n4], null), [saved(n3)]), [saved(n3)])).toEqual(["saved here", "note 4"]);
    });

    // Review, fix round 3: with the device's clock behind, a row saved while
    // Back's answer was on its way was taken to be further down, and hidden.
    it("after Back, goes by whether the server had it when home asked, never by the device's clock", () => {
      const behind: ListItem = { ...saved(n7), createdAt: "2026-12-05T09:00:00.000Z" };
      const start = startList(ALICE, pageOf([n2, n1], null));
      const page = pageOf([n4, n3], "after 3");
      expect(drawn(withFirstPage(start, ALICE, page, "back", []), [behind])).toEqual(["saved here", "note 4", "note 3"]);
      // Saved before home asked, and not in the page: further down, or deleted in another tab.
      expect(drawn(withFirstPage(start, ALICE, page, "back", [saved(n7)]), [saved(n7)])).toEqual(["note 4", "note 3"]);
    });

    // USE-172: every kind's row shows at the tap, and stays when its save fails.
    it.each(["saving", "not_saved"] as const)("keeps a row the server hasn't stored (%s) at the top, wherever its time would put it", (status) => {
      const local: ListItem = { ...saved(n1), status };
      const list = withFirstPage(startList(ALICE, pageOf([n2], null)), ALICE, pageOf([n4, n3], "after 3"), "back", [local]);
      expect(drawn(list, [local])).toEqual(["saved here", "note 4", "note 3"]);
    });
  });

  // Review, fix round 3: after "Analyze this" on an imported image, the
  // server counts it in the import row, and the opened row went from under
  // the person's focus.
  describe("with the row the person opened", () => {
    const image: ListItem = { ...n3, kind: "image", title: "Image" };

    it("keeps it in its place after Back when the page leaves it out", () => {
      const held = startList(ALICE, pageOf([n4, image, n2], null));
      expect(titles(withFirstPage(held, ALICE, pageOf([n4, n2], null), "back", [], image.id))).toEqual(["note 4", "Image", "note 2"]);
      expect(titles(withFirstPage(held, ALICE, pageOf([n5, n4], null), "back", [], image.id))).toEqual(["note 5", "note 4", "Image"]);
      expect(titles(withFirstPage(held, ALICE, pageOf([], null), "back", [], image.id))).toEqual(["Image"]);
      // Kept among the rows from Show more, as any of those.
      const more = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([image, n2], null));
      expect(titles(withFirstPage(more, ALICE, pageOf([n6, n5], "after 5"), "back", [], image.id))).toEqual(["note 6", "note 5", "note 4", "Image", "note 2"]);
    });

    it("lets it go with a link, when another row was opened, or when its place is past the page", () => {
      const held = startList(ALICE, pageOf([n4, image, n2], null));
      expect(titles(withFirstPage(held, ALICE, pageOf([n4, n2], null), "link", [], image.id))).toEqual(["note 4", "note 2"]);
      expect(titles(withFirstPage(held, ALICE, pageOf([n4, n2], null), "back", [], n4.id))).toEqual(["note 4", "note 2"]);
      expect(titles(withFirstPage(held, ALICE, pageOf([n4, n2], null), "back"))).toEqual(["note 4", "note 2"]);
      // The list starts over from the newest: the rows between are not known.
      expect(titles(withFirstPage(held, ALICE, pageOf([n7, n6], "after 6"), "back", [], image.id))).toEqual(["note 7", "note 6"]);
      // Not another account's.
      expect(titles(withFirstPage(held, BOB, pageOf([n4, n2], null), "back", [], image.id))).toEqual(["note 4", "note 2"]);
    });
  });

  it("never mixes in rows held for another account", () => {
    const alices = appendPage(startList(ALICE, pageOf([n5, n4], "after 4")), ALICE, pageOf([n3], null));
    expect(withFirstPage(alices, BOB, pageOf([n5], "b"), "back")).toEqual(startList(BOB, pageOf([n5], "b")));
  });
});
