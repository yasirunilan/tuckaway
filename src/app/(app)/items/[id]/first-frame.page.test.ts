import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement, StrictMode, Suspense, use, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";
import { handOffFor, noteOpened, resetOpened } from "@/lib/items/opened";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";
import { toListItem, unreadableListItem, type ItemKind, type ListItem } from "@/lib/items/summary";

import NotFound from "../../not-found";
import { SaveProvider } from "../../save-provider";
import { ItemFirstFrame } from "./first-frame";
import { ItemLoadError, ItemScreen } from "./item-view";
import { ItemSkeleton } from "./skeleton";

// The item page's first frame at a tap on a row (USE-313; docs/DESIGN.md,
// A5): the page's own boundary, as page.tsx draws it, with the row's
// heading over the loading shape until the answer takes its place. The
// router's part, drawing the kept frame at the tap, is checked in
// tests/built/.

const params: { id: string } = { id: "" };
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {}, prefetch() {} }),
  useParams: () => params,
  usePathname: () => `/items/${params.id}`,
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ID2 = "00000000-0000-4000-8000-000000000002";

function source(kind: ItemKind, change: { title?: string | null; url?: string | null } = {}) {
  return { id: ID, kind, status: "ready" as const, sourceUrl: kind === "link" ? (change.url ?? "https://example.com/a") : null, note: kind === "note" ? "the note's own words" : null, skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title: change.title ?? null };
}

const rowOf = (kind: ItemKind, change: { title?: string | null; url?: string | null } = {}): ListItem => toListItem(source(kind, change));

function detail(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: ID,
    kind: "note",
    status: "ready",
    readFailure: null,
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A made-up title",
    titleChanged: false,
    tagsChanged: false,
    url: null,
    finalUrl: null,
    note: "kept",
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: false,
    ...change,
  };
}

/** The server's answer, held until the test gives it. */
function heldAnswer() {
  let give!: (node: ReactNode) => void;
  const answer = new Promise<ReactNode>((resolve) => (give = resolve));
  function Answer() {
    return use(answer);
  }
  return {
    Answer,
    async give(node: ReactNode) {
      await act(async () => {
        give(node);
        await answer;
      });
    },
  };
}

/** The item page's `main` as page.tsx draws it: the boundary, with the first frame as its fallback. */
async function drawPage(Answer: () => ReactNode, state?: SaveState, strict = false) {
  const page = createElement(SaveProvider, state ? { initial: state } : null, createElement("main", null, createElement(Suspense, { fallback: createElement(ItemFirstFrame) }, createElement(Answer))));
  await act(async () => {
    render(strict ? createElement(StrictMode, null, page) : page);
  });
}

const heading = () => screen.getByRole("heading", { level: 1 });
const main = () => document.querySelector("main")!;

beforeEach(() => {
  resetOpened();
  params.id = ID;
  history.replaceState(null, "", "/");
});

afterEach(() => {
  resetOpened();
});

describe("the item page's first frame, after a tap on a row", () => {
  const unreadable = unreadableListItem({ id: ID, kind: "image", status: "ready", skipAi: false, createdAt: "2026-12-05T11:00:00+00:00" });
  it.each([
    ["the item's title", rowOf("link", { title: "A made-up page title" }), "Link: A made-up page title"],
    ["an untitled link's host", rowOf("link", { url: "https://www.example.com:8443/x" }), "Link: www.example.com:8443"],
    ["the kind's word for an untitled note", rowOf("note"), "Note: Note"],
    ["the kind's word for an untitled image", rowOf("image"), "Image: Image"],
    ["the fixed words for an item that can't be shown", unreadable, "Image: This item can't be shown"],
  ])("shows %s as the page's heading, over the loading shape", async (_what, row, read) => {
    noteOpened(ID, row);
    const { Answer } = heldAnswer();
    await drawPage(Answer);

    const h1 = heading();
    expect(h1.textContent).toBe(read);
    // Takes no focus, and nothing moves it.
    expect(h1.hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).toBe(document.body);
    // Saved words are isolated; the fixed words are the app's own.
    expect(h1.querySelector("bdi")?.textContent ?? null).toBe(row.unreadable ? null : row.heading);
    // Only the bars are busy; the heading is not part of what is loading.
    expect(h1.closest('[aria-busy="true"]')).toBeNull();
    const busy = main().querySelectorAll('[aria-busy="true"]');
    expect(busy).toHaveLength(1);
    expect(busy[0].querySelector('[role="status"]')?.textContent).toBe("Loading this item…");
    const bars = busy[0].querySelectorAll('[aria-hidden="true"] .bg-sunken');
    expect(bars).toHaveLength(3);
    // Never the note's words, the address or "Reading this page…".
    expect(main().textContent).not.toMatch(/the note's own words|https:|Reading this/);
  });

  it("shows the heading under StrictMode too, where React draws it twice", async () => {
    noteOpened(ID, rowOf("link", { title: "A made-up page title" }));
    const { Answer } = heldAnswer();
    await drawPage(Answer, undefined, true);
    expect(heading().textContent).toBe("Link: A made-up page title");
  });

  it("is used up once drawn: the page drawn again has the title bar", async () => {
    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    await drawPage(heldAnswer().Answer);
    expect(heading().textContent).toBe("Note: A made-up title");
    expect(handOffFor(ID)).toBeNull();
    cleanup();
    await drawPage(heldAnswer().Answer);
    expect(main().innerHTML).toBe(renderToString(createElement(ItemSkeleton)));
  });
});

describe("the item page's loading state, with nothing usable handed over", () => {
  const skeleton = renderToString(createElement(ItemSkeleton));

  it.each([
    ["no tap", () => {}],
    ["a tap on another item's row", () => noteOpened(ID2, rowOf("note", { title: "Another item" }))],
    ["a row whose heading is too long to hand over", () => noteOpened(ID, { ...rowOf("note"), heading: null })],
    ["a row that hands nothing, as on the share page", () => noteOpened(ID)],
  ])("is today's, with the title bar, after %s", async (_what, before) => {
    before();
    const { Answer } = heldAnswer();
    await drawPage(Answer);
    expect(main().innerHTML).toBe(skeleton);
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("is today's after a step through history onto the item", async () => {
    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    history.pushState(null, "", `/items/${ID}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    const { Answer } = heldAnswer();
    await drawPage(Answer);
    expect(main().innerHTML).toBe(skeleton);
  });
});

describe("the server's answer to the first frame", () => {
  async function tapThenDraw(row: ListItem, state?: SaveState) {
    noteOpened(ID, row);
    const held = heldAnswer();
    await drawPage(held.Answer, state);
    return held;
  }

  it("keeps the same words in place, with nothing said and focus where it was", async () => {
    const held = await tapThenDraw(rowOf("note", { title: "A made-up title" }));
    const before = heading();
    expect(before.textContent).toBe("Note: A made-up title");
    await held.give(createElement(ItemScreen, { owner: OWNER, initial: detail() }));
    const after = heading();
    expect(after.textContent).toBe("Note: A made-up title");
    expect(after.className).toBe(before.className);
    // The loaded page's heading can take focus from script, as before USE-313.
    expect(after.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(document.body);
    for (const region of document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')) expect(region.textContent).not.toContain("A made-up title");
    expect(screen.queryByText("Loading this item…")).toBeNull();
  });

  it("replaces different words at once", async () => {
    const held = await tapThenDraw(rowOf("note", { title: "The row's old title" }));
    await held.give(createElement(ItemScreen, { owner: OWNER, initial: detail({ title: "Changed since" }) }));
    expect(heading().textContent).toBe("Note: Changed since");
    expect(document.body.textContent).not.toContain("The row's old title");
  });

  it("is the fixed words when the page finds the item can't be read", async () => {
    const held = await tapThenDraw(rowOf("note", { title: "The row's old title" }));
    await held.give(createElement(ItemScreen, { owner: OWNER, initial: detail({ unreadable: true, title: null, note: null }) }));
    expect(heading().textContent).toBe("Note: This item can't be shown");
    expect(document.body.textContent).not.toContain("The row's old title");
  });

  it.each([
    ["Page not found, for an item that is gone or another account's", () => createElement(NotFound), "Page not found"],
    ["Couldn't load", () => createElement(ItemLoadError), "Couldn't load this item"],
  ])("takes the words away with %s", async (_what, answer, shown) => {
    const held = await tapThenDraw(rowOf("note", { title: "The row's old title" }));
    await held.give(answer());
    expect(heading().textContent).toBe(shown);
    expect(document.body.textContent).not.toContain("The row's old title");
  });

  it("takes the words away with the notice that the app has changed", async () => {
    const held = await tapThenDraw(rowOf("note", { title: "The row's old title" }), { ...INITIAL_SAVE_STATE, owner: OWNER, stale: true });
    await held.give(createElement(ItemLoadError));
    expect(document.body.textContent).not.toContain("The row's old title");
    expect(document.body.textContent).not.toContain("Couldn't load this item");
  });

  it("lets go of what the row handed over even when the first frame was never drawn", async () => {
    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    await act(async () => {
      render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: detail() })));
    });
    expect(handOffFor(ID)).toBeNull();
  });
});
