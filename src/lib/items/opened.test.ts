import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearDeletedNotice,
  deletedFor,
  deletedNoticeFor,
  dropHandOff,
  goneFor,
  handOffFor,
  isItemPath,
  itemPath,
  noteDeleted,
  noteGone,
  noteLeftBy,
  noteOpened,
  notePictureShape,
  noteSeen,
  noticeShown,
  openedFromList,
  openedToKeep,
  noteHomeRead,
  pictureShapeFor,
  replacementPath,
  resetOpened,
  scrolledWhenLeft,
  seenFor,
  takeReturnFocus,
  newToHome,
  noteDrawn,
  seenBefore,
  watchSeen,
  withoutDeleted,
  withSeen,
  type SeenRow,
} from "./opened";
import type { ListItem } from "./summary";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ID2 = "00000000-0000-4000-8000-000000000002";

const ready: SeenRow = { status: "ready", title: "Now it has a title", titleFrom: "title", site: "example.com", notAnalyzed: false, unreadable: false, heading: "Now it has a title" };
const row = (id: string, change: Partial<ListItem> = {}) =>
  ({ id, kind: "link", status: "pending", title: "example.com/x", site: null, notAnalyzed: false, createdAt: "2026-12-05T11:00:00.000000Z", unreadable: false, ...change }) as ListItem;

// A window with only what this module asks of it. The module listens to
// history once for the life of the document, so the listeners are kept
// between tests as a document would keep them.
const listeners: (() => void)[] = [];
const location = { pathname: "/" };
function go(pathname: string, throughHistory: boolean) {
  location.pathname = pathname;
  if (throughHistory) for (const listener of listeners) listener();
}

beforeEach(() => {
  location.pathname = "/";
  vi.stubGlobal("window", { location, addEventListener: (_type: string, listener: () => void) => listeners.push(listener) });
});

/**
 * The window's history with the Navigation API's keys: a push adds an entry
 * with a key of its own, and a step moves to an entry as Back and Forward do.
 */
function withEntryKeys() {
  const entries = [{ key: "entry-0", pathname: location.pathname }];
  let at = 0;
  (window as unknown as { navigation: unknown }).navigation = {
    get currentEntry() {
      return { key: entries[at].key };
    },
  };
  return {
    push(pathname: string) {
      entries.splice(at + 1, entries.length, { key: `entry-${entries.length}-${pathname}`, pathname });
      at += 1;
      go(pathname, false);
    },
    step(delta: number) {
      at += delta;
      go(entries[at].pathname, true);
    },
  };
}

afterEach(() => {
  resetOpened();
  vi.unstubAllGlobals();
});

describe("itemPath", () => {
  it("is the item's address for a UUID, and nothing for anything else", () => {
    expect(itemPath(ID)).toBe(`/items/${ID}`);
    for (const id of ["", "x", ID.toUpperCase(), `${ID}/../..`, `${ID}?x=1`, "//evil.example"]) expect(itemPath(id)).toBeNull();
  });
});

describe("the row that was opened", () => {
  it("makes the list one step back for that item's page only", () => {
    expect(openedFromList(`/items/${ID}`)).toBe(false);
    noteOpened(ID);
    expect(openedFromList(`/items/${ID}`)).toBe(true);
    expect(openedFromList(`/items/${ID2}`)).toBe(false);
    expect(openedFromList("/")).toBe(false);
  });

  it("is not noted for an id that is not a UUID", () => {
    noteOpened("../x");
    expect(openedFromList("/items/../x")).toBe(false);
  });

  it("gets focus back once, after a step back through history", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    expect(takeReturnFocus()).toBeNull();
    go("/", true);
    expect(takeReturnFocus()).toBe(`/items/${ID}`);
    expect(takeReturnFocus()).toBeNull();
  });

  it("gets no focus when the list was reached by a new navigation, such as the wordmark", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", false);
    expect(takeReturnFocus()).toBeNull();
  });

  it("is still one step back after going forward to the item again", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", true);
    expect(takeReturnFocus()).toBe(`/items/${ID}`);
    go(`/items/${ID}`, true);
    expect(openedFromList(`/items/${ID}`)).toBe(true);
    expect(takeReturnFocus()).toBeNull();
  });

  it("names the item last opened, also once focus has gone back to it (USE-154)", () => {
    expect(openedToKeep()).toBeNull();
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", true);
    takeReturnFocus();
    expect(openedToKeep()?.id).toBe(ID);
    noteOpened(ID2);
    expect(openedToKeep()?.id).toBe(ID2);
    noteOpened("../x");
    expect(openedToKeep()?.id).toBe(ID2);
  });

  // USE-161: the row is kept by the answer to the Back from the item, and no later one.
  it("is kept until home has read its list since the item was last shown", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", true);
    const back = openedToKeep();
    expect(back?.id).toBe(ID);
    noteHomeRead(back?.shown);
    expect(openedToKeep()).toBeNull();
    // Settings, then Back.
    go("/settings", false);
    go("/", true);
    expect(openedToKeep()).toBeNull();
    // Forward to the item, then Back.
    go(`/items/${ID}`, true);
    go("/", true);
    expect(openedToKeep()?.id).toBe(ID);
    // A link to home.
    noteHomeRead();
    expect(openedToKeep()).toBeNull();
    noteOpened(ID);
    expect(openedToKeep()?.id).toBe(ID);
  });

  it("goes by when the item was last shown, in whatever order the answers come", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", true);
    const earlier = openedToKeep()?.shown;
    // Forward to the item, and Back again, before the first Back's answer came.
    go(`/items/${ID}`, true);
    go("/", true);
    const later = openedToKeep()?.shown;
    noteHomeRead(earlier);
    expect(openedToKeep()?.id).toBe(ID);
    noteHomeRead(later);
    expect(openedToKeep()).toBeNull();
    noteHomeRead(earlier);
    expect(openedToKeep()).toBeNull();
  });

  it("listens to history once, however many rows are opened", () => {
    noteOpened(ID);
    noteOpened(ID2);
    noteLeftBy("/settings");
    expect(listeners.length).toBeLessThanOrEqual(1);
  });
});

// USE-313: the words a row hands its item page for the first frame.
describe("what a row hands the item page at a tap", () => {
  const tapped = { kind: "link", heading: "Now it has a title", unreadable: false } as const;

  it("is for that item only", () => {
    noteOpened(ID, tapped);
    expect(handOffFor(ID)).toEqual({ id: ID, kind: "link", heading: "Now it has a title", unreadable: false });
    expect(handOffFor(ID2)).toBeNull();
  });

  it("is nothing for a row whose heading is too long, a row that hands nothing, or an id that is not a UUID", () => {
    noteOpened(ID, { ...tapped, heading: null });
    expect(handOffFor(ID)).toBeNull();
    noteOpened(ID);
    expect(handOffFor(ID)).toBeNull();
    noteOpened("../x", tapped);
    expect(handOffFor("../x")).toBeNull();
  });

  it("goes with the next tap, which hands its own or nothing", () => {
    noteOpened(ID, tapped);
    noteOpened(ID2, { ...tapped, heading: "Another" });
    expect(handOffFor(ID)).toBeNull();
    expect(handOffFor(ID2)?.heading).toBe("Another");
    // As from the share page's row, which hands nothing.
    noteOpened(ID2);
    expect(handOffFor(ID2)).toBeNull();
    noteOpened(ID, tapped);
    noteOpened("../x", tapped);
    expect(handOffFor(ID)).toBeNull();
  });

  it("is dropped by a step through history, Back and Forward alike", () => {
    const history = withEntryKeys();
    noteOpened(ID, tapped);
    history.push(`/items/${ID}`);
    history.step(-1);
    expect(handOffFor(ID)).toBeNull();
    // Forward to the item finds nothing either: the tap was for the first visit.
    noteOpened(ID, tapped);
    history.step(1);
    expect(handOffFor(ID)).toBeNull();
  });

  it("is used up once that item's page is drawn, and not by another's", () => {
    noteOpened(ID, tapped);
    dropHandOff(ID2);
    expect(handOffFor(ID)).not.toBeNull();
    dropHandOff(ID);
    expect(handOffFor(ID)).toBeNull();
  });

  it("keeps the fixed state's kind and words for a row that can't be read", () => {
    noteOpened(ID, { kind: "note", heading: "This item can't be shown", unreadable: true });
    expect(handOffFor(ID)).toEqual({ id: ID, kind: "note", heading: "This item can't be shown", unreadable: true });
  });

  it("is forgotten with everything else", () => {
    noteOpened(ID, tapped);
    resetOpened();
    expect(handOffFor(ID)).toBeNull();
  });

  it("is never given out on the server, nor kept from a tap there", () => {
    noteOpened(ID, tapped);
    vi.stubGlobal("window", undefined);
    expect(handOffFor(ID)).toBeNull();
    noteOpened(ID2, tapped);
    vi.stubGlobal("window", { location, addEventListener: (_type: string, listener: () => void) => listeners.push(listener) });
    // The tap on the server kept nothing, and took the earlier one away as every tap does.
    expect(handOffFor(ID2)).toBeNull();
    expect(handOffFor(ID)).toBeNull();
  });
});

describe("the shape of a picture shown in this visit (USE-338)", () => {
  beforeEach(resetOpened);

  it("is for that item only, the last one noted", () => {
    notePictureShape(ID, 180, 400);
    expect(pictureShapeFor(ID)).toEqual({ width: 180, height: 400 });
    expect(pictureShapeFor(ID2)).toBeNull();
    notePictureShape(ID, 1080, 2400);
    expect(pictureShapeFor(ID)).toEqual({ width: 1080, height: 2400 });
  });

  it.each([
    [0, 0],
    [0, 400],
    [180, 0],
    [-1, 400],
    [180.5, 400],
    [180, Number.NaN],
    [Number.POSITIVE_INFINITY, 400],
  ])("is not noted from sides of %s by %s, and keeps the one before", (width, height) => {
    notePictureShape(ID, width, height);
    expect(pictureShapeFor(ID)).toBeNull();
    notePictureShape(ID, 3, 4);
    notePictureShape(ID, width, height);
    expect(pictureShapeFor(ID)).toEqual({ width: 3, height: 4 });
  });

  it("is not noted for an id that is not a UUID", () => {
    for (const id of ["", "not-an-id", `${ID}/../x`]) {
      notePictureShape(id, 180, 400);
      expect(pictureShapeFor(id)).toBeNull();
    }
  });

  it("stays through taps on other rows and steps through history, unlike the heading", () => {
    notePictureShape(ID, 180, 400);
    noteOpened(ID, row(ID, { heading: "Made up" }));
    noteOpened(ID2);
    go("/", true);
    expect(pictureShapeFor(ID)).toEqual({ width: 180, height: 400 });
  });

  it("is never given out on the server, nor kept from a call there", () => {
    notePictureShape(ID, 180, 400);
    const browser = window;
    vi.stubGlobal("window", undefined);
    expect(pictureShapeFor(ID)).toBeNull();
    notePictureShape(ID2, 180, 400);
    vi.stubGlobal("window", browser);
    expect(pictureShapeFor(ID2)).toBeNull();
    expect(pictureShapeFor(ID)).toEqual({ width: 180, height: 400 });
  });

  it("is forgotten with everything else", () => {
    notePictureShape(ID, 180, 400);
    resetOpened();
    expect(pictureShapeFor(ID)).toBeNull();
  });
});

describe("isItemPath", () => {
  it("is true for an item's address only", () => {
    expect(isItemPath(`/items/${ID}`)).toBe(true);
    for (const href of ["/settings", "/import", "/", `/items/${ID}/x`, "/items/../x", `/items/${ID.toUpperCase()}x`, `https://example.com/items/${ID}`, ""]) {
      expect(isItemPath(href), href).toBe(false);
    }
  });
});

// USE-188: a step back to home puts focus on the control that led away from it.
describe("the control that led away from home", () => {
  it("gets focus on the step back to home, and not the row opened before it", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", true);
    expect(takeReturnFocus()).toBe(`/items/${ID}`);
    noteLeftBy("/settings");
    go("/settings", false);
    go("/", true);
    expect(takeReturnFocus()).toBe("/settings");
    expect(takeReturnFocus()).toBeNull();
  });

  it("is the one on home, however many pages came after it", () => {
    noteLeftBy("/settings");
    go("/settings", false);
    // A link on Settings notes nothing.
    noteLeftBy("/import");
    go("/import", false);
    go("/settings", true);
    expect(takeReturnFocus()).toBeNull();
    go("/", true);
    expect(takeReturnFocus()).toBe("/settings");
  });

  it("gets focus again after going forward and back", () => {
    noteLeftBy("/import");
    go("/import", false);
    go("/", true);
    expect(takeReturnFocus()).toBe("/import");
    go("/import", true);
    go("/", true);
    expect(takeReturnFocus()).toBe("/import");
  });

  it("gets no focus when home is reached by a link, after a step through history on another page", () => {
    noteLeftBy("/settings");
    go("/settings", false);
    go("/import", false);
    go("/settings", true);
    // Settings' "Back" is a link to home.
    go("/", false);
    expect(takeReturnFocus()).toBeNull();
  });

  it("gets no focus on a link to home, once home was left again after a step back to it", () => {
    noteLeftBy("/settings");
    go("/settings", false);
    // A step back to home that home did not take, then a way out and a link back.
    go("/", true);
    noteLeftBy("/import");
    go("/import", false);
    go("/", false);
    expect(takeReturnFocus()).toBeNull();
  });

  it("gets no focus on a new entry of home reached by a link, after a step back to home that home did not take", () => {
    const history = withEntryKeys();
    noteLeftBy("/settings");
    history.push("/settings");
    // A step back to home's first entry, which home did not take.
    history.step(-1);
    // The wordmark, which notes nothing: home again, in a new entry.
    history.push("/");
    expect(takeReturnFocus()).toBeNull();
  });

  it("is noted for each of home's entries in history, where the browser tells them apart", () => {
    const history = withEntryKeys();
    noteOpened(ID);
    history.push(`/items/${ID}`);
    // The wordmark: home again, in a new entry.
    history.push("/");
    noteLeftBy("/settings");
    history.push("/settings");
    history.step(-1);
    expect(takeReturnFocus()).toBe("/settings");
    history.step(-1);
    expect(takeReturnFocus()).toBeNull();
    history.step(-1);
    expect(takeReturnFocus()).toBe(`/items/${ID}`);
    history.step(+2);
    expect(takeReturnFocus()).toBe("/settings");
  });

  it("is one note for all of home's entries where the browser has no Navigation API", () => {
    noteOpened(ID);
    go(`/items/${ID}`, false);
    go("/", false);
    noteLeftBy("/settings");
    go("/settings", false);
    go("/", true);
    expect(takeReturnFocus()).toBe("/settings");
    go(`/items/${ID}`, true);
    go("/", true);
    expect(takeReturnFocus()).toBe("/settings");
  });

  it("is forgotten with everything else", () => {
    noteLeftBy("/settings");
    go("/settings", false);
    resetOpened();
    go("/", true);
    expect(takeReturnFocus()).toBeNull();
    expect(scrolledWhenLeft()).toBeNull();
  });

  // USE-397
  it("is noted with how far down home was scrolled, for each of home's entries, however often it is asked", () => {
    const history = withEntryKeys();
    const leaveAt = (scrollY: number, href: string) => {
      Object.assign(window, { scrollY });
      noteLeftBy(href);
      history.push(href);
      Object.assign(window, { scrollY: 0 });
    };
    expect(scrolledWhenLeft()).toBeNull();
    leaveAt(420, "/import");
    history.push("/");
    expect(scrolledWhenLeft()).toBeNull();
    leaveAt(0, "/settings");
    history.step(-1);
    expect(scrolledWhenLeft()).toBe(0);
    history.step(-2);
    expect(takeReturnFocus()).toBe("/import");
    expect([scrolledWhenLeft(), scrolledWhenLeft()]).toEqual([420, 420]);
    history.step(+1);
    history.step(-1);
    expect(scrolledWhenLeft()).toBe(420);
  });
});

describe("what the item page saw", () => {
  it("is laid over that account's rows, and leaves the others alone", () => {
    noteSeen(ALICE, ID, ready);
    const rows = withSeen([row(ID), row(ID2)], seenFor(ALICE));
    expect(rows[0]).toMatchObject({ id: ID, status: "ready", title: "Now it has a title", site: "example.com" });
    expect(rows[1]).toEqual(row(ID2));
  });

  it("is never handed to another account, and is dropped when another account notes something", () => {
    noteSeen(ALICE, ID, ready);
    expect(seenFor(BOB).size).toBe(0);
    expect(withSeen([row(ID)], seenFor(BOB))).toEqual([row(ID)]);
    noteSeen(BOB, ID2, ready);
    expect(seenFor(ALICE).size).toBe(0);
    expect(seenFor(BOB).has(ID)).toBe(false);
  });

  // Home shown again reads its rows again (USE-154): what the server sends
  // is newer than what the item page saw before.
  it("is not laid over a row that the server sent after it, until the item page sees something new", () => {
    const waiting: SeenRow = { ...ready, status: "pending", title: "example.com/x", titleFrom: "link" };
    noteSeen(ALICE, ID, waiting);
    noteSeen(ALICE, ID2, ready);
    const sent = row(ID, { status: "ready", title: "Sent by the server" });
    const older = seenBefore(new Map(), seenFor(ALICE), [sent]);
    const drawn = () => withSeen([sent, row(ID2)], seenFor(ALICE), older);
    expect(drawn()[0]).toEqual(sent);
    // A row that was not sent again still shows what was seen.
    expect(drawn()[1].title).toBe("Now it has a title");
    // The same state noted again, as by an item page shown again, changes nothing.
    noteSeen(ALICE, ID, { ...waiting });
    expect(drawn()[0]).toEqual(sent);
    noteSeen(ALICE, ID, { ...ready, title: "Edited since" });
    expect(drawn()[0].title).toBe("Edited since");
    // What was already older stays so when another page comes.
    expect(seenBefore(older, seenFor(ALICE), [row(ID2)]).get(ID)).toEqual(waiting);
  });

  // What tells Back that home has drawn this page before, also when the
  // router made home again (USE-154).
  it("tells a page home has not drawn from one it has, for each account", () => {
    expect(newToHome(ALICE, 1000)).toBe(true);
    noteDrawn(ALICE, 1000);
    expect(newToHome(ALICE, 1000)).toBe(false);
    expect(newToHome(ALICE, 999)).toBe(false);
    expect(newToHome(ALICE, 1001)).toBe(true);
    // An older page drawn again does not make the newer one new.
    noteDrawn(ALICE, 500);
    expect(newToHome(ALICE, 1000)).toBe(false);
    expect(newToHome(BOB, 1)).toBe(true);
    noteDrawn(BOB, 1);
    expect(newToHome(BOB, 1)).toBe(false);
    resetOpened();
    expect(newToHome(BOB, 1)).toBe(true);
  });

  it.each(["saving", "not_saved"] as const)("does not touch a row the server hasn't stored (%s)", (status) => {
    noteSeen(ALICE, ID, ready);
    const local = row(ID, { status } as Partial<ListItem>);
    expect(withSeen([local], seenFor(ALICE))).toEqual([local]);
  });

  it("tells watchers of a change, and not of the same thing twice", () => {
    const heard = vi.fn();
    const stop = watchSeen(heard);
    noteSeen(ALICE, ID, ready);
    noteSeen(ALICE, ID, { ...ready });
    expect(heard).toHaveBeenCalledTimes(1);
    noteSeen(ALICE, ID, { ...ready, title: "Changed" });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    noteSeen(ALICE, ID2, ready);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("holds no picture link, note or address", () => {
    noteSeen(ALICE, ID, ready);
    expect(Object.keys(seenFor(ALICE).get(ID) ?? {}).sort()).toEqual(["heading", "notAnalyzed", "site", "status", "title", "titleFrom", "unreadable"]);
  });

  it("lays the page's heading over home's rows and search's results (USE-313)", () => {
    noteSeen(ALICE, ID, { ...ready, heading: "The page's own heading" });
    expect(withSeen([row(ID, { heading: "Before" })], seenFor(ALICE))[0].heading).toBe("The page's own heading");
    expect(withSeen([{ ...row(ID, { heading: "Before" }), titleFrom: "note" as const }], seenFor(ALICE))[0].heading).toBe("The page's own heading");
    noteSeen(ALICE, ID, { ...ready, heading: null });
    expect(withSeen([row(ID, { heading: "Before" })], seenFor(ALICE))[0].heading).toBeNull();
  });

  it("tells watchers when only the heading changed", () => {
    const heard = vi.fn();
    const stop = watchSeen(heard);
    noteSeen(ALICE, ID, ready);
    noteSeen(ALICE, ID, { ...ready, heading: "Another heading" });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it("carries where the title came from onto a search row, and leaves a home row without it (USE-50)", () => {
    noteSeen(ALICE, ID, ready);
    const found = { ...row(ID), titleFrom: "note" as const };
    expect(withSeen([found], seenFor(ALICE))[0]).toMatchObject({ title: "Now it has a title", titleFrom: "title" });
    expect("titleFrom" in withSeen([row(ID)], seenFor(ALICE))[0]).toBe(false);
  });

  it("tells watchers when only where the title came from changed", () => {
    const heard = vi.fn();
    const stop = watchSeen(heard);
    noteSeen(ALICE, ID, ready);
    noteSeen(ALICE, ID, { ...ready, titleFrom: "note" });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  // USE-336, arch194's case: an item finished, was sent back to wait in
  // another tab, and finished the same way again. The first page read in
  // between drew it waiting; the same state noted fresh is drawn over it.
  it("notes a fresh state even when it equals the one noted, so it is laid over a row a first page drew since", () => {
    const heard = vi.fn();
    const stop = watchSeen(heard);
    noteSeen(ALICE, ID, ready);
    const first = seenFor(ALICE).get(ID);
    // The first page read in between: its waiting row is newer than what was seen.
    const older = seenBefore(new Map(), seenFor(ALICE), [row(ID)]);
    expect(withSeen([row(ID)], seenFor(ALICE), older)[0].status).toBe("pending");
    // Not fresh: kept as it was, so the waiting row stays.
    noteSeen(ALICE, ID, { ...ready });
    expect(seenFor(ALICE).get(ID)).toBe(first);
    expect(withSeen([row(ID)], seenFor(ALICE), older)[0].status).toBe("pending");
    expect(heard).toHaveBeenCalledTimes(1);
    // Fresh: a new state, drawn over the waiting row, and watchers hear it.
    noteSeen(ALICE, ID, { ...ready }, { fresh: true });
    expect(seenFor(ALICE).get(ID)).not.toBe(first);
    expect(withSeen([row(ID)], seenFor(ALICE), older)[0]).toMatchObject({ status: "ready", title: "Now it has a title" });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it("lays the fixed state over a row whose item the page found can't be read, and tells watchers (USE-136)", () => {
    const heard = vi.fn();
    const stop = watchSeen(heard);
    noteSeen(ALICE, ID, ready);
    noteSeen(ALICE, ID, { ...ready, title: "", site: null, titleFrom: "kind", unreadable: true });
    expect(heard).toHaveBeenCalledTimes(2);
    const [shown] = withSeen([row(ID, { title: "made-up title", site: "made-up.example" })], seenFor(ALICE));
    expect(shown).toMatchObject({ title: "", site: null, unreadable: true });
    stop();
  });
});

describe("items deleted in this visit (USE-45)", () => {
  const ID3 = "00000000-0000-4000-8000-000000000003";

  it("are kept per account, and never handed to another", () => {
    noteDeleted(ALICE, ID, "announce");
    expect([...deletedFor(ALICE)]).toEqual([ID]);
    expect(deletedFor(BOB).size).toBe(0);
    noteDeleted(ALICE, ID2, "announce");
    expect([...deletedFor(ALICE)].sort()).toEqual([ID2, ID].sort());
    // Another account's delete drops everything noted for the first.
    noteDeleted(BOB, ID3, "focus");
    expect(deletedFor(ALICE).size).toBe(0);
    expect([...deletedFor(BOB)]).toEqual([ID3]);
  });

  it("note nothing for an id that is not a UUID", () => {
    noteDeleted(ALICE, "not-a-uuid", "announce");
    expect(deletedFor(ALICE).size).toBe(0);
    expect(deletedNoticeFor(ALICE)).toBeNull();
  });

  it("tell the watchers, so the list and the results drop the row at once", () => {
    const told = vi.fn();
    const stop = watchSeen(told);
    noteDeleted(ALICE, ID, "announce");
    expect(told).toHaveBeenCalledTimes(1);
    stop();
  });

  it("are left out of rows, wherever the rows came from", () => {
    noteDeleted(ALICE, ID2, "announce");
    const rows = [row(ID), row(ID2), row(ID3)];
    expect(withoutDeleted(rows, deletedFor(ALICE)).map((each) => each.id)).toEqual([ID, ID3]);
    expect(withoutDeleted(rows, deletedFor(BOB))).toBe(rows);
  });

  it("leave a line on home that is read out or focused once, then only shown, and goes when cleared", () => {
    noteDeleted(ALICE, ID, "announce");
    expect(deletedNoticeFor(BOB)).toBeNull();
    expect(deletedNoticeFor(ALICE)?.mode).toBe("announce");
    noticeShown(ALICE);
    expect(deletedNoticeFor(ALICE)?.mode).toBe("announced");
    noticeShown(ALICE);
    expect(deletedNoticeFor(ALICE)?.mode).toBe("announced");
    noteDeleted(ALICE, ID2, "focus");
    expect(deletedNoticeFor(ALICE)?.mode).toBe("focus");
    noticeShown(BOB);
    expect(deletedNoticeFor(ALICE)?.mode).toBe("focus");
    noticeShown(ALICE);
    expect(deletedNoticeFor(ALICE)?.mode).toBe("focused");
    clearDeletedNotice();
    expect(deletedNoticeFor(ALICE)).toBeNull();
    // The rows stay gone after the line has gone.
    expect(deletedFor(ALICE).has(ID2)).toBe(true);
  });

  it("leave the line as it is when home says it later: the row goes and nothing is said (USE-351)", () => {
    noteDeleted(ALICE, ID, null);
    expect(deletedFor(ALICE).has(ID)).toBe(true);
    expect(deletedNoticeFor(ALICE)).toBeNull();
    noteDeleted(ALICE, ID2, "announce");
    noticeShown(ALICE);
    noteDeleted(ALICE, ID3, null);
    expect(deletedNoticeFor(ALICE)?.mode).toBe("announced");
  });

  it("send focus to the row that took the deleted row's place, else the row above, else nowhere", () => {
    const rows = [row(ID), row(ID2), row(ID3)];
    noteDeleted(ALICE, ID2, "announce");
    expect(replacementPath(rows, `/items/${ID2}`, deletedFor(ALICE))).toBe(`/items/${ID3}`);
    noteDeleted(ALICE, ID3, "announce");
    expect(replacementPath(rows, `/items/${ID3}`, deletedFor(ALICE))).toBe(`/items/${ID}`);
    noteDeleted(ALICE, ID, "announce");
    expect(replacementPath(rows, `/items/${ID}`, deletedFor(ALICE))).toBeNull();
    expect(replacementPath(rows, "/items/unknown", deletedFor(ALICE))).toBeNull();
  });

  it("are forgotten with everything else", () => {
    noteDeleted(ALICE, ID, "announce");
    resetOpened();
    expect(deletedFor(ALICE).size).toBe(0);
    expect(deletedNoticeFor(ALICE)).toBeNull();
  });
});

describe("items the item page found gone (USE-201)", () => {
  const ID3 = "00000000-0000-4000-8000-000000000003";

  it("are kept per account, and never handed to another", () => {
    noteGone(ALICE, ID);
    expect([...goneFor(ALICE)]).toEqual([ID]);
    expect(goneFor(BOB).size).toBe(0);
    noteGone(ALICE, ID2);
    expect([...goneFor(ALICE)].sort()).toEqual([ID2, ID].sort());
    // Another account's drops everything noted for the first.
    noteGone(BOB, ID3);
    expect(goneFor(ALICE).size).toBe(0);
    expect([...goneFor(BOB)]).toEqual([ID3]);
  });

  it("note nothing for an id that is not a UUID", () => {
    noteGone(ALICE, "not-a-uuid");
    expect(goneFor(ALICE).size).toBe(0);
  });

  it("tell the watchers once for each item, so a page drawn with it shows Page not found", () => {
    const told = vi.fn();
    const stop = watchSeen(told);
    noteGone(ALICE, ID);
    noteGone(ALICE, ID);
    expect(told).toHaveBeenCalledTimes(1);
    stop();
  });

  it("are not deletes: home neither drops the row nor says Item deleted.", () => {
    noteGone(ALICE, ID);
    expect(deletedFor(ALICE).size).toBe(0);
    expect(deletedNoticeFor(ALICE)).toBeNull();
    // And a delete is not a find.
    noteDeleted(ALICE, ID2, "announce");
    expect(goneFor(ALICE).has(ID2)).toBe(false);
  });

  it("are forgotten with everything else", () => {
    noteGone(ALICE, ID);
    resetOpened();
    expect(goneFor(ALICE).size).toBe(0);
  });
});
