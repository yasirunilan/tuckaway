import { act, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { observe, requestSent, resetSpell } from "@/lib/auth/busy-spell";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { itemPath, noteDeleted, noteOpened, resetOpened } from "@/lib/items/opened";
import { toListItem, type ListItem } from "@/lib/items/summary";

import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

// Back from an item puts focus on the row that was opened, on a simulated
// page (USE-35). What is tested is the app's own part: the note that a row
// was opened, the history step away from the item, and the focus once home is
// drawn. The router going Back and showing home again is not: component
// tests do not run the App Router, so that stays a check by hand
// (docs/ARCHITECTURE.md, "How behaviour is tested").

// Outside the App Router a Link has no router to talk to. A plain link keeps
// what return focus looks for: the row's href.
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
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

/** A row was pressed, its item was shown, and the browser stepped back through history. */
function openThenGoBack(item: ListItem) {
  noteOpened(item.id);
  history.pushState(null, "", itemPath(item.id));
  history.replaceState(null, "", "/");
  window.dispatchEvent(new PopStateEvent("popstate"));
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
