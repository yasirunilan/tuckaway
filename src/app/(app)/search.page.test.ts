import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { toListItem } from "@/lib/items/summary";
import { DEFAULT_REQUEST_LIMITS } from "@/lib/limits/requests";
import { runHomeAction } from "@/lib/search/home-action";
import { forgetRefusals, noteRefusal } from "@/lib/search/refusal";
import { SEARCH_PAUSE_MS, SEARCHING_LABEL, SEARCHING_LABEL_MS, startSearch, type SearchState } from "@/lib/search/state";
import type { SearchItem } from "@/lib/search/types";

import { SaveProvider } from "./save-provider";
import { SearchArea } from "./search";

// Where focus goes in search on a simulated page (USE-35): "Try again" puts
// it in the box at once, and every way of clearing ends with it in the box.

// A plain link, as the router's Link draws it: results are rows of home.
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";

/** A search whose request never answers: these tests are about the moment of the press. */
function openFetch() {
  const stub = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", stub);
  return stub;
}

function draw(initial?: SearchState) {
  // Home's own content, which a search takes the place of. A function, so it is a prop and not a child.
  const props: ComponentProps<typeof SearchArea> = { owner: OWNER, now: Date.parse("2026-12-05T12:00:00Z"), timeZone: "UTC", initial, children: () => createElement("p", null, "The list") };
  render(createElement(SaveProvider, null, createElement(SearchArea, props)));
  return screen.getByRole<HTMLInputElement>("textbox", { name: "Search everything you've saved" });
}

// USE-185 (docs/DESIGN.md, Search box, "Placeholder"): at 320px the
// placeholder showed "Search everything you've save". It is set a size below
// the typed text, and ends in an ellipsis where it still doesn't fit, as at
// 200% text. While the box has focus, where Chrome draws no ellipsis, a
// placeholder that doesn't fit isn't shown. happy-dom draws nothing and has no
// container queries, so the classes are what is checked here;
// tests/built/field-fit.test.ts measures them in Chrome.
describe("the search box's placeholder", () => {
  it("keeps the words, a size below the typed text, and ends in an ellipsis rather than being cut", () => {
    const box = draw();
    expect(box.placeholder).toBe("Search everything you've saved");
    const classes = box.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["placeholder:text-body-sm", "text-ellipsis", "placeholder:text-muted", "text-body"]));
    // What is typed stays `body`, so a phone doesn't zoom in when the box takes focus.
    expect(classes.filter((name) => /^text-(body|body-sm|label|meta)$/.test(name))).toEqual(["text-body"]);
  });

  it("isn't shown while the box has focus and is narrower than the placeholder's 13.5rem, plus 66px of padding and border and 2px to spare", () => {
    const box = draw();
    expect(box.className.split(/\s+/)).toContain("@max-[calc(13.5rem+68px)]:focus:placeholder:text-transparent");
    // The box's wrapper is the container that the query measures.
    expect(box.parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(["relative", "@container"]));
  });
});

describe('"Try again" after a search failed', () => {
  it("moves focus to the search box at once, before any answer", async () => {
    const user = userEvent.setup();
    const network = openFetch();
    const box = draw({ ...startSearch(OWNER), text: "made-up words", view: { kind: "error", query: "made-up words" } });
    expect(screen.getByRole("heading", { name: "Search didn't work" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(box);
    expect(box.id).toBe("search-box");
    // The search was sent again, and has not answered.
    expect(network).toHaveBeenCalledTimes(1);
    expect(network.mock.calls[0][0]).toBe("/api/search");
  });
});

describe("clearing a search", () => {
  it('"Clear search" empties the box and puts focus in it', async () => {
    const user = userEvent.setup();
    openFetch();
    const box = draw();
    await user.type(box, "ab");
    const clear = screen.getByRole("button", { name: "Clear search" });
    // Pressing moves focus to the button first, away from the box.
    await user.click(clear);
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
    expect(screen.getByText("The list")).toBeTruthy();
  });

  it('"Clear search" under No matches empties the box and puts focus in it', async () => {
    const user = userEvent.setup();
    const box = draw({ ...startSearch(OWNER), text: "made-up words", view: { kind: "none", query: "made-up words" } });
    // The text button under the heading, not the X in the box, which has the same name.
    await user.click(screen.getByText("Clear search", { selector: "button" }));
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
  });

  it("the wordmark, while a search shows, empties the box and puts focus in it", async () => {
    const box = draw({ ...startSearch(OWNER), text: "made-up words", view: { kind: "none", query: "made-up words" } });
    // Focus is elsewhere, as it is when the wordmark is pressed.
    expect(document.activeElement).not.toBe(box);
    let ran = false;
    act(() => {
      ran = runHomeAction();
    });
    expect(ran).toBe(true);
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
  });
});

describe("too many searches (USE-116)", () => {
  const slowed = (retryAfter: number) => ({ retryAfter, forTheDay: retryAfter > 60, resetsAt: "2026-12-06T00:00:00.000Z", at: Date.parse("2026-12-05T12:00:00Z") });

  it("for a minute: the error block with its own words, and Try again", () => {
    openFetch();
    draw({ ...startSearch(OWNER), text: "made-up words", view: { kind: "error", query: "made-up words", slowDown: slowed(30) } });
    expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
    expect(screen.getByText("Wait a minute, then try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("for the day: when it works again, and no Try again", () => {
    openFetch();
    draw({ ...startSearch(OWNER), text: "made-up words", view: { kind: "error", query: "made-up words", slowDown: slowed(43_200) } });
    expect(screen.getByRole("heading", { name: "Too many searches today" })).toBeTruthy();
    expect(screen.getByText(/^Search works again from .+ tomorrow\.$/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("Clear search", { selector: "button" })).toBeTruthy();
  });
});

// USE-92: rows found by meaning alone, and only just, are shown and not called matches.
describe("results that are all loose", () => {
  const row = (n: number, match: SearchItem["match"]): SearchItem => ({
    ...toListItem({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, kind: "note", status: "ready", sourceUrl: null, note: null, skipAi: true, createdAt: "2026-12-05T11:00:00+00:00", title: `Result ${n}` }),
    titleFrom: "title",
    match,
  });
  const LOOSE = { in: [], meaning: true, loose: true };
  const CLOSE = { in: [], meaning: true, loose: false };

  /** Types `query`, presses Enter, and answers with `items`. */
  async function searchFor(box: HTMLInputElement, query: string, items: SearchItem[]) {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ items, more: false, owner: OWNER })));
    fireEvent.change(box, { target: { value: query } });
    await act(async () => void fireEvent.keyDown(box, { key: "Enter" }));
  }
  /** What the page's status regions say now, or nothing. */
  const status = () => [...document.querySelectorAll("[role=status]")].map((region) => region.textContent).join("");
  const label = () => screen.getByRole("heading").textContent;
  const lines = () => [...document.querySelectorAll("li")].map((li) => /(?:Might be s|S)imilar in meaning|Found in.*/.exec(li.textContent)?.[0]);

  it("are drawn under No close matches, each saying it might be similar, and announced once with how many there are", async () => {
    const box = draw();
    expect(status()).toBe("");
    await searchFor(box, "medieval tapestry", [row(1, LOOSE), row(2, LOOSE), row(3, LOOSE)]);
    expect(label()).toBe("No close matches");
    expect(status()).toBe("No close matches. 3 items might be similar in meaning.");
    expect(lines()).toEqual(Array(3).fill("Might be similar in meaning"));
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Note: Result 1", "Note: Result 2", "Note: Result 3"]);

    await searchFor(box, "medieval tapestries", [row(1, LOOSE)]);
    expect(label()).toBe("No close matches");
    expect(status()).toBe("No close matches. 1 item might be similar in meaning.");
  });

  it("are counted as matches as soon as one row is close, which says so in its own words", async () => {
    const box = draw();
    await searchFor(box, "tapestry", [row(1, CLOSE), row(2, LOOSE)]);
    expect(label()).toBe("2 matches");
    expect(status()).toBe("2 matches");
    expect(lines()).toEqual(["Similar in meaning", "Might be similar in meaning"]);
  });
});

describe("the pace of searches while typing (USE-116, fix round 1 of PR #120)", () => {
  const PHRASE = "invoice from the plumber";
  const KEY_MS = 600;

  afterEach(() => {
    vi.useRealTimers();
    // A refusal is kept for the whole page; each test starts as a new page.
    forgetRefusals();
  });

  /** A fetch that answers every search with no rows, or with `refuse(n)` for the nth. */
  function answering(refuse: (n: number) => Response | null = () => null) {
    const asked: string[] = [];
    const stub = vi.fn<typeof fetch>(async (_input, init) => {
      asked.push(JSON.parse(String(init?.body)).q);
      return refuse(asked.length) ?? Response.json({ items: [], more: false, owner: OWNER });
    });
    vi.stubGlobal("fetch", stub);
    return asked;
  }

  /** Types `text` one key at a time, `KEY_MS` apart, as a slow typist does. */
  async function typeSlowly(box: HTMLInputElement, text: string, from = 0) {
    for (let at = from + 1; at <= text.length; at++) {
      fireEvent.change(box, { target: { value: text.slice(0, at) } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(KEY_MS);
      });
    }
  }

  it("stays under the default limit a minute when every key sends a search", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-05T12:00:00Z") });
    const asked = answering();
    const box = draw();
    await typeSlowly(box, PHRASE);
    // A search for every key from the second, except a space, which leaves the
    // query as it was: 20, the most a typist this slow sends for this phrase.
    expect(asked.length).toBe(20);
    expect(asked.length).toBeLessThan(DEFAULT_REQUEST_LIMITS.search.perMinute);
  });

  it("sends nothing while refused for a minute, then searches the box's text once", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-05T12:00:00Z") });
    const refusal = () => Response.json({ error: "slow_down", message: "m", retryAfter: 20 }, { status: 429, headers: { "retry-after": "20" } });
    const asked = answering((n) => (n === 3 ? refusal() : null));
    const box = draw();
    await typeSlowly(box, PHRASE);
    // Three searches, the third refused; nothing after it while the minute lasts.
    expect(asked).toEqual(["in", "inv", "invo"]);
    expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
    // The rest of the phrase, typed during the 20 seconds, sent nothing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(asked).toHaveLength(3);
    // Once the 20 seconds are over, the text in the box is searched once, after the usual pause.
    for (const ms of [5000, 1000, 60_000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }
    expect(asked).toEqual(["in", "inv", "invo", PHRASE]);
    expect(screen.getByRole("heading", { name: "No matches" })).toBeTruthy();
  });

  it("sends nothing at all after a refusal for the day", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-05T12:00:00Z") });
    const refusal = () => Response.json({ error: "slow_down", message: "m", retryAfter: 40_000 }, { status: 429, headers: { "retry-after": "40000" } });
    const asked = answering((n) => (n === 1 ? refusal() : null));
    const box = draw();
    await typeSlowly(box, PHRASE);
    // In steps, so that anything set off by a step would have its turn.
    for (const ms of [60_000, 1000, 60_000, 1000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }
    expect(asked).toEqual(["in"]);
    expect(screen.getByRole("heading", { name: "Too many searches today" })).toBeTruthy();
    // Enter sends nothing either.
    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(asked).toEqual(["in"]);
  });
});

// QA's repro on PR #120 at 6c17e20: a 429 that arrived after the next key
// press was never read, because the search it answered had been given up, so
// every key went on sending a search that was refused and counted.
describe("a refusal that arrives after the next key (USE-116, fix round 2 of PR #120)", () => {
  const WORD = "supercalifragilisticexpialidocious";

  afterEach(() => {
    vi.useRealTimers();
    forgetRefusals();
  });

  /** A server that lets 3 searches through, then refuses for 60 seconds, each reply `delay` ms late. Records when each search was sent and when the first refusal arrived. */
  function slowServer(delay: number) {
    const sent: number[] = [];
    let refusedAt: number | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        sent.push(Date.now());
        const n = sent.length;
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (n <= 3) return Response.json({ items: [], more: false, owner: OWNER });
        refusedAt ??= Date.now();
        return Response.json({ error: "slow_down", message: "m", retryAfter: 60 }, { status: 429, headers: { "retry-after": "60" } });
      }),
    );
    return { sent, refusedAt: () => refusedAt };
  }

  async function typeSlowly(box: HTMLInputElement, text: string) {
    for (let at = 1; at <= text.length; at++) {
      fireEvent.change(box, { target: { value: text.slice(0, at) } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
    }
  }

  it.each([250, 1000])("sends nothing once a refusal answering an earlier key has arrived (replies %i ms late)", async (delay) => {
    vi.useFakeTimers({ now: Date.parse("2026-12-05T12:00:00Z") });
    const server = slowServer(delay);
    const box = draw();
    await typeSlowly(box, WORD);
    const refusedAt = server.refusedAt();
    expect(refusedAt).not.toBeNull();
    // Nothing went out after the refusal reached the page.
    expect(server.sent.filter((at) => at > refusedAt!)).toEqual([]);
    // Only the searches already on their way when it came were refused: one or two, not the rest of the word.
    expect(server.sent.length - 3).toBeLessThanOrEqual(2);
    expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
  });

  it("still sends nothing when home is left and drawn again within the minute", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-05T12:00:00Z") });
    const server = slowServer(250);
    await typeSlowly(draw(), WORD.slice(0, 12));
    const before = server.sent.length;
    expect(before).toBeGreaterThan(3);
    // Another page, then home again: the box is drawn afresh.
    cleanup();
    const box = draw();
    await typeSlowly(box, "plumber");
    expect(server.sent.length).toBe(before);
    expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
    // Once the minute is over, it searches again.
    for (const ms of [60_000, 1000, 1000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }
    expect(server.sent.length).toBe(before + 1);
  });
});


// USE-249: a kept home gives its search up when it is hidden, so that it
// comes back as home made again brings it back (home-again.page.test.ts):
// nothing is drawn from an answer that came meanwhile but a refusal, and
// nothing is sent by itself, but once a minute's refusal is over.
describe("a kept home's search, hidden and shown again by Back (USE-249)", () => {
  const NOW = Date.parse("2026-12-05T12:00:00Z");
  const found = (n: number): SearchItem => ({
    ...toListItem({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, kind: "note", status: "ready", sourceUrl: null, note: null, skipAi: true, createdAt: "2026-12-05T11:00:00+00:00", title: `Result ${n}` }),
    titleFrom: "title",
    match: { in: ["title"], meaning: false, loose: false },
  });
  const CAT: SearchState = { ...startSearch(OWNER), text: "cat", view: { kind: "results", query: "cat", items: [found(1), found(2)], more: false } };
  const minute = (retryAfter: number) => ({ retryAfter, forTheDay: false, resetsAt: "2026-12-06T00:00:00.000Z", at: NOW });

  /** Home as the router keeps it: hidden while another page is open, and shown again by Back. */
  function kept(mode: "visible" | "hidden", initial?: SearchState) {
    const props: ComponentProps<typeof SearchArea> = { owner: OWNER, now: NOW, timeZone: "UTC", initial, children: () => createElement("p", null, "The list") };
    return createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, createElement(SearchArea, props)));
  }
  const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Search everything you've saved" });
  const rows = () => [...document.querySelectorAll("li a")].map((link) => link.textContent?.replace("Note: ", ""));

  /** Searches held until a test answers them. */
  function searches() {
    const open: ((response: Response) => void)[] = [];
    const stub = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => open.push(resolve)));
    vi.stubGlobal("fetch", stub);
    return {
      sent: () => stub.mock.calls.length,
      async answer(response: Response) {
        open.shift()?.(response);
        await flush();
      },
    };
  }
  /** "cats" typed over the matches for "cat", and sent; then a result is opened, so home is hidden. */
  async function typedAndHidden() {
    const network = searches();
    const view = render(kept("visible", CAT));
    fireEvent.change(box(), { target: { value: "cats" } });
    await flush(SEARCH_PAUSE_MS + SEARCHING_LABEL_MS);
    expect(network.sent()).toBe(1);
    expect(screen.getByText(SEARCHING_LABEL)).toBeTruthy();
    view.rerender(kept("hidden"));
    await flush();
    return { network, view };
  }

  afterEach(() => {
    vi.useRealTimers();
    forgetRefusals();
  });

  it("shows the earlier matches on Back, not the answer that came while home was hidden, and Enter sends one", async () => {
    vi.useFakeTimers({ now: NOW });
    const { network, view } = await typedAndHidden();
    await network.answer(Response.json({ items: [found(3)], more: false, owner: OWNER }));
    view.rerender(kept("visible"));
    await flush();
    expect(box().value).toBe("cats");
    expect(rows()).toEqual(["Result 1", "Result 2"]);
    expect(screen.getByText("2 matches")).toBeTruthy();
    expect(screen.queryByText(SEARCHING_LABEL)).toBeNull();
    expect(document.querySelector("[aria-busy]")).toBeNull();
    await flush(3 * SEARCH_PAUSE_MS);
    expect(network.sent()).toBe(1);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(network.sent()).toBe(2);
  });

  it("shows a refusal that came while home was hidden, for the text in the box, and sends nothing", async () => {
    vi.useFakeTimers({ now: NOW });
    const { network, view } = await typedAndHidden();
    await network.answer(Response.json({ error: "slow_down", message: "m", retryAfter: 60 }, { status: 429, headers: { "retry-after": "60" } }));
    view.rerender(kept("visible"));
    await flush();
    expect(screen.getByRole("heading", { name: "Too many searches" })).toBeTruthy();
    expect(box().value).toBe("cats");
    await flush(3 * SEARCH_PAUSE_MS);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(network.sent()).toBe(1);
  });

  it("sends nothing on Back for text typed less than 400 ms before home was hidden", async () => {
    vi.useFakeTimers({ now: NOW });
    const network = searches();
    const view = render(kept("visible"));
    fireEvent.change(box(), { target: { value: "harb" } });
    await flush(SEARCH_PAUSE_MS - 100);
    view.rerender(kept("hidden"));
    await flush(1000);
    view.rerender(kept("visible"));
    await flush(3 * SEARCH_PAUSE_MS);
    expect(network.sent()).toBe(0);
    expect(box().value).toBe("harb");
    expect(screen.getByText("The list")).toBeTruthy();
  });

  it("searches the text once, 400 ms after Back, when a minute's refusal ended while home was hidden", async () => {
    vi.useFakeTimers({ now: NOW });
    const network = searches();
    noteRefusal(OWNER, minute(30));
    const view = render(kept("visible", { ...startSearch(OWNER), text: "pricing", view: { kind: "error", query: "pricing", slowDown: minute(30) }, slowed: minute(30) }));
    await flush();
    view.rerender(kept("hidden"));
    await flush(31_000);
    view.rerender(kept("visible"));
    await flush();
    await flush(SEARCH_PAUSE_MS - 1);
    expect(network.sent()).toBe(0);
    await flush(1);
    expect(network.sent()).toBe(1);
    await flush(10 * SEARCH_PAUSE_MS);
    expect(network.sent()).toBe(1);
  });
});
