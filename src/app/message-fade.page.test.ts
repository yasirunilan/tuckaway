import { act, render } from "@testing-library/react";
import { Activity, createElement, useState, type ActivityProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EASE_ARRIVE } from "@/components/motion";

import { MessageFade } from "./message-fade";

// Look A's moment 14 (USE-312): a message marked `data-fade-in` fades in over
// 100ms as it is put in, from nothing to its own opacity, and shows at once
// with reduced motion. A line already in the page when the script starts
// doesn't fade, nor does one on a page the router hides and shows again.
// The simulated page draws no animation: what is checked is that each fade is
// asked for, once, of the right element, with the design's timing.

type Asked = { element: Element; keyframes: unknown; options: unknown };
let asked: Asked[];
let reduced: boolean;

beforeEach(() => {
  asked = [];
  reduced = false;
  vi.spyOn(Element.prototype, "animate").mockImplementation(function (this: Element, keyframes, options) {
    asked.push({ element: this, keyframes, options });
    return { finished: Promise.resolve() } as unknown as Animation;
  });
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches: reduced && query === "(prefers-reduced-motion: reduce)", media: query }) as MediaQueryList);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** How a test puts the page's line in and takes it out. */
const controls: { show(next: boolean): void } = { show() {} };

/** A page with a line that `controls.show` puts in, and the fade watching it. */
function Page({ first = false, line }: { first?: boolean; line?: ReactNode }) {
  const [shown, setShown] = useState(first);
  Object.assign(controls, { show: setShown });
  return createElement(
    "main",
    null,
    // A live region holding the line, as most of the app's do.
    createElement("div", { role: "alert" }, shown ? (line ?? createElement("p", { "data-fade-in": true, id: "line" }, "Couldn't load more.")) : null),
  );
}
const withFade = (page: ReactNode, watching = true) => createElement("div", null, watching ? createElement(MessageFade) : null, page);
const put = async (next: boolean) => {
  await act(async () => controls.show(next));
  // The watcher is told once the change is made.
  await act(async () => void (await Promise.resolve()));
};
const fadedIds = () => asked.map(({ element }) => element.id);

describe("a message as it appears", () => {
  it("fades in from nothing to its own opacity over 100ms, arriving", async () => {
    render(withFade(createElement(Page)));
    await put(true);
    expect(fadedIds()).toEqual(["line"]);
    // From opacity 0 at the start to what its styles give it, so a line that is faint stays faint.
    expect(asked[0].keyframes).toEqual([{ opacity: 0, offset: 0 }]);
    expect(asked[0].options).toEqual({ duration: 100, easing: EASE_ARRIVE });
    expect(EASE_ARRIVE).toBe("cubic-bezier(0.2, 0, 0, 1)");
  });

  it("fades in each time it is put in afresh, as a line drawn again to be read again", async () => {
    render(withFade(createElement(Page)));
    await put(true);
    await put(false);
    await put(true);
    expect(fadedIds()).toEqual(["line", "line"]);
  });

  it("doesn't fade a line that was in the page before it started, as one the server drew", async () => {
    render(withFade(createElement(Page, { first: true })));
    await act(async () => void (await Promise.resolve()));
    expect(document.getElementById("line")).not.toBeNull();
    expect(asked).toEqual([]);
  });

  it("doesn't fade a line again when the router hides its page and shows it again", async () => {
    const kept = (mode: "visible" | "hidden") => withFade(createElement(Activity, { mode } as ActivityProps, createElement(Page)));
    const view = render(kept("visible"));
    await put(true);
    expect(fadedIds()).toEqual(["line"]);
    view.rerender(kept("hidden"));
    await act(async () => void (await Promise.resolve()));
    view.rerender(kept("visible"));
    await act(async () => void (await Promise.resolve()));
    expect(document.getElementById("line")?.checkVisibility()).toBe(true);
    expect(fadedIds()).toEqual(["line"]);
  });

  it("finds a marked line inside what is put in, and fades a line inside a notice only with the notice", async () => {
    render(
      withFade(
        createElement(Page, {
          line: createElement(
            "div",
            { className: "mt-2" },
            createElement("div", { "data-fade-in": true, id: "notice" }, createElement("p", { "data-fade-in": true, id: "inside" }, "Line one")),
            createElement("p", { "data-fade-in": true, id: "beside" }, "Line two"),
            createElement("p", { id: "plain" }, "Not a message"),
          ),
        }),
      ),
    );
    await put(true);
    expect(fadedIds().sort()).toEqual(["beside", "notice"]);
  });

  it("shows at once with Android's Remove animations", async () => {
    reduced = true;
    render(withFade(createElement(Page)));
    await put(true);
    expect(document.getElementById("line")).not.toBeNull();
    expect(asked).toEqual([]);
  });

  it("stops watching when it is gone", async () => {
    const view = render(withFade(createElement(Page)));
    view.rerender(withFade(createElement(Page), false));
    await put(true);
    expect(document.getElementById("line")).not.toBeNull();
    expect(asked).toEqual([]);
  });
});
