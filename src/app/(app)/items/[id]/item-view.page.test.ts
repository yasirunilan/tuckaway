import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, Fragment, StrictMode, type ActivityProps } from "react";
import { flushSync } from "react-dom";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { PICTURE_FADE } from "@/components/motion";
import { BUSY_PICTURE_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { BudgetStatus } from "@/lib/budget/status";
import type { ItemDetail } from "@/lib/items/detail";
import { PENDING_PARAGRAPH } from "@/lib/items/detail-view";
import { notePictureShape, pictureShapeFor, resetOpened, seenFor } from "@/lib/items/opened";
import { allowanceTime } from "@/lib/limits/data-budget-words";

import { focusWhenGone } from "../../../../../tests/focus-when-gone";
import { SaveProvider } from "../../save-provider";
import { ItemScreen } from "./item-view";

// The item page's busy buttons on a simulated page (USE-35). "Check now" and
// "Show all" keep keyboard focus while busy and after, and focus goes to what
// replaced a control that an answer removed. happy-dom does not move focus off
// a control that becomes disabled, so each busy check also asserts that the
// button is the same element and has no `disabled` attribute.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
// "Checking…" stays on screen at least this long (CHECKING_MIN_MS).
const SHOWN_MS = 600;

function detail(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: ID,
    kind: "note",
    status: "pending",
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

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
/** Turned away for the day (USE-116). */
const dayLimit = () => Response.json({ error: "slow_down", message: "m", retryAfter: 40_000 }, { status: 429, headers: { "retry-after": "40000" } });

/** A fetch whose answers the test gives, one request at a time. */
function heldFetch() {
  const answers: ((response: Response) => void)[] = [];
  const stub = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => answers.push(resolve)));
  vi.stubGlobal("fetch", stub);
  return {
    stub,
    /** Answers the oldest open request, then lets the page take it in. */
    async answer(response: Response) {
      const next = answers.shift();
      if (!next) throw new Error("no request is open");
      await act(async () => {
        next(response);
        await vi.advanceTimersByTimeAsync(SHOWN_MS);
      });
    },
    /** The same outside `act`, for `focusWhenGone`. */
    release(response: Response) {
      const next = answers.shift();
      if (!next) throw new Error("no request is open");
      next(response);
      vi.advanceTimersByTime(SHOWN_MS);
    },
  };
}

function draw(item: ItemDetail) {
  render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item })));
  // The page's own status region, directly in the article. The sheets have their own.
  const status = document.querySelector<HTMLElement>('article > p[role="status"]');
  if (!status) throw new Error("no status region");
  return { status };
}

/** Busy, and still the element that had focus: marked, not disabled, not drawn again. */
function expectBusy(button: HTMLElement, words: string) {
  expect(document.activeElement).toBe(button);
  expect(button.isConnected).toBe(true);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(button.textContent).toContain(words);
}

/** The picture's own alert region, under its box. */
function pictureLine() {
  const line = screen.getByRole("heading", { name: "Image" }).closest("section")?.querySelector<HTMLElement>('[role="alert"]');
  if (!line) throw new Error("no picture line");
  return line;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('"Check now" on a pending item', () => {
  async function pressCheckNow() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const { status } = draw(detail());
    const button = screen.getByRole("button", { name: "Check now" });
    // There before the press, and empty, so what is written into it is read out.
    expect(status.textContent).toBe("");
    button.focus();
    await user.keyboard("{Enter}");
    return { user, network, button, status };
  }

  it("keeps focus while it checks, as the same button, marked busy and not disabled", async () => {
    const { button, network } = await pressCheckNow();
    expectBusy(button, "Checking…");
    expect(screen.getByRole("button", { name: "Checking…" })).toBe(button);
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it("sends no second request when pressed again while it checks", async () => {
    const { user, network, button } = await pressCheckNow();
    await user.keyboard("{Enter}");
    await user.click(button);
    expect(network.stub).toHaveBeenCalledTimes(1);
    expectBusy(button, "Checking…");
  });

  it("still pending: focus stays on Check now, and the status region says Still reading", async () => {
    const { network, button, status } = await pressCheckNow();
    await network.answer(reply({ owner: OWNER, item: detail() }));
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Check now");
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(status.textContent).toBe("Still reading");
    // The same region: it was in the page before the press.
    expect(document.querySelector('article > p[role="status"]')).toBe(status);
  });

  it("ready: Check now is gone, and focus is on the title", async () => {
    const { network, button, status } = await pressCheckNow();
    await network.answer(reply({ owner: OWNER, item: detail({ status: "ready" }) }));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(status.textContent).toBe("Ready");
  });

  it("turned away for the day: Check now is gone, and focus is on the day's line from the task that took it away", async () => {
    const { network, button } = await pressCheckNow();
    const focused = await focusWhenGone(button, () => network.release(dayLimit()));
    expect(button.isConnected).toBe(false);
    const line = screen.getByText(/^You've reached today's limit for loading items\. It works again from /).closest("p");
    expect(focused).toBe(line);
    expect(document.activeElement).toBe(line);
  });

  it("failed: Check now is gone, and focus is on Try again", async () => {
    const { network, button, status } = await pressCheckNow();
    await network.answer(reply({ owner: OWNER, item: detail({ status: "failed" }) }));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again to read this note" }));
    expect(status.textContent).toBe("Note couldn't be read");
  });

  // USE-207, docs/DESIGN.md section 7: with no Try again, focus goes to the
  // status line and paragraph, read once, and nothing is said.
  it.each([
    ["failed for good", { status: "failed", readFailure: "missing" }],
    ["failed, marked don't analyze", { status: "failed", skipAi: true }],
  ] as const)("%s: Check now is gone, focus is on the status line and paragraph, and nothing is said", async (_name, change) => {
    const { network, button, status } = await pressCheckNow();
    await network.answer(reply({ owner: OWNER, item: detail(change) }));
    expect(button.isConnected).toBe(false);
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
    const focused = document.activeElement as HTMLElement;
    expect(focused.tagName).toBe("DIV");
    expect(focused.getAttribute("tabindex")).toBe("-1");
    expect(focused.textContent).toMatch(/^Note couldn't be readThe note is saved, but /);
    expect(status.textContent).toBe("");
  });

  it("failed with a value the page doesn't know: read as none, so focus is on Try again", async () => {
    const { network, status } = await pressCheckNow();
    await network.answer(reply({ owner: OWNER, item: { ...detail({ status: "failed" }), readFailure: "made_up_value" } }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again to read this note" }));
    expect(status.textContent).toBe("Note couldn't be read");
  });
});

// USE-207: the answers to "Try again" about the item itself are calm; a
// press that failed is still red.
describe('"Try again" on a failed item', () => {
  const answered = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  async function pressTryAgain(change: Partial<ItemDetail> = {}) {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const { status } = draw(detail({ kind: "link", url: "https://example.com/", status: "failed", ...change }));
    const button = screen.getByRole("button", { name: "Try again to read this page" });
    button.focus();
    await user.keyboard("{Enter}");
    return { user, network, button, status };
  }

  it("not_retryable: the line takes the button's place, has focus, and is calm", async () => {
    const { network, button } = await pressTryAgain();
    await network.answer(answered({ error: "not_retryable" }, 409));
    expect(button.isConnected).toBe(false);
    const line = screen.getByText("This can't be read, and trying again won't help. What you saved is still here.");
    expect(document.activeElement).toBe(line.closest('div[tabindex="-1"]'));
    expect(line.closest("p")?.className).toBe("flex items-start gap-2 text-body-sm text-muted");
    expect(line.closest("p")?.innerHTML).toContain('d="M10 9.5v4"');
    // Nothing in the failed block is red; Delete item, further down, is.
    expect(screen.getByText("Page couldn't be read").closest("section")?.querySelector(".text-danger")).toBeNull();
  });

  it("retry_limit: the line under the button, through the alert region, with the pause circle and no red", async () => {
    const { network, button } = await pressTryAgain({ readFailure: "unreachable" });
    await network.answer(answered({ error: "retry_limit" }, 429));
    expect(button.isConnected).toBe(true);
    const line = screen.getByText("This has been tried as often as allowed for now. Try again in 24 hours.");
    expect(line.closest('[role="alert"]')).toBeTruthy();
    expect(line.closest("p")?.className).toBe("flex items-start gap-2 text-label text-foreground");
    expect(line.closest("p")?.querySelector("svg")?.getAttribute("class")).toContain("text-pending");
    // Nothing in the failed block is red; Delete item, further down, is.
    expect(screen.getByText("Page couldn't be read").closest("section")?.querySelector(".text-danger")).toBeNull();
  });

  it("no answer: Couldn't start, still in red, as a failed press", async () => {
    const { network } = await pressTryAgain();
    await network.answer(answered({}, 500));
    const line = screen.getByText("Couldn't start. Check your connection and try again.");
    expect(line.closest("p")?.className).toContain("text-danger");
  });

  it("ready, and the read finds it failed for good: no button, focus on the status line and paragraph, nothing said", async () => {
    const { network, button, status } = await pressTryAgain();
    await network.answer(reply({ result: "ready", owner: OWNER }));
    await network.answer(reply({ owner: OWNER, item: detail({ kind: "link", url: "https://example.com/", status: "failed", readFailure: "gone" }) }));
    expect(button.isConnected).toBe(false);
    const focused = document.activeElement as HTMLElement;
    expect(focused.getAttribute("tabindex")).toBe("-1");
    expect(focused.textContent).toBe(
      "Page couldn't be readThe link is saved, but the site says the page doesn't exist. There is no summary, tags or page text. Trying again won't help.",
    );
    expect(status.textContent).toBe("");
  });
});

describe('"Show all" on text with more to load', () => {
  const START = "word ".repeat(300);

  it("keeps focus on the same button while it loads and after, when it reads Show less", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ kind: "link", status: "ready", url: "https://example.com/", text: { start: START, more: true } }));
    const button = screen.getByRole("button", { name: "Show all of the text from the page" });
    expect(button.getAttribute("aria-expanded")).toBe("false");

    button.focus();
    await user.keyboard("{Enter}");
    expectBusy(button, "Loading…");
    expect(network.stub).toHaveBeenCalledTimes(1);
    expect(network.stub.mock.calls[0][0]).toBe(`/api/items/${ID}/text`);

    await network.answer(reply({ owner: OWNER, text: `${START}and the rest` }));
    expect(document.activeElement).toBe(button);
    expect(button.isConnected).toBe(true);
    expect(button.textContent).toContain("Show less");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(screen.getByText(/and the rest$/)).toBeTruthy();
  });

  // USE-116: turned away for the day, the button goes, and focus goes to the line that says why.
  it("moves focus to the day's line in the task that takes the button away, when too many requests do", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ kind: "link", status: "ready", url: "https://example.com/", text: { start: START, more: true } }));
    const button = screen.getByRole("button", { name: "Show all of the text from the page" });
    button.focus();
    await user.keyboard("{Enter}");
    const focused = await focusWhenGone(button, () => network.release(dayLimit()));
    expect(button.isConnected).toBe(false);
    const line = screen.getByText(/^You've reached today's limit for loading items\. It works again from /);
    expect(focused).toBe(line.closest("p"));
    expect(document.activeElement).toBe(line.closest("p"));
    expect(line.closest("p")?.getAttribute("tabindex")).toBe("-1");
  });

  it("moves focus to the day's line in the task that takes the picture's Try again away (fix round 2)", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    // The simulated page loads no picture, so it has failed before the page's
    // script runs; the page checks once by itself, which fails, and offers Try again.
    draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
    await network.answer(new Response("down", { status: 500 }));
    const again = screen.getByRole("button", { name: "Try again to show the image" });
    again.focus();
    await user.keyboard("{Enter}");
    const focused = await focusWhenGone(again, () => network.release(dayLimit()));
    expect(again.isConnected).toBe(false);
    const line = screen.getByText(/^You've reached today's limit for loading images\. It works again from /).closest("p");
    expect(focused).toBe(line);
    expect(document.activeElement).toBe(line);
  });

  it("asks the image route why a picture failed, once, and draws the picture again when it would be served (USE-130)", async () => {
    const network = heldFetch();
    // The simulated page loads no picture, so it has failed before the page's script runs.
    draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
    // No <img> while the route is asked, so the picture is not requested twice.
    expect(document.querySelector("img")).toBeNull();
    expect(network.stub).toHaveBeenCalledTimes(1);
    const [address, init] = network.stub.mock.calls[0];
    expect(address).toBe(`/api/items/${ID}/image`);
    expect(new Headers(init?.headers).get("x-tuckaway-account")).toBe(OWNER);
    expect(init?.cache).toBe("no-store");
    await network.answer(new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { "content-type": "image/png" } }));
    // Drawn from the bytes that answer brought, so it is not downloaded, or counted, twice (fix round 1).
    const again = document.querySelector("img");
    expect(again?.getAttribute("src")).toMatch(/^blob:/);
    expect(network.stub).toHaveBeenCalledTimes(1);
    // A second failure is the failed state, with no further request by itself.
    await act(async () => void again!.dispatchEvent(new Event("error")));
    expect(network.stub).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Couldn't show this image.")).toBeTruthy();
  });

  it("shows the picture's block as signed out when the route says the session has ended", async () => {
    const network = heldFetch();
    draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
    await network.answer(Response.json({ error: "unauthorized", message: "Sign in first." }, { status: 401 }));
    expect(screen.queryByText("Couldn't show this image.")).toBeNull();
    // Focus stays where it was, so it is said as it shows.
    expect(screen.getByText("You've been signed out. Sign in again to continue.").closest('[role="alert"]')).not.toBeNull();
    // Nothing was offered before, so nothing is offered now.
    expect(screen.queryByRole("button", { name: "Try again to show the image" })).toBeNull();
    // The page asked by itself, so focus stays where it was (USE-148).
    expect(document.activeElement).toBe(document.body);
  });

  // Fix round 1: the button stays in place while the page asks, marked busy,
  // so focus never drops to the page, whatever the answer.
  describe("focus after the picture's Try again", () => {
    async function pressTryAgain() {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
      // The check made by itself fails, and offers Try again.
      await network.answer(new Response("down", { status: 500 }));
      const button = screen.getByRole("button", { name: "Try again to show the image" });
      button.focus();
      await user.keyboard("{Enter}");
      // Asking: the same button, marked busy, still focused, and no second request on another press.
      expectBusy(button, "Try again");
      await user.keyboard("{Enter}");
      expect(network.stub).toHaveBeenCalledTimes(2);
      return { button, network };
    }

    it.each([
      ["a minute's refusal", () => Response.json({ error: "slow_down", message: "m", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } }), "Too many requests at once. Wait a minute, then try again."],
      ["not found", () => Response.json({ error: "not_found", message: "There is nothing at this address." }, { status: 404 }), "Couldn't show this image."],
      ["a server error", () => new Response("down", { status: 500 }), "Couldn't show this image."],
    ])("keeps it on the button after %s", async (_what, answer, words) => {
      const { button, network } = await pressTryAgain();
      await network.answer(answer());
      expect(button.isConnected).toBe(true);
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBeNull();
      expect(screen.getByText(words)).toBeTruthy();
    });

    // USE-148: no press can work until the person signs in, so the button
    // goes, and its focus moves to the link that replaces it. Until then the
    // button stayed beside the signed-out line, with focus on it.
    it("takes the button away after signed out, with only Sign in again, which has focus in the same task", async () => {
      const { button, network } = await pressTryAgain();
      const focused = await focusWhenGone(button, () => network.release(Response.json({ error: "unauthorized", message: "Sign in first." }, { status: 401 })));
      expect(focused).toBe(screen.getByRole("link", { name: "Sign in again" }));
      expect(button.isConnected).toBe(false);
      expect(screen.queryByRole("button", { name: "Try again to show the image" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("link", { name: "Sign in again" }));
    });

    // USE-392: TalkBack drops what waits to be said as it lands on the link.
    it("signed out: says why once, 2 seconds after the link took focus", async () => {
      const words = "You've been signed out. Sign in again to continue.";
      const { network } = await pressTryAgain();
      await network.answer(Response.json({ error: "unauthorized", message: "Sign in first." }, { status: 401 }));
      const section = screen.getByRole("heading", { name: "Image" }).closest("section")!;
      const said = () => [...section.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent).join("");
      expect(within(section).getByText(words).closest('[role="alert"]')).toBeNull();
      expect(screen.getByRole("link", { name: "Sign in again" }).closest('[role="alert"]')).toBeNull();
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await wait(1_900);
      expect(said()).toBe("");
      await wait(200);
      expect(said()).toBe(words);
      await wait(1_500);
      for (let step = 0; step < 20; step += 1) {
        expect(said()).toBe("");
        await wait(500);
      }
    });

    it("moves it to View full size when the picture now loads, which the press's own answer brought, in the task that takes the button away", async () => {
      const { button, network } = await pressTryAgain();
      await network.answer(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { "content-type": "image/png" } }));
      const picture = document.querySelector("img");
      expect(picture?.getAttribute("src")).toMatch(/^blob:/);
      // Until the picture is drawn the button stays, busy, with focus.
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      const focused = await focusWhenGone(button, () => void picture!.dispatchEvent(new Event("load")));
      expect(button.isConnected).toBe(false);
      const view = screen.getByRole("button", { name: "View full size" });
      expect(focused).toBe(view);
      expect(document.activeElement).toBe(view);
      // Two requests in all: the check by itself and the press. The picture was not fetched a third time.
      expect(network.stub).toHaveBeenCalledTimes(2);
    });
  });

  // USE-148: while the page asks, the line's words go but its space stays, so
  // "Try again" doesn't jump up under the finger. The simulated page has no
  // layout, so what is checked is that the line is kept, hidden and unread,
  // in its place; that nothing moves is checked in Chrome.
  describe("the picture's line while its Try again is answered", () => {
    const MINUTE = () => Response.json({ error: "slow_down", message: "m", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } });
    const DOWN = () => new Response("down", { status: 500 });
    const PNG = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { "content-type": "image/png" } });

    async function failThenPress(...answers: (() => Response)[]) {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
      // The check made by itself fails, and offers Try again.
      await network.answer(DOWN());
      const button = screen.getByRole("button", { name: "Try again to show the image" });
      button.focus();
      for (const answer of answers) {
        await user.keyboard("{Enter}");
        await network.answer(answer());
      }
      return { user, network, button };
    }

    /** The line kept in place while the page asks: there, but neither shown nor read. */
    function expectKept(words: string) {
      const line = pictureLine();
      expect(line.children).toHaveLength(1);
      const kept = line.firstElementChild as HTMLElement;
      expect(kept.getAttribute("aria-hidden")).toBe("true");
      expect(kept.classList.contains("invisible")).toBe(true);
      expect(kept.textContent).toBe(words);
    }

    it("keeps the line's space, with nothing shown or read in it, while the button stays busy with focus", async () => {
      const { user, button } = await failThenPress();
      const line = pictureLine();
      const before = screen.getByText("Couldn't show this image.").closest("p");
      await user.keyboard("{Enter}");
      expectBusy(button, "Try again");
      // The same region, not emptied, so `empty:hidden` leaves it, and its margin, in place.
      expect(pictureLine()).toBe(line);
      expectKept("Couldn't show this image.");
      // The line that was shown is gone: what is kept is a copy that is not read.
      expect(before?.isConnected).toBe(false);
      // Still right above the button.
      expect(line.nextElementSibling).toBe(button);
    });

    it("puts the answer in afresh, so it is announced even when its words are the same", async () => {
      const { user, network, button } = await failThenPress();
      const before = screen.getByText("Couldn't show this image.").closest("p");
      // What a screen reader would be given: additions to the region outside what is hidden from it.
      const added: string[] = [];
      const take = (changes: MutationRecord[]) => {
        for (const change of changes) for (const node of change.addedNodes) if (!(node as Element).closest?.('[aria-hidden="true"]')) added.push(node.textContent ?? "");
      };
      const watch = new MutationObserver(take);
      watch.observe(pictureLine(), { childList: true, subtree: true });
      await user.keyboard("{Enter}");
      await network.answer(DOWN());
      take(watch.takeRecords());
      watch.disconnect();
      const after = screen.getByText("Couldn't show this image.").closest("p");
      expect(after).not.toBe(before);
      expect(added).toEqual(["Couldn't show this image."]);
      // The kept copy is gone, so the words are there once, and focus stays on the button.
      expect(pictureLine().children).toHaveLength(1);
      expect(pictureLine().querySelector(".invisible")).toBeNull();
      expect(document.activeElement).toBe(button);
    });

    // The minute's line can be longer than "Couldn't show this image.", so the
    // line kept is the one pressed under, even once the answer has cleared the limit.
    it("keeps the minute's line when that was the line pressed under, until the picture that came back is drawn", async () => {
      const { user, network } = await failThenPress(MINUTE);
      await user.keyboard("{Enter}");
      expectKept("Too many requests at once. Wait a minute, then try again.");
      await network.answer(PNG());
      expectKept("Too many requests at once. Wait a minute, then try again.");
      await act(async () => void document.querySelector("img")!.dispatchEvent(new Event("load")));
      expect(pictureLine().children).toHaveLength(0);
    });

    // USE-226, docs/DESIGN.md "Tuckaway is busy in the other places",
    // section 4: busy after a press is answered as the minute's limit is.
    // B28 is longer than "Couldn't show this image.", so it is what is kept.
    it("keeps B28 when that was the line pressed under, and a busy answer again shows in its place with focus on Try again", async () => {
      const { user, network, button } = await failThenPress(sessionBusyResponse);
      await user.keyboard("{Enter}");
      expectKept(BUSY_PICTURE_TEXT);
      await network.answer(sessionBusyResponse());
      expect(pictureLine().children).toHaveLength(1);
      expect(pictureLine().querySelector(".invisible")).toBeNull();
      expect(pictureLine().textContent).toBe(BUSY_PICTURE_TEXT);
      expect(document.activeElement).toBe(button);
    });

    it("puts a different answer in the kept line's place", async () => {
      const { user, network } = await failThenPress(MINUTE);
      await user.keyboard("{Enter}");
      await network.answer(DOWN());
      expect(pictureLine().textContent).toBe("Couldn't show this image.");
    });

    it("keeps the space until a picture that came back is drawn, then View full size takes focus", async () => {
      const { user, network, button } = await failThenPress();
      await user.keyboard("{Enter}");
      await network.answer(PNG());
      // The picture is still being drawn: the space is still kept, and the button still busy.
      expectKept("Couldn't show this image.");
      expectBusy(button, "Try again");
      await act(async () => void document.querySelector("img")!.dispatchEvent(new Event("load")));
      expect(pictureLine().children).toHaveLength(0);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "View full size" }));
    });

    it("keeps no space for the check the page makes by itself: nothing was shown before it", async () => {
      heldFetch();
      draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
      expect(pictureLine().children).toHaveLength(0);
    });
  });

  it("keeps the button, and focus on it, for a minute's refusal", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ kind: "link", status: "ready", url: "https://example.com/", text: { start: START, more: true } }));
    const button = screen.getByRole("button", { name: "Show all of the text from the page" });
    button.focus();
    await user.keyboard("{Enter}");
    await network.answer(Response.json({ error: "slow_down", message: "m", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } }));
    expect(document.activeElement).toBe(button);
    expect(screen.getByText("Too many requests at once. Wait a minute, then try again.")).toBeTruthy();
  });
});

// Fix round 2 of PR #121, from QA's test at 40c0e29: the router keeps a page
// that is left hidden in <Activity>, and React runs effect clean-ups when it
// hides it. The picture a check brought must survive leaving and coming back,
// and every `blob:` address made for it must be let go, once, when nothing
// can use it any more.
describe("the picture's blob: address", () => {
  const PNG = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]), { status: 200, headers: { "content-type": "image/png" } });
  const IMAGE = detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } });
  const screenOf = () => createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: IMAGE }));
  const page = (mode: "visible" | "hidden", strict = false) => {
    // The children go in as an argument; the props type counts only those written in the props.
    const kept = createElement(Activity, { mode } as ActivityProps, screenOf());
    return strict ? createElement(StrictMode, null, kept) : kept;
  };
  const picture = () => document.querySelector<HTMLImageElement>('img[alt="Saved image"]');
  const live = () => made.filter((address) => !revoked.includes(address));
  // Lets the page take in a show or a hide.
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));

  let made: string[];
  let revoked: string[];
  let createAddress: MockInstance<typeof URL.createObjectURL>;
  beforeEach(() => {
    made = [];
    revoked = [];
    const create = URL.createObjectURL.bind(URL);
    createAddress = vi.spyOn(URL, "createObjectURL").mockImplementation((bytes) => {
      const address = create(bytes);
      made.push(address);
      return address;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((address) => void revoked.push(address));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The simulated page loads no picture, so the page checks once by itself, and the answer's bytes are drawn. */
  async function drawnFromBytes(strict = false) {
    const network = heldFetch();
    const view = render(page("visible", strict));
    await network.answer(PNG());
    // From here the <img> has drawn its picture, as a browser's would.
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(160);
    await act(async () => void picture()!.dispatchEvent(new Event("load")));
    expect(made).toHaveLength(1);
    expect(picture()?.getAttribute("src")).toBe(made[0]);
    return { view, network };
  }

  it("is let go when the page goes away", async () => {
    const { view } = await drawnFromBytes();
    view.unmount();
    expect(revoked).toEqual([made[0]]);
  });

  it("is let go while the page is hidden, and made again from the same bytes when Back shows it, with no new request", async () => {
    const { view, network } = await drawnFromBytes();
    const element = picture();
    view.rerender(page("hidden"));
    await settle();
    expect(revoked).toEqual([made[0]]);
    expect(live()).toEqual([]);

    view.rerender(page("visible"));
    await settle();
    expect(made).toHaveLength(2);
    expect(createAddress.mock.calls[1][0]).toBe(createAddress.mock.calls[0][0]);
    expect(network.stub).toHaveBeenCalledTimes(1);
    // The same element takes the new address, so the picture on screen is not drawn from scratch.
    expect(picture()).toBe(element);
    expect(picture()?.getAttribute("src")).toBe(made[1]);
    expect(live()).toEqual([made[1]]);

    // "View full size" draws the live address in its own <img>.
    await act(async () => void screen.getByRole("button", { name: "View full size" }).click());
    expect(document.querySelector("dialog img")?.getAttribute("src")).toBe(made[1]);
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it("is made for no page that went away while the check was on its way", async () => {
    const network = heldFetch();
    const view = render(page("visible"));
    view.unmount();
    await network.answer(PNG());
    expect(made).toEqual([]);
  });

  it("is not made while the page is hidden during the check, and is made once it is shown, from that one answer", async () => {
    const network = heldFetch();
    const view = render(page("visible"));
    view.rerender(page("hidden"));
    await settle();
    await network.answer(PNG());
    expect(made).toEqual([]);

    view.rerender(page("visible"));
    await settle();
    expect(made).toHaveLength(1);
    expect(picture()?.getAttribute("src")).toBe(made[0]);
    expect(network.stub).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(revoked).toEqual(made);
  });

  it("is let go when Try again brings new bytes", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { network } = await drawnFromBytes();
    // The picture fails after all: the failed state, and Try again.
    await act(async () => void picture()!.dispatchEvent(new Event("error")));
    await user.click(screen.getByRole("button", { name: "Try again to show the image" }));
    await network.answer(PNG());
    expect(made).toHaveLength(2);
    expect(revoked).toEqual([made[0]]);
    expect(picture()?.getAttribute("src")).toBe(made[1]);
  });

  it("is only ever one at a time, and each is let go once, over several visits", async () => {
    const { view } = await drawnFromBytes();
    for (let visit = 0; visit < 3; visit += 1) {
      view.rerender(page("hidden"));
      await settle();
      expect(live()).toEqual([]);
      view.rerender(page("visible"));
      await settle();
      expect(live()).toEqual([made.at(-1)]);
      expect(picture()?.getAttribute("src")).toBe(made.at(-1));
    }
    view.unmount();
    expect(made).toHaveLength(4);
    expect(revoked).toEqual(made);
  });

  it("is let go in Strict Mode too, which runs effects twice when the page mounts and when it is shown", async () => {
    const { view, network } = await drawnFromBytes(true);
    view.rerender(page("hidden", true));
    await settle();
    expect(live()).toEqual([]);
    view.rerender(page("visible", true));
    await settle();
    expect(live()).toHaveLength(1);
    expect(picture()?.getAttribute("src")).toBe(live()[0]);
    expect(network.stub).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(live()).toEqual([]);
    expect(new Set(revoked).size).toBe(revoked.length);
  });

  it.each(["image/svg+xml", "text/html", "image/gif", "application/octet-stream", ""])("is never made from a reply typed %j: only JPEG, PNG and WebP are drawn from bytes", async (type) => {
    const network = heldFetch();
    render(page("visible"));
    await network.answer(new Response(new Uint8Array([0x3c, 0x73, 0x76, 0x67]), { status: 200, headers: type ? { "content-type": type } : {} }));
    expect(made).toEqual([]);
    expect(picture()).toBeNull();
    expect(screen.getByText("Couldn't show this image.")).toBeTruthy();
  });
});

// USE-149: the full-size view on a page that is left and shown again, as the
// router does with <Activity>. Escape and Android's back gesture are a close
// request: the browser sends `cancel`, then, unless that was prevented, closes
// the dialog and sends `toggle`. Chrome 158 often sent `close` as well only for
// the first such close in a page, which QA's steps met: Escape, leave, come
// back, open, Escape. The view follows whichever of these arrives.
// Look A's moment 8 (USE-312): a picture that arrives while its box is on
// screen fades in over it, and one already there when the page's script runs
// shows at once. A box whose picture's shape isn't known is 4:3 until the
// picture arrives (S2). The simulated page draws no CSS: what is checked is the picture's classes.
describe("a picture arriving on the item page", () => {
  const PNG = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]), { status: 200, headers: { "content-type": "image/png" } });
  const IMAGE = detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } });
  const picture = () => document.querySelector<HTMLImageElement>('img[alt="Saved image"]');
  const classes = () => picture()?.getAttribute("class")?.split(" ") ?? [];
  const FADE = PICTURE_FADE.split(" ");
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
  const screenOf = () => createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: IMAGE }));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fades in over its box when it arrives, and is hidden in the box's loading shape until then", async () => {
    // The simulated page loads no picture, so the page checks once by itself, and the answer's bytes are drawn.
    const network = heldFetch();
    render(screenOf());
    await network.answer(PNG());
    expect(classes()).toEqual(expect.arrayContaining(["absolute", "inset-0", "size-full", "object-contain", "opacity-0"]));
    expect(picture()?.parentElement?.className).toContain("aspect-4/3");

    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(160);
    await act(async () => void picture()!.dispatchEvent(new Event("load")));
    expect(classes()).not.toContain("opacity-0");
    expect(classes()).toEqual(expect.arrayContaining(FADE));
    expect(screen.getByRole("button", { name: "View full size" })).toBeTruthy();
  });

  it("shows at once, with no fade, when it was there before the page's script ran", async () => {
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1200);
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => {
      throw new Error("nothing is asked for");
    }));
    render(screenOf());
    await settle();
    expect(screen.getByRole("button", { name: "View full size" })).toBeTruthy();
    for (const name of FADE) expect(classes()).not.toContain(name);
    expect(classes()).not.toContain("opacity-0");
    vi.unstubAllGlobals();
  });
});

// USE-338: after a tap on a row whose picture has arrived, the box has the
// picture's shape from its first frame, and nothing below it moves as the
// picture arrives. The box's height comes from an empty svg of that shape, so
// what is checked here is its `viewBox`; the sizes themselves are measured in
// Chrome (tests/built/picture-shape.test.ts).
describe("the shape of the picture's box", () => {
  const PNG = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]), { status: 200, headers: { "content-type": "image/png" } });
  const IMAGE = detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } });
  const TALL = "0 0 180 400";
  const picture = () => document.querySelector<HTMLImageElement>('img[alt="Saved image"]');
  const box = () => screen.getByRole("heading", { name: "Image" }).nextElementSibling!;
  /** The shape the box is drawn in: its svg's, or 4:3 while the picture's isn't known. */
  const shape = () => box().querySelector(":scope > svg")?.getAttribute("viewBox") ?? (box().classList.contains("aspect-4/3") ? "unknown" : "none");
  const fullSize = () => screen.queryByRole("button", { name: "View full size" });
  const tryAgain = () => screen.getByRole("button", { name: "Try again to show the image" });
  const drawIt = (item = IMAGE) => render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item })));

  /** The picture arrives, `width` by `height`. */
  async function arrives(width: number, height: number) {
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(width);
    vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(height);
    await act(async () => void picture()!.dispatchEvent(new Event("load")));
    expect(picture()!.classList).not.toContain("opacity-0");
  }

  const unauthorized = () => Response.json({ error: "unauthorized", message: "Sign in first." }, { status: 401 });
  const overAllowance = () => Response.json({ error: "data_budget", message: "m", resetsAt: "2027-01-01T00:00:00.000Z" }, { status: 429, headers: { "retry-after": "86400" } });

  beforeEach(resetOpened);
  afterEach(() => {
    vi.restoreAllMocks();
    resetOpened();
  });

  it("is the one the tapped row noted while the page loads the picture, asks by itself, and shows it", async () => {
    notePictureShape(ID, 180, 400);
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    const network = heldFetch();
    drawIt();
    expect(shape()).toBe(TALL);
    const drawn = box().querySelector(":scope > svg");
    expect(drawn?.getAttribute("aria-hidden")).toBe("true");
    // As wide as the column, no less than 120px tall and no more than 70% of the screen, as the picture has always been drawn.
    expect([...drawn!.classList]).toEqual(expect.arrayContaining(["w-full", "h-auto", "min-h-[120px]", "max-h-[70vh]"]));
    await act(async () => void picture()!.dispatchEvent(new Event("error")));
    expect(picture()).toBeNull();
    expect(shape()).toBe(TALL);
    await network.answer(PNG());
    expect(picture()?.getAttribute("src")).toMatch(/^blob:/);
    expect(shape()).toBe(TALL);
    // The row's copy had rounded sides: the box stays as it is, and the exact shape is kept for the next opening.
    await arrives(1081, 2400);
    expect(shape()).toBe(TALL);
    expect(box().querySelector(":scope > svg")).toBe(drawn);
    expect(pictureShapeFor(ID)).toEqual({ width: 1081, height: 2400 });
  });

  it("is 4:3 until the picture arrives when it isn't known, as after a reload, then the picture's own", async () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    notePictureShape("00000000-0000-4000-8000-000000000002", 180, 400);
    const view = drawIt();
    expect(shape()).toBe("unknown");
    await arrives(1080, 2400);
    expect(shape()).toBe("0 0 1080 2400");
    // Opened again in the same visit, it is right from the start.
    view.unmount();
    drawIt();
    expect(shape()).toBe("0 0 1080 2400");
  });

  it("is taken from a picture that was there before the page's script ran", async () => {
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1920);
    vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(1080);
    drawIt();
    expect(shape()).toBe("0 0 1920 1080");
    expect(pictureShapeFor(ID)).toEqual({ width: 1920, height: 1080 });
  });

  const REFUSED: [string, () => Response][] = [
    ["a failed load", () => new Response("down", { status: 500 })],
    ["being signed out", unauthorized],
    ["the day's limit", dayLimit],
    ["the image allowance", overAllowance],
    ["Tuckaway being busy", () => sessionBusyResponse()],
  ];

  it.each(REFUSED)("is 4:3 for a taller picture from the frame %s takes its place, with no space kept for View full size", async (_what, answer) => {
    notePictureShape(ID, 180, 400);
    const network = heldFetch();
    drawIt();
    expect(shape()).toBe(TALL);
    await network.answer(answer());
    expect(pictureLine().textContent).not.toBe("");
    // With the limit on its height that a known shape has, which the box for an unknown one doesn't.
    expect(shape()).toBe("0 0 4 3");
    expect(box().querySelector(":scope > svg")?.classList).toContain("max-h-[70vh]");
    expect(fullSize()).toBeNull();
  });

  it.each(REFUSED)("doesn't change for a wider picture as %s takes its place", async (_what, answer) => {
    notePictureShape(ID, 400, 225);
    const network = heldFetch();
    drawIt();
    await network.answer(answer());
    expect(pictureLine().textContent).not.toBe("");
    expect(shape()).toBe("0 0 400 225");
  });

  it("stays 4:3 through a press on Try again, until the picture it brings shows", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    notePictureShape(ID, 180, 400);
    const network = heldFetch();
    drawIt();
    await network.answer(new Response("down", { status: 500 }));
    await user.click(tryAgain());
    expect(tryAgain().getAttribute("aria-disabled")).toBe("true");
    expect(shape()).toBe("0 0 4 3");
    expect(fullSize()).toBeNull();
    await network.answer(PNG());
    // The picture is here and not yet drawn: "Try again" is still on screen, and nothing above it has moved.
    expect(picture()).not.toBeNull();
    expect(tryAgain()).toBeTruthy();
    expect(shape()).toBe("0 0 4 3");
    expect(fullSize()).toBeNull();
    await arrives(1080, 2400);
    expect(shape()).toBe(TALL);
    expect(document.activeElement).toBe(fullSize());
  });

  it("keeps the space of View full size, which can't be reached, until the picture shows", async () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    drawIt();
    const button = fullSize()!;
    // `visibility: hidden`: no focus, no press, and nothing for a screen reader.
    expect(button.classList).toContain("invisible");
    await arrives(1080, 2400);
    expect(fullSize()).toBe(button);
    expect(button.classList).not.toContain("invisible");
  });
});

// Look A's moment 9 (USE-312): as the item takes the loading shape's place,
// all of it but its title fades in (`.item-arrive`, in CSS, so it also plays
// before the page's script runs), and only once: a page shown again doesn't
// fade again. The simulated page plays no CSS, so the fade the browser would
// be running is stood in for.
describe("the item replacing the loading shape", () => {
  const UNREADABLE = detail({ id: "7e2f3a4b-5c6d-4e7f-8a9b-9c0d1e2f3a4b", status: "failed", unreadable: true, title: null, note: null });
  const page = (item: ItemDetail, mode: "visible" | "hidden" = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item })));
  const article = () => document.querySelector("article")!;
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));

  /** Whether the browser is still running the fade, in the article's parts, when the script starts. */
  function fadeRunning(running: boolean) {
    vi.spyOn(HTMLElement.prototype, "getAnimations").mockImplementation(function (this: HTMLElement, options?: GetAnimationsOptions) {
      return running && options?.subtree && this.classList.contains("item-arrive") ? [{ animationName: "fade-in" } as CSSAnimation] : [];
    });
  }

  afterEach(() => {
    vi.restoreAllMocks();
    resetOpened();
  });

  it.each([
    ["an item", detail()],
    ["an item that can't be shown", UNREADABLE],
  ])("%s is drawn by the server with its fade, and its title where the fade leaves it out", (_what, item) => {
    const drawn = new DOMParser().parseFromString(renderToString(page(item)), "text/html");
    expect(drawn.querySelector("article")?.classList).toContain("item-arrive");
    // `.item-arrive` fades the article's parts but its header, and the header's parts but its heading.
    expect(drawn.querySelectorAll("article h1")).toHaveLength(1);
    expect(drawn.querySelector("article > header > h1")).not.toBeNull();
  });

  it.each([
    ["an item", detail()],
    ["an item that can't be shown", UNREADABLE],
  ])("%s keeps its fade until the fade has played, and then drops it", async (_what, item) => {
    fadeRunning(true);
    render(page(item));
    await settle();
    expect(article().classList).toContain("item-arrive");
    fireEvent.animationEnd(article().querySelector("header > p")!, { animationName: "fade-in" });
    expect(article().classList).not.toContain("item-arrive");
  });

  it("keeps its fade when something inside it ends an animation of its own", async () => {
    fadeRunning(true);
    render(page(detail()));
    await settle();
    fireEvent.animationEnd(article().querySelector("dialog")!, { animationName: "sheet-up" });
    expect(article().classList).toContain("item-arrive");
  });

  it("drops the fade at once when it played before the script ran, or with Remove animations", async () => {
    fadeRunning(false);
    render(page(detail()));
    await settle();
    expect(article().classList).not.toContain("item-arrive");
  });

  it("doesn't fade again when the router hides the page and shows it again", async () => {
    fadeRunning(true);
    const view = render(page(detail()));
    await settle();
    fireEvent.animationEnd(article().querySelector("header > p")!, { animationName: "fade-in" });
    view.rerender(page(detail(), "hidden"));
    await settle();
    view.rerender(page(detail(), "visible"));
    await settle();
    expect(article().classList).not.toContain("item-arrive");
  });
});

describe("the full-size view, on a page left and shown again", () => {
  const IMAGE = detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } });
  const page = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: IMAGE })));
  const full = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="Saved image, full size"]')!;
  const locked = () => document.documentElement.classList.contains("overflow-hidden");
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
  let closeRequests = 0;

  /** What a browser sends for a close request. Chrome 158: `cancel`, `toggle`, and `close` the first time only. */
  type Sends = { cancel: boolean; toggle: boolean; close: "first" | "never" };
  const CHROME: Sends = { cancel: true, toggle: true, close: "first" };

  async function closeRequest(sends: Sends = CHROME) {
    await act(async () => {
      const dialog = full();
      const cancel = new Event("cancel", { cancelable: true });
      if (sends.cancel) dialog.dispatchEvent(cancel);
      if (!cancel.defaultPrevented) {
        closeRequests += 1;
        dialog.removeAttribute("open");
        if (sends.close === "first" && closeRequests === 1) dialog.dispatchEvent(new Event("close"));
        if (sends.toggle) dialog.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
      }
      await vi.advanceTimersByTimeAsync(10);
    });
  }

  /**
   * The page with its picture drawn from the route, as a browser's would be
   * once it loaded: nothing else is asked. `loaded`: the page as a browser
   * loads it by its address, the server's HTML, which React takes over
   * (hydrates) rather than draws. React then listens on the dialog for
   * `cancel` and `close`, but not `toggle`.
   */
  async function drawn({ loaded = false } = {}) {
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(160);
    let view: ReturnType<typeof render>;
    if (loaded) {
      const container = document.body.appendChild(document.createElement("div"));
      container.innerHTML = renderToString(page("visible"));
      const served = full();
      view = render(page("visible"), { container, hydrate: true });
      // Taken over, not drawn again in the browser.
      expect(full()).toBe(served);
    } else {
      view = render(page("visible"));
    }
    await act(async () => void document.querySelector<HTMLImageElement>('img[alt="Saved image"]')!.dispatchEvent(new Event("load")));
    expect(screen.getByRole("button", { name: "View full size" })).toBeTruthy();
    return view;
  }

  async function leaveAndComeBack(view: ReturnType<typeof render>) {
    view.rerender(page("hidden"));
    await settle();
    view.rerender(page("visible"));
    await settle();
  }

  beforeEach(() => {
    closeRequests = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.classList.remove("overflow-hidden");
  });

  it("closed by Escape, then left and shown again, opens and closes by Escape again, and stays closed on every later return", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await user.click(screen.getByRole("button", { name: "View full size" }));
    expect(full().open).toBe(true);
    expect(locked()).toBe(true);
    await closeRequest();
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);

    await leaveAndComeBack(view);
    await user.click(screen.getByRole("button", { name: "View full size" }));
    expect(full().open).toBe(true);
    // No close event this time.
    await closeRequest();
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);
    expect(full().querySelector("img")).toBeNull();

    for (let trip = 0; trip < 2; trip += 1) {
      await leaveAndComeBack(view);
      expect(full().open).toBe(false);
      expect(locked()).toBe(false);
    }
  });

  it.each([
    // No user activation since it opened: the browser skips `cancel`.
    ["only toggle, as when the browser skips cancel", { cancel: false, toggle: true, close: "never" }],
    // A browser that sends no `toggle` for a dialog.
    ["only cancel, as a browser with no toggle for dialogs", { cancel: true, toggle: false, close: "never" }],
    // And one that sends only `close`.
    ["only close", { cancel: false, toggle: false, close: "first" }],
  ] as const)("closed by the browser with %s, closes and lets the page scroll", async (_name, sends) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await leaveAndComeBack(view);
    await user.click(screen.getByRole("button", { name: "View full size" }));
    await closeRequest(sends);
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);
    expect(full().querySelector("img")).toBeNull();
  });

  it.each([
    ["Chrome's cancel, toggle and first close", CHROME],
    ["only toggle, as when the browser skips cancel", { cancel: false, toggle: true, close: "never" }],
    ["only cancel, as a browser with no toggle for dialogs", { cancel: true, toggle: false, close: "never" }],
    ["only close", { cancel: false, toggle: false, close: "first" }],
  ] as const)("on a page loaded from the server, closed by the browser with %s, closes and lets the page scroll, before and after leaving", async (_name, sends) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn({ loaded: true });
    for (let trip = 0; trip < 2; trip += 1) {
      await user.click(screen.getByRole("button", { name: "View full size" }));
      expect(full().open).toBe(true);
      closeRequests = 0;
      await closeRequest(sends);
      expect(full().open).toBe(false);
      expect(locked()).toBe(false);
      expect(full().querySelector("img")).toBeNull();
      await leaveAndComeBack(view);
      expect(full().open).toBe(false);
    }
  });

  it("stays open when the browser says it opened", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn({ loaded: true });
    await user.click(screen.getByRole("button", { name: "View full size" }));
    // A browser sends `toggle` for the opening too, after showModal().
    await act(async () => {
      full().dispatchEvent(Object.assign(new Event("toggle"), { oldState: "closed", newState: "open" }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(full().open).toBe(true);
    expect(locked()).toBe(true);
  });

  it("left while open, is closed while the page is hidden and when it is shown again, with nothing locked and focus not taken", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await user.click(screen.getByRole("button", { name: "View full size" }));
    expect(full().open).toBe(true);

    view.rerender(page("hidden"));
    await settle();
    // A modal dialog left open would keep the page shown next from being used.
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);

    view.rerender(page("visible"));
    await settle();
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);
    expect(full().contains(document.activeElement)).toBe(false);
  });

  // QA, fix round 2. happy-dom's close() sends `close` at once, so the page's
  // own listener closes the view as the page is hidden. Chrome sends `toggle`
  // and `close` later, as tasks, by when React has taken the listeners down:
  // then only the reset as the page is hidden keeps the view closed (seen in
  // headless Chrome 159).
  it("left while open, with the dialog's events coming later as in Chrome, stays closed when shown again", async () => {
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      if (!this.open) return;
      this.removeAttribute("open");
      setTimeout(() => {
        this.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
        this.dispatchEvent(new Event("close"));
      }, 0);
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await user.click(screen.getByRole("button", { name: "View full size" }));
    expect(full().open).toBe(true);

    view.rerender(page("hidden"));
    await settle();
    expect(full().open).toBe(false);

    view.rerender(page("visible"));
    await settle();
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);
    expect(full().contains(document.activeElement)).toBe(false);
  });

  it("left while open, does not move the page shown next to where this one was", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await user.click(screen.getByRole("button", { name: "View full size" }));
    const scrolled = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    view.rerender(page("hidden"));
    await settle();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("closed by its button while shown, leaves the page where it was", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await leaveAndComeBack(view);
    await user.click(screen.getByRole("button", { name: "View full size" }));
    const scrolled = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(full().open).toBe(false);
    expect(locked()).toBe(false);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith(0, window.scrollY);
  });
});

// USE-57: the saved address and the one the link led to, each with its own controls.
describe("a link that led somewhere else", () => {
  const SAVED = "https://go.example.net/x7";
  const FINAL = "https://www.bücher.example/article?id=3";
  const FINAL_WRITTEN = "https://www.xn--bcher-kva.example/article?id=3";

  function drawLed() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const written: string[] = [];
    // After setup, which puts in a clipboard of its own.
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void written.push(text) } });
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: detail({ kind: "link", status: "ready", url: SAVED, finalUrl: FINAL }) })));
    const status = document.querySelector<HTMLElement>('section > p[role="status"]');
    if (!status) throw new Error("no status region in the link block");
    return { user, written, status };
  }

  it("names each control for screen readers starting with its visible words, and reaches them in page order", async () => {
    const { user } = drawLed();
    const names = [
      "Open go.example.net, the link you saved, in a new tab",
      "Copy link",
      "Open www.xn--bcher-kva.example, where it led, in a new tab",
      "Copy address it led to",
    ];
    // happy-dom puts a space after a <bdi> when it computes a name; a browser does not.
    const named = (name: string) => (computed: string) => computed.replace(/ ,/g, ",") === name;
    const controls = names.map((name) => screen.getByRole(/^Open/.test(name) ? "link" : "button", { name: named(name) }));
    expect(screen.getByRole("heading", { level: 3, name: "When Tuckaway read this link, it led to:" })).toBeTruthy();
    controls[0].focus();
    for (const control of controls.slice(1)) {
      await user.tab();
      expect(document.activeElement).toBe(control);
    }
  });

  // USE-84: happy-dom has no layout, so it cannot show Chrome's space before
  // the comma. This pins the structure that avoids it: the whole name in one
  // hidden span, the visible words hidden from screen readers.
  it.each([
    ["saved", "go.example.net", "Open go.example.net, the link you saved, in a new tab"],
    ["final", "www.xn--bcher-kva.example", "Open www.xn--bcher-kva.example, where it led, in a new tab"],
  ])("takes the %s Open button's whole name from one hidden span", (_part, host, name) => {
    drawLed();
    const link = screen.getAllByRole("link").find((each) => each.textContent?.includes(host));
    if (!link) throw new Error(`no link for ${host}`);
    const children = [...link.children];

    const read = children.filter((child) => child.getAttribute("aria-hidden") !== "true" && (child.textContent ?? "") !== "");
    expect(read).toHaveLength(1);
    expect(read[0].className).toBe("sr-only");
    expect(read[0].textContent).toBe(name);

    const shown = children.filter((child) => child.getAttribute("aria-hidden") === "true" && (child.textContent ?? "") !== "");
    expect(shown).toHaveLength(1);
    expect(shown[0].textContent).toBe(`Open ${host}`);

    for (const part of [...read, ...shown]) {
      const bdi = part.querySelectorAll("bdi");
      expect(bdi).toHaveLength(1);
      expect(bdi[0].textContent).toBe(host);
    }
    for (const attribute of link.getAttributeNames()) {
      if (attribute === "href") continue;
      expect(link.getAttribute(attribute), attribute).not.toContain(host);
    }
    for (const element of link.querySelectorAll("*")) {
      for (const attribute of element.getAttributeNames()) expect(element.getAttribute(attribute), `${attribute} on <${element.tagName}>`).not.toContain(host);
    }
  });

  it("names each part's Show full address and Show less as a phrase, in both states", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const long = (host: string) => `https://${host}/${"segment-".repeat(40)}end`;
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: detail({ kind: "link", status: "ready", url: long("go.example.net"), finalUrl: long("www.example.com") }) })));

    const final = screen.getByRole("button", { name: "Show full address it led to" });
    expect(final.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      await user.click(final);
    });
    expect(final.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "Show less of the address it led to" })).toBe(final);
    expect(screen.queryByRole("button", { name: "Show less it led to" })).toBeNull();

    const saved = screen.getByRole("button", { name: "Show full address of the link you saved" });
    await act(async () => {
      await user.click(saved);
    });
    expect(screen.getByRole("button", { name: "Show less of the link you saved" })).toBe(saved);
  });

  it("copies each address as its own line shows it, keeps focus on the button and says which was copied", async () => {
    const { user, written, status } = drawLed();
    const copyAddress = screen.getByRole("button", { name: "Copy address it led to" });
    copyAddress.focus();
    await act(async () => {
      await user.keyboard("{Enter}");
    });
    expect(written).toEqual([FINAL_WRITTEN]);
    expect(screen.getByText(FINAL_WRITTEN)).toBeTruthy();
    expect(screen.getByRole("link", { name: /where it led/ }).getAttribute("href")).toBe(FINAL_WRITTEN);
    expect(document.activeElement).toBe(copyAddress);
    expect(copyAddress.textContent).toBe("Copied");
    expect(status.textContent).toBe("Address copied");

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Copy link" }));
    });
    expect(written).toEqual([FINAL_WRITTEN, SAVED]);
    expect(status.textContent).toBe("Link copied");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(copyAddress.textContent).toBe("Copy address it led to");
  });
});

// docs/DESIGN.md, "This item can't be read (USE-136)": Delete is the one control.
describe("an item whose saved content can't be read", () => {
  // Its own id: deleting notes the id for the rest of this document.
  const UNREADABLE_ID = "6d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a";
  afterEach(() => resetOpened());

  it("offers Delete and nothing else, names the item in the sheet with the fixed words, and deletes it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: detail({ id: UNREADABLE_ID, status: "failed", unreadable: true, title: null, note: null }) })));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: This item can't be shown");
    // Opened in this state, the page moves no focus.
    expect(document.activeElement).toBe(document.body);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Delete item"]);
    await user.click(screen.getByRole("button", { name: "Delete item" }));
    expect(screen.getByRole("alertdialog").textContent).toContain("This item can't be shown");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(network.stub).toHaveBeenCalledTimes(1);
    expect(network.stub.mock.calls[0][0]).toBe(`/api/items/${UNREADABLE_ID}`);
    expect(network.stub.mock.calls[0][1]?.method).toBe("DELETE");
    await network.answer(reply({ result: "deleted", owner: OWNER }));
  });
});

// USE-47: the confirmation says copies in backups go within 35 days, and
// only while this deployment keeps backups.
describe("the delete confirmation's backups sentence", () => {
  afterEach(() => resetOpened());

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])("with backups kept %s, is shown: %s", async (backups, shown) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: detail({ kind: "note", status: "ready", url: null, note: "A note" }), backups })));
    await user.click(screen.getByRole("button", { name: "Delete item" }));
    const text = screen.getByRole("alertdialog").textContent ?? "";
    expect(text.includes("Copies in backups are deleted within 35 days. This can't be undone.")).toBe(shown);
    expect(text).toContain("This can't be undone.");
  });
});

// USE-140: a picture whose file won't open with the account's key. Only the
// picture's own check learns it, so the page turns then, and no reply about
// the item that comes later can turn it back.
describe("a picture whose file can't be read", () => {
  afterEach(() => resetOpened());
  const IMAGE = { kind: "image", image: { url: `/api/items/${ID}/image` } } satisfies Partial<ItemDetail>;
  const unreadable = () => Response.json({ error: "unreadable", message: "This image can't be read." }, { status: 404 });

  it("turns the page into the state for an item that can't be shown, with focus on its heading, and tells the list", async () => {
    const network = heldFetch();
    draw(detail({ ...IMAGE, status: "ready", title: "A made-up picture" }));
    // The simulated page loads no picture, so the page asks the route once by itself.
    expect(network.stub.mock.calls[0][0]).toBe(`/api/items/${ID}/image`);
    await network.answer(unreadable());
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Image: This item can't be shown");
    expect(document.activeElement).toBe(heading);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Delete item"]);
    expect(document.body.textContent).not.toContain("A made-up picture");
    expect(document.querySelector("img")).toBeNull();
    expect(seenFor(OWNER).get(ID)?.unreadable).toBe(true);
  });

  it("stays in that state when a reply about the item, readable, comes after", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ ...IMAGE, status: "pending" }));
    // The picture's check is on its way; "Check now" is pressed beside it.
    const button = screen.getByRole("button", { name: "Check now" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(network.stub).toHaveBeenCalledTimes(2);
    await network.answer(unreadable());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Image: This item can't be shown");
    // The item's own endpoint can't know the file won't open: it answers readable.
    await network.answer(reply({ owner: OWNER, item: detail({ ...IMAGE, status: "ready", title: "A made-up picture" }) }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Image: This item can't be shown");
    expect(document.body.textContent).not.toContain("A made-up picture");
    expect(seenFor(OWNER).get(ID)?.unreadable).toBe(true);
  });

  it("stays in that state when the router brings a new answer, readable, as at a tap on its row (USE-201)", async () => {
    const network = heldFetch();
    const page = (initial: ItemDetail) => createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial }));
    const view = render(page(detail({ ...IMAGE, status: "ready", title: "A made-up picture" })));
    await network.answer(unreadable());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Image: This item can't be shown");
    // The server's read of the item can't know the file won't open either.
    view.rerender(page(detail({ ...IMAGE, status: "ready", title: "A made-up picture" })));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Image: This item can't be shown");
    expect(document.body.textContent).not.toContain("A made-up picture");
    expect(seenFor(OWNER).get(ID)?.unreadable).toBe(true);
  });

  it("is only the picture's failure when the route says not found: the item is still shown", async () => {
    const network = heldFetch();
    draw(detail({ ...IMAGE, status: "ready", title: "A made-up picture" }));
    await network.answer(Response.json({ error: "not_found", message: "There is nothing at this address." }, { status: 404 }));
    expect(screen.getByText("Couldn't show this image.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("A made-up picture");
  });
});

// docs/DESIGN.md, "This item can't be read (USE-136)", section 2: a reply that
// turns the open item into this state redraws the page, closes an open edit
// sheet and keeps nothing, and moves focus to the heading, which is read
// out. Nothing else is said. Only after USE-137 can a reply do this, once
// content is stored sealed; the page must be ready for it.
describe("a reply that turns the open item into one that can't be shown", () => {
  const UNREADABLE = { unreadable: true, title: null, url: null, finalUrl: null, note: null, summary: null, tags: [], text: null, tokenLabel: null, image: null } satisfies Partial<ItemDetail>;
  const answered = (change: Partial<ItemDetail>) => reply({ owner: OWNER, item: detail({ ...UNREADABLE, ...change }) });

  /** The page as this state draws it, with focus on its heading and nothing said in any status or alert region. */
  function expectTurned() {
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Note: This item can't be shown");
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Delete item"]);
    for (const region of document.querySelectorAll('[role="status"], [role="alert"]')) expect(region.textContent).toBe("");
  }

  /** The edit sheet is gone, and so is what was typed in it. */
  function expectSheetGone(typed: string) {
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(document.querySelector("textarea")).toBeNull();
    expect(screen.queryByText("Edit title and tags")).toBeNull();
    expect(document.body.textContent).not.toContain(typed);
  }

  it.each(["pending", "ready", "failed"] as const)('after "Check now", with the item %s: focus is on the heading', async (status) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail());
    const button = screen.getByRole("button", { name: "Check now" });
    button.focus();
    await user.keyboard("{Enter}");
    await network.answer(answered({ status }));
    expect(button.isConnected).toBe(false);
    expectTurned();
  });

  it('after "Try again" finds the item already read: focus is on the heading', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ status: "failed" }));
    const button = screen.getByRole("button", { name: "Try again to read this note" });
    button.focus();
    await user.keyboard("{Enter}");
    await network.answer(reply({ result: "ready", owner: OWNER }));
    await network.answer(answered({ status: "ready" }));
    expect(button.isConnected).toBe(false);
    expectTurned();
  });

  it.each([
    ["analyzed", { status: "ready", skipAi: false }],
    ["still not analyzed", { status: "ready", skipAi: true }],
  ] as const)('after "Analyze this" reads it again, %s: focus is on the heading', async (_what, change) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ status: "ready", skipAi: true, title: "Owner's own title", tags: ["own tag"] }));
    const button = screen.getByRole("button", { name: "Analyze this note" });
    button.focus();
    await user.keyboard("{Enter}");
    await network.answer(reply({ result: "ready", owner: OWNER }));
    await network.answer(answered(change));
    expect(button.isConnected).toBe(false);
    expectTurned();
  });

  it("after a save of the title, the sheet closes and focus is on the heading", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ status: "ready" }));
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "A made-up new title");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(network.stub.mock.calls[0][1]?.method).toBe("PATCH");
    await network.answer(reply({ result: "saved", owner: OWNER, item: detail({ ...UNREADABLE, status: "ready" }) }));
    expectSheetGone("A made-up new title");
    expectTurned();
  });

  it("closes an open edit sheet and keeps nothing typed when the page's own check finds the item so", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail());
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    await user.type(screen.getByLabelText("Title"), " typed-but-not-saved");
    // The tab comes back to the front, and a pending item asks again by itself.
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await network.answer(answered({ status: "pending" }));
    expectSheetGone("typed-but-not-saved");
    expectTurned();
  });

  it("leaves focus where it is when that is still on the page, as Back is", async () => {
    const network = heldFetch();
    // A stand-in for the top bar's Back, which is outside the item's own part of the page.
    render(createElement(Fragment, null, createElement("button", { type: "button" }, "Back"), createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: detail() }))));
    const back = screen.getByRole("button", { name: "Back" });
    back.focus();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await network.answer(answered({ status: "pending" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: This item can't be shown");
    expect(document.activeElement).toBe(back);
  });
});

// USE-61: every answer to a press of "Analyze this".
describe('"Analyze this" on a ready item marked don\'t analyze', () => {
  const answered = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const notAnalyzed = (change: Partial<ItemDetail> = {}) => detail({ status: "ready", skipAi: true, title: "Owner's own title", tags: ["own tag"], ...change });
  const alert = () => document.querySelector<HTMLElement>('section > div[role="alert"]');

  async function pressAnalyze(options: { retryPaused?: boolean | null } = {}) {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: notAnalyzed(), retryPaused: options.retryPaused ?? false })));
    const status = document.querySelector<HTMLElement>('article > p[role="status"]');
    if (!status) throw new Error("no status region");
    const button = screen.getByRole("button", { name: "Analyze this note" });
    button.focus();
    await user.keyboard("{Enter}");
    return { user, network, button, status };
  }

  it("keeps focus while it starts, marked busy and not disabled, and two quick presses send one request", async () => {
    const { user, network, button } = await pressAnalyze();
    expectBusy(button, "Starting…");
    await user.keyboard("{Enter}");
    await user.click(button);
    expect(network.stub).toHaveBeenCalledTimes(1);
    expect(network.stub.mock.calls[0][0]).toBe(`/api/items/${ID}/analyze`);
    expect(network.stub.mock.calls[0][1]?.method).toBe("POST");
  });

  it.each(["queued", "already_pending"])("%s: the pending block in its place, Not analyzed gone, focus on Check now, and Reading this note… said", async (result) => {
    const { network, button, status } = await pressAnalyze();
    await network.answer(reply({ result, owner: OWNER }));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Check now" }));
    expect(status.textContent).toBe("Reading this note…");
    const text = document.querySelector("article")?.textContent ?? "";
    expect(text).not.toContain("Not analyzed");
    expect(text).not.toContain("Analyzing sends");
    // The owner's title, tags and note stay.
    expect(text).toContain("Owner's own title");
    expect(text).toContain("own tag");
    expect(text).toContain("kept");
    // One request: nothing is read again.
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it("ready from a stale tab: reads the item again, shows it, says Ready and moves focus to the title", async () => {
    const { network, button, status } = await pressAnalyze();
    await network.answer(reply({ result: "ready", owner: OWNER }));
    expect(network.stub).toHaveBeenCalledTimes(2);
    expect(network.stub.mock.calls[1][0]).toBe(`/api/items/${ID}`);
    await network.answer(reply({ owner: OWNER, item: detail({ status: "ready", summary: "Read already" }) }));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(status.textContent).toBe("Ready");
    expect(screen.getByText("Read already")).toBeTruthy();
  });

  it("ready, and the read finds it still not analyzed (a race with the setting): the button again, focus kept, Not analyzed said", async () => {
    const { network, button, status } = await pressAnalyze();
    await network.answer(reply({ result: "ready", owner: OWNER }));
    await network.answer(reply({ owner: OWNER, item: notAnalyzed() }));
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Analyze this note");
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(status.textContent).toBe("Not analyzed");
    expect(alert()?.textContent).toBe("");
  });

  it("failed: reads the item again, shows the failed block and moves focus to Try again", async () => {
    const { network, status } = await pressAnalyze();
    await network.answer(reply({ result: "failed", owner: OWNER }));
    await network.answer(reply({ owner: OWNER, item: detail({ status: "failed" }) }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again to read this note" }));
    expect(status.textContent).toBe("Note couldn't be read");
  });

  // USE-207: an item marked "don't analyze" has no Try again, so focus goes
  // to the status line and paragraph, in place of the title (USE-33), and the reason is heard.
  it("failed and still marked don't analyze: focus on the status line and paragraph, nothing said", async () => {
    const { network, status } = await pressAnalyze();
    await network.answer(reply({ result: "failed", owner: OWNER }));
    await network.answer(reply({ owner: OWNER, item: notAnalyzed({ status: "failed" }) }));
    const focused = document.activeElement as HTMLElement;
    expect(focused.getAttribute("tabindex")).toBe("-1");
    expect(focused.textContent).toMatch(/^Note couldn't be readThe note is saved, but it couldn't be read\./);
    expect(document.activeElement).not.toBe(screen.getByRole("heading", { level: 1 }));
    expect(status.textContent).toBe("");
  });

  it("setting_on: Not started. and the paused sentence in place of the sending line and the button, with focus on it and nothing in the alert", async () => {
    const { network, button, status } = await pressAnalyze();
    await network.answer(answered({ error: "setting_on" }, 409));
    expect(button.isConnected).toBe(false);
    const sentence = screen.getByText("Not started. Analyzing is paused while “Don't analyze new items” is on: it would send this item to an AI provider.");
    expect(document.activeElement).toBe(sentence.closest('div[tabindex="-1"]'));
    expect(screen.getByRole("link", { name: "Open Settings" }).getAttribute("href")).toBe("/settings");
    expect(document.querySelector("article")?.textContent).not.toContain("Analyzing sends");
    expect(status.textContent).toBe("");
    // The item is unchanged: still not analyzed.
    expect(document.querySelector("article")?.textContent).toContain("Not analyzed. There is");
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["busy", answered({ error: "busy" }, 409), "Not started. An earlier read of this item is still finishing. Try again in a few minutes."],
    ["the limit", answered({ error: "analyze_limit" }, 429), "Not started. Items can be sent for reading only so often, and the limit has been reached for now. Try again in 24 hours."],
  ])("%s: the button back, enabled, with its line under it in the alert region, and focus kept", async (_what, response, line) => {
    const { network, button, status } = await pressAnalyze();
    await network.answer(response);
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Analyze this note");
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(alert()?.textContent).toBe(line);
    expect(status.textContent).toBe("");
    expect(network.stub).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a server error", () => answered({ error: "server_error" }, 500)],
    ["no usable answer", () => new Response("<html>", { status: 502 })],
  ])("%s: reads the item once, and when it is still not analyzed says Couldn't start", async (_what, response) => {
    const { network, button } = await pressAnalyze();
    await network.answer(response());
    expect(network.stub).toHaveBeenCalledTimes(2);
    expect(network.stub.mock.calls[1][0]).toBe(`/api/items/${ID}`);
    await network.answer(reply({ owner: OWNER, item: notAnalyzed() }));
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Analyze this note");
    expect(alert()?.textContent).toBe("Couldn't start. Check your connection and try again.");
  });

  it("a lost answer to a press that did queue the item: the read finds it pending, and the page shows the pending block, never Couldn't start", async () => {
    const { network, status } = await pressAnalyze();
    await network.answer(answered({ error: "server_error" }, 500));
    await network.answer(reply({ owner: OWNER, item: detail({ status: "pending", skipAi: false }) }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Check now" }));
    expect(status.textContent).toBe("Reading this note…");
    expect(document.querySelector("article")?.textContent).not.toContain("Couldn't start");
  });

  it("does not show what the read after no answer met: a signed-out read still says Couldn't start", async () => {
    const { network, button } = await pressAnalyze();
    await network.answer(answered({ error: "server_error" }, 500));
    await network.answer(answered({ error: "unauthorized" }, 401));
    expect(document.activeElement).toBe(button);
    expect(alert()?.textContent).toBe("Couldn't start. Check your connection and try again.");
    expect(screen.queryByRole("link", { name: "Sign in again" })).toBeNull();
  });

  it("signed out: the signed-out line and Sign in again under the button, focus kept", async () => {
    const { network, button } = await pressAnalyze();
    await network.answer(answered({ error: "unauthorized" }, 401));
    expect(document.activeElement).toBe(button);
    expect(alert()?.textContent).toContain("You've been signed out. Sign in again to continue.");
    expect(screen.getByRole("link", { name: "Sign in again" })).toBeTruthy();
  });

  it("another account: the out-of-date notice, which says the item wasn't changed", async () => {
    const { network } = await pressAnalyze();
    await network.answer(answered({ error: "account_changed" }, 409));
    expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeTruthy();
    expect(document.body.textContent).toContain("This item wasn't changed.");
    expect(document.body.textContent).not.toContain("Owner's own title");
  });

  it("is not drawn while the setting is on: the paused sentence, without Not started., and no request", async () => {
    const network = heldFetch();
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: notAnalyzed(), retryPaused: true })));
    expect(screen.queryByRole("button", { name: /Analyze this/ })).toBeNull();
    expect(screen.getByText("Analyzing is paused while “Don't analyze new items” is on: it would send this item to an AI provider.")).toBeTruthy();
    expect(network.stub).not.toHaveBeenCalled();
  });

  it("is reached after the item's other controls and before Delete item", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: notAnalyzed() })));
    const analyze = screen.getByRole("button", { name: "Analyze this note" });
    analyze.focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete item" }));
  });
});

// Review of USE-154, fix round 3: Back pressed the moment Save was, and home
// showed the old title until the next Back. The router hides this page, which
// then runs no effects, before the reply comes.
describe("a reply that lands while the page is hidden", () => {
  const page = (mode: "visible" | "hidden", initial: ItemDetail) =>
    createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial })));

  beforeEach(() => resetOpened());

  it("tells the list the corrected title", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const initial = detail({ status: "ready" });
    const view = render(page("visible", initial));
    expect(seenFor(OWNER).get(ID)?.title).toBe("A made-up note");
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "A made-up new title");
    await user.click(screen.getByRole("button", { name: "Save" }));
    view.rerender(page("hidden", initial));
    await network.answer(reply({ result: "saved", owner: OWNER, item: detail({ status: "ready", title: "A made-up new title", titleChanged: true }) }));
    expect(seenFor(OWNER).get(ID)?.title).toBe("A made-up new title");
  });

  it('tells the list that "Try again" started reading the item again', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const initial = detail({ status: "failed" });
    const view = render(page("visible", initial));
    await user.click(screen.getByRole("button", { name: "Try again to read this note" }));
    view.rerender(page("hidden", initial));
    await network.answer(reply({ result: "queued", owner: OWNER }));
    expect(seenFor(OWNER).get(ID)?.status).toBe("pending");
  });
});

// USE-201 (docs/DESIGN.md, S3): the router keeps this page when it is left,
// and a tap on its row shows it again as it was, with the server's new answer
// once it is in. The answer wins, in place, as A5's "A different title" says.
// Forward shows it with the same answer.
describe("a new answer for the page the router keeps", () => {
  const page = (mode: "visible" | "hidden", initial: ItemDetail) =>
    createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial })));
  const nothingSaid = () => {
    for (const region of document.querySelectorAll('[role="status"], [role="alert"]')) expect(region.textContent).toBe("");
  };

  beforeEach(() => resetOpened());

  it("with a title changed elsewhere: the same heading takes the new title, nothing is said, focus stays, and the list is told", () => {
    heldFetch();
    const initial = detail({ status: "ready" });
    const view = render(page("visible", initial));
    const heading = screen.getByRole("heading", { level: 1 });
    const edit = screen.getByRole("button", { name: "Edit title and tags" });
    edit.focus();
    view.rerender(page("hidden", initial));
    view.rerender(page("visible", detail({ status: "ready", title: "A made-up title from another device", titleChanged: true })));
    expect(screen.getByRole("heading", { level: 1 })).toBe(heading);
    expect(heading.textContent).toBe("Note: A made-up title from another device");
    expect(document.activeElement).toBe(edit);
    nothingSaid();
    expect(seenFor(OWNER).get(ID)?.title).toBe("A made-up title from another device");
  });

  it("with the item read meanwhile: the page shows it ready, in place, with nothing said", () => {
    heldFetch();
    const initial = detail({ status: "pending" });
    const view = render(page("visible", initial));
    expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
    const heading = screen.getByRole("heading", { level: 1 });
    view.rerender(page("hidden", initial));
    view.rerender(page("visible", detail({ status: "ready", summary: "A made-up summary" })));
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(screen.getByText("A made-up summary")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 })).toBe(heading);
    nothingSaid();
    expect(seenFor(OWNER).get(ID)?.status).toBe("ready");
  });

  it("read by the server before a check this page heard back from after it was shown again: the answer doesn't turn the ready item back to waiting", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const initial = detail({ status: "pending" });
    const view = render(page("visible", initial));
    view.rerender(page("hidden", initial));
    view.rerender(page("visible", initial));
    await user.click(screen.getByRole("button", { name: "Check now" }));
    await network.answer(reply({ owner: OWNER, item: detail({ status: "ready", summary: "A made-up summary" }) }));
    expect(screen.getByText("A made-up summary")).toBeTruthy();
    view.rerender(page("visible", detail({ status: "pending" })));
    expect(screen.getByText("A made-up summary")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
    expect(seenFor(OWNER).get(ID)?.status).toBe("ready");
  });

  it("after a reply that landed while the page was hidden: the answer to the next showing is taken", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const initial = detail({ status: "pending" });
    const view = render(page("visible", initial));
    await user.click(screen.getByRole("button", { name: "Check now" }));
    view.rerender(page("hidden", initial));
    await network.answer(reply({ owner: OWNER, item: detail({ status: "pending" }) }));
    view.rerender(page("visible", initial));
    view.rerender(page("visible", detail({ status: "ready", summary: "A made-up summary" })));
    expect(screen.getByText("A made-up summary")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();
  });

  it("with the same answer, as by Forward: what the page took since stays", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const initial = detail({ status: "ready" });
    const view = render(page("visible", initial));
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "A made-up new title");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await network.answer(reply({ result: "saved", owner: OWNER, item: detail({ status: "ready", title: "A made-up new title", titleChanged: true }) }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: A made-up new title");
    view.rerender(page("hidden", initial));
    view.rerender(page("visible", initial));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: A made-up new title");
  });
});

// USE-187, found by QA on PR #163: Back pressed while "Saving…" or
// "Deleting…" shows. The router hides this page, and each sheet's clean-up
// closes its dialog. Chrome sends that close's `close` event later, as a task
// of its own: after the commit that hid the page, and before React draws the
// hidden page again, so the dialog's close handler still sees the sheet open
// and at work. Opened again there, the dialog stayed open for good, since a
// hidden page runs no effects: modal over the whole document, with the page
// shown next inert behind it. happy-dom sends `close` at once, inside that
// commit, where React hands it to no handler, so here close() sends it later,
// as Chrome does.
describe("a sheet at work when the page is left", () => {
  const INITIAL = detail({ status: "ready" });
  const CORRECTED = detail({ status: "ready", title: "A made-up new title", titleChanged: true });
  const page = (mode: "visible" | "hidden", strict: boolean) => {
    const kept = createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: INITIAL })));
    return strict ? createElement(StrictMode, null, kept) : kept;
  };
  // Opened by showModal() only, so an open one is modal: everything outside it is inert.
  const openDialogs = () => [...document.querySelectorAll("dialog")].filter((dialog) => dialog.open);

  beforeEach(() => {
    resetOpened();
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      if (!this.open) return;
      this.removeAttribute("open");
      setTimeout(() => {
        this.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
        this.dispatchEvent(new Event("close"));
      }, 0);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function saveNewTitle() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "A made-up new title");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    expect(openDialogs()).toHaveLength(1);
  }

  async function deleteIt() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Delete item" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeTruthy();
    expect(openDialogs()).toHaveLength(1);
  }

  describe.each([
    ["without Strict Mode", false],
    ["in Strict Mode", true],
  ])("%s", (_mode, strict) => {
    /** Back or Forward: the router hides or shows the page in one commit, the dialog's events come next, and then React draws the hidden page. */
    async function go(view: ReturnType<typeof render>, mode: "visible" | "hidden") {
      await act(async () => {
        flushSync(() => view.rerender(page(mode, strict)));
        await vi.advanceTimersByTimeAsync(10);
      });
    }

    it("Edit title and tags: leaves no dialog open, and the save still lands and reaches the list", async () => {
      const network = heldFetch();
      const view = render(page("visible", strict));
      await saveNewTitle();
      await go(view, "hidden");
      expect(openDialogs()).toEqual([]);

      await network.answer(reply({ result: "saved", owner: OWNER, item: CORRECTED }));
      expect(openDialogs()).toEqual([]);
      expect(seenFor(OWNER).get(ID)?.title).toBe("A made-up new title");

      // Forward to the item: the sheet is closed, and the page shows what was saved.
      await go(view, "visible");
      expect(openDialogs()).toEqual([]);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: A made-up new title");
    });

    // Shown again, the failure is shown in its sheet, which opens by itself
    // (USE-201): late-answers.page.test.ts has the rest of that rule.
    it("Edit title and tags: leaves no dialog open while the page is hidden when the save then fails, and opens it with the failure once the page is shown", async () => {
      const network = heldFetch();
      const view = render(page("visible", strict));
      await saveNewTitle();
      await go(view, "hidden");
      expect(openDialogs()).toEqual([]);

      // A server error, and the read after it finds the title as it was.
      await network.answer(new Response("down", { status: 500 }));
      await network.answer(reply({ owner: OWNER, item: INITIAL }));
      expect(openDialogs()).toEqual([]);

      await go(view, "visible");
      expect(openDialogs()).toHaveLength(1);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Note: A made-up note");
    });

    // The same for a delete's failure (USE-351).
    it("Delete item: leaves no dialog open while the page is hidden when the delete then fails, and opens it with the failure once the page is shown", async () => {
      const network = heldFetch();
      const view = render(page("visible", strict));
      await deleteIt();
      await go(view, "hidden");
      expect(openDialogs()).toEqual([]);

      await network.answer(new Response("down", { status: 500 }));
      expect(openDialogs()).toEqual([]);

      await go(view, "visible");
      expect(openDialogs()).toHaveLength(1);
      expect(within(openDialogs()[0]).getByRole("heading", { name: "Delete this item?" })).toBeTruthy();
    });

    // What the close handler is for, which stays: on a page that is shown,
    // the browser closes the dialog itself while the sheet is at work, as
    // after a second close request with no press in between. The sheet comes
    // back, also once the page has been left and shown again.
    it.each([
      ["Edit title and tags", saveNewTitle, "Saving…"],
      ["Delete item", deleteIt, "Deleting…"],
    ] as const)("%s: closed by the browser on a page shown again, comes back while it is at work", async (_sheet, start, busy) => {
      heldFetch();
      const view = render(page("visible", strict));
      await go(view, "hidden");
      await go(view, "visible");
      await start();
      const dialog = openDialogs()[0];
      await act(async () => {
        dialog.close();
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(dialog.open).toBe(true);
      expect(screen.getByRole("button", { name: busy })).toBeTruthy();
    });
  });
});

// One rule for the line that takes a pressed button's place for the day, or
// until the image allowance starts again (USE-254, docs/DESIGN.md, "Limits",
// "Focus"). It takes focus only from the button or from nothing, and is read
// once: as it takes focus, outside the alert region, or by that region.
describe("the day's-limit lines on the item page", () => {
  const LINK = { kind: "link", url: "https://example.com/", status: "ready" } as const;
  const IMAGE = { kind: "image", status: "ready", note: null, image: { url: `/api/items/${ID}/image` } } as const;
  const overAllowance = () => Response.json({ error: "data_budget", message: "m", resetsAt: "2027-01-24T00:00:00.000Z" }, { status: 429, headers: { "retry-after": "86400" } });

  /** Each place: the item, its button, what turns the press away and the line. The page asks for a picture once by itself first (`askedAlone`). */
  const PLACES = [
    { place: "Check now", item: detail(), button: "Check now", refusal: dayLimit, words: /^You've reached today's limit for loading items\. It works again from /, askedAlone: false },
    { place: "Show all", item: detail({ ...LINK, text: { start: "word ".repeat(300), more: true } }), button: "Show all of the text from the page", refusal: dayLimit, words: /^You've reached today's limit for loading items\. It works again from /, askedAlone: false },
    { place: "the picture's Try again", item: detail(IMAGE), button: "Try again to show the image", refusal: dayLimit, words: /^You've reached today's limit for loading images\. It works again from /, askedAlone: true },
    { place: "the picture's Try again, at the image allowance", item: detail(IMAGE), button: "Try again to show the image", refusal: overAllowance, words: /^Your image allowance for this month is reached\. This image loads again from /, askedAlone: true },
  ];
  type Place = (typeof PLACES)[number];

  const page = (item: ItemDetail, mode: "visible" | "hidden" = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item })));
  const lineOf = ({ words }: Place) => screen.getByText(words).closest("p")!;
  /** The alert region in the line's section. */
  const regionOf = (place: Place) => lineOf(place).closest("section")!.querySelector('[role="alert"]')!;

  /** The page with the place's button pressed and its answer waiting. */
  async function pressed({ item, button: name, askedAlone }: Place) {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const view = render(page(item));
    if (askedAlone) await network.answer(new Response("down", { status: 500 }));
    const button = screen.getByRole("button", { name });
    button.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(button);
    return { network, view, button };
  }

  describe.each(PLACES)("$place", (place) => {
    it.each([
      ["on the button", () => {}],
      ["on nothing", (button: HTMLElement) => button.blur()],
    ])("focus still %s moves to the line in the task that takes the button away, and no alert says the line too", async (_where, move) => {
      const { network, button } = await pressed(place);
      move(button);
      const focused = await focusWhenGone(button, () => network.release(place.refusal()));
      const line = lineOf(place);
      expect(focused).toBe(line);
      expect(document.activeElement).toBe(line);
      expect(line.getAttribute("tabindex")).toBe("-1");
      expect(line.closest('[role="alert"]')).toBeNull();
      expect(regionOf(place).children).toHaveLength(0);
      // 8px under what is above it, as in the region, which is empty and so not drawn.
      expect(line.parentElement!.className).toBe("mt-2");
      expect(line.parentElement!.previousElementSibling).toBe(regionOf(place));
    });

    it("focus moved elsewhere while the press waited stays there, and the alert says the line", async () => {
      const { network, button } = await pressed(place);
      const elsewhere = screen.getByRole("button", { name: "Delete item" });
      elsewhere.focus();
      const focused = await focusWhenGone(button, () => network.release(place.refusal()));
      expect(focused).toBe(elsewhere);
      expect(document.activeElement).toBe(elsewhere);
      expect([...regionOf(place).children]).toEqual([lineOf(place)]);
      expect(regionOf(place).className).toContain("mt-2");
      expect(lineOf(place).hasAttribute("tabindex")).toBe(false);
    });

    it("the line takes focus once, and not when the page is left and shown again", async () => {
      const { network, view, button } = await pressed(place);
      await focusWhenGone(button, () => network.release(place.refusal()));
      expect(document.activeElement).toBe(lineOf(place));
      view.rerender(page(place.item, "hidden"));
      // As the browser does for what is no longer drawn.
      lineOf(place).blur();
      await act(async () => view.rerender(page(place.item)));
      expect(lineOf(place)).toBeTruthy();
      expect(document.activeElement).toBe(document.body);
    });
  });

  it("the day's line for a picture the page asked for by itself takes no focus, and the alert says it", async () => {
    const network = heldFetch();
    render(page(detail(IMAGE)));
    expect(document.activeElement).toBe(document.body);
    await network.answer(dayLimit());
    const line = lineOf(PLACES[2]);
    expect(document.activeElement).toBe(document.body);
    expect(line.parentElement).toBe(pictureLine());
    expect(line.hasAttribute("tabindex")).toBe(false);
  });
});

// docs/DESIGN.md, "Image allowance (USE-166)", sections 3 to 5: an image
// while the account's image allowance for the month is reached.
describe("an image while the image allowance is reached", () => {
  const RESETS = "2027-01-24T00:00:00.000Z";
  const reached = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: RESETS, reached: true };
  const DEFINITION = "Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached.";
  const overAllowance = () =>
    Response.json(
      { error: "data_budget", message: "This account's image allowance for this month is reached. Images can be loaded again after the time in resetsAt.", resetsAt: RESETS },
      { status: 429, headers: { "retry-after": "86400", "cache-control": "private, no-store" } },
    );
  const time = () => allowanceTime(RESETS, Date.now());

  function drawWith(item: ItemDetail, change: Partial<Parameters<typeof ItemScreen>[0]> = {}) {
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item, dataBudget: reached, serverNow: Date.now(), ...change })));
    const status = document.querySelector<HTMLElement>('article > p[role="status"]');
    if (!status) throw new Error("no status region");
    return { status };
  }

  beforeEach(() => {
    vi.setSystemTime(Date.parse("2026-12-20T10:00:00Z"));
  });

  describe("the picture (section 3)", () => {
    const image = () => detail({ kind: "image", status: "ready", note: null, image: { url: `/api/items/${ID}/image` } });

    it("asks once without a press, then says when it loads again, with no Try again, no View full size and no day's words; focus is not moved", async () => {
      const network = heldFetch();
      drawWith(image());
      const before = document.activeElement;
      await network.answer(overAllowance());
      const line = screen.getByText(`Your image allowance for this month is reached. This image loads again from ${time()}.`).closest("p");
      expect(line).not.toBeNull();
      // The day's image limit's slot and style: the pause circle in `pending`, the words in `foreground`.
      expect(line?.className).toContain("text-foreground");
      expect(line?.querySelector("svg")?.getAttribute("class")).toContain("text-pending");
      expect(line?.closest('[role="alert"]')).not.toBeNull();
      expect(line?.hasAttribute("tabindex")).toBe(false);
      expect(document.activeElement).toBe(before);
      expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "View full size" })).toBeNull();
      expect(screen.queryByText("Couldn't show this image.")).toBeNull();
      expect(document.body.textContent).not.toMatch(/today's limit/);
      expect(network.stub).toHaveBeenCalledTimes(1);
    });

    it("draws the box's pause circle in place of the image icon", async () => {
      const network = heldFetch();
      drawWith(image());
      const box = document.querySelector("section.mt-5 > div.aspect-4\\/3");
      const iconBefore = box?.querySelector("svg")?.innerHTML;
      await network.answer(overAllowance());
      const icon = box?.querySelector("svg");
      expect(icon?.innerHTML).not.toBe(iconBefore);
      expect(icon?.querySelector("circle")).not.toBeNull();
      expect(icon?.getAttribute("class")).toContain("scale-[1.2]");
    });

    it("takes the pressed Try again's place, with focus on the line from the task that takes the button away", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      drawWith(image());
      // The check made by itself fails for another reason, and offers Try again.
      await network.answer(new Response("down", { status: 500 }));
      const again = screen.getByRole("button", { name: "Try again to show the image" });
      again.focus();
      await user.keyboard("{Enter}");
      const focused = await focusWhenGone(again, () => network.release(overAllowance()));
      expect(again.isConnected).toBe(false);
      const line = screen.getByText(/^Your image allowance for this month is reached\. This image loads again from /).closest("p");
      expect(focused).toBe(line);
      expect(document.activeElement).toBe(line);
      expect(line?.getAttribute("tabindex")).toBe("-1");
    });

    it("is the failed state for a 429 that is neither the allowance nor a request limit", async () => {
      const network = heldFetch();
      drawWith(image());
      await network.answer(Response.json({ error: "something_else" }, { status: 429 }));
      expect(screen.getByText("Couldn't show this image.")).toBeTruthy();
      expect(screen.queryByText(/image allowance/)).toBeNull();
    });
  });

  describe("an image waiting to be read (section 4)", () => {
    it("stills the clock and puts the reading notice in place of the paragraph, before Check now", () => {
      drawWith(detail({ kind: "image", status: "pending", note: null }));
      const line1 = screen.getByText(`Reading images is paused until ${time()}`);
      expect(line1.className).toContain("text-pending");
      expect(screen.getByText(`${DEFINITION} This image is kept and read after that, with nothing for you to do.`)).toBeTruthy();
      expect(screen.queryByText(/The summary and tags will show here/)).toBeNull();
      expect(document.querySelector(".animate-spin")).toBeNull();
      const check = screen.getByRole("button", { name: "Check now" });
      expect(line1.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("comes before the whole app's pause", () => {
      drawWith(detail({ kind: "image", status: "pending", note: null }), { budget: { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app", resumesAt: "2026-12-21T00:00:00.000Z" } });
      expect(screen.getByText(/^Reading images is paused until /)).toBeTruthy();
      expect(screen.queryByText("Reading is paused for everyone")).toBeNull();
    });

    it.each([
      ["off", { spentUsd: 0, ceilingUsd: 0, paused: "off" as const, resumesAt: null }],
      ["credit", { spentUsd: 0, ceilingUsd: 0.1, paused: "credit" as const, resumesAt: null }],
    ])("gives way to %s, which outrank it", (_what, budget) => {
      drawWith(detail({ kind: "image", status: "pending", note: null }), { budget });
      expect(screen.queryByText(/Reading images is paused/)).toBeNull();
    });

    it.each([
      ["a note", detail({ kind: "note", status: "pending" })],
      ["a link", detail({ kind: "link", status: "pending", url: "https://example.com/", note: null })],
    ])("is never shown for %s, which is still read", (_what, item) => {
      drawWith(item);
      expect(screen.queryByText(/image allowance/)).toBeNull();
      expect(screen.getByText(/The summary and tags will show here/)).toBeTruthy();
    });

    it("is not shown when the allowance is not reached, or could not be read", () => {
      for (const dataBudget of [{ ...reached, reached: false }, null]) {
        document.body.innerHTML = "";
        drawWith(detail({ kind: "image", status: "pending", note: null }), { dataBudget });
        expect(screen.queryByText(/image allowance/)).toBeNull();
      }
    });

    // It is never read, so the allowance holds nothing back: no time to wait for, and a clock that stands still would say there is one.
    it('says nothing of the allowance for an image saved "Don\'t analyze": the usual paragraph, and the clock turning', () => {
      drawWith(detail({ kind: "image", status: "pending", skipAi: true, note: null }));
      expect(document.body.textContent).not.toMatch(/paused|image allowance/i);
      expect(screen.getByText(PENDING_PARAGRAPH)).toBeTruthy();
      expect(document.querySelector(".animate-spin")).not.toBeNull();
    });
  });

  describe('"Try again" and "Analyze this" on an image (section 5)', () => {
    it("says before Try again that the image would wait, and after the press says reading is paused, with the notice and focus on Check now", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      const { status } = drawWith(detail({ kind: "image", status: "failed", note: null }));
      const line = screen.getByText(`Your image allowance for this month is reached. If you try again now, this image is read after ${time()}.`).closest("p");
      expect(line?.className).toContain("text-meta");
      expect(line?.className).toContain("text-muted");
      expect(line?.querySelector("svg")?.getAttribute("class")).toContain("text-pending");
      const button = screen.getByRole("button", { name: "Try again to read this image" });
      expect(line!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await user.click(button);
      await network.answer(reply({ result: "queued", owner: OWNER }));
      expect(status.textContent).toBe(`Reading images is paused until ${time()}.`);
      expect(screen.queryByText(/If you try again now/)).toBeNull();
      expect(screen.getByText(`Reading images is paused until ${time()}`)).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Check now" }));
    });

    it("says the same after already_pending", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      const { status } = drawWith(detail({ kind: "image", status: "failed", note: null }));
      await user.click(screen.getByRole("button", { name: "Try again to read this image" }));
      await network.answer(reply({ result: "already_pending", owner: OWNER }));
      expect(status.textContent).toBe(`Reading images is paused until ${time()}.`);
    });

    it("says before Analyze this that the image would wait, and after the press says reading is paused", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      const { status } = drawWith(detail({ kind: "image", status: "ready", skipAi: true, note: null }));
      const sends = screen.getByText(/^Analyzing sends the image/);
      const line = screen.getByText(`Your image allowance for this month is reached. If you analyze it now, this image is read after ${time()}.`);
      expect(sends.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Analyze this image" }));
      await network.answer(reply({ result: "queued", owner: OWNER }));
      expect(status.textContent).toBe(`Reading images is paused until ${time()}.`);
      expect(screen.getByText(`Reading images is paused until ${time()}`)).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Check now" }));
    });

    it("keeps today's words for a note", async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const network = heldFetch();
      const { status } = drawWith(detail({ kind: "note", status: "failed" }));
      expect(screen.queryByText(/image allowance/)).toBeNull();
      await user.click(screen.getByRole("button", { name: "Try again to read this note" }));
      await network.answer(reply({ result: "queued", owner: OWNER }));
      expect(status.textContent).toBe("Reading this note…");
    });
  });
});

// USE-209: a link whose page couldn't be read shows the title its sharing app
// sent, as text, in place of the host, and tells the list it is a title.
describe("a link titled by its sharing app", () => {
  afterEach(() => resetOpened());
  const LINK = { kind: "link", status: "failed", readFailure: "gone", title: null, url: "https://www.example.com/a", note: null } satisfies Partial<ItemDetail>;

  it("is headed by that title as plain text, and the list is told it is a title", () => {
    heldFetch();
    draw(detail({ ...LINK, sharedTitle: "<b>Storm</b> lantern repair" }));
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Link: <b>Storm</b> lantern repair");
    expect(heading.querySelector("b")).toBeNull();
    // The heading it hands the next tap (USE-313) is the page's own, the shared title too.
    expect(seenFor(OWNER).get(ID)).toMatchObject({ title: "<b>Storm</b> lantern repair", titleFrom: "title", site: "example.com", heading: "<b>Storm</b> lantern repair" });
  });

  it("is headed by the host, as before, when there is none", () => {
    heldFetch();
    draw(detail({ ...LINK, sharedTitle: null }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Link: www.example.com");
    expect(seenFor(OWNER).get(ID)).toMatchObject({ title: "www.example.com/a", titleFrom: "link", heading: "www.example.com" });
  });

  // USE-261: on a link marked "don't analyze" too, the edit sheet starts from the title on the page.
  it("starts Edit from that title on a link marked don't analyze: unchanged, nothing is sent, and changed, it becomes the owner's", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    const link = detail({ ...LINK, status: "ready", skipAi: true, readFailure: null, sharedTitle: "Storm lantern repair" });
    draw(link);
    const heading = () => screen.getByRole("heading", { level: 1, name: /^Link: / }).textContent;
    expect(heading()).toBe("Link: Storm lantern repair");
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    expect((screen.getByLabelText("Title") as HTMLTextAreaElement).value).toBe("Storm lantern repair");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(network.stub).not.toHaveBeenCalled();
    expect(heading()).toBe("Link: Storm lantern repair");

    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    await user.type(screen.getByLabelText("Title"), " notes");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(network.stub).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(network.stub.mock.calls[0][1]?.body))).toEqual({ title: "Storm lantern repair notes" });
    await network.answer(reply({ result: "saved", owner: OWNER, item: { ...link, title: "Storm lantern repair notes", titleChanged: true, sharedTitle: null } }));
    expect(heading()).toBe("Link: Storm lantern repair notes");
    expect(document.querySelector("article")!.textContent).toContain("search finds this only by its link, your note and your title.");
  });
});

// USE-115: a picture saved without a small copy gets one from its page, drawn
// from the picture on screen. The canvas is the browser's; here it is a
// stand-in that records what it was given.
describe("the picture's small copy", () => {
  const ROUTE = `/api/items/${ID}/image`;
  const SMALL_ROUTE = `/api/items/${ID}/small-image`;
  const imageItem = (small: boolean | undefined) => detail({ kind: "image", status: "ready", image: small === undefined ? { url: ROUTE } : { url: ROUTE, small } });
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));

  let bitmaps: { source: unknown; options: unknown }[];
  beforeEach(() => {
    bitmaps = [];
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async (source: unknown, options: unknown) => {
        bitmaps.push({ source, options });
        return { width: 1200, height: 900, close() {} };
      }),
    );
    const context = { globalCompositeOperation: "source-over", fillStyle: "#000000", drawImage() {}, fillRect() {} };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback, type) => callback(new Blob([new Uint8Array(24_000)], { type })));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The picture as a browser has it once drawn: there before the page's script ran. */
  const pictureDrawn = () => vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1200);

  function network(answers: Record<string, () => Response> = {}) {
    const stub = vi.fn<typeof fetch>(async (input) => {
      const address = String(input);
      if (address === SMALL_ROUTE) return Response.json({ result: "attached" }, { status: 201 });
      const answer = answers[address];
      if (!answer) throw new Error(`not expected: ${address}`);
      return answer();
    });
    vi.stubGlobal("fetch", stub);
    return stub;
  }
  const smallPosts = (stub: ReturnType<typeof network>) => stub.mock.calls.filter(([address]) => address === SMALL_ROUTE);

  it("is sent once, after the picture is shown, drawn from the picture on screen; the picture is not fetched again", async () => {
    pictureDrawn();
    const stub = network();
    draw(imageItem(false));
    await settle();
    // The page's own picture, turned as it is shown.
    expect(bitmaps).toEqual([{ source: document.querySelector('img[alt="Saved image"]'), options: { imageOrientation: "from-image" } }]);
    expect(stub).toHaveBeenCalledTimes(1);
    const [address, init] = stub.mock.calls[0];
    expect(address).toBe(SMALL_ROUTE);
    expect(init?.method).toBe("POST");
    const headers = new Headers(init?.headers);
    expect(headers.get("content-type")).toBe("image/webp");
    expect(headers.get("x-tuckaway-account")).toBe(OWNER);
    expect((init?.body as Blob).size).toBe(24_000);
    // Nothing is said about it, whatever the answer.
    expect(screen.queryByText("Couldn't show this image.")).toBeNull();
  });

  it("is sent once in Strict Mode too, which runs the page's effects twice", async () => {
    pictureDrawn();
    const stub = network();
    render(createElement(StrictMode, null, createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: imageItem(false) }))));
    await settle();
    expect(smallPosts(stub)).toHaveLength(1);
  });

  it.each([
    ["has one", true],
    ["comes from a reply that doesn't say", undefined],
  ])("is not made when the picture %s", async (_what, small) => {
    pictureDrawn();
    const stub = network();
    draw(imageItem(small));
    await settle();
    expect(bitmaps).toEqual([]);
    expect(stub).not.toHaveBeenCalled();
  });

  it("is made from the picture the page's check brought, once it is drawn, with no second download", async () => {
    // The simulated page loads no picture, so the page checks once by itself.
    const stub = network({ [ROUTE]: () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200, headers: { "content-type": "image/png" } }) });
    draw(imageItem(false));
    await settle();
    expect(smallPosts(stub)).toHaveLength(0);
    pictureDrawn();
    const picture = document.querySelector<HTMLImageElement>('img[alt="Saved image"]');
    expect(picture?.getAttribute("src")).toMatch(/^blob:/);
    await act(async () => void picture!.dispatchEvent(new Event("load")));
    await settle();
    expect(stub.mock.calls.map(([address]) => address)).toEqual([ROUTE, SMALL_ROUTE]);
    expect(bitmaps.map(({ source }) => source)).toEqual([picture]);
  });

  it.each([
    ["has failed", () => new Response("down", { status: 500 })],
    ["is held at the image allowance", () => Response.json({ error: "data_budget", message: "m", resetsAt: "2027-01-24T00:00:00.000Z" }, { status: 429, headers: { "retry-after": "86400" } })],
    ["is turned away for a minute", () => Response.json({ error: "slow_down", message: "m", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } })],
    ["can't be read", () => Response.json({ error: "unreadable", message: "m" }, { status: 404 })],
    ["needs a session that has ended", () => Response.json({ error: "unauthorized", message: "Sign in first." }, { status: 401 })],
  ])("is not made while the picture %s", async (_what, answer) => {
    const stub = network({ [ROUTE]: answer });
    draw(imageItem(false));
    await settle();
    expect(stub.mock.calls.map(([address]) => address)).toEqual([ROUTE]);
    expect(bitmaps).toEqual([]);
  });

  it("is given up on quietly when it can't be drawn", async () => {
    pictureDrawn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const stub = network();
    draw(imageItem(false));
    await settle();
    expect(stub).not.toHaveBeenCalled();
    expect(screen.queryByText("Couldn't show this image.")).toBeNull();
    expect(screen.getByRole("button", { name: "View full size" })).toBeTruthy();
  });
});

// USE-126 (design review of PR #116, finding 2): no paid call holds back an
// item saved "Don't analyze", so under any AI pause its page says nothing of
// a pause and its clock keeps turning. The whole app's pause is the only one
// the item page shows (USE-100); "user" and "credit" are here too, so a
// notice for them later can't reach these items either.
describe('a waiting item saved "Don\'t analyze" while an AI pause holds (USE-126)', () => {
  const RESUMES = "2026-12-21T00:00:00.000Z";
  const PAUSES: [BudgetStatus["paused"], BudgetStatus][] = [
    ["app", { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app", resumesAt: RESUMES }],
    ["user", { spentUsd: 0.1, ceilingUsd: 0.1, paused: "user", resumesAt: RESUMES }],
    ["credit", { spentUsd: 0, ceilingUsd: 0.1, paused: "credit", resumesAt: null }],
  ];
  const ITEMS = [
    detail({ kind: "note", status: "pending", skipAi: true }),
    detail({ kind: "link", status: "pending", skipAi: true, url: "https://example.com/", note: null }),
    detail({ kind: "image", status: "pending", skipAi: true, note: null }),
  ].map((item) => [item.kind, item] as const);

  function drawWith(item: ItemDetail, budget: BudgetStatus) {
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item, budget, serverNow: Date.now() })));
  }

  beforeEach(() => {
    vi.setSystemTime(Date.parse("2026-12-20T10:00:00Z"));
  });

  describe.each(PAUSES)("under the %s pause", (_pause, budget) => {
    it.each(ITEMS)("%s: no pause notice, the usual paragraph, and the clock turning", (_kind, item) => {
      drawWith(item, budget);
      expect(document.body.textContent).not.toMatch(/paused/i);
      expect(screen.getByText(PENDING_PARAGRAPH)).toBeTruthy();
      expect(document.querySelector(".animate-spin")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Check now" })).toBeTruthy();
    });
  });

  it("while the same item, to be analyzed, shows the whole app's pause with the clock still", () => {
    drawWith(detail({ kind: "note", status: "pending", skipAi: false }), PAUSES[0][1]);
    // In the browser the line goes on to say until when.
    expect(screen.getByText(/^Reading is paused for everyone/)).toBeTruthy();
    expect(screen.queryByText(PENDING_PARAGRAPH)).toBeNull();
    expect(document.querySelector(".animate-spin")).toBeNull();
  });
});

// The out-of-date notice in place of the item (USE-248, docs/DESIGN.md
// "Out-of-date notice"). A press in a sheet takes the sheet down with the
// page, and focus goes to the notice's heading in the task that puts the
// notice up. The heading is read with the paragraph as its description, which
// says what the press didn't do, so the notice is no alert as well.
describe("the out-of-date notice in place of the item", () => {
  const PARAGRAPH = "You're signed in to a different account now. Reload to see that account's items.";
  const accountChanged = () => Response.json({ error: "account_changed" }, { status: 409 });

  /** Focused on its heading, described by the paragraph with `added` at its end, and no alert besides. */
  function expectReadFromHeading(focused: Element | null, added: string) {
    const heading = screen.getByRole("heading", { name: "This tab is out of date" });
    expect(focused).toBe(heading);
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("heading", { name: "This tab is out of date", description: `${PARAGRAPH}${added}` })).toBe(heading);
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  }

  it("after Save in the edit sheet: focus is on its heading from the task that puts it up, and it says the item wasn't changed", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ status: "ready" }));
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "A made-up new title");
    const save = screen.getByRole("button", { name: "Save" });
    await user.click(save);
    expect(network.stub.mock.calls[0][1]?.method).toBe("PATCH");
    expect(document.activeElement).toBe(save);
    expectReadFromHeading(await focusWhenGone(save, () => network.release(accountChanged())), " This item wasn't changed.");
  });

  it("after Delete in the confirmation: focus is on its heading from the task that puts it up, and it says the item wasn't deleted", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = heldFetch();
    draw(detail({ status: "ready" }));
    await user.click(screen.getByRole("button", { name: "Delete item" }));
    const remove = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" });
    await user.click(remove);
    expect(network.stub.mock.calls[0][1]?.method).toBe("DELETE");
    expect(document.activeElement).toBe(remove);
    expectReadFromHeading(await focusWhenGone(remove, () => network.release(accountChanged())), " This item wasn't deleted.");
  });
});
