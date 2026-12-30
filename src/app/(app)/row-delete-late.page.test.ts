import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_DELETE_ITEM_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { deletedFor, deletedNoticeFor, itemPath, noteDeleted, noteOpened, resetOpened } from "@/lib/items/opened";
import { toListItem, type ListItem } from "@/lib/items/summary";
import { startSearch, type SearchState } from "@/lib/search/state";

import { AddControl } from "./add-control";
import { LANDING_MS } from "./answer-region";
import { ItemList } from "./item-list";
import { HomeHeading } from "./item-row";
import { STEP_MARK } from "./page-change";
import { SaveProvider } from "./save-provider";

// USE-351: a delete started from a row, on home or in search results, whose
// answer lands after home was left (docs/DESIGN.md, "After deleting from a
// row"). It acts only on home, and only once home is shown. The router keeps
// a page that is left hidden in <Activity>, as late-answers.page.test.ts
// says; each case runs with and without Strict Mode, which runs the hide's
// clean-up once more as the page is shown. close() sends its event a task
// later here, as Chrome does.

// Opening the add sheet warms the save's function with a request of its own.
vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-21T12:00:00Z");
const ELSEWHERE = "/settings";
const DELETE_FAILED = "Couldn't delete this item. It is still saved. Something went wrong on our side. Try again.";

const row = (id: string, title: string): ListItem =>
  toListItem({ id, kind: "note", status: "ready", sourceUrl: null, note: "n", skipAi: false, createdAt: "2026-12-21T11:00:00+00:00", title });
const A = row("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "First made-up item");
const B = row("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Second made-up item");
const C = row("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Third made-up item");

/** Search results for `items`, as they are on screen after a search settled. */
const results = (items: ListItem[]): SearchState => ({
  ...startSearch(OWNER),
  text: "made-up",
  announcement: `${items.length} matches`,
  view: { kind: "results", query: "made-up", items: items.map((item) => ({ ...item, titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } })), more: false },
});

/** The deletes sent, whose answers the test gives, and a save's. Home's own ask as it is shown again stays unanswered. */
function heldDeletes() {
  const answers: ((response: Response) => void)[] = [];
  const saves: ((response: Response) => void)[] = [];
  const sent: string[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>((resolve) => saves.push(resolve));
    if (init?.method !== "DELETE") return new Promise<Response>(() => {});
    sent.push(url);
    return new Promise<Response>((resolve) => answers.push(resolve));
  });
  return {
    sent,
    async failSave() {
      await act(async () => {
        saves.shift()!(new Response(null, { status: 500 }));
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    async answer(response: Response) {
      const next = answers.shift();
      if (!next) throw new Error("no delete is out");
      await act(async () => {
        next(response);
        await vi.advanceTimersByTimeAsync(0);
      });
    },
  };
}

const deletedReply = () => Response.json({ result: "deleted", owner: OWNER });
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const openDialogs = () => [...document.querySelectorAll("dialog")].filter((dialog) => dialog.open);
const paths = () => [...document.querySelectorAll("main li a")].map((link) => link.getAttribute("href"));
const linkTo = (item: ListItem) => [...document.querySelectorAll<HTMLAnchorElement>("main li a")].find((link) => link.getAttribute("href") === itemPath(item.id))!;
const deleteOf = (item: ListItem) => linkTo(item).closest("li")!.querySelector<HTMLButtonElement>("[data-row-delete]")!;
const homeHeading = () => screen.getByRole("heading", { name: "Saved items" });
const statuses = () =>
  [...document.querySelectorAll("[role=status]")]
    .map((region) => region.textContent)
    .filter(Boolean)
    .join("|");
const confirmation = () => {
  const sheets = openDialogs();
  expect(sheets).toHaveLength(1);
  expect(within(sheets[0]).getByRole("heading", { name: "Delete this item?" })).toBeTruthy();
  return sheets[0];
};

/** A link's page change, that the test ends. */
function linkChange() {
  let end: () => void = () => {};
  const finished = new Promise<void>((resolve) => (end = resolve));
  Object.defineProperty(document, "activeViewTransition", { configurable: true, get: () => ({ finished, skipTransition() {} }) });
  return async () => {
    delete (document as { activeViewTransition?: unknown }).activeViewTransition;
    await act(async () => {
      end();
      await vi.advanceTimersByTimeAsync(0);
    });
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetOpened();
  window.history.replaceState(null, "", "/");
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
    if (!this.open) return;
    this.removeAttribute("open");
    setTimeout(() => {
      this.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
      this.dispatchEvent(new Event("close"));
    }, 0);
  });
});

// Everything goes after each case, also what a failing one leaves.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  delete (document as { activeViewTransition?: unknown }).activeViewTransition;
  document.documentElement.removeAttribute(STEP_MARK);
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe.each([
  ["without Strict Mode", false],
  ["in Strict Mode", true],
])("a row's delete answered after home was left, %s", (_mode, strict) => {
  type Props = Partial<ComponentProps<typeof ItemList>>;
  let props: Props = {};
  beforeEach(() => {
    props = {};
  });

  const page = (mode: "visible" | "hidden", drawn = 0) => {
    const list = createElement(ItemList, { key: drawn, owner: OWNER, initial: { items: [A, B, C], nextCursor: null }, serverNow: NOW, ...props });
    const kept = createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(HomeHeading), list, createElement(AddControl))));
    return strict ? createElement(StrictMode, null, kept) : kept;
  };
  const home = (change: Props = {}) => {
    props = change;
    return render(page("visible"));
  };

  /** A step through history: the address changes, the router hides or shows home in one commit inside `popstate`, and the dialog's events come next. */
  async function step(view: ReturnType<typeof render>, mode: "visible" | "hidden", drawn = 0) {
    window.history.replaceState(null, "", mode === "visible" ? "/" : ELSEWHERE);
    await act(async () => {
      flushSync(() => view.rerender(page(mode, drawn)));
      window.dispatchEvent(new PopStateEvent("popstate"));
      await vi.advanceTimersByTimeAsync(10);
    });
  }

  /** The row's Delete, then "Delete": it is on its way. */
  async function deleteFrom(item: ListItem) {
    await user().click(deleteOf(item));
    await user().click(within(confirmation()).getByRole("button", { name: "Delete" }));
    expect(within(confirmation()).getByRole("button", { name: "Deleting…" })).toBeTruthy();
  }

  /** The page shown while home is hidden, with focus on its button. */
  function otherPage() {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    return button;
  }

  it.each([
    ["on home", {}],
    ["in search results", { search: results([A, B, C]) }],
  ])("shown again while it is out, %s: the confirmation opens by itself on Deleting…, sends no second delete, and the answer lands in it", async (_where, where) => {
    const deletes = heldDeletes();
    const view = home(where);
    await deleteFrom(B);
    await step(view, "hidden");
    expect(openDialogs()).toEqual([]);

    await step(view, "visible");
    const sheet = confirmation();
    expect(sheet.textContent).toContain("Second made-up item");
    const danger = within(sheet).getByRole("button", { name: "Deleting…" });
    expect(document.activeElement).toBe(danger);
    await user().click(danger);
    await user().keyboard("{Enter}{Escape}");
    expect(confirmation()).toBe(sheet);
    expect(deletes.sent).toEqual([`/api/items/${B.id}`]);

    await deletes.answer(deletedReply());
    expect(openDialogs()).toEqual([]);
    expect(document.activeElement).toBe(linkTo(C));
    await wait(150);
    expect(statuses()).toBe("Item deleted.");
    expect(paths()).toEqual([itemPath(A.id), itemPath(C.id)]);
  });

  it.each([
    ["on home", {}],
    ["in search results", { search: results([A, B, C]) }],
  ])("deleted while home is hidden, %s: nothing moves or is said there; once home is shown the row is gone, focus is on the row in its place, and Item deleted. is read out once", async (where, change) => {
    const deletes = heldDeletes();
    const view = home(change);
    await deleteFrom(B);
    await step(view, "hidden");
    const button = otherPage();
    const before = statuses();
    await deletes.answer(deletedReply());
    await wait(1_000);
    expect(document.activeElement).toBe(button);
    expect(openDialogs()).toEqual([]);
    expect(statuses()).toBe(before);
    expect(deletedFor(OWNER).has(B.id)).toBe(true);

    await step(view, "visible");
    expect(paths()).toEqual([itemPath(A.id), itemPath(C.id)]);
    expect(document.activeElement).toBe(linkTo(C));
    expect(screen.getByText("Item deleted.", { selector: "span" })).toBeTruthy();
    // Filled a moment after focus has moved, so it is read out.
    expect(statuses()).toBe("");
    await wait(150);
    expect(statuses()).toBe("Item deleted.");
    if (where === "in search results") expect(screen.getByRole("heading", { name: "2 matches" })).toBeTruthy();
    await wait(1_000);
    expect(openDialogs()).toEqual([]);

    // Once: home left and shown again says nothing more.
    await step(view, "hidden");
    await step(view, "visible");
    await wait(1_000);
    expect(statuses()).toBe("");
    expect(screen.queryByText("Item deleted.")).toBeNull();
  });

  it("deleted between the step's change of address and the hide: said once home is shown again", async () => {
    const deletes = heldDeletes();
    const view = home();
    await deleteFrom(B);
    window.history.replaceState(null, "", ELSEWHERE);
    await deletes.answer(deletedReply());
    await step(view, "hidden");
    expect(deletedNoticeFor(OWNER)).toBeNull();
    await step(view, "visible");
    expect(document.activeElement).toBe(linkTo(C));
    await wait(150);
    expect(statuses()).toBe("Item deleted.");
  });

  it("deleted while home is hidden, the last row: focus goes to the row above, and with none left to the guide's heading", async () => {
    const deletes = heldDeletes();
    const view = home({ initial: { items: [A, B], nextCursor: null } });
    await deleteFrom(B);
    await step(view, "hidden");
    await deletes.answer(deletedReply());
    await step(view, "visible");
    expect(document.activeElement).toBe(linkTo(A));
    await wait(150);

    await deleteFrom(A);
    await step(view, "hidden");
    await deletes.answer(deletedReply());
    await step(view, "visible");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Save your first item" }));
    await wait(150);
    expect(statuses()).toBe("Item deleted.");
  });

  it("deleted while home is hidden, and the row that would take its place deleted too before home is shown: focus goes to the row above", async () => {
    const deletes = heldDeletes();
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    await deletes.answer(deletedReply());
    noteDeleted(OWNER, C.id, null);
    await step(view, "visible");
    expect(document.activeElement).toBe(linkTo(A));
  });

  it("deleted while home is hidden, on a home that one of its rows was opened from before: focus goes to the row in its place, not to that one", async () => {
    const deletes = heldDeletes();
    noteOpened(A.id);
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    await deletes.answer(deletedReply());
    const focused: EventTarget[] = [];
    const note = (event: FocusEvent) => focused.push(event.target!);
    document.addEventListener("focusin", note);
    await step(view, "visible");
    document.removeEventListener("focusin", note);
    expect(focused).toEqual([linkTo(C)]);
  });

  it.each([
    ["a server error", () => new Response("down", { status: 500 }), DELETE_FAILED],
    ["Tuckaway being busy (B30)", () => sessionBusyResponse(), BUSY_DELETE_ITEM_TEXT],
  ])("failing with %s while home is hidden: nothing opens there; once home is shown the confirmation opens by itself on Cancel, its words go in a moment after, and the row stays", async (_how, failure, words) => {
    const deletes = heldDeletes();
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    const button = otherPage();
    await deletes.answer(failure());
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
    expect(document.activeElement).toBe(button);

    await step(view, "visible");
    const sheet = confirmation();
    const cancel = within(sheet).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    const alert = within(sheet).getByRole("alert");
    expect(alert.textContent).toBe("");
    await wait(100);
    expect(alert.textContent).toContain(words);
    expect(paths()).toEqual([itemPath(A.id), itemPath(B.id), itemPath(C.id)]);
    expect(deletedFor(OWNER).size).toBe(0);
    expect(statuses()).toBe("");

    // Seen and closed, focus goes back to the row's Delete, and nothing opens by itself again.
    await user().click(cancel);
    expect(document.activeElement).toBe(deleteOf(B));
    await step(view, "hidden");
    await step(view, "visible");
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
    // Another row's Delete works as ever.
    await user().click(deleteOf(C));
    expect(confirmation().textContent).toContain("Third made-up item");
    expect(within(confirmation()).getByRole("alert").textContent).toBe("");
  });

  it("waits for the page change, with focus on the row's Delete meanwhile, also on a home that another row was opened from before, and a press on another row's Delete doesn't take its place", async () => {
    const deletes = heldDeletes();
    noteOpened(A.id);
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    const end = linkChange();
    await step(view, "visible");
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
    expect(document.activeElement).toBe(deleteOf(B));
    act(() => deleteOf(C).click());
    expect(openDialogs()).toEqual([]);

    await end();
    expect(confirmation().textContent).toContain("Second made-up item");
    expect(document.activeElement?.textContent).toBe("Deleting…");
    expect(deletes.sent).toHaveLength(1);
  });

  it("deleted while home is shown and the confirmation still waits for the page change: the row goes, focus is on the row in its place, and nothing opens", async () => {
    const deletes = heldDeletes();
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    const end = linkChange();
    await step(view, "visible");
    await deletes.answer(deletedReply());
    expect(document.activeElement).toBe(linkTo(C));
    await wait(150);
    expect(statuses()).toBe("Item deleted.");
    await end();
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
    expect(document.activeElement).toBe(linkTo(C));
  });

  it("waits with focus on home's heading when the row is no longer on screen", async () => {
    heldDeletes();
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    // Gone meanwhile: its item page deleted it.
    noteDeleted(OWNER, B.id, null);
    const end = linkChange();
    await step(view, "visible");
    expect(document.activeElement).toBe(homeHeading());
    await end();
    expect(document.activeElement?.textContent).toBe("Deleting…");
  });

  it.each([
    ["deleted", deletedReply, [A, C]],
    ["failed", sessionBusyResponse, [A, B, C]],
  ])("a home the app drew afresh shows the list as it is and nothing else: %s", async (_how, reply, left) => {
    const deletes = heldDeletes();
    const view = home();
    await deleteFrom(B);
    await step(view, "hidden");
    await deletes.answer(reply());
    await step(view, "visible", 1);
    await wait(1_000);
    expect(paths()).toEqual(left.map((item) => itemPath(item.id)));
    expect(openDialogs()).toEqual([]);
    expect(statuses()).toBe("");
    expect(screen.queryByText("Item deleted.")).toBeNull();
  });

  // USE-359's rule: a line that a sheet over home would hide waits until the sheet has closed.
  it.each(["while home is hidden", "while the confirmation waits for the page change", "once the confirmation has opened by itself"])(
    "a save that fails %s: Not saved. is said once, after the confirmation has closed",
    async (when) => {
      const deletes = heldDeletes();
      const view = home();
      await user().click(document.querySelector<HTMLButtonElement>("main > button")!);
      await user().keyboard("a made-up note");
      await user().click(document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!);
      await wait(3_000);
      await deleteFrom(B);
      const region = document.querySelector("dialog + p[role=status]")!;
      expect(region.textContent).toBe("");
      const said: { words: string; under: boolean }[] = [];
      new MutationObserver(() => {
        const words = region.textContent!.trim();
        if (words) said.push({ words, under: openDialogs().length > 0 });
      }).observe(region, { subtree: true, childList: true, characterData: true });
      await step(view, "hidden");
      if (when === "while home is hidden") await deletes.failSave();
      const end = linkChange();
      await step(view, "visible");
      if (when === "while the confirmation waits for the page change") await deletes.failSave();
      await wait(5_000);
      await end();
      confirmation();
      if (when === "once the confirmation has opened by itself") await deletes.failSave();
      await wait(5_000);
      expect(said).toEqual([]);
      await deletes.answer(sessionBusyResponse());
      await wait(5_000);
      expect(said).toEqual([]);

      await user().click(within(confirmation()).getByRole("button", { name: "Cancel" }));
      await wait(LANDING_MS + 5_000);
      expect(said).toEqual([{ words: "Not saved. Something went wrong on our side. Try again.", under: false }]);
    },
  );

  it("left with the confirmation open and nothing sent: it stays closed", async () => {
    heldDeletes();
    const view = home();
    await user().click(deleteOf(B));
    confirmation();
    await step(view, "hidden");
    await step(view, "visible");
    await wait(1_000);
    expect(openDialogs()).toEqual([]);
  });
});
