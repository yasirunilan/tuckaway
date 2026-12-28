import { act, cleanup, render, screen } from "@testing-library/react";
import { Activity, createElement, startTransition, StrictMode, Suspense, use, useLayoutEffect, type ActivityProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";
import { handOffFor, noteOpened, resetOpened } from "@/lib/items/opened";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";
import { toListItem, unreadableListItem, type ItemKind, type ListItem } from "@/lib/items/summary";

import NotFound from "../../not-found";
import { SaveProvider } from "../../save-provider";
import { ItemArrival, ItemFirstFrame } from "./first-frame";
import { ItemLoadError, ItemScreen } from "./item-view";
import { ItemSkeleton } from "./skeleton";

// The item page's first frame at a tap on a row (USE-313; docs/DESIGN.md,
// A5): the page's own boundary, as page.tsx draws it, with the row's
// heading over the loading shape until the answer takes its place. The
// router's part, drawing the kept frame at the tap, is checked in
// tests/built/. After a tap with the frame kept, the first frame is the
// boundary's content, not its fallback: React holds what replaces a fallback
// until 300ms after the fallback showed. Before the frame has arrived the
// router can draw the fallback, which draws the same first frame.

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
    sharedTitle: null,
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

/**
 * How many times the boundary's fallback has been put in the page. Counted
 * when it is committed, not when it is rendered: React also renders a
 * fallback while it tries a deferred render, and throws that away.
 */
const drawn = { fallbacks: 0 };
function Fallback() {
  useLayoutEffect(() => {
    drawn.fallbacks += 1;
  }, []);
  return createElement(ItemFirstFrame);
}

/** The item page's `main` as page.tsx draws it: the boundary, with the loading state as its fallback, and the item inside ItemArrival (or, with `arrival` false, straight inside the boundary). */
function pageOf(Answer: () => ReactNode, state?: SaveState, arrival = true) {
  const item = arrival ? createElement(ItemArrival, null, createElement(Answer)) : createElement(Answer);
  return createElement(SaveProvider, state ? { initial: state } : null, createElement("main", null, createElement(Suspense, { fallback: createElement(Fallback) }, item)));
}

async function drawPage(Answer: () => ReactNode, state?: SaveState, strict = false) {
  const page = pageOf(Answer, state);
  await act(async () => {
    render(strict ? createElement(StrictMode, null, page) : page);
  });
}

const heading = () => screen.getByRole("heading", { level: 1 });
const main = () => document.querySelector("main")!;

beforeEach(() => {
  resetOpened();
  drawn.fallbacks = 0;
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
    // Moment 9's band (USE-312) crosses each of the three bars, and never the heading.
    for (const bar of bars) expect(bar.classList).toContain("loading-bar");
    expect(main().querySelectorAll(".loading-bar")).toHaveLength(3);
    expect(h1.closest(".loading-bar")).toBeNull();
    // Never the note's words, the address or "Reading this page…".
    expect(main().textContent).not.toMatch(/the note's own words|https:|Reading this/);
    // Drawn as the boundary's content: its fallback never showed.
    expect(drawn.fallbacks).toBe(0);
  });

  it("draws the same first frame from the boundary's fallback, as on a tap before the frame has arrived", async () => {
    const row = rowOf("note", { title: "A made-up title" });
    noteOpened(ID, row);
    await drawPage(heldAnswer().Answer);
    const asContent = main().innerHTML;
    expect(drawn.fallbacks).toBe(0);
    cleanup();

    noteOpened(ID, row);
    const { Answer } = heldAnswer();
    await act(async () => {
      render(pageOf(Answer, undefined, false));
    });
    expect(drawn.fallbacks).toBe(1);
    expect(heading().textContent).toBe("Note: A made-up title");
    expect(main().innerHTML).toBe(asContent);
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

describe("the item page the router keeps, shown again (USE-201)", () => {
  /** The page as the router keeps it, with `answer` as the server's answer in it. */
  const kept = (mode: "visible" | "hidden", answer: ReactNode, strict: boolean) => {
    const page = createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(Suspense, { fallback: createElement(Fallback) }, createElement(ItemArrival, null, answer))));
    return strict ? createElement(StrictMode, null, page) : page;
  };

  it.each([
    ["with a new answer, as at a tap on its row after Back", true, false],
    ["with a new answer, as at a tap on its row after Back, in Strict Mode", true, true],
    ["with the same answer, as by Forward", false, false],
  ])("%s: keeps the item it drew, and never draws the first frame over it", async (_how, push, strict) => {
    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    const first = createElement("article", null, "the item");
    const view = render(kept("visible", first, strict));
    await act(async () => {});
    const article = main().querySelector("article");
    expect(article?.textContent).toBe("the item");
    view.rerender(kept("hidden", first, strict));
    await act(async () => {});

    // The row hands over its heading again at the tap.
    if (push) noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    const frames: string[] = [];
    const observer = new MutationObserver(() => {
      if (main().querySelector(".loading-bar")) frames.push(main().innerHTML);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      await act(async () => {
        view.rerender(kept("visible", push ? createElement("article", null, "the item, read again") : first, strict));
      });
    } finally {
      observer.disconnect();
    }
    expect(article!.isConnected).toBe(true);
    expect(main().querySelector("article")).toBe(article);
    expect(article!.textContent).toBe(push ? "the item, read again" : "the item");
    expect(frames).toEqual([]);
    expect(drawn.fallbacks).toBe(0);
  });

  /** The item as the server reads it: drawn once `words` is in. */
  function Read({ words }: { words: Promise<string> }) {
    return createElement("article", null, use(words));
  }
  /** Words already in, which `use` reads without waiting. */
  const ready = (words: string) => Object.assign(Promise.resolve(words), { status: "fulfilled", value: words });

  it.each([
    ["", false],
    [", in Strict Mode", true],
  ])("with a new answer still on its way, as at a tap on its row with the page's empty frame in the tab%s: the kept item shows at once, whole, and the answer takes its place once in", async (_how, strict) => {
    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    const first = createElement(Read, { words: ready("the item") });
    const view = render(kept("visible", first, strict));
    await act(async () => {});
    const article = main().querySelector("article")!;
    expect(article.textContent).toBe("the item");
    view.rerender(kept("hidden", first, strict));
    await act(async () => {});

    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    let give!: (words: string) => void;
    const coming = new Promise<string>((resolve) => (give = resolve));
    const hidden = () => {
      for (let at: HTMLElement | null = article; at; at = at.parentElement) if (at.style.display === "none") return true;
      return false;
    };
    const frames: string[] = [];
    const observer = new MutationObserver(() => {
      if (main().querySelector(".loading-bar") || hidden()) frames.push(main().innerHTML);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    try {
      await act(async () => {
        view.rerender(kept("visible", createElement(Read, { words: coming }), strict));
      });
      expect(main().querySelector("article")).toBe(article);
      expect(article.textContent).toBe("the item");
      expect(hidden()).toBe(false);
      await act(async () => {
        give("the item, read again");
        await coming;
      });
    } finally {
      observer.disconnect();
    }
    expect(main().querySelector("article")).toBe(article);
    expect(article.textContent).toBe("the item, read again");
    expect(frames).toEqual([]);
    expect(drawn.fallbacks).toBe(0);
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
    expect(drawn.fallbacks).toBeGreaterThan(0);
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

describe("the item arriving after the first frame (USE-313, line 5)", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const loaded = () => document.querySelector('main h1[tabindex="-1"]');

  /**
   * Draws the page as the router does at a tap, in a transition, and gives
   * the item 50ms after the first drawing. Outside `act`, which skips React's
   * hold on a fallback: React schedules the work itself, as in the browser.
   * Returns what was drawn first, and how long after it the item showed.
   */
  async function arriving() {
    let give!: (node: ReactNode) => void;
    const answer = new Promise<ReactNode>((resolve) => (give = resolve));
    const Answer = () => use(answer);
    const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const times: { first: number | null; loaded: number | null } = { first: null, loaded: null };
    const observer = new MutationObserver(() => {
      const now = performance.now();
      if (times.first === null && document.querySelector("main")?.firstChild) times.first = now;
      if (times.loaded === null && loaded()) times.loaded = now;
    });
    observer.observe(container, { childList: true, subtree: true, characterData: true });
    try {
      startTransition(() => root.render(pageOf(Answer)));
      while (times.first === null) await sleep(1);
      const first = { heading: screen.queryByRole("heading", { level: 1 })?.textContent ?? null, html: main().innerHTML };
      await sleep(50);
      give(createElement(ItemScreen, { owner: OWNER, initial: detail() }));
      const until = performance.now() + 1000;
      while (times.loaded === null && performance.now() < until) await sleep(5);
      return { first, after: times.loaded === null ? null : times.loaded - times.first, heading: loaded()?.textContent ?? null };
    } finally {
      observer.disconnect();
      root.unmount();
      container.remove();
      globals.IS_REACT_ACT_ENVIRONMENT = true;
    }
  }

  it("shows the item as soon as it arrives after a tap, never held for 300ms, and never draws the fallback", async () => {
    noteOpened(ID, rowOf("note", { title: "A made-up title" }));
    const { first, after, heading } = await arriving();
    expect(first.heading).toBe("Note: A made-up title");
    expect(heading).toBe("Note: A made-up title");
    // Given 50ms after the first drawing; React would hold it until 300ms.
    expect(after).toBeLessThan(150);
    expect(drawn.fallbacks).toBe(0);
  });

  it("draws today's loading state, then the item, with nothing handed over", async () => {
    const { first, after, heading } = await arriving();
    expect(first).toEqual({ heading: null, html: renderToString(createElement(ItemSkeleton)) });
    expect(drawn.fallbacks).toBeGreaterThan(0);
    expect(after).not.toBeNull();
    expect(heading).toBe("Note: A made-up title");
  });
});
