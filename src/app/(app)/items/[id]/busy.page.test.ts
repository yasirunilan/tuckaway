import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_CHECK_NOW_TEXT, BUSY_DELETE_ITEM_TEXT, BUSY_EDIT_TEXT, BUSY_NOT_STARTED_TEXT, BUSY_PICTURE_TEXT, BUSY_SHOW_ALL_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { ItemDetail } from "@/lib/items/detail";

import { SaveProvider } from "../../save-provider";
import { ItemScreen } from "./item-view";

// USE-226, docs/DESIGN.md "Tuckaway is busy in the other places": each of the
// item page's places, on a simulated page, first with the proxy's busy answer
// (503 with X-Tuckaway-Busy: 1), then with a plain 503, which keeps today's
// words (Done when 4). The busy line is the Notice look: the clock and
// `pending`, never `danger` or the error icon, in the place's alert region.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
// "Checking…" and "Starting…" stay on screen at least this long (CHECKING_MIN_MS).
const SHOWN_MS = 600;
// ClockIcon's hands, which the error icon doesn't have.
const CLOCK_HANDS = "M10 6v4l2.5 1.5";

function detail(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: ID,
    kind: "note",
    status: "pending",
    readFailure: null,
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A made-up note",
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

/** Any 503 that isn't the proxy's busy answer: the platform's, or the app's own. */
const plain503 = () => Response.json({ error: "unavailable" }, { status: 503 });

/** Every request is answered at once with `answer()`. */
function answering(answer: () => Response) {
  const stub = vi.fn<typeof fetch>(async () => answer());
  vi.stubGlobal("fetch", stub);
  return stub;
}

const draw = (item: ItemDetail) => render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: OWNER, initial: item })));

async function press(button: HTMLElement) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(button);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SHOWN_MS);
  });
}

function busyLine(words: string): HTMLElement {
  const line = screen.getByText(words).closest("p")!;
  expect(line.className).toContain("text-pending");
  expect(line.className).not.toContain("text-danger");
  // It fades in as the failure line in its place does (look A's moment 14).
  expect(line.hasAttribute("data-fade-in")).toBe(true);
  expect(line.querySelector("svg path")?.getAttribute("d")).toBe(CLOCK_HANDS);
  expect(line.closest('[role="alert"]')).not.toBeNull();
  return line;
}

function errorLine(words: string): HTMLElement {
  const line = screen.getByText(words).closest("p")!;
  expect(line.className).toContain("text-danger");
  expect(line.closest('[role="alert"]')).not.toBeNull();
  return line;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the item page while Tuckaway is busy (USE-226)", () => {
  it('"Check now": B25 under the button, which stays; a plain 503 keeps today\'s words', async () => {
    draw(detail());
    const busy = answering(() => sessionBusyResponse());
    await press(screen.getByRole("button", { name: "Check now" }));
    busyLine(BUSY_CHECK_NOW_TEXT);
    expect(busy).toHaveBeenCalledTimes(1);
    const button = screen.getByRole("button", { name: "Check now" });
    expect(button.hasAttribute("aria-disabled")).toBe(false);

    answering(plain503);
    await press(button);
    expect(screen.queryByText(BUSY_CHECK_NOW_TEXT)).toBeNull();
    errorLine("Couldn't check. Check your connection and try again.");
  });

  it('"Try again" on an item that couldn\'t be read: B26, "Not started."; a plain 503 keeps today\'s words', async () => {
    draw(detail({ status: "failed", readFailure: "unreachable" }));
    const busy = answering(() => sessionBusyResponse());
    await press(screen.getByRole("button", { name: "Try again to read this note" }));
    busyLine(BUSY_NOT_STARTED_TEXT);
    expect(busy).toHaveBeenCalledTimes(1);

    answering(plain503);
    await press(screen.getByRole("button", { name: "Try again to read this note" }));
    expect(screen.queryByText(BUSY_NOT_STARTED_TEXT)).toBeNull();
    errorLine("Couldn't start. Check your connection and try again.");
  });

  it('"Analyze this": B26, with no read of the item after it; a plain 503 keeps today\'s words', async () => {
    draw(detail({ status: "ready", skipAi: true }));
    const busy = answering(() => sessionBusyResponse());
    await press(screen.getByRole("button", { name: "Analyze this note" }));
    busyLine(BUSY_NOT_STARTED_TEXT);
    expect(busy).toHaveBeenCalledTimes(1);

    answering(plain503);
    await press(screen.getByRole("button", { name: "Analyze this note" }));
    expect(screen.queryByText(BUSY_NOT_STARTED_TEXT)).toBeNull();
    errorLine("Couldn't start. Check your connection and try again.");
  });

  it('"Show all": B27 under the button; a plain 503 keeps today\'s words', async () => {
    draw(detail({ kind: "link", status: "ready", url: "https://example.com/", text: { start: "word ".repeat(300), more: true } }));
    answering(() => sessionBusyResponse());
    await press(screen.getByRole("button", { name: "Show all of the text from the page" }));
    busyLine(BUSY_SHOW_ALL_TEXT);

    answering(plain503);
    await press(screen.getByRole("button", { name: "Show all of the text from the page" }));
    expect(screen.queryByText(BUSY_SHOW_ALL_TEXT)).toBeNull();
    errorLine("Couldn't load the rest. Try again.");
  });

  it("the picture: B28 under its placeholder with Try again, never trying by itself; a plain 503 keeps today's words", async () => {
    // The simulated page loads no picture, so the page asks the image route why, once, by itself.
    const busy = answering(() => sessionBusyResponse());
    draw(detail({ kind: "image", status: "ready", image: { url: `/api/items/${ID}/image` } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    busyLine(BUSY_PICTURE_TEXT);
    expect(screen.queryByText("Couldn't show this image.")).toBeNull();
    const again = screen.getByRole("button", { name: "Try again to show the image" });
    expect(busy).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(busy).toHaveBeenCalledTimes(1);

    answering(plain503);
    await press(again);
    expect(screen.queryByText(BUSY_PICTURE_TEXT)).toBeNull();
    errorLine("Couldn't show this image.");
  });

  it("the edit sheet's Save: B29, the typed title stays, and nothing is read after it; a plain 503 keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw(detail({ status: "ready" }));
    await user.click(screen.getByRole("button", { name: "Edit title and tags" }));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement;
    await user.clear(title);
    await user.type(title, "A changed made-up title");
    const busy = answering(() => sessionBusyResponse());
    await press(screen.getByRole("button", { name: "Save" }));
    busyLine(BUSY_EDIT_TEXT);
    expect(busy).toHaveBeenCalledTimes(1);
    expect(title.isConnected).toBe(true);
    expect(title.value).toBe("A changed made-up title");

    answering(plain503);
    await press(screen.getByRole("button", { name: "Save" }));
    expect(screen.queryByText(BUSY_EDIT_TEXT)).toBeNull();
    errorLine("Couldn't save your changes. Something went wrong on our side. Try again.");
  });

  it("Delete in the confirmation: B30, the item still saved; a plain 503 keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw(detail({ status: "ready" }));
    await user.click(screen.getByRole("button", { name: "Delete item" }));
    answering(() => sessionBusyResponse());
    await press(screen.getByRole("button", { name: "Delete" }));
    busyLine(BUSY_DELETE_ITEM_TEXT);
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    answering(plain503);
    await press(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByText(BUSY_DELETE_ITEM_TEXT)).toBeNull();
    errorLine("Couldn't delete this item. It is still saved. Something went wrong on our side. Try again.");
  });
});
