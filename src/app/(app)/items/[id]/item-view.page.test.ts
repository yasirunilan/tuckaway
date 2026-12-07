import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";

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
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A made-up note",
    titleChanged: false,
    tagsChanged: false,
    url: null,
    note: "kept",
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    ...change,
  };
}

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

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

  it("failed: Check now is gone, and focus is on Try again", async () => {
    const { network, button, status } = await pressCheckNow();
    await network.answer(reply({ owner: OWNER, item: detail({ status: "failed" }) }));
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again to read this note" }));
    expect(status.textContent).toBe("Couldn't read this note");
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
});
