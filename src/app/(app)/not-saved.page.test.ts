import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ReactNode, type Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_SHEET_TEXT } from "@/lib/auth/busy-words";
import { resetOpened } from "@/lib/items/opened";
import { toListItem, type ListItem } from "@/lib/items/summary";
import { INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";

import { focusWhenGone } from "../../../tests/focus-when-gone";

import { AddControl } from "./add-control";
import { LANDING_MS } from "./answer-region";
import { ItemList } from "./item-list";
import { SaveProvider, useSave } from "./save-provider";
import { StaleNotice } from "./stale-notice";

// USE-172, N2 (docs/DESIGN.md, "Saving feels instant (USE-172)"): a save
// whose row showed at the tap and then failed keeps its row, which says "Not
// saved" and why, with "Try again" where another try could work, and
// "Discard". Checked here: what is sent, what is read out and where focus
// goes. How the row looks at 320px and 200% text is checked by hand.

vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
// A page's "Reload" may open home inside the app, through the router.
const router = vi.hoisted(() => ({ push: (() => {}) as (href: string) => void }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
// Outside the App Router a Link has no router to talk to: a plain link, which
// passes on its ref as next/link does.
vi.mock("next/link", () => ({
  default: ({ href, children, className, ref }: { href: unknown; children?: ReactNode; className?: string; ref?: Ref<HTMLAnchorElement> }) =>
    createElement("a", { href: String(href), className, ref }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-05T12:00:00Z");

/** A saved note, `n` minutes after 11:00: the higher the number, the newer. */
function saved(n: number): ListItem {
  return toListItem({
    id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
    kind: "note",
    status: "ready",
    sourceUrl: null,
    note: "n",
    skipAi: false,
    createdAt: `2026-12-05T11:${String(n).padStart(2, "0")}:00+00:00`,
    title: `Item ${n}`,
  });
}

type Sent = { url: string; method: string; body: { id?: string; note?: string } };

/** A server that keeps each request waiting until the test answers it. */
function server() {
  const sent: Sent[] = [];
  const waiting: ((response: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      sent.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : {} });
      return new Promise<Response>((resolve) => waiting.push(resolve));
    }),
  );
  return {
    sent,
    /** Answers the oldest request still waiting. */
    async answer(response: Response) {
      await act(async () => {
        waiting.shift()?.(response);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    /** Answers the oldest request still waiting, outside `act`, for `focusWhenGone`. */
    release(response: Response) {
      waiting.shift()?.(response);
    },
    /** Answers the newest request still waiting, before the others. */
    async answerNewest(response: Response) {
      await act(async () => {
        waiting.pop()?.(response);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

const SAVED = () => Response.json({ skipAi: false }, { status: 201 });
const SERVER = () => new Response(null, { status: 500 });
/** Tuckaway is busy (USE-162): the session couldn't be refreshed, and nothing was stored. */
const BUSY = () => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } });

/** Home with `rows` saved, and the floating Save button and its sheet after the list, as the page draws them. */
function home(rows: ListItem[] = [saved(2), saved(1)], initial?: SaveState) {
  render(
    createElement(
      SaveProvider,
      { initial },
      createElement("main", null, createElement(ItemList, { owner: OWNER, initial: { items: rows, nextCursor: null }, serverNow: NOW, importBacklog: null }), createElement(AddControl)),
    ),
  );
}

const floatingSave = () => document.querySelector<HTMLButtonElement>("main > button")!;

/** Opens the sheet, types `text` and presses Save. */
async function add(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.click(floatingSave());
  await user.keyboard(text);
  await user.click(document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!);
}

/** What the save's own live region last read out, without the mark that makes a repeat heard. It follows the sheet. */
const said = () => document.querySelector("dialog + p[role=status]")?.textContent?.trim();
/** Waits until it says `words`: an answer that comes as the sheet closes is said once `LANDING_MS` is up (USE-358). */
const says = (words: string) => waitFor(() => expect(said()).toBe(words), { timeout: LANDING_MS + 2000 });
/** Each row's title, in the list's order. */
const titlesOf = () => [...document.querySelectorAll("main li > div > p:first-child bdi")];
const rowTitles = () => titlesOf().map((title) => title.textContent);
const rowOf = (title: string) => {
  const found = titlesOf().filter((bdi) => bdi.textContent === title);
  if (found.length !== 1) throw new Error(`${found.length} rows titled ${title}`);
  return found[0].closest("li")!;
};

beforeEach(() => {
  resetOpened();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a row whose save failed", () => {
  it("stays, says Not saved and why, offers Try again and Discard, and leaves focus where it was", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    // The sheet closed at the press, and focus went back to the Save button.
    expect(document.activeElement).toBe(floatingSave());
    const row = rowOf("a made-up note");
    expect(within(row).getByText("Saving…")).toBeTruthy();
    expect(said()).toBe("Saving…");

    await network.answer(SERVER());
    expect(rowTitles()[0]).toBe("a made-up note");
    expect(within(row).getByText("Not saved")).toBeTruthy();
    expect(within(row).getByText("Something went wrong on our side. Try again.")).toBeTruthy();
    await says("Not saved. Something went wrong on our side. Try again.");
    // Not a link: nothing was saved.
    expect(within(row).queryByRole("link")).toBeNull();
    expect(document.activeElement).toBe(floatingSave());

    // Each button names the row it acts on.
    const title = row.querySelector("div > p:first-child")!;
    expect(title.textContent).toBe("Note: a made-up note");
    for (const name of ["Try again", "Discard"]) {
      const button = within(row).getByRole("button", { name });
      expect(button.getAttribute("aria-describedby")).toBe(title.id);
      expect(button.hasAttribute("disabled")).toBe(false);
    }
    // "Not saved", the reason and the buttons are one message, which fades in as the row turns; the title doesn't (look A's moment 14).
    const fading = row.querySelectorAll<HTMLElement>("[data-fade-in]");
    expect(fading).toHaveLength(1);
    expect(fading[0].textContent).toContain("Not saved");
    expect(fading[0].textContent).toContain("Something went wrong on our side. Try again.");
    expect(within(fading[0]).getAllByRole("button").map((button) => button.textContent)).toEqual(["Try again", "Discard"]);
    expect(title.closest("[data-fade-in]")).toBeNull();
  });

  it("on Try again, sends the same save with the same id, puts focus on the row, and moves it to the row's link once saved", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    const row = rowOf("a made-up note");
    const first = network.sent[0];
    await says("Not saved. Something went wrong on our side. Try again.");

    await user.click(within(row).getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("tabindex")).toBe("-1");
    expect(said()).toBe("Saving…");
    expect(within(row).getByText("Saving…")).toBeTruthy();
    // No button is left to press again while it saves.
    expect(within(row).queryByRole("button")).toBeNull();
    expect(network.sent).toHaveLength(2);
    expect(network.sent[1]).toEqual(first);
    expect(first.body.id).toMatch(/^[0-9a-f-]{36}$/);

    await network.answer(SAVED());
    const link = within(row).getByRole("link");
    expect(document.activeElement).toBe(link);
    // Back to a row that is a link, and no longer a stop of its own.
    expect(row.hasAttribute("tabindex")).toBe(false);
    // Never within `LANDING_MS` of the answer before it (USE-358).
    await says("Saved.");
    expect(within(row).getByText("Saved")).toBeTruthy();
  });

  it("on Try again, leaves focus where the person moved it while it saved", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    await user.click(within(rowOf("a made-up note")).getByRole("button", { name: "Try again" }));
    act(() => floatingSave().focus());
    await network.answer(SAVED());
    expect(document.activeElement).toBe(floatingSave());
  });

  it("on Discard, takes the row away, says Discarded. and puts focus on the next row's link", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    await says("Not saved. Something went wrong on our side. Try again.");
    await user.click(within(rowOf("a made-up note")).getByRole("button", { name: "Discard" }));
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
    expect(said()).toBe("Discarded.");
    expect(document.activeElement).toBe(within(rowOf("Item 2")).getByRole("link"));
    // Nothing was saved, so nothing is deleted: nothing more is sent.
    expect(network.sent).toHaveLength(1);
  });

  it("on Discard of the last row, puts focus on the row above's link", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "an older made-up note");
    await network.answer(SERVER());
    await add(user, "a newer made-up note");
    await network.answer(SAVED());
    expect(rowTitles()).toEqual(["a newer made-up note", "an older made-up note"]);
    await user.click(within(rowOf("an older made-up note")).getByRole("button", { name: "Discard" }));
    expect(rowTitles()).toEqual(["a newer made-up note"]);
    expect(document.activeElement).toBe(within(rowOf("a newer made-up note")).getByRole("link"));
  });

  it("on Discard with no row left, brings the guide back and puts focus on the Save button", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up first note");
    await network.answer(SERVER());
    expect(screen.queryByRole("heading", { name: "Save your first item" })).toBeNull();
    await user.click(within(rowOf("a made-up first note")).getByRole("button", { name: "Discard" }));
    expect(screen.getByRole("heading", { name: "Save your first item" })).toBeTruthy();
    expect(document.activeElement).toBe(floatingSave());
  });

  it("on Discard of a row next to one still saving, puts focus on that row", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up note that fails");
    await network.answer(SERVER());
    await add(user, "a made-up note still saving");
    // Above the failed one, with no link yet: it takes the focus itself.
    await user.click(within(rowOf("a made-up note that fails")).getByRole("button", { name: "Discard" }));
    expect(document.activeElement).toBe(rowOf("a made-up note still saving"));
  });

  it.each([
    ["refused for good", () => new Response(null, { status: 400 }), "Tuckaway refused it, and trying again won't help.", false],
    ["refused for a minute", () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "60" } }), "Too many requests at once. Wait a minute, then try again.", true],
    [
      "at the library's limit",
      () => Response.json({ error: "item_limit", limit: 500, used: 500 }, { status: 429 }),
      "Your library has reached its limit of 500 items. Delete items you don't need to make room.",
      true,
    ],
  ])("%s, gives its reason, with Try again only where it could work", async (_name, answer, reason, retry) => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(answer());
    const row = rowOf("a made-up note");
    expect(within(row).getByText(reason)).toBeTruthy();
    await says(`Not saved. ${reason}`);
    expect(within(row).queryByRole("button", { name: "Try again" }) !== null).toBe(retry);
    expect(within(row).getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  // Done when, line 6. The server lets exactly the room through when saves
  // meet at the limit (tests/db/item-limits.test.ts, "saves sent at the same
  // moment"); this is what home shows of it.
  it("at one item below the library's limit, two saves sent back to back: one Saved, and one Not saved with the limit's words", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up first note");
    // The sheet closed at the first press, so the second goes before the first is answered.
    await add(user, "a made-up second note");
    expect(network.sent).toHaveLength(2);
    expect(network.sent.map((sent) => sent.body.note)).toEqual(["a made-up first note", "a made-up second note"]);

    await network.answer(SAVED());
    await network.answer(Response.json({ error: "item_limit", limit: 500, used: 500 }, { status: 429 }));
    const first = rowOf("a made-up first note");
    expect(within(first).getByText("Saved")).toBeTruthy();
    expect(within(first).getByRole("link")).toBeTruthy();
    const second = rowOf("a made-up second note");
    expect(within(second).getByText("Not saved")).toBeTruthy();
    expect(within(second).getByText("Your library has reached its limit of 500 items. Delete items you don't need to make room.")).toBeTruthy();
    expect(within(second).queryByRole("link")).toBeNull();
    expect(rowTitles()).toEqual(["a made-up second note", "a made-up first note", "Item 2", "Item 1"]);
  });

  // USE-162's busy answer. On main the sheet stayed open with its busy line;
  // since the sheet closes at the tap, the answer reaches the row (the
  // product owner's ruling 3295980c on USE-172; docs/DESIGN.md, section 6's
  // "Busy" row).
  it("while Tuckaway is busy: stays, says Not saved with B6's words beside the clock in the pending colour, never a limit's words, sends nothing by itself, and Try again sends the same save once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = server();
      const saves = () => network.sent.filter((sent) => sent.method === "POST");
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      home();
      await add(user, "a made-up note");
      network.release(BUSY());
      await wait(0);
      const row = rowOf("a made-up note");
      expect(within(row).getByText("Not saved")).toBeTruthy();
      expect(within(row).getByText("Tuckaway is busy right now. Wait a minute, then try again.")).toBeTruthy();
      await wait(LANDING_MS);
      expect(said()).toBe("Not saved. Tuckaway is busy right now. Wait a minute, then try again.");
      // The clock, in the pending colour, beside "Not saved" in the text colour: never red.
      const status = within(row).getByText("Not saved").parentElement!;
      expect(status.className).toContain("text-foreground");
      expect(status.querySelector("svg")?.getAttribute("class")).toContain("text-pending");
      expect(row.innerHTML).not.toContain("text-danger");
      // Never a limit's or a minute's words.
      expect(row.textContent).not.toMatch(/limit|Delete items|Too many requests/);
      expect(within(row).getAllByRole("button").map((button) => button.textContent)).toEqual(["Try again", "Discard"]);
      expect(document.querySelector("dialog")?.open).toBe(false);
      // "Not saved", the reason and the buttons are one message, which fades in as the row turns, as for every cause (look A's moment 14).
      const fading = row.querySelectorAll<HTMLElement>("[data-fade-in]");
      expect(fading).toHaveLength(1);
      expect(fading[0].textContent).toBe("Not savedTuckaway is busy right now. Wait a minute, then try again.Try againDiscard");
      expect(row.hasAttribute("data-fade-in")).toBe(false);

      // Nothing is sent again by itself, however long it waits.
      await wait(5 * 60_000);
      expect(saves()).toHaveLength(1);

      await user.click(within(row).getByRole("button", { name: "Try again" }));
      expect(saves()).toHaveLength(2);
      // The same save, its id included: it can only ever save once.
      expect(saves()[1]).toEqual(saves()[0]);
      network.release(SAVED());
      await wait(0);
      expect(within(row).getByText("Saved")).toBeTruthy();
      await wait(5 * 60_000);
      expect(saves()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never opens the sheet by itself", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    expect(document.querySelector("dialog")?.open).toBe(false);
  });
});

// USE-172, "Copy first": a press that finds another account signed in on
// this browser takes every row that isn't saved off the page, and brings each
// back in the sheet, newest first, with "Reload" only in the last.
describe("rows that aren't saved, when a save finds another account", () => {
  const ACCOUNT_CHANGED = () => Response.json({ error: "account_changed" }, { status: 409 });
  const WORDS = "This tab is signed in to a different account now. Copy your text, then reload.";
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
  // The sheet's own alert: the out-of-date notice on the page is one too.
  const alertWords = () => document.querySelector('dialog [role="alert"] p')?.textContent;

  it("come back one at a time in the sheet, newest first, and only the last offers Reload", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up first note");
    await network.answer(SERVER());
    await add(user, "a made-up second note");
    await network.answer(SERVER());
    await add(user, "a made-up third note");
    await network.answer(ACCOUNT_CHANGED());

    // Nothing of the old account's is left on the page.
    expect(rowTitles()).toEqual([]);
    const dialog = document.querySelector("dialog")!;
    for (const text of ["a made-up third note", "a made-up second note"]) {
      expect(dialog.open).toBe(true);
      expect(field().value).toBe(text);
      expect(alertWords()).toBe(WORDS);
      // The sheet's own: the out-of-date notice under it has one of its own, which the modal sheet keeps out of reach.
      expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();
      // The next opens in place: focus moves to its field, in the task that
      // takes the close button away, and never falls to the page (USE-240).
      const close = screen.getByRole("button", { name: "Close" });
      const focused = await focusWhenGone(close, () => close.click());
      expect(focused).toBe(field());
    }
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up first note");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).getByRole("button", { name: "Reload" })).toBeTruthy();
    // Nothing is sent again.
    expect(network.sent).toHaveLength(3);
  });

  it("bring back a row still saving once its answer comes, and Reload waits for it", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up note still saving");
    await add(user, "a made-up note that finds it");
    await network.answerNewest(ACCOUNT_CHANGED());

    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note that finds it");
    expect(rowTitles()).toEqual([]);
    // The save still on its way could come back after this sheet: no Reload yet.
    expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();

    // It fails, and waits its turn behind the sheet shown.
    await network.answer(SERVER());
    expect(field().value).toBe("a made-up note that finds it");
    expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note still saving");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(network.sent).toHaveLength(2);
  });
});

// No other "Reload" drops one unseen (docs/DESIGN.md, USE-172 section 6):
// every "Reload" shown because another account signed in follows the
// sheet's rule. Home's notice shows its "Reload" only once nothing can come
// back; on any other page, "Reload" opens home inside the app while
// something added there isn't saved, and reloads once nothing is.
describe("a Reload offered because another account signed in", () => {
  const ACCOUNT_CHANGED = () => Response.json({ error: "account_changed" }, { status: 409 });
  const WORDS = "This tab is signed in to a different account now. Copy your text, then reload.";
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
  const alertWords = () => document.querySelector('dialog [role="alert"] p')?.textContent;
  // The out-of-date notice, in place of the list or the page. Found by its
  // heading: since USE-248 it is an alert only while focus stays elsewhere.
  const notice = () => screen.getByRole("heading", { name: "This tab is out of date" }).closest("section")!;
  const noticeReload = () => within(notice()).queryByRole("button", { name: "Reload" });

  /** Another page of the app, such as an item's, where a press finds that another account has signed in. */
  function OtherPage() {
    const { state, dispatch } = useSave();
    if (state.stale) return createElement(StaleNotice);
    return createElement("button", { type: "button", onClick: () => dispatch({ type: "account_changed" }) }, "A press that finds another account");
  }
  /** The app with home shown, or another page: the shared state above them stays, as the layout keeps it. */
  const app = (page: "home" | "other") =>
    createElement(
      SaveProvider,
      null,
      createElement(
        "main",
        null,
        ...(page === "home"
          ? [createElement(ItemList, { key: "list", owner: OWNER, initial: { items: [], nextCursor: null }, serverNow: NOW, importBacklog: null }), createElement(AddControl, { key: "add" })]
          : [createElement(OtherPage, { key: "other" })]),
      ),
    );

  it("on home, shows the notice without Reload while a save can come back, and Reload once none can, with nothing said", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up note still saving");
    await add(user, "a made-up note that finds it");
    await network.answerNewest(ACCOUNT_CHANGED());

    const dialog = document.querySelector("dialog")!;
    expect(field().value).toBe("a made-up note that finds it");
    expect(noticeReload()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close" }));
    // Nothing waits, but the save still on its way could come back.
    expect(dialog.open).toBe(false);
    expect(notice().textContent).toContain("This tab is out of date");
    expect(noticeReload()).toBeNull();

    const before = said();
    await network.answer(SAVED());
    // Saved: it shows nowhere on a page out of date, and nothing can come back now.
    expect(dialog.open).toBe(false);
    expect(noticeReload()).toBeTruthy();
    expect(said()).toBe(before);
  });

  it("on another page, opens home inside the app while a row isn't saved, where each comes back in the sheet first", async () => {
    const user = userEvent.setup();
    const network = server();
    const push = vi.spyOn(router, "push");
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    const shown = render(app("home"));
    await add(user, "a made-up note not saved");
    await network.answer(SERVER());
    await add(user, "a made-up note still saving");

    // On another page, a press finds another account.
    shown.rerender(app("other"));
    await user.click(screen.getByRole("button", { name: "A press that finds another account" }));
    expect(notice().textContent).toContain("This tab is out of date");
    await user.click(within(notice()).getByRole("button", { name: "Reload" }));
    expect(push).toHaveBeenCalledWith("/");
    expect(reload).not.toHaveBeenCalled();

    // Home: its notice, and the row that isn't saved back in the sheet.
    shown.rerender(app("home"));
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note not saved");
    expect(alertWords()).toBe(WORDS);
    expect(rowTitles()).toEqual([]);
    // The save still on its way could come back after it: no Reload, in the sheet or under it.
    expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();
    expect(noticeReload()).toBeNull();

    // It fails, and comes back next.
    await network.answer(SERVER());
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note still saving");
    expect(within(dialog).getByRole("button", { name: "Reload" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(false);
    expect(noticeReload()).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    // Nothing was sent again.
    expect(network.sent).toHaveLength(2);
  });

  it("on another page, reloads when nothing added is left unsaved", async () => {
    const user = userEvent.setup();
    const network = server();
    const push = vi.spyOn(router, "push");
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    const shown = render(app("home"));
    await add(user, "a made-up note");
    await network.answer(SAVED());

    shown.rerender(app("other"));
    await user.click(screen.getByRole("button", { name: "A press that finds another account" }));
    await user.click(within(notice()).getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });
});

// Until USE-172's PR (c) keeps rows on the device, signing in again clears
// the page, so a save refused because the person was signed out brings what
// isn't saved back in the sheet the same way, with today's words and "Sign in
// again" only in the last. What is saved stays: it is the same account's.
describe("rows that aren't saved, when a save finds the person signed out", () => {
  const SIGNED_OUT = () => new Response(null, { status: 401 });
  const WORDS = "You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first.";
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
  const alertWords = () => document.querySelector('dialog [role="alert"] p')?.textContent;
  const submit = () => document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!;

  /** A row not saved, then a newer save that finds the person signed out. */
  async function cameBack(user: ReturnType<typeof userEvent.setup>, network: ReturnType<typeof server>) {
    home();
    await add(user, "a made-up first note");
    await network.answer(SERVER());
    await add(user, "a made-up second note");
    await network.answer(SIGNED_OUT());
    return document.querySelector("dialog")!;
  }

  it("come back one at a time in the sheet, newest first, and only the last offers Sign in again", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up second note");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).queryByRole("link", { name: "Sign in again" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up first note");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).getByRole("link", { name: "Sign in again" }).getAttribute("href")).toBe("/sign-in");
    expect(network.sent).toHaveLength(2);
  });

  it("saved from the sheet in place, once signed in again elsewhere: the sheet closes, the row shows at the top as saved, and the next opens", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    await user.click(submit());
    // The sheet stays open while it saves, with Save busy and focused (USE-239).
    expect(dialog.open).toBe(true);
    expect(submit().textContent).toBe("Saving…");
    expect(document.activeElement).toBe(submit());
    expect(network.sent).toHaveLength(3);
    // The same save, its id included.
    expect(network.sent[2]).toEqual(network.sent[1]);
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);

    // The next opens in place of this one: focus moves to its field, in the
    // task that takes the busy Save away, and never falls to the page (USE-240).
    const busy = submit();
    const focused = await focusWhenGone(busy, () => network.release(SAVED()));
    expect(focused).toBe(field());
    expect(field().value).toBe("a made-up first note");
    expect(rowTitles()).toEqual(["a made-up second note", "Item 2", "Item 1"]);
    expect(within(rowOf("a made-up second note")).getByText("Saved")).toBeTruthy();
    expect(within(rowOf("a made-up second note")).getByRole("link")).toBeTruthy();
    // The next that waits opens, the last, with the way out.
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up first note");
    expect(within(dialog).getByRole("link", { name: "Sign in again" })).toBeTruthy();
    // "Saved." can't be heard under it, and isn't left to be read as it closes: it would sound like this one's answer (USE-359).
    expect(said()).toBe("");

    // Saved from the last sheet, with none after it: "Saved." at once, as it closes.
    await user.click(submit());
    await network.answer(SAVED());
    expect(dialog.open).toBe(false);
    expect(said()).toBe("Saved.");
    expect(rowTitles()).toEqual(["a made-up first note", "a made-up second note", "Item 2", "Item 1"]);
  });

  // USE-162's busy line in the sheet, which this sheet still answers in
  // place: what was added stays, and Save sends the same item again.
  it("busy in place: the sheet keeps what was added, says so in its own line, never red, and Save sends the same save again", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    await user.click(submit());
    await network.answer(BUSY());
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up second note");
    const line = dialog.querySelector('[role="alert"]')!;
    expect(line.textContent).toBe(`Couldn't save. ${BUSY_SHEET_TEXT.screen}${BUSY_SHEET_TEXT.tab}`);
    // The Notice style: the pending colour, never the danger one, fading in as it appears (look A's moment 14).
    expect(line.querySelector("p")?.className).toContain("text-pending");
    expect(line.innerHTML).not.toContain("text-danger");
    expect(line.querySelector("p")?.hasAttribute("data-fade-in")).toBe(true);
    expect(submit().textContent).toBe("Save");
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
    expect(network.sent).toHaveLength(3);

    await user.click(submit());
    expect(network.sent).toHaveLength(4);
    expect(network.sent[3]).toEqual(network.sent[1]);
  });

  it("refused again in place: the sheet says why and adds no row", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    await user.click(submit());
    await network.answer(Response.json({ error: "item_limit", limit: 500, used: 500 }, { status: 429 }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up second note");
    expect(alertWords()).toBe("Couldn't save: your library has reached its limit of 500 items. Delete items you don't need to make room.");
    expect(submit().textContent).toBe("Save");
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
  });
});

// USE-358. As the sheet closes, TalkBack lands on the Save button, and may do
// so until 550ms after the close. Each landing drops every announcement still
// waiting to be spoken that is longer than 30 characters. With no network a
// save fails within that time, so "Not saved." and why were never heard. Both
// numbers are from TalkBack's public source (WINDOW_CHANGE_DELAY_MS and
// VERBOSE_UTTERANCE_THRESHOLD_CHARACTERS); what a phone speaks is checked by
// hand.
describe("what TalkBack speaks of a save, as the sheet closes", () => {
  const LAST_LANDING_MS = 550;
  const PROTECTED_LENGTH = 30;
  const NO_NETWORK = "Not saved. Tuckaway couldn't be reached. Check your connection and try again.";

  /** Presses the sheet's Save, and gives what TalkBack speaks of all that the save's region is given, in order. */
  async function spoken(until: string): Promise<string[]> {
    const globals = globalThis as Record<string, unknown>;
    const dialog = document.querySelector("dialog")!;
    const region = document.querySelector("dialog + p[role=status]")!;
    const given: { words: string; at: number }[] = [];
    let closed = Infinity;
    const observer = new MutationObserver((changes) => {
      if (closed === Infinity && !dialog.open) closed = performance.now();
      if (changes.some((change) => region.contains(change.target))) given.push({ words: region.textContent!.trim(), at: performance.now() });
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
    observer.observe(region, { subtree: true, childList: true, characterData: true });
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    // Outside `act`, so each answer is drawn when it comes, as in a browser.
    globals.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.click();
      for (let waited = 0; !given.some(({ words }) => words === until) && waited < 4000; waited += 10) await pause(10);
      // Long enough for anything said twice.
      await pause(LANDING_MS + 100);
    } finally {
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      observer.disconnect();
    }
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(floatingSave());
    return given.filter(({ words, at }) => words.length <= PROTECTED_LENGTH || at - closed > LAST_LANDING_MS).map(({ words }) => words);
  }

  /** The save is answered `ms` after its first request, however many it makes: by nothing, as with no network, or by `response`. */
  function answers(ms: number, response?: () => Response) {
    let answered: Promise<unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (ms > 0) await (answered ??= new Promise((resolve) => setTimeout(resolve, ms)));
        if (!response) throw new TypeError("Failed to fetch");
        return response();
      }),
    );
  }

  it.each([
    ["a note", "a made-up note"],
    ["a link", "https://example.com/a-made-up-page"],
  ])("with no network, says once that %s isn't saved and why", async (_name, text) => {
    answers(0);
    const user = userEvent.setup();
    home();
    await user.click(floatingSave());
    await user.keyboard(text);
    expect(await spoken(NO_NETWORK)).toEqual(["Saving…", NO_NETWORK]);
  });

  it("with no network, says once that an image isn't saved and why", async () => {
    answers(0);
    const user = userEvent.setup();
    const image = { blob: new Blob(["made up"], { type: "image/webp" }), contentType: "image/webp" as const, width: 10, height: 10, small: null, previewUrl: "blob:made-up" };
    home(undefined, { ...INITIAL_SAVE_STATE, draft: { ...INITIAL_SAVE_STATE.draft, image } });
    await user.click(floatingSave());
    expect(screen.getByText("1 image chosen")).toBeTruthy();
    expect(await spoken(NO_NETWORK)).toEqual(["Saving…", NO_NETWORK]);
  });

  it.each([500, 1500])("says it once when the failure comes %i ms after the tap", async (ms) => {
    answers(ms);
    const user = userEvent.setup();
    home();
    await user.click(floatingSave());
    await user.keyboard("a made-up note");
    expect(await spoken(NO_NETWORK)).toEqual(["Saving…", NO_NETWORK]);
  });

  it.each([0, 300, 1500])("says Saved. once when the save is answered %i ms after the tap", async (ms) => {
    answers(ms, SAVED);
    const user = userEvent.setup();
    home();
    await user.click(floatingSave());
    await user.keyboard("a made-up note");
    expect(await spoken("Saved.")).toEqual(["Saving…", "Saved."]);
  });

  it("shows the row's Not saved and why at once, before they are said", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      answers(0);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      home();
      await add(user, "a made-up note");
      await wait(0);
      const row = rowOf("a made-up note");
      expect(within(row).getByText("Not saved")).toBeTruthy();
      expect(within(row).getByText("Tuckaway couldn't be reached. Check your connection and try again.")).toBeTruthy();
      expect(said()).toBe("Saving…");
      await wait(LANDING_MS);
      expect(said()).toBe(NO_NETWORK);
    } finally {
      vi.useRealTimers();
    }
  });

  // The product owner's two limits (16bc37f3): only what is still true is
  // said, and a failure is never lost to another answer.
  describe("when more happens during the wait", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const typist = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    /** All that the save's region is given from now on, in order. */
    function given(): string[] {
      const region = document.querySelector("dialog + p[role=status]")!;
      const words: string[] = [];
      new MutationObserver(() => words.push(region.textContent!.trim())).observe(region, { subtree: true, childList: true, characterData: true });
      return words;
    }

    it("on Discard, says Discarded. and never the old Not saved.", async () => {
      const user = typist();
      const network = server();
      home();
      const heard = given();
      await add(user, "a made-up note");
      network.release(SERVER());
      await wait(100);
      await user.click(within(rowOf("a made-up note")).getByRole("button", { name: "Discard" }));
      expect(said()).toBe("Discarded.");
      await wait(5000);
      expect(heard).toEqual(["Saving…", "Discarded."]);
    });

    it("on Try again, says Saving… and the new answer, and never the old Not saved.", async () => {
      const user = typist();
      const network = server();
      home();
      const heard = given();
      await add(user, "a made-up note");
      network.release(SERVER());
      await wait(100);
      await user.click(within(rowOf("a made-up note")).getByRole("button", { name: "Try again" }));
      network.release(SAVED());
      await wait(5000);
      expect(heard).toEqual(["Saving…", "Saving…", "Saved."]);
    });

    it("says the one that failed, when another is saved", async () => {
      const user = typist();
      const network = server();
      home();
      await add(user, "a made-up first note");
      await add(user, "a made-up second note");
      const heard = given();
      network.release(SERVER());
      await wait(100);
      network.release(SAVED());
      await wait(100);
      await wait(5000);
      expect(heard).toEqual(["Saved. Not saved. Something went wrong on our side. Try again."]);
    });
  });

  // USE-359, QA's cases 1 and 3 (5a38dcbf): a line said under an open sheet
  // was never heard, however the sheet closed.
  describe("when a sheet is open over home as the save fails", () => {
    const FAILED = "Not saved. Something went wrong on our side. Try again.";
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const typist = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const dialog = () => document.querySelector("dialog")!;
    const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
    type User = ReturnType<typeof typist>;

    /** Every line the save's region is given from now on, with whether a sheet was open then. */
    function given() {
      const region = document.querySelector("dialog + p[role=status]")!;
      const lines: { words: string; under: boolean }[] = [];
      new MutationObserver(() => {
        const words = region.textContent!.trim();
        if (words) lines.push({ words, under: document.querySelector("dialog[open]") !== null });
      }).observe(region, { subtree: true, childList: true, characterData: true });
      return lines;
    }

    it.each([
      ["its Save", (user: User) => user.click(document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!), ["Saving…"]],
      ["Close", (user: User) => user.click(screen.getByRole("button", { name: "Close" })), []],
      // Android's Back gives the dialog a `cancel`, as Escape does.
      ["Back", async () => void act(() => dialog().dispatchEvent(new Event("cancel", { cancelable: true }))), []],
    ] as const)("says it once the add sheet is closed by %s, with what is typed and focus left alone", async (_how, close, before) => {
      const user = typist();
      const network = server();
      home();
      await add(user, "a made-up first note");
      await wait(3_000);
      await user.click(floatingSave());
      await user.keyboard("the next made-up note");
      const heard = given();
      network.release(SERVER());
      await wait(5_000);
      expect(within(rowOf("a made-up first note")).getByText("Not saved")).toBeTruthy();
      expect(heard).toEqual([]);
      expect(field().value).toBe("the next made-up note");
      expect(document.activeElement).toBe(field());

      await close(user);
      expect(dialog().open).toBe(false);
      expect(document.activeElement).toBe(floatingSave());
      await wait(LANDING_MS - 1);
      expect(heard.map(({ words }) => words)).toEqual(before);
      await wait(1);
      await wait(20_000);
      expect(heard).toEqual([...before, FAILED].map((words) => ({ words, under: false })));
    });

    it("says it once a row's Delete sheet is closed", async () => {
      const user = typist();
      const network = server();
      home();
      await add(user, "a made-up note");
      await wait(3_000);
      const heard = given();
      await user.click(rowOf("Item 2").querySelector<HTMLButtonElement>("[data-row-delete]")!);
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      network.release(SERVER());
      await wait(5_000);
      expect(heard).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(document.querySelector("dialog[open]")).toBeNull();
      await wait(LANDING_MS - 1);
      expect(heard).toEqual([]);
      await wait(1);
      expect(heard).toEqual([{ words: FAILED, under: false }]);
    });

    // USE-369: a new home has its Save button, and this region, before its
    // list, whose rows would tell the region that none of their sheets is open.
    it.each([
      ["keeps, hidden", true],
      ["let go", false],
    ])("says it on a new home whose list is still loading, after one that was left with a row's Delete sheet open and that the router %s", async (_how, kept) => {
      const user = typist();
      const network = server();
      const list = createElement(ItemList, { owner: OWNER, initial: { items: [saved(2), saved(1)], nextCursor: null }, serverNow: NOW, importBacklog: null });
      const first = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement("main", null, list, createElement(AddControl)));
      const app = (left: ReactNode, next: ReactNode) => createElement(SaveProvider, null, left, next);
      const view = render(app(first("visible"), null));
      await add(user, "a made-up note");
      await wait(3_000);
      await user.click(rowOf("Item 2").querySelector<HTMLButtonElement>("[data-row-delete]")!);
      expect(screen.getByRole("alertdialog")).toBeTruthy();

      view.rerender(app(kept ? first("hidden") : null, createElement("main", { id: "new-home" }, createElement(AddControl))));
      const region = document.querySelector("#new-home dialog + p[role=status]")!;
      network.release(SERVER());
      await wait(LANDING_MS - 1);
      expect(region.textContent).toBe("");
      await wait(1);
      expect(region.textContent).toBe(FAILED);
    });

    it("doesn't say Saved. again when the add sheet is opened after it and closed", async () => {
      const user = typist();
      const network = server();
      home();
      await add(user, "a made-up note");
      network.release(SAVED());
      await wait(LANDING_MS);
      expect(said()).toBe("Saved.");
      const heard = given();
      await user.click(floatingSave());
      expect(said()).toBe("");
      await user.click(screen.getByRole("button", { name: "Close" }));
      await wait(20_000);
      expect(heard).toEqual([]);
    });
  });

  // With no network, "Not saved." was back 4 to 5ms after "Saving…" at each
  // second "Try again" in QA's run, and Chrome told TalkBack of neither. So
  // here a line counts only if it stays for a frame and differs from the one
  // seen before it. TalkBack lands after such a press too, up to 335ms after it.
  it("with no network, says that the row isn't saved and why after every Try again, while the row shows it at once", async () => {
    const FRAME_MS = 17;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    try {
      answers(0);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      // In small steps, so that each text is drawn when it comes. Longer than two waits.
      const settle = async () => {
        for (let ms = 0; ms < 3000; ms += 10) await wait(10);
      };
      home();
      await add(user, "a made-up note");
      await settle();
      const region = document.querySelector("dialog + p[role=status]")!;
      const row = rowOf("a made-up note");

      for (const press of ["first", "second", "third"]) {
        const given = [{ text: region.textContent!, at: -Infinity }];
        const observer = new MutationObserver(() => given.push({ text: region.textContent!, at: performance.now() }));
        observer.observe(region, { subtree: true, childList: true, characterData: true });
        const pressed = performance.now();
        await user.click(within(row).getByRole("button", { name: "Try again" }));
        await wait(0);
        // The row is "Not saved" again before anything is said, with focus on it.
        expect(within(row).getByText("Not saved")).toBeTruthy();
        expect(document.activeElement).toBe(row);
        await settle();
        observer.disconnect();
        const inAFrame = given.filter(({ at }, n) => (given[n + 1]?.at ?? Infinity) - at >= FRAME_MS);
        const told = inAFrame.filter(({ text }, n) => n > 0 && text !== inAFrame[n - 1].text);
        const spokenThen = told.map(({ text, at }) => ({ words: text.trim(), after: at - pressed })).filter(({ words, after }) => words.length <= PROTECTED_LENGTH || after > LAST_LANDING_MS);
        expect(spokenThen.map(({ words }) => words), `the ${press} press`).toEqual(["Saving…", NO_NETWORK]);
        // The product owner's limit (ea5f46bd).
        expect(spokenThen[1].after).toBeLessThanOrEqual(1500);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
