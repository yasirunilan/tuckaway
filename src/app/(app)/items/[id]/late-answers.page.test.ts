import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, Component, createElement, StrictMode, Suspense, use, type ActivityProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_DELETE_ITEM_TEXT, BUSY_EDIT_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { ItemDetail } from "@/lib/items/detail";
import { resetLiveHalt } from "@/lib/items/live";
import { deletedFor, deletedNoticeFor, goneFor, noteOpened, resetOpened, seenFor } from "@/lib/items/opened";
import { toListItem } from "@/lib/items/summary";

import { keptText, shownText } from "../../../../../tests/kept-space";
import { STEP_MARK } from "../../page-change";
import { BACK_CHANGE } from "../../page-change-types";
import { SaveProvider } from "../../save-provider";
import { ItemArrival, ItemFirstFrame } from "./first-frame";
import { ItemScreen } from "./item-view";

// USE-201: an answer that lands after the item page was left acts only on the
// item page, and navigates, opens a sheet or moves focus only once that page
// is shown (docs/DESIGN.md, 2d of "Correcting an item's title and tags", and
// "Delete an item", its answers). The router keeps a page that is left hidden
// in <Activity>, and React runs effect clean-ups when it hides it and the
// effects again when it shows it; Strict Mode runs the clean-up once more as
// the page is shown. Each case runs with and without it.
//
// Chrome sends a dialog's `close` event a task after close(), as the USE-187
// cases in item-view.page.test.ts say; close() does so here too. The address
// is the history's own: Back and Forward change it, and then the router hides
// or shows the page.

const router = vi.hoisted(() => ({ back: vi.fn(), replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => ({ id: ID }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER_OWNER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ITEM = `/items/${ID}`;
const ANOTHER_ITEM = "/items/0c1d2e3f-4a5b-4b6f-9a7e-3f2b8c1e5d4a";
const NEW_TITLE = "A made-up new title";
/** A title given to the item somewhere else while its page was hidden. */
const ELSEWHERE = "A made-up title from another device";
const SAVE_FAILED = "Couldn't save your changes. Something went wrong on our side. Try again.";
const DELETE_FAILED = "Couldn't delete this item. It is still saved. Something went wrong on our side. Try again.";
const SIGNED_OUT = "You've been signed out, so this item wasn't deleted. Sign in again to continue.";

function detail(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: ID,
    kind: "note",
    status: "ready",
    readFailure: null,
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A made-up note",
    sharedTitle: null,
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
const INITIAL = detail();
/** Home's row for the item, which hands the page its heading at a tap (USE-313). */
const ROW = toListItem({ id: ID, kind: "note", status: "ready", sourceUrl: null, note: INITIAL.note, skipAi: false, createdAt: INITIAL.createdAt, title: INITIAL.title });
const CORRECTED = detail({ title: NEW_TITLE, titleChanged: true });

const reply = (body: unknown) => Response.json(body, { status: 200 });
const missing = () => Response.json({ error: "not_found", message: "There is nothing at this address." }, { status: 404 });

/** What Next.js's not-found boundary does: "Page not found" in place of the page, until the address changes and it is drawn afresh. */
class NotFound extends Component<{ children?: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  render() {
    if (this.state.error === null) return this.props.children;
    if (this.state.error instanceof Error && this.state.error.message === "NEXT_NOT_FOUND") return createElement("h1", null, "Page not found");
    throw this.state.error;
  }
}

/** A fetch whose answers the test gives, one request at a time. */
function heldFetch() {
  const answers: ((response: Response) => void)[] = [];
  const stub = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => answers.push(resolve)));
  vi.stubGlobal("fetch", stub);
  return {
    stub,
    /** Answers the oldest open request, and lets the page take it in. */
    async answer(response: Response) {
      const next = answers.shift();
      if (!next) throw new Error("no request is open");
      await act(async () => {
        next(response);
        await vi.advanceTimersByTimeAsync(0);
      });
    },
  };
}

// Opened by showModal() only, so an open one is modal: everything outside it is inert.
const openDialogs = () => [...document.querySelectorAll("dialog")].filter((dialog) => dialog.open);
/** The page's own status region, directly in the article. */
const pageStatus = () => document.querySelector('article > p[role="status"]')?.textContent ?? null;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** Whether React hides the element, as it hides what a hidden <Activity> or a boundary's fallback covers. */
const hiddenIn = (element: Element) => {
  for (let at: HTMLElement | null = element as HTMLElement; at; at = at.parentElement) if (at.style.display === "none") return true;
  return false;
};
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

/** A page change, a link's, that the test ends. */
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
  resetLiveHalt();
  for (const spy of Object.values(router)) spy.mockClear();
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

// Everything goes after each case, also what a failing one leaves: a sheet
// of its own still open would hold back every sheet that opens by itself in
// the cases after it. The pages go first, while the clock and the dialog's
// close() are still the test's.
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
])("the item page's answers after it was left, %s", (_mode, strict) => {
  /**
   * The server's answer that the router draws in the page: the same one
   * through Back and Forward, which show the page it keeps, and a new one at
   * a tap on the item's row, a push, which shows the kept page with it.
   */
  let answer: ReactNode = null;
  beforeEach(() => {
    answer = createElement(ItemScreen, { owner: OWNER, initial: INITIAL });
  });

  /** The item page as the router keeps it, in its boundary as page.tsx draws it. `drawn` changes when the router draws it afresh, as after the address changes under "Page not found". */
  const page = (mode: "visible" | "hidden", drawn = 0) => {
    const item = createElement(Suspense, { fallback: createElement(ItemFirstFrame) }, createElement(ItemArrival, null, answer));
    const kept = createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(NotFound, { key: drawn }, item)));
    return strict ? createElement(StrictMode, null, kept) : kept;
  };

  /** The item page, opened from home's list (`fromList`), with the heading its row hands over at a tap (`row`), or by its address. */
  function open(fromList: boolean, row?: typeof ROW) {
    if (fromList) noteOpened(ID, row);
    window.history.pushState(null, "", ITEM);
    return render(page("visible"));
  }

  /** A tap on the item's row on home: the row hands over its heading, the address is the item's, and the router shows the kept page with the server's new answer. */
  async function tapRow(view: ReturnType<typeof render>) {
    noteOpened(ID, ROW);
    answer = createElement(ItemScreen, { owner: OWNER, initial: INITIAL });
    await go(view, "visible", ITEM);
  }

  /** The same tap with the page's empty frame in the tab: the router shows the kept page with that frame first, the item's part still on its way, and the answer (`then`, the server's read of the item) once it comes. */
  async function tapRowWithFrame(view: ReturnType<typeof render>, then: () => ReactNode = () => createElement(ItemScreen, { owner: OWNER, initial: INITIAL })) {
    let give!: () => void;
    const coming = new Promise<void>((resolve) => (give = resolve));
    function OnItsWay() {
      use(coming);
      return then();
    }
    noteOpened(ID, ROW);
    answer = createElement(OnItsWay);
    await go(view, "visible", ITEM);
    return async () => {
      answer = then();
      await act(async () => {
        give();
        await coming;
        flushSync(() => view.rerender(page("visible")));
        await vi.advanceTimersByTimeAsync(10);
      });
    };
  }

  /** The address changes to `path`, then the router hides or shows the page in one commit, the dialog's events come next, and then React draws it. */
  async function go(view: ReturnType<typeof render>, mode: "visible" | "hidden", path: string, drawn = 0) {
    window.history.replaceState(null, "", path);
    await act(async () => {
      flushSync(() => view.rerender(page(mode, drawn)));
      await vi.advanceTimersByTimeAsync(10);
    });
  }

  /** "Edit title and tags", a new title, "Save": the save is on its way. */
  async function saveNewTitle() {
    await user().click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByLabelText("Title");
    await user().clear(title);
    await user().type(title, NEW_TITLE);
    await user().click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    expect(openDialogs()).toHaveLength(1);
  }

  /** "Delete item", "Delete": the delete is on its way. */
  async function deleteIt() {
    await user().click(screen.getByRole("button", { name: "Delete item" }));
    await user().click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeTruthy();
  }

  const noNavigation = () => {
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  };

  describe("a delete", () => {
    it("answered after Back to home: no step and no address change; home leaves the row out and says Item deleted., read out and never focused; Forward shows Page not found", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      noNavigation();
      expect(deletedFor(OWNER).has(ID)).toBe(true);
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
      expect(openDialogs()).toEqual([]);

      await go(view, "visible", ITEM);
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
      expect(openDialogs()).toEqual([]);
      noNavigation();
    });

    it("answered after Back and another item opened from home: the owner stays on that item", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", ANOTHER_ITEM);
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      noNavigation();
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
    });

    it("answered once the owner went to Settings with a sheet open there: no navigation, and that sheet keeps focus", async () => {
      const network = heldFetch();
      const view = open(false);
      await deleteIt();
      await go(view, "hidden", "/settings");
      // Settings, shown: a sheet open, with focus in its field.
      const other = document.createElement("dialog");
      const field = document.createElement("input");
      other.append(field);
      document.body.append(other);
      other.showModal();
      field.focus();

      await network.answer(reply({ result: "deleted", owner: OWNER }));
      noNavigation();
      expect(other.open).toBe(true);
      expect(document.activeElement).toBe(field);
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
      other.remove();
    });

    it("answered between Back's change of address and the hide: no navigation", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      // Back: the address has changed, and the router hasn't hidden the page yet.
      window.history.replaceState(null, "", "/");
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      noNavigation();
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");

      await go(view, "hidden", "/");
      await go(view, "visible", ITEM);
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
      noNavigation();
    });

    it("answered between Forward's change of address and the show: no navigation, and Page not found once shown", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      // Forward: the address is the item's again, and the router hasn't shown the page yet.
      window.history.replaceState(null, "", ITEM);
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      noNavigation();
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");

      await go(view, "visible", ITEM);
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
      noNavigation();
    });

    // The positive cases: on the page shown, a delete leaves it as before.
    it("answered while the page is shown, opened from home: one step back, and home says Item deleted. on its way back", async () => {
      const network = heldFetch();
      open(true);
      await deleteIt();
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(router.replace).not.toHaveBeenCalled();
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
      // Drawn as it was while it leaves: never "Page not found" for what was just deleted.
      expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
    });

    it("answered while the page is shown, opened by its address: home takes its place, and its line takes focus", async () => {
      const network = heldFetch();
      open(false);
      await deleteIt();
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      expect(router.replace).toHaveBeenCalledWith("/", { transitionTypes: BACK_CHANGE });
      expect(router.back).not.toHaveBeenCalled();
      expect(deletedNoticeFor(OWNER)?.mode).toBe("focus");
    });
  });

  // USE-351: the confirmation keeps a delete that is out, or a failure not
  // yet seen, through the hide, and opens by itself once the page is shown.
  describe("a delete's confirmation", () => {
    const confirmation = () => {
      const sheets = openDialogs();
      expect(sheets).toHaveLength(1);
      expect(within(sheets[0]).getByRole("heading", { name: "Delete this item?" })).toBeTruthy();
      return sheets[0];
    };
    const alertIn = (sheet: HTMLElement) => within(sheet).getByRole("alert");

    it.each([
      ["by Forward", (view: ReturnType<typeof render>) => go(view, "visible", ITEM)],
      ["from its row", tapRow],
    ])("opened again %s while the delete is out: it opens by itself on Deleting…, sends no second delete, and the answer lands in it", async (_how, showAgain) => {
      const network = heldFetch();
      const view = open(true, ROW);
      await deleteIt();
      await go(view, "hidden", "/");
      expect(openDialogs()).toEqual([]);

      await showAgain(view);
      const sheet = confirmation();
      const danger = within(sheet).getByRole("button", { name: "Deleting…" });
      expect(document.activeElement).toBe(danger);
      // Nothing in it sends a second delete, and nothing closes it.
      await user().click(danger);
      await user().keyboard("{Enter}{Escape}");
      await user().click(within(sheet).getByRole("button", { name: "Cancel" }));
      await user().click(within(sheet).getByRole("button", { name: "Close" }));
      expect(confirmation()).toBe(sheet);
      expect(network.stub).toHaveBeenCalledTimes(1);

      act(() => danger.focus());
      await network.answer(sessionBusyResponse());
      expect(confirmation()).toBe(sheet);
      expect(alertIn(sheet).textContent).toContain(BUSY_DELETE_ITEM_TEXT);
      expect(danger.textContent).toBe("Delete");
      expect(document.activeElement).toBe(danger);
      noNavigation();
    });

    it("opened again while the delete is out, which then succeeds: one step back, as from a page never left", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      await go(view, "visible", ITEM);
      confirmation();
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      expect(openDialogs()).toEqual([]);
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
    });

    it.each([
      ["a server error", () => new Response("down", { status: 500 }), DELETE_FAILED],
      ["Tuckaway being busy (B30)", () => sessionBusyResponse(), BUSY_DELETE_ITEM_TEXT],
      ["the session ended", () => Response.json({ error: "signed_out" }, { status: 401 }), SIGNED_OUT],
    ])("failing with %s while the page is hidden: nothing opens there; shown again, it opens by itself on Cancel, and its words go in a moment after", async (_how, failure, words) => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      elsewhere.focus();
      await network.answer(failure());
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(elsewhere);
      noNavigation();
      expect(deletedFor(OWNER).has(ID)).toBe(false);

      await go(view, "visible", ITEM);
      const sheet = confirmation();
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Cancel" }));
      expect(alertIn(sheet).textContent).toBe("");
      await wait(100);
      expect(alertIn(sheet).textContent).toContain(words);
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Cancel" }));

      // Seen and closed, it is not kept again, nor is a sheet opened afresh and left.
      await user().click(within(sheet).getByRole("button", { name: "Cancel" }));
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete item" }));
      await go(view, "hidden", "/");
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      await user().click(screen.getByRole("button", { name: "Delete item" }));
      expect(alertIn(confirmation()).textContent).toBe("");
      expect(document.activeElement?.textContent).toBe("Cancel");
      await go(view, "hidden", "/");
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
    });

    it("failing while hidden: Delete in the sheet that opened by itself tries again", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      await go(view, "visible", ITEM);
      await wait(100);
      await user().click(within(confirmation()).getByRole("button", { name: "Delete" }));
      expect(network.stub).toHaveBeenCalledTimes(2);
      expect(shownText(alertIn(confirmation()))).toBe("");
      expect(keptText(alertIn(confirmation()))).toContain(BUSY_DELETE_ITEM_TEXT);
      await network.answer(reply({ result: "deleted", owner: OWNER }));
      expect(router.back).toHaveBeenCalledTimes(1);
    });

    it("failing while hidden, shown, and left again with the failure unanswered: it opens by itself again", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      await go(view, "visible", ITEM);
      await wait(100);
      confirmation();
      await go(view, "hidden", "/");
      expect(openDialogs()).toEqual([]);
      await go(view, "visible", ITEM);
      const sheet = confirmation();
      expect(alertIn(sheet).textContent).toBe("");
      await wait(100);
      expect(alertIn(sheet).textContent).toContain(BUSY_DELETE_ITEM_TEXT);
    });

    it("failing between Back's change of address and the hide: shown again, it opens by itself with the failure", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      window.history.replaceState(null, "", "/");
      await network.answer(sessionBusyResponse());
      await go(view, "hidden", "/");
      expect(openDialogs()).toEqual([]);
      await go(view, "visible", ITEM);
      const sheet = confirmation();
      await wait(100);
      expect(alertIn(sheet).textContent).toContain(BUSY_DELETE_ITEM_TEXT);
    });

    it("waits for the page change, with focus on Delete item meanwhile, and a failure that lands then shows as it opens", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      const end = linkChange();
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      const opener = screen.getByRole("button", { name: "Delete item" });
      expect(document.activeElement).toBe(opener);
      // Pressed meanwhile, it opens nothing sooner and sends nothing.
      await user().click(opener);
      expect(openDialogs()).toEqual([]);
      await network.answer(sessionBusyResponse());
      expect(openDialogs()).toEqual([]);

      await end();
      const sheet = confirmation();
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Cancel" }));
      expect(alertIn(sheet).textContent).toBe("");
      await wait(100);
      expect(alertIn(sheet).textContent).toContain(BUSY_DELETE_ITEM_TEXT);
      expect(network.stub).toHaveBeenCalledTimes(1);
    });

    it("Back and Forward within a frame while the delete is out: the hide's close event, come once the page is shown, leaves it to open by itself", async () => {
      heldFetch();
      const view = open(true);
      await deleteIt();
      const end = linkChange();
      await act(async () => {
        window.history.replaceState(null, "", "/");
        flushSync(() => view.rerender(page("hidden")));
        window.history.replaceState(null, "", ITEM);
        flushSync(() => view.rerender(page("visible")));
        await vi.advanceTimersByTimeAsync(10);
      });
      // The close event has come, and the page change still runs.
      expect(openDialogs()).toEqual([]);
      await end();
      expect(document.activeElement?.textContent).toBe("Deleting…");
      confirmation();
    });

    // USE-376: the item turns into "This item can't be shown" (USE-136) while its delete is out.
    describe("whose item turns out not to be readable meanwhile", () => {
      const CANT_BE_SHOWN = "This item can't be shown";
      const PICTURE = detail({ kind: "image", title: "A made-up picture", note: null, image: { url: `/api/items/${ID}/image` } });
      const UNREADABLE = detail({ unreadable: true, title: null, note: null });
      const screenOf = (initial: ItemDetail) => createElement(ItemScreen, { owner: OWNER, initial });
      const pictureUnreadable = () => Response.json({ error: "unreadable", message: "This image can't be read." }, { status: 404 });
      type View = ReturnType<typeof render>;
      type Network = ReturnType<typeof heldFetch>;

      /** The confirmation over the page that has turned, on "Deleting…": nothing in it sends a second delete or closes it. */
      async function expectDeleting(network: Network): Promise<HTMLElement> {
        expect(screen.getByRole("heading", { level: 1, hidden: true }).textContent).toMatch(/: This item can't be shown$/);
        const sheet = confirmation();
        expect(sheet.querySelector("bdi")!.textContent).toBe(CANT_BE_SHOWN);
        expect(sheet.textContent).not.toContain("made-up");
        const danger = within(sheet).getByRole("button", { name: "Deleting…" });
        expect(document.activeElement).toBe(danger);
        const sent = network.stub.mock.calls.length;
        await user().click(danger);
        await user().keyboard("{Enter}{Escape}");
        await user().click(within(sheet).getByRole("button", { name: "Cancel" }));
        await user().click(within(sheet).getByRole("button", { name: "Close" }));
        expect(confirmation()).toBe(sheet);
        expect(network.stub).toHaveBeenCalledTimes(sent);
        act(() => danger.focus());
        return sheet;
      }

      /**
       * From now on: each time words went into the sheet's alert region, how
       * often focus was on the page itself, and how often the sheet was taken
       * out of the page or moved in it, which in a browser ends an open
       * modal dialog and lets its focus go.
       */
      function watched(sheet: HTMLElement) {
        const alert = alertIn(sheet);
        const seen = { said: [] as string[], lost: 0, moved: 0 };
        let before = alert.textContent;
        new MutationObserver((records) => {
          if (records.some((record) => [...record.removedNodes].some((node) => node.contains(sheet)))) seen.moved++;
          if (document.activeElement === document.body) seen.lost++;
          if (alert.textContent && alert.textContent !== before) seen.said.push(alert.textContent);
          before = alert.textContent;
        }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
        return seen;
      }

      // Each way leaves the delete out, the page shown and turned, and its confirmation open.
      const WAYS: [string, (network: Network) => Promise<View>][] = [
        [
          "on screen, by its picture",
          async (network) => {
            answer = screenOf(PICTURE);
            const view = open(true);
            await deleteIt();
            const sheet = confirmation();
            const seen = watched(sheet);
            await network.answer(pictureUnreadable());
            expect(confirmation()).toBe(sheet);
            expect(seen).toEqual({ said: [], lost: 0, moved: 0 });
            return view;
          },
        ],
        [
          "while the page is hidden, by its picture, and shown again by Forward",
          async (network) => {
            answer = screenOf(PICTURE);
            const view = open(true);
            await deleteIt();
            await go(view, "hidden", "/");
            await network.answer(pictureUnreadable());
            expect(openDialogs()).toEqual([]);
            await go(view, "visible", ITEM);
            return view;
          },
        ],
        [
          "in the answer that shows the page again from its row",
          async () => {
            const view = open(true, ROW);
            await deleteIt();
            await go(view, "hidden", "/");
            noteOpened(ID, ROW);
            answer = screenOf(UNREADABLE);
            await go(view, "visible", ITEM);
            return view;
          },
        ],
        [
          "in the answer that comes after the page is shown again from its row",
          async () => {
            const view = open(true, ROW);
            await deleteIt();
            await go(view, "hidden", "/");
            const arrive = await tapRowWithFrame(view, () => screenOf(UNREADABLE));
            const sheet = confirmation();
            expect(sheet.querySelector("bdi")!.textContent).toBe("A made-up note");
            const seen = watched(sheet);
            await arrive();
            expect(confirmation()).toBe(sheet);
            expect(seen).toEqual({ said: [], lost: 0, moved: 0 });
            return view;
          },
        ],
      ];

      it.each(WAYS)("%s: a failure shows in the confirmation and is read out once, with focus kept", async (_way, turn) => {
        const network = heldFetch();
        await turn(network);
        const sheet = await expectDeleting(network);
        const seen = watched(sheet);
        await network.answer(sessionBusyResponse());
        await wait(1_000);
        expect(confirmation()).toBe(sheet);
        expect(seen).toEqual({ said: [expect.stringContaining(BUSY_DELETE_ITEM_TEXT)], lost: 0, moved: 0 });
        expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Delete" }));
        noNavigation();

        // Tried again from there, it says what that try met.
        await user().click(within(sheet).getByRole("button", { name: "Delete" }));
        await network.answer(new Response("down", { status: 500 }));
        expect(alertIn(sheet).textContent).toContain(DELETE_FAILED);
        await user().click(within(sheet).getByRole("button", { name: "Cancel" }));
        expect(openDialogs()).toEqual([]);
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete item" }));
      });

      it.each(WAYS)("%s: a delete that succeeds leaves the page, and home says Item deleted.", async (_way, turn) => {
        const network = heldFetch();
        await turn(network);
        await expectDeleting(network);
        await network.answer(reply({ result: "deleted", owner: OWNER }));
        expect(openDialogs()).toEqual([]);
        expect(router.back).toHaveBeenCalledTimes(1);
        expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
        expect(deletedFor(OWNER).has(ID)).toBe(true);
      });

      it("a confirmation whose delete isn't asked for yet when the item turns: it stays open, on Cancel, with the fixed words as its title, and Cancel closes it", async () => {
        const network = heldFetch();
        answer = screenOf(PICTURE);
        open(true);
        await user().click(screen.getByRole("button", { name: "Delete item" }));
        const sheet = confirmation();
        const seen = watched(sheet);
        await network.answer(pictureUnreadable());
        expect(confirmation()).toBe(sheet);
        expect(sheet.querySelector("bdi")!.textContent).toBe(CANT_BE_SHOWN);
        expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Cancel" }));
        expect(seen).toEqual({ said: [], lost: 0, moved: 0 });

        // "Cancel" closes it and deletes nothing: the picture's check is still the one request.
        await user().click(within(sheet).getByRole("button", { name: "Cancel" }));
        expect(openDialogs()).toEqual([]);
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete item" }));
        expect(network.stub).toHaveBeenCalledTimes(1);
        noNavigation();
      });

      it("a confirmation whose delete isn't asked for yet when the item turns: Delete in it deletes", async () => {
        const network = heldFetch();
        answer = screenOf(PICTURE);
        open(true);
        await user().click(screen.getByRole("button", { name: "Delete item" }));
        await network.answer(pictureUnreadable());
        await user().click(within(confirmation()).getByRole("button", { name: "Delete" }));
        expect(network.stub).toHaveBeenCalledTimes(2);
        await network.answer(reply({ result: "deleted", owner: OWNER }));
        expect(openDialogs()).toEqual([]);
        expect(router.back).toHaveBeenCalledTimes(1);
        expect(deletedNoticeFor(OWNER)?.mode).toBe("announce");
      });

      it("a failure that lands while the page is hidden: shown again with the item turned, it opens by itself on Cancel, and its words go in once, a moment after", async () => {
        const network = heldFetch();
        const view = open(true, ROW);
        await deleteIt();
        await go(view, "hidden", "/");
        await network.answer(sessionBusyResponse());
        noteOpened(ID, ROW);
        answer = screenOf(UNREADABLE);
        await go(view, "visible", ITEM);
        const sheet = confirmation();
        expect(sheet.querySelector("bdi")!.textContent).toBe(CANT_BE_SHOWN);
        expect(alertIn(sheet).textContent).toBe("");
        const seen = watched(sheet);
        await wait(1_000);
        expect(seen).toEqual({ said: [expect.stringContaining(BUSY_DELETE_ITEM_TEXT)], lost: 0, moved: 0 });
        expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Cancel" }));
      });
    });

    it("a page the app drew afresh shows the item and nothing else", async () => {
      const network = heldFetch();
      const view = open(true);
      await deleteIt();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      await go(view, "visible", ITEM, 1);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: A made-up note");
    });
  });

  describe("a save of the title and tags", () => {
    it("opened again while it is out: as soon as the page is shown, the sheet opens by itself with Saving… and the title sent, focus on Saving…, and the answer lands in it", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      expect(openDialogs()).toEqual([]);

      await go(view, "visible", ITEM);
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      const saving = within(sheet).getByRole("button", { name: "Saving…" });
      expect(document.activeElement).toBe(saving);
      const title = within(sheet).getByLabelText("Title") as HTMLTextAreaElement;
      expect(title.value).toBe(NEW_TITLE);
      expect(title.readOnly).toBe(true);
      expect(network.stub).toHaveBeenCalledTimes(1);

      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit title and tags" }));
      expect(pageStatus()).toBe("Title saved.");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
    });

    it("opened from its row, left while it is out, and opened again from its row: the kept page is shown, the sheet opens by itself on Saving…, and the answer lands in it", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      const article = document.querySelector("article");
      expect(article).toBeTruthy();
      await saveNewTitle();
      await go(view, "hidden", "/");
      expect(openDialogs()).toEqual([]);

      await tapRow(view);
      expect(article!.isConnected).toBe(true);
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Saving…" }));
      const title = within(sheet).getByLabelText("Title") as HTMLTextAreaElement;
      expect(title.value).toBe(NEW_TITLE);
      expect(title.readOnly).toBe(true);
      expect(network.stub).toHaveBeenCalledTimes(1);

      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(openDialogs()).toEqual([]);
      expect(pageStatus()).toBe("Title saved.");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
    });

    it("opened again from its row with the page's empty frame in the tab: the kept page shows at once as it was, with no first frame, the sheet opens by itself on Saving…, and the answer, once in, leaves it open", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      const article = document.querySelector("article")!;
      await saveNewTitle();
      await go(view, "hidden", "/");

      const arrive = await tapRowWithFrame(view);
      expect(document.querySelector("article")).toBe(article);
      expect(hiddenIn(article)).toBe(false);
      expect(document.querySelectorAll(".loading-bar")).toHaveLength(0);
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Saving…" }));
      expect((within(sheet).getByLabelText("Title") as HTMLTextAreaElement).value).toBe(NEW_TITLE);
      await wait(1_000);
      expect(document.querySelectorAll(".loading-bar")).toHaveLength(0);

      await arrive();
      expect(document.querySelector("article")).toBe(article);
      expect(document.querySelectorAll(".loading-bar")).toHaveLength(0);
      expect(openDialogs()).toEqual([sheet]);
      expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Saving…" }));
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(openDialogs()).toEqual([]);
      expect(pageStatus()).toBe("Title saved.");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
    });

    it("opened again from its row with the page's empty frame in the tab, its title changed elsewhere meanwhile: the kept page shows at once as it was, and the answer changes the title in place, with nothing said and focus kept", async () => {
      heldFetch();
      const view = open(true, ROW);
      const article = document.querySelector("article")!;
      const heading = screen.getByRole("heading", { level: 1 });
      await go(view, "hidden", "/");

      const arrive = await tapRowWithFrame(view, () => createElement(ItemScreen, { owner: OWNER, initial: detail({ title: ELSEWHERE }) }));
      expect(document.querySelector("article")).toBe(article);
      expect(hiddenIn(article)).toBe(false);
      expect(heading.textContent).toBe("Note: A made-up note");
      expect(document.querySelectorAll(".loading-bar")).toHaveLength(0);
      const focused = document.activeElement;
      await arrive();
      expect(document.querySelector("article")).toBe(article);
      expect(screen.getByRole("heading", { level: 1 })).toBe(heading);
      expect(heading.textContent).toBe(`Note: ${ELSEWHERE}`);
      expect(document.activeElement).toBe(focused);
      for (const region of document.querySelectorAll('[role="status"], [role="alert"]')) expect(region.textContent).toBe("");
      expect(openDialogs()).toEqual([]);
      expect(seenFor(OWNER).get(ID)?.title).toBe(ELSEWHERE);
      noNavigation();
    });

    it("opened again from its row with the page's empty frame in the tab, its save answered before the tap's answer, which the server read before the save was stored: the saved title stays", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      await saveNewTitle();
      await go(view, "hidden", "/");

      const arrive = await tapRowWithFrame(view, () => createElement(ItemScreen, { owner: OWNER, initial: detail() }));
      expect(openDialogs()).toHaveLength(1);
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(openDialogs()).toEqual([]);
      expect(pageStatus()).toBe("Title saved.");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
      await arrive();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
      expect(pageStatus()).toBe("Title saved.");
      expect(seenFor(OWNER).get(ID)?.title).toBe(NEW_TITLE);
    });

    it("opened again from its row with the page's empty frame in the tab, its save answered before the tap's answer, which says the item is gone: Page not found", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      await saveNewTitle();
      await go(view, "hidden", "/");

      function Missing(): ReactNode {
        throw new Error("NEXT_NOT_FOUND");
      }
      const arrive = await tapRowWithFrame(view, () => createElement(Missing));
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(pageStatus()).toBe("Title saved.");
      await arrive();
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
      expect(document.querySelector("article")).toBeNull();
    });

    it("opened again from its row with the page's empty frame in the tab, its save answered before the tap's answer, which is another account's: that account's page, drawn afresh as page.tsx keys it", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      const article = document.querySelector("article")!;
      await saveNewTitle();
      await go(view, "hidden", "/");

      const arrive = await tapRowWithFrame(view, () => createElement(ItemScreen, { key: `${OTHER_OWNER}:${ID}`, owner: OTHER_OWNER, initial: detail({ title: ELSEWHERE }) }));
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
      await arrive();
      expect(article.isConnected).toBe(false);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${ELSEWHERE}`);
    });

    it("opened again from its row with the page's empty frame in the tab, its save answered while it was hidden and its title changed elsewhere after: the tap's answer is taken", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));

      const arrive = await tapRowWithFrame(view, () => createElement(ItemScreen, { owner: OWNER, initial: detail({ title: ELSEWHERE }) }));
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
      await arrive();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${ELSEWHERE}`);
      expect(openDialogs()).toEqual([]);
    });

    it("opened again from its row with the page's empty frame in the tab, its item deleted elsewhere meanwhile: the kept page shows at once, and the answer puts Page not found in its place", async () => {
      heldFetch();
      const view = open(true, ROW);
      const article = document.querySelector("article")!;
      await go(view, "hidden", "/");

      function Missing(): ReactNode {
        throw new Error("NEXT_NOT_FOUND");
      }
      const arrive = await tapRowWithFrame(view, () => createElement(Missing));
      expect(document.querySelector("article")).toBe(article);
      expect(hiddenIn(article)).toBe(false);
      await arrive();
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
      expect(document.querySelector("article")).toBeNull();
      expect(openDialogs()).toEqual([]);
      noNavigation();
    });

    it("opened from its row, failing while hidden, and opened again from its row: the sheet opens by itself with what was sent, and its words go in a moment after", async () => {
      const network = heldFetch();
      const view = open(true, ROW);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      expect(openDialogs()).toEqual([]);

      await tapRow(view);
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      expect(document.activeElement).toBe(within(sheet).getByRole("heading", { name: "Edit title and tags" }));
      expect((within(sheet).getByLabelText("Title") as HTMLTextAreaElement).value).toBe(NEW_TITLE);
      await wait(100);
      expect(within(sheet).getAllByRole("alert").at(-1)!.textContent).toContain(BUSY_EDIT_TEXT);
    });

    it.each([
      ["a server error", async (network: ReturnType<typeof heldFetch>) => {
        await network.answer(new Response("down", { status: 500 }));
        // The read after it finds the title as it was.
        await network.answer(reply({ owner: OWNER, item: INITIAL }));
      }, SAVE_FAILED],
      ["Tuckaway being busy (B29)", (network: ReturnType<typeof heldFetch>) => network.answer(sessionBusyResponse()), BUSY_EDIT_TEXT],
    ])("failing with %s while the page is hidden: shown again, the sheet opens by itself with what was sent, and its words go in a moment after, with focus on its heading", async (_how, fail, words) => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await fail(network);
      // Nothing opens while the page is hidden, and nothing on the page shown.
      expect(openDialogs()).toEqual([]);
      noNavigation();

      await go(view, "visible", ITEM);
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      expect(document.activeElement).toBe(within(sheet).getByRole("heading", { name: "Edit title and tags" }));
      expect((within(sheet).getByLabelText("Title") as HTMLTextAreaElement).value).toBe(NEW_TITLE);
      const alert = within(sheet).getAllByRole("alert").at(-1)!;
      expect(alert.textContent).toBe("");
      await wait(100);
      expect(alert.textContent).toContain(words);
      expect(within(sheet).getByRole("button", { name: "Save" }).getAttribute("aria-disabled")).toBeNull();

      // Seen and closed, it is not kept again: not even once it is opened afresh, and left with nothing typed.
      await user().click(within(sheet).getByRole("button", { name: "Cancel" }));
      expect(openDialogs()).toEqual([]);
      await go(view, "hidden", "/");
      await go(view, "visible", ITEM);
      await wait(100);
      expect(openDialogs()).toEqual([]);
      await user().click(screen.getByRole("button", { name: "Edit title and tags" }));
      expect(openDialogs()).toHaveLength(1);
      await go(view, "hidden", "/");
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
    });

    it("failing while hidden, shown, and left again with the failure unanswered: it opens by itself again", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      await go(view, "visible", ITEM);
      await wait(100);
      expect(openDialogs()).toHaveLength(1);
      await go(view, "hidden", "/");
      expect(openDialogs()).toEqual([]);
      await go(view, "visible", ITEM);
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      const alert = within(sheet).getAllByRole("alert").at(-1)!;
      expect(alert.textContent).toBe("");
      await wait(100);
      expect(alert.textContent).toContain(BUSY_EDIT_TEXT);
    });

    it("Back and Forward within a frame, its failure still unanswered: the hide's close event, come once the page is shown, leaves it to open by itself again", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      await go(view, "visible", ITEM);
      await wait(100);
      expect(openDialogs()).toHaveLength(1);

      await act(async () => {
        window.history.replaceState(null, "", "/");
        flushSync(() => view.rerender(page("hidden")));
        window.history.replaceState(null, "", ITEM);
        flushSync(() => view.rerender(page("visible")));
        await vi.advanceTimersByTimeAsync(10);
      });
      const [sheet] = openDialogs();
      expect(sheet).toBeTruthy();
      expect(document.activeElement).toBe(within(sheet).getByRole("heading", { name: "Edit title and tags" }));
      expect((within(sheet).getByLabelText("Title") as HTMLTextAreaElement).value).toBe(NEW_TITLE);
      await wait(100);
      expect(within(sheet).getAllByRole("alert").at(-1)!.textContent).toContain(BUSY_EDIT_TEXT);
    });

    it("saved while the page is hidden: shown again, the page shows the item as stored, the sheet stays closed, and nothing is said", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(seenFor(OWNER).get(ID)?.title).toBe(NEW_TITLE);
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`Note: ${NEW_TITLE}`);
      expect(pageStatus()).toBe("");
    });

    it("waits for the page change: a link's, until it ends, with focus on Edit title and tags meanwhile", async () => {
      heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      const end = linkChange();
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit title and tags" }));
      await end();
      expect(openDialogs()).toHaveLength(1);
      expect(document.activeElement?.textContent).toBe("Saving…");
    });

    it("waits for the page change: a step's fade, until its mark goes", async () => {
      heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      document.documentElement.setAttribute(STEP_MARK, "");
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      await act(async () => {
        document.documentElement.removeAttribute(STEP_MARK);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(openDialogs()).toHaveLength(1);
      expect(document.activeElement?.textContent).toBe("Saving…");
    });

    it("waits for a step's fade whose mark goes on just after the page is shown: the router draws the page inside the step's popstate, before the page's own listener marks it", async () => {
      heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      window.history.replaceState(null, "", ITEM);
      await act(async () => {
        flushSync(() => view.rerender(page("visible")));
        document.documentElement.setAttribute(STEP_MARK, "");
        await vi.advanceTimersByTimeAsync(10);
      });
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      await act(async () => {
        document.documentElement.removeAttribute(STEP_MARK);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(openDialogs()).toHaveLength(1);
      expect(document.activeElement?.textContent).toBe("Saving…");
    });

    it("Edit title and tags pressed while the kept Saving… sheet waits for the page change: the kept sheet opens, still on Saving…, and the answer lands in it", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      const end = linkChange();
      await go(view, "visible", ITEM);
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit title and tags" }));
      await user().keyboard("{Enter}");
      await end();
      await wait(100);
      const [sheet] = openDialogs();
      expect(openDialogs()).toHaveLength(1);
      expect(within(sheet).getByRole("button", { name: "Saving…" })).toBeTruthy();
      const title = within(sheet).getByLabelText("Title") as HTMLTextAreaElement;
      expect(title.value).toBe(NEW_TITLE);
      expect(title.readOnly).toBe(true);
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(openDialogs()).toEqual([]);
      expect(pageStatus()).toBe("Title saved.");
    });

    it("Edit title and tags pressed while the kept failure waits for the page change: the kept sheet opens with what was typed and the failure", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(sessionBusyResponse());
      const end = linkChange();
      await go(view, "visible", ITEM);
      expect(openDialogs()).toEqual([]);
      await user().keyboard("{Enter}");
      await end();
      await wait(200);
      const [sheet] = openDialogs();
      expect(openDialogs()).toHaveLength(1);
      expect((within(sheet).getByLabelText("Title") as HTMLTextAreaElement).value).toBe(NEW_TITLE);
      expect(within(sheet).getAllByRole("alert").at(-1)!.textContent).toContain(BUSY_EDIT_TEXT);
    });

    it("saved while the page is shown and its sheet still waits to open: says Title saved. once, focus stays, and the sheet stays closed", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      const end = linkChange();
      await go(view, "visible", ITEM);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit title and tags" }));
      // The owner has moved on, by Tab, to the page's next button.
      const next = screen.getByRole("button", { name: "Delete item" });
      next.focus();
      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(pageStatus()).toBe("Title saved.");
      expect(document.activeElement).toBe(next);
      await end();
      await wait(1_000);
      expect(openDialogs()).toEqual([]);
      expect(document.activeElement).toBe(next);
    });

    it("waits for another sheet open on the page: until it has closed and slid out", async () => {
      heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      // A sheet the owner opened as the page came back, before this one could.
      const other = document.createElement("dialog");
      document.body.append(other);
      other.showModal();
      await go(view, "visible", ITEM);
      await wait(1_000);
      expect(openDialogs()).toEqual([other]);

      let slid: () => void = () => {};
      const slide = { playState: "running", finished: new Promise<void>((resolve) => (slid = resolve)) };
      Object.defineProperty(other, "getAnimations", { configurable: true, value: () => (slide.playState === "running" ? [slide] : []) });
      await act(async () => {
        other.close();
        await vi.advanceTimersByTimeAsync(10);
      });
      // Closed, and still sliding out: two sheets never show at once.
      expect(openDialogs()).toEqual([]);
      await act(async () => {
        slide.playState = "finished";
        slid();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(openDialogs()).toHaveLength(1);
      expect(document.activeElement?.textContent).toBe("Saving…");
      other.remove();
    });

    it("answered not found while the page is hidden: shown again, Page not found; drawn afresh, the same", async () => {
      const network = heldFetch();
      const view = open(true);
      await saveNewTitle();
      await go(view, "hidden", "/");
      await network.answer(missing());
      expect(goneFor(OWNER).has(ID)).toBe(true);
      // Home is not told: it reads its list again when it is shown.
      expect(deletedFor(OWNER).has(ID)).toBe(false);
      expect(deletedNoticeFor(OWNER)).toBeNull();

      await go(view, "visible", ITEM);
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
      expect(openDialogs()).toEqual([]);
      // The boundary lets go once the address changes, and the router draws the page afresh from the item it was read with.
      await go(view, "hidden", "/");
      await go(view, "visible", ITEM, 1);
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
    });
  });

  it('"Check now" answered not found while the page is hidden: shown again, Page not found; drawn afresh, the same', async () => {
    const network = heldFetch();
    window.history.pushState(null, "", ITEM);
    const kept = (mode: "visible" | "hidden", drawn: number) => {
      const element = createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(NotFound, { key: drawn }, createElement(ItemScreen, { owner: OWNER, initial: detail({ status: "pending" }) }))));
      return strict ? createElement(StrictMode, null, element) : element;
    };
    const view = render(kept("visible", 0));
    await user().click(screen.getByRole("button", { name: "Check now" }));
    window.history.replaceState(null, "", "/");
    await act(async () => {
      flushSync(() => view.rerender(kept("hidden", 0)));
      await vi.advanceTimersByTimeAsync(10);
    });
    await network.answer(missing());
    await wait(1_000);
    expect(goneFor(OWNER).has(ID)).toBe(true);

    window.history.replaceState(null, "", ITEM);
    await act(async () => {
      flushSync(() => view.rerender(kept("visible", 0)));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
    await act(async () => {
      flushSync(() => view.rerender(kept("visible", 1)));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
  });

  it('"Check now" answered ready while the page is hidden: shown again, the page shows the finished item and its status region is empty', async () => {
    const network = heldFetch();
    answer = createElement(ItemScreen, { owner: OWNER, initial: detail({ status: "pending" }) });
    const view = open(true);
    await user().click(screen.getByRole("button", { name: "Check now" }));
    await go(view, "hidden", "/");
    await network.answer(reply({ owner: OWNER, item: detail({ summary: "A made-up summary." }) }));
    await wait(1_000);
    expect(seenFor(OWNER).get(ID)?.status).toBe("ready");
    await go(view, "visible", ITEM);
    await wait(1_000);
    expect(screen.getByText("A made-up summary.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(pageStatus()).toBe("");
  });

  it("the page's own check answered ready while the page is hidden: shown again, the page shows the finished item and its status region is empty", async () => {
    const network = heldFetch();
    answer = createElement(ItemScreen, { owner: OWNER, initial: detail({ status: "pending" }) });
    const view = open(true);
    await wait(10_000);
    const row = { status: "ready", title: "A made-up note", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "A made-up note" };
    await network.answer(reply({ owner: OWNER, now: new Date().toISOString(), items: [{ id: ID, status: "ready", savedAt: INITIAL.createdAt, row }] }));
    // The ask found it finished, and the page's read of it is on its way.
    expect(network.stub.mock.calls.map(([url]) => String(url).split("?")[0])).toEqual(["/api/items/status", `/api${ITEM}`]);
    await go(view, "hidden", "/");
    await network.answer(reply({ owner: OWNER, item: detail({ summary: "A made-up summary." }) }));
    expect(seenFor(OWNER).get(ID)?.status).toBe("ready");
    await go(view, "visible", ITEM);
    await wait(1_000);
    expect(screen.getByText("A made-up summary.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(pageStatus()).toBe("");
  });

  it.each([
    ["Check now", detail({ status: "pending" }), { owner: OWNER, item: detail({ status: "pending" }) }, "Still reading"],
    ["Try again to read this note", detail({ status: "failed", readFailure: "unreachable" }), { owner: OWNER, result: "queued" }, "Reading this note…"],
  ])('what "%s" said before the page was left goes: the item finished while the page is hidden, and shown again, the page shows it and its status region is empty', async (name, initial, first, words) => {
    const network = heldFetch();
    answer = createElement(ItemScreen, { owner: OWNER, initial });
    const view = open(true);
    await user().click(screen.getByRole("button", { name }));
    await network.answer(reply(first));
    await wait(1_000);
    expect(pageStatus()).toBe(words);
    await user().click(screen.getByRole("button", { name: "Check now" }));
    await go(view, "hidden", "/");
    await network.answer(reply({ owner: OWNER, item: detail({ summary: "A made-up summary." }) }));
    await wait(1_000);
    expect(seenFor(OWNER).get(ID)?.status).toBe("ready");
    await go(view, "visible", ITEM);
    await wait(1_000);
    expect(screen.getByText("A made-up summary.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(pageStatus()).toBe("");
  });

  // The positive case for the note above: an item page drawn for another account is not told.
  it("an item found gone is never gone for another account", async () => {
    const network = heldFetch();
    const view = open(true);
    await saveNewTitle();
    await network.answer(missing());
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
    view.unmount();
    render(createElement(SaveProvider, null, createElement(NotFound, null, createElement(ItemScreen, { owner: OTHER_OWNER, initial: INITIAL }))));
    expect(screen.queryByRole("heading", { name: "Page not found" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: A made-up note");
  });
});
