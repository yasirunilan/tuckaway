import { act, render, screen } from "@testing-library/react";
import { Activity, createElement, type ActivityProps, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PICTURE_FADE } from "@/components/motion";
import { observe, requestSent, resetSpell } from "@/lib/auth/busy-spell";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { itemPath, noteDeleted, noteLeftBy, noteOpened, notePictureShape, pictureShapeFor, resetOpened } from "@/lib/items/opened";
import { toListItem, unreadableListItem, type ListItem } from "@/lib/items/summary";

import { focusWhenDrawn } from "../../../tests/focus-when-gone";
import { renderKept } from "../../../tests/kept-page";
import { ItemList } from "./item-list";
import { DeletedLine, HomeHeading, ItemRow } from "./item-row";
import { SaveProvider } from "./save-provider";
import { SettingsLink } from "./top-bar-actions";

// Back from an item puts focus on the row that was opened, on a simulated
// page (USE-35). What is tested is the app's own part: the note that a row
// was opened, the history step away from the item, and the focus once home is
// drawn. The router going Back and showing home again is not: component
// tests do not run the App Router, so that stays a check by hand
// (docs/ARCHITECTURE.md, "How behaviour is tested").

// Outside the App Router a Link has no router to talk to. A plain link keeps
// what return focus looks for, its href, and a press calls its onNavigate.
vi.mock("next/link", () => ({
  default: ({ href, children, className, onNavigate }: { href: unknown; children?: ReactNode; className?: string; onNavigate?: () => void }) =>
    createElement("a", { href: String(href), className, onClick: (event: Event) => (event.preventDefault(), onNavigate?.()) }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-05T12:00:00Z");

function row(id: string, title: string): ListItem {
  return toListItem({ id, kind: "note", status: "ready", sourceUrl: null, note: "n", skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title });
}

const A = row("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "First made-up item");
const B = row("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Second made-up item");
const C = row("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Third made-up item");

/** Home's list, inside `main` as the page draws it. */
const home = (items: ListItem[], serverNow = NOW) => createElement("main", null, createElement(ItemList, { owner: OWNER, initial: { items, nextCursor: null }, serverNow }));

/** Home's page as it draws it: the top bar's "Settings", then the heading and the list. */
const homePage = (items: ListItem[]) =>
  createElement(
    "div",
    null,
    createElement("header", null, createElement(SettingsLink, { className: "" })),
    createElement("main", null, createElement(HomeHeading), createElement(ItemList, { owner: OWNER, initial: { items, nextCursor: null }, serverNow: NOW })),
  );

/** The browser stepped back through history to home from `pathname`, as Back does. */
function goBackFrom(pathname: string) {
  history.pushState(null, "", pathname);
  history.replaceState(null, "", "/");
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** A row was pressed, its item was shown, and the browser stepped back through history. */
function openThenGoBack(item: ListItem) {
  noteOpened(item.id);
  goBackFrom(itemPath(item.id)!);
}

/** Home is drawn, and its return focus, which waits a moment, has run. */
async function showHome(...pages: ReturnType<typeof createElement>[]) {
  render(createElement(SaveProvider, null, ...pages));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

const linkTo = (item: ListItem) => screen.getAllByRole("link").find((link) => link.getAttribute("href") === itemPath(item.id) && link.checkVisibility());

beforeEach(() => {
  resetOpened();
  history.replaceState(null, "", "/");
});

describe("coming back to home from an item", () => {
  it("puts focus on the link of the row that was opened", async () => {
    openThenGoBack(B);
    await showHome(home([A, B, C]));
    const link = linkTo(B);
    expect(link).toBeDefined();
    expect(document.activeElement).toBe(link);
  });

  it("focuses nothing when home is reached without a step back through history", async () => {
    noteOpened(B.id);
    history.pushState(null, "", itemPath(B.id));
    history.pushState(null, "", "/");
    await showHome(home([A, B, C]));
    expect(document.activeElement).toBe(document.body);
  });

  it("puts focus on the visible row, not on the same row in a hidden copy of home", async () => {
    openThenGoBack(B);
    // The router keeps a page it left, hidden. Its copy comes first in the document.
    const kept = createElement("div", { style: { display: "none" } }, home([A, B, C]));
    // The one on screen was read later: a home drawn again from a page it has drawn asks the server (USE-154).
    await showHome(kept, home([A, B, C], NOW + 60_000));
    const links = document.querySelectorAll(`main li a[href="${itemPath(B.id)}"]`);
    expect(links).toHaveLength(2);
    expect(links[0].checkVisibility()).toBe(false);
    expect(document.activeElement).toBe(links[1]);
  });

  it("puts focus on the row that took the place of a deleted item", async () => {
    openThenGoBack(B);
    noteDeleted(OWNER, B.id, "announce");
    await showHome(home([A, B, C]));
    expect(linkTo(B)).toBeUndefined();
    expect(document.activeElement).toBe(linkTo(C));
  });

  it("puts focus on the row above when the deleted item was the last row", async () => {
    openThenGoBack(C);
    noteDeleted(OWNER, C.id, "announce");
    await showHome(home([A, B, C]));
    expect(document.activeElement).toBe(linkTo(B));
  });

  it("puts focus on the empty state's heading when no row is left", async () => {
    openThenGoBack(B);
    noteDeleted(OWNER, B.id, "announce");
    await showHome(home([B]));
    expect(screen.queryAllByRole("link").filter((link) => link.getAttribute("href")?.startsWith("/items/"))).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Save your first item" }));
  });
});

// USE-251: home shown in a deleted item's place. The line by itself: all of
// home sets a state as it is shown, which makes React run every effect at once.
describe('"Item deleted.", focused as home is shown in the item\'s place', () => {
  it("has focus by the end of the task that shows it, without scrolling", async () => {
    const show = renderKept((mode) => createElement("main", null, createElement(Activity, { mode } as ActivityProps, createElement(DeletedLine, { owner: OWNER, className: "" }))));
    act(() => show("hidden"));
    noteDeleted(OWNER, B.id, "focus");
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const line = () => screen.queryByText("Item deleted.")?.closest("p") ?? null;
    const focused = await focusWhenDrawn(() => line() !== null && line()!.style.display !== "none", () => show("visible"));
    expect(focused).toBe(line());
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
    expect(document.activeElement).toBe(focused);
  });
});

// USE-188: a step back to home puts focus on the control that led away from
// it, wherever the person went from there, and on home's heading when that
// control is gone and is not a row.
describe("coming back to home from another page", () => {
  it("puts focus on Settings on the Back from it, not on the row opened before", async () => {
    openThenGoBack(B);
    noteLeftBy("/settings");
    goBackFrom("/settings");
    await showHome(homePage([A, B, C]));
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Settings" }));
  });

  it("puts focus on the row on the Back from its item, after a Back from Settings", async () => {
    noteLeftBy("/settings");
    goBackFrom("/settings");
    openThenGoBack(B);
    await showHome(homePage([A, B, C]));
    expect(document.activeElement).toBe(linkTo(B));
  });

  it("puts focus on home's heading when the control that led away is gone", async () => {
    // The guide's "Import screenshots", and a list has taken the guide's place meanwhile.
    noteLeftBy("/import");
    goBackFrom("/import");
    await showHome(homePage([A, B, C]));
    const heading = screen.getByRole("heading", { level: 1, name: "Saved items" });
    expect(document.activeElement).toBe(heading);
    expect(heading.tabIndex).toBe(-1);
  });

  it("puts focus on home's heading when the row that led away is nowhere in the list", async () => {
    openThenGoBack(B);
    await showHome(homePage([A, C]));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Saved items" }));
  });
});

// USE-130 fix round 1: a server-drawn thumbnail can fail before the page's
// script runs (a quick 429 from the image route), and then no error event
// arrives. The simulated page loads no picture, so every <img> in it is
// already `complete` with no width, as a failed one is.
describe("a thumbnail that failed before the page's script ran", () => {
  const ROUTE = "/api/items/dddddddd-dddd-4ddd-8ddd-dddddddddddd/image";
  const PICTURE = toListItem(
    { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", kind: "image", status: "ready", sourceUrl: null, note: null, skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title: "A made-up picture" },
    ROUTE,
  );
  const pictures = () => document.querySelectorAll("main li img");

  it("shows the placeholder, not the browser's broken-image icon", async () => {
    await showHome(home([PICTURE]));
    expect(pictures()).toHaveLength(0);
    // The placeholder's image icon is there instead.
    expect(document.querySelector("main li svg")).not.toBeNull();
  });

  // USE-148: until the script runs, nothing above can remove a failed
  // picture, so the page the server draws carries the cover in CSS alone: an
  // `::after` layer in `sunken` over the whole picture, which Chromium draws
  // only for a picture that failed (checked there by the designer, and by QA
  // on the built app; the simulated page draws no CSS).
  it("is drawn by the server with the CSS cover that hides a failed picture before the script runs", () => {
    const page = new DOMParser().parseFromString(renderToString(createElement(SaveProvider, null, home([PICTURE]))), "text/html");
    const picture = page.querySelector("main li img");
    expect(picture?.getAttribute("src")).toBe(ROUTE);
    const classes = picture?.getAttribute("class")?.split(" ");
    // The picture fills the thumbnail's box, and the layer fills the picture.
    expect(classes).toEqual(expect.arrayContaining(["absolute", "inset-0", "size-full", "after:absolute", "after:inset-0", "after:bg-sunken"]));
    // The kind icon is under it, for when the script removes the picture.
    expect(picture?.parentElement?.querySelector("svg")).not.toBeNull();
  });

  it.each([
    ["not yet asked for (lazy)", false, 0],
    ["loaded", true, 64],
  ])("keeps a picture that is %s", async (_what, complete, width) => {
    const completeSpy = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(complete);
    const widthSpy = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(width);
    try {
      await showHome(home([PICTURE]));
      expect(pictures()).toHaveLength(1);
      expect(pictures()[0].getAttribute("src")).toBe(ROUTE);
    } finally {
      completeSpy.mockRestore();
      widthSpy.mockRestore();
    }
  });
});

// USE-338: the row's small copy is the whole picture, so its sides give the
// item page the shape of the picture's box. They are read at the tap alone.
// The simulated page loads no picture, so its sides are stood in for.
describe("the shape of a row's picture, noted at a tap on the row", () => {
  const ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const saved = { id: ID, status: "ready" as const, sourceUrl: null, note: null, skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title: "A made-up title" };
  const IMAGE = toListItem({ ...saved, kind: "image" }, `/api/items/${ID}/image`);
  const drawRow = (item: ListItem, firstFrame: boolean) =>
    act(async () => void render(createElement(SaveProvider, null, createElement("ul", null, createElement(ItemRow, { item, now: NOW, timeZone: "UTC", firstFrame })))));
  const tap = () => act(async () => screen.getByRole("link").click());

  /** What the browser would say of the row's picture. */
  function pictureIs(complete: boolean, width: number, height: number) {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(complete);
    const sides = [vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(width), vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(height)];
    return () => sides.map((side) => side.mock.calls.length);
  }

  beforeEach(resetOpened);
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["home's or search's", true],
    ["the share page's", false],
  ])("%s row notes it at the tap, and reads nothing of the picture before", async (_whose, firstFrame) => {
    const read = pictureIs(false, 180, 400);
    await drawRow(IMAGE, firstFrame);
    await act(async () => void document.querySelector("li img")!.dispatchEvent(new Event("load")));
    expect(read()).toEqual([0, 0]);
    expect(pictureShapeFor(ID)).toBeNull();
    await tap();
    expect(pictureShapeFor(ID)).toEqual({ width: 180, height: 400 });
  });

  it("notes nothing for a picture that hasn't loaded", async () => {
    pictureIs(false, 0, 0);
    await drawRow(IMAGE, true);
    await tap();
    expect(pictureShapeFor(ID)).toBeNull();
  });

  it("notes nothing for a picture that failed", async () => {
    pictureIs(false, 180, 400);
    await drawRow(IMAGE, true);
    await act(async () => void document.querySelector("li img")!.dispatchEvent(new Event("error")));
    await tap();
    expect(pictureShapeFor(ID)).toBeNull();
  });

  it.each([
    ["a link", toListItem({ ...saved, kind: "link", sourceUrl: "https://example.com/a" })],
    ["a note", toListItem({ ...saved, kind: "note", note: "n" })],
    ["a picture with no small copy", toListItem({ ...saved, kind: "image" })],
    ["an item that can't be read", unreadableListItem({ ...saved, kind: "image" })],
  ])("notes nothing for %s", async (_what, item) => {
    pictureIs(true, 180, 400);
    await drawRow(item, true);
    await tap();
    expect(pictureShapeFor(ID)).toBeNull();
  });

  it("leaves the exact shape that the item page has noted", async () => {
    pictureIs(true, 185, 400);
    notePictureShape(ID, 1179, 2556);
    await drawRow(IMAGE, true);
    await tap();
    expect(pictureShapeFor(ID)).toEqual({ width: 1179, height: 2556 });
  });
});

// USE-226, docs/DESIGN.md "Tuckaway is busy in the other places", section 4:
// a failed picture doesn't say why, so each failed thumbnail tries once more
// at the first answer that isn't busy to a request sent after it failed. The
// answers are the page's own, as busy-spell.ts takes them in.
describe("a thumbnail that failed, when a busy spell ends", () => {
  const ROUTE = "/api/items/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/image";
  const PICTURE = toListItem(
    { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", kind: "image", status: "ready", sourceUrl: null, note: null, skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title: "A made-up picture" },
    ROUTE,
  );
  const pictures = () => document.querySelectorAll("main li img");
  /** As the browser hands back an answer from this app's own address, or another's. */
  const from = (response: Response, type: ResponseType = "basic") => Object.defineProperty(response, "type", { value: type });
  const clear = () => from(new Response("{}", { status: 200 }));
  const busy = () => from(sessionBusyResponse());
  const answer = (response: Response, request = requestSent()) =>
    act(() => {
      observe(request, response);
    });
  const failAgain = () => act(async () => void pictures()[0].dispatchEvent(new Event("error")));

  beforeEach(() => {
    resetSpell();
  });

  it("draws its picture again, still lazy, at the first answer that isn't busy to a request sent after it failed", async () => {
    const early = requestSent();
    // The simulated page loads no picture: it fails as the page is drawn.
    await showHome(home([PICTURE]));
    expect(pictures()).toHaveLength(0);
    await answer(busy());
    expect(pictures()).toHaveLength(0);
    // Sent before it failed: no news of now.
    await answer(clear(), early);
    expect(pictures()).toHaveLength(0);
    // Another address's answer says nothing about the session.
    await answer(from(new Response("{}"), "cors"));
    expect(pictures()).toHaveLength(0);
    await answer(clear());
    expect(pictures()).toHaveLength(1);
    expect(pictures()[0].getAttribute("src")).toBe(ROUTE);
    expect(pictures()[0].getAttribute("loading")).toBe("lazy");
  });

  it("gets that one try after any failure, busy or not, as with a missing file", async () => {
    await showHome(home([PICTURE]));
    await answer(from(Response.json({ error: "unavailable" }, { status: 503 })));
    expect(pictures()).toHaveLength(1);
  });

  it("keeps its placeholder after failing that try until a later request is answered busy and one after it isn't, so nothing loops", async () => {
    await showHome(home([PICTURE]));
    await answer(clear());
    expect(pictures()).toHaveLength(1);
    await failAgain();
    expect(pictures()).toHaveLength(0);
    await answer(clear());
    await answer(clear());
    expect(pictures()).toHaveLength(0);
    await answer(busy());
    expect(pictures()).toHaveLength(0);
    await answer(clear());
    expect(pictures()).toHaveLength(1);
    // The next spell doesn't take it away again.
    await answer(busy());
    expect(pictures()).toHaveLength(1);
  });

  // Look A's moment 8 (USE-312): the try arrives while its box is on screen,
  // so it fades in, even when the first picture failed before the page's
  // script ran, as this one does.
  it("fades its picture in as that try arrives, as a picture arriving on screen does", async () => {
    await showHome(home([PICTURE]));
    expect(pictures()).toHaveLength(0);
    const classes = () => pictures()[0].getAttribute("class")?.split(" ") ?? [];
    const loading = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    try {
      await answer(clear());
      expect(classes()).toContain("opacity-0");
      await act(async () => void pictures()[0].dispatchEvent(new Event("load")));
      expect(classes()).not.toContain("opacity-0");
      expect(classes()).toEqual(expect.arrayContaining(PICTURE_FADE.split(" ")));
    } finally {
      loading.mockRestore();
    }
  });

  it("doesn't try again for a spell seen only before its one more try failed", async () => {
    await showHome(home([PICTURE]));
    const seen = requestSent();
    await answer(clear());
    await failAgain();
    // A busy answer to a request sent before that failure, come late.
    await answer(busy(), seen);
    await answer(clear());
    expect(pictures()).toHaveLength(0);
  });
});
