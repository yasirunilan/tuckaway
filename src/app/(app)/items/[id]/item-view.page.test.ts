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
    finalUrl: null,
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
