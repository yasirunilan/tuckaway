import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { itemPath, noteOpened, noteSeen, openedFromList, resetOpened, seenFor, takeReturnFocus, watchSeen, withSeen, type SeenRow } from "./opened";
import type { ListItem } from "./summary";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ID2 = "00000000-0000-4000-8000-000000000002";

const ready: SeenRow = { status: "ready", title: "Now it has a title", site: "example.com", notAnalyzed: false };
const row = (id: string, change: Partial<ListItem> = {}) => ({ id, kind: "link", status: "pending", title: "example.com/x", site: null, notAnalyzed: false, createdAt: "2026-12-05T11:00:00.000000Z", ...change }) as ListItem;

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

  it("listens to history once, however many rows are opened", () => {
    noteOpened(ID);
    noteOpened(ID2);
    expect(listeners.length).toBeLessThanOrEqual(1);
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

  it("does not touch a row that is still uploading", () => {
    noteSeen(ALICE, ID, ready);
    const uploading = row(ID, { status: "uploading" } as Partial<ListItem>);
    expect(withSeen([uploading], seenFor(ALICE))).toEqual([uploading]);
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
    expect(Object.keys(seenFor(ALICE).get(ID) ?? {}).sort()).toEqual(["notAnalyzed", "site", "status", "title"]);
  });
});
