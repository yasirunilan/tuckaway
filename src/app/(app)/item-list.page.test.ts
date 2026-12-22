import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { MINUTE_TEXT } from "@/lib/limits/slow-down";

import { focusWhenGone } from "../../../tests/focus-when-gone";
import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

// Home's "Show more" is a busy button while it loads (USE-239, docs/DESIGN.md
// "Busy button"): it keeps focus and a press sends nothing. After a failed
// press, the line above "Try again" keeps its space, unseen and unread, until
// the answer, which is drawn afresh. happy-dom has no layout, so these tests
// check what keeps the button still; where it is drawn is checked by hand, in
// headless Chrome at 320px with 100% and 200% text.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");

/** An item saved `n` minutes after noon: the higher the number, the newer. */
function item(n: number): ListItem {
  return toListItem({
    id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
    kind: "note",
    status: "ready",
    sourceUrl: null,
    note: null,
    skipAi: true,
    createdAt: `2026-12-05T12:${String(n).padStart(2, "0")}:00+00:00`,
    title: `Item ${n}`,
  });
}

const pageOf = (ns: number[], nextCursor: string | null): ItemsPage => ({ items: ns.map(item), nextCursor });

const FAILED = () => new Response(null, { status: 500 });
const SIGNED_OUT = () => new Response(null, { status: 401 });
const DAY = () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "3600" } });
const MINUTE = () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "60" } });
const PAGE = (ns: number[], nextCursor: string | null) => () => Response.json({ ...pageOf(ns, nextCursor), owner: OWNER });

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));

/** A server that answers each request with the next of `answers`, when the test lets it. */
function server(...answers: (() => Response)[]) {
  const asked: string[] = [];
  const waiting: (() => void)[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(url);
    const answer = answers.shift();
    return new Promise<Response>((resolve) => waiting.push(() => resolve(answer ? answer() : FAILED())));
  });
  return {
    asked,
    async answer() {
      waiting.shift()?.();
      await settle();
    },
    /** The next answer, sent outside `act`, for `focusWhenGone`. */
    release() {
      waiting.shift()?.();
    },
  };
}

function home() {
  render(createElement(SaveProvider, null, createElement("main", null, createElement(ItemList, { owner: OWNER, initial: pageOf([9, 8, 7], "after-7"), serverNow: LOADED_AT, importBacklog: null }))));
}

const titles = () => [...document.querySelectorAll("main li p > a")].map((link) => link.textContent?.replace("Note: ", ""));
const rowLink = (n: number) => document.querySelector<HTMLAnchorElement>(`main li a[href="/items/${item(n).id}"]`)!;
const button = () => document.querySelector<HTMLButtonElement>("main section button")!;
const alert = () => screen.getByRole("alert");
/** The alert's lines that are drawn: everything in it that is not kept unseen. */
const shownLines = () => [...alert().querySelectorAll("p")].filter((line) => !line.closest(".invisible"));

function expectBusy(pressed: HTMLButtonElement) {
  expect(button()).toBe(pressed);
  expect(document.activeElement).toBe(pressed);
  expect(pressed.textContent).toBe("Loading…");
  expect(pressed.getAttribute("aria-disabled")).toBe("true");
  expect(pressed.hasAttribute("disabled")).toBe(false);
  // The look of a busy outlined button, as `disabled` gave it before.
  expect(pressed.className).toContain("aria-disabled:text-muted");
}

/** The line that was above "Try again" is still there, unseen and unread, with the gap below it: its space is kept. */
function expectKept(words: string) {
  const kept = alert().querySelector(".invisible");
  expect(kept?.textContent).toBe(words);
  expect(alert().children).toHaveLength(1);
  expect(alert().className).toContain("mb-3");
  expect(shownLines()).toEqual([]);
}

describe("home's Show more, while it loads", () => {
  // What home has drawn and seen is kept for the visit (USE-154): each test starts a new one.
  beforeEach(() => {
    resetOpened();
  });

  it("keeps focus, is marked busy, and a second press, Space or Enter sends nothing; focus stays on it after the page", async () => {
    const network = server(PAGE([6, 5], "after-5"));
    const user = userEvent.setup();
    home();
    const pressed = button();
    expect(pressed.textContent).toBe("Show more");
    await user.click(pressed);
    expectBusy(pressed);
    // Nothing was above it, so nothing is kept.
    expect(alert().children).toHaveLength(0);

    await user.click(pressed);
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    expectBusy(pressed);
    expect(network.asked).toEqual(["/api/items?cursor=after-7"]);

    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(button()).toBe(pressed);
    expect(pressed.textContent).toBe("Show more");
    expect(pressed.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(pressed);
  });

  it("after Couldn't load more., keeps the line's space until the answer, which is drawn afresh", async () => {
    const network = server(FAILED, FAILED, PAGE([6], null));
    const user = userEvent.setup();
    home();
    const pressed = button();
    await user.click(pressed);
    await network.answer();
    const failed = shownLines();
    expect(failed.map((line) => line.textContent)).toEqual(["Couldn't load more."]);
    expect(pressed.textContent).toBe("Try again");
    expect(document.activeElement).toBe(pressed);

    await user.click(pressed);
    expectBusy(pressed);
    expectKept("Couldn't load more.");
    await user.keyboard("{Enter}");
    expect(network.asked).toHaveLength(2);

    // The same words again, in a line put in afresh, so a screen reader says them again.
    await network.answer();
    const again = shownLines();
    expect(again.map((line) => line.textContent)).toEqual(["Couldn't load more."]);
    expect(again[0]).not.toBe(failed[0]);
    expect(alert().querySelector(".invisible")).toBeNull();
    expect(button()).toBe(pressed);
    expect(pressed.textContent).toBe("Try again");
    expect(document.activeElement).toBe(pressed);

    // The last page: the row shows above, the line and the button go.
    await user.click(pressed);
    expectKept("Couldn't load more.");
    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6"]);
    expect(document.querySelector('main [role="alert"]')).toBeNull();
    expect(document.querySelector("main section button")).toBeNull();
  });

  it("after the minute's line, keeps the line's space until the answer, and a page then shows above with the line gone", async () => {
    const network = server(MINUTE, PAGE([6, 5], "after-5"));
    const user = userEvent.setup();
    home();
    const pressed = button();
    await user.click(pressed);
    await network.answer();
    expect(shownLines().map((line) => line.textContent)).toEqual([MINUTE_TEXT]);
    expect(pressed.textContent).toBe("Try again");

    await user.click(pressed);
    expectBusy(pressed);
    expectKept(MINUTE_TEXT);
    await user.click(pressed);
    expect(network.asked).toHaveLength(2);

    await network.answer();
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(alert().children).toHaveLength(0);
    expect(button()).toBe(pressed);
    expect(pressed.textContent).toBe("Show more");
    expect(document.activeElement).toBe(pressed);
  });

  it("after the minute's line, gives the day's line focus in the button's place, as before", async () => {
    const network = server(MINUTE, () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "3600" } }));
    const user = userEvent.setup();
    home();
    await user.click(button());
    await network.answer();
    await user.click(button());
    expectKept(MINUTE_TEXT);

    await network.answer();
    const day = shownLines();
    expect(day).toHaveLength(1);
    expect(day[0].textContent).toMatch(/^You've reached today's limit for loading items\./);
    expect(document.activeElement).toBe(day[0]);
    expect(alert().querySelector(".invisible")).toBeNull();
    expect(document.querySelector("main section button")).toBeNull();
  });
});

// Where focus goes when "Show more" goes (USE-240, docs/DESIGN.md, "Where
// focus goes when Show more goes"): to what took its place, only if focus was
// on it, and in the same task, so it never falls to the page.
describe("home's Show more, when its answer takes it away", () => {
  beforeEach(() => {
    resetOpened();
  });

  /** Home with "Show more" pressed and its answer waiting. */
  async function pressed(...answers: (() => Response)[]) {
    const network = server(...answers);
    const user = userEvent.setup();
    home();
    const more = button();
    await user.click(more);
    expect(document.activeElement).toBe(more);
    return { network, user, more };
  }

  it("moves focus to the first new row in the task that draws the last page, and announces nothing new", async () => {
    const { network, more } = await pressed(PAGE([6, 5], null));
    const focused = await focusWhenGone(more, network.release);
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7", "Item 6", "Item 5"]);
    expect(focused).toBe(rowLink(6));
    expect(document.activeElement).toBe(rowLink(6));
    expect(document.querySelector('main [role="alert"]')).toBeNull();
  });

  it("moves focus to the last row when the last page brings none", async () => {
    const { network, more } = await pressed(PAGE([], null));
    const focused = await focusWhenGone(more, network.release);
    expect(titles()).toEqual(["Item 9", "Item 8", "Item 7"]);
    expect(focused).toBe(rowLink(7));
    expect(document.activeElement).toBe(rowLink(7));
  });

  it("moves focus to Sign in again in the task that draws it when the answer is signed out, and the message is read out", async () => {
    const { network, more } = await pressed(SIGNED_OUT);
    const focused = await focusWhenGone(more, network.release);
    const signIn = screen.getByRole("link", { name: "Sign in again" });
    expect(focused).toBe(signIn);
    expect(document.activeElement).toBe(signIn);
    expect(shownLines().map((line) => line.textContent)).toEqual(["You've been signed out. Sign in again to see more."]);
  });

  it("moves focus to the day's line in the task that takes it away, when the answer is a slow-down for the day", async () => {
    const { network, more } = await pressed(DAY);
    const focused = await focusWhenGone(more, network.release);
    const day = shownLines();
    expect(day.map((line) => line.textContent)).toEqual([expect.stringMatching(/^You've reached today's limit for loading items\./)]);
    expect(focused).toBe(day[0]);
    expect(document.activeElement).toBe(day[0]);
  });

  it.each([
    ["the last page", PAGE([6, 5], null)],
    ["signed out", SIGNED_OUT],
  ])("leaves focus where it was moved while it loaded, when the answer is %s", async (_name, answer) => {
    const { network, user, more } = await pressed(answer);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(rowLink(7));
    const focused = await focusWhenGone(more, network.release);
    expect(focused).toBe(rowLink(7));
    expect(document.activeElement).toBe(rowLink(7));
  });
});
