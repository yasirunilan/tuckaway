import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { runHomeAction } from "@/lib/search/home-action";
import { startSearch, type SearchState } from "@/lib/search/state";

import { SaveProvider } from "./save-provider";
import { SearchArea } from "./search";

// Where focus goes in search on a simulated page (USE-35): "Try again" puts
// it in the box at once, and every way of clearing ends with it in the box.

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
