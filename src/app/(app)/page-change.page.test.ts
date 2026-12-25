import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PageChange, STEP_MARK } from "./page-change";

// The change between pages (USE-310): the page's content is drawn as it was,
// a touch or a key during a change ends it at once, and a step through
// history marks the document while the page it lands on fades in. Whether
// the change plays, and how, is the browser's: tests/built/page-change.test.ts.

// Stand-ins for what happy-dom doesn't have: the running change, the page's
// animations, and the kind of animation a CSS rule starts.
let active: { skipTransition: () => void } | null = null;
let animations: Animation[] = [];
class FakeCSSAnimation {
  constructor(
    readonly animationName: string,
    readonly finished: Promise<unknown>,
  ) {}
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

beforeEach(() => {
  active = null;
  animations = [];
  Object.defineProperty(document, "activeViewTransition", { configurable: true, get: () => active });
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: () => {} });
  Object.defineProperty(document, "getAnimations", { configurable: true, value: () => animations });
  vi.stubGlobal("CSSAnimation", FakeCSSAnimation);
});

afterEach(async () => {
  // A step's frame still to come reads the page's animations.
  await nextFrame();
  Reflect.deleteProperty(document, "activeViewTransition");
  Reflect.deleteProperty(document, "startViewTransition");
  Reflect.deleteProperty(document, "getAnimations");
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute(STEP_MARK);
});

const page = (text: string) => createElement(PageChange, null, createElement("main", null, createElement("button", null, text)));
const marked = () => document.documentElement.hasAttribute(STEP_MARK);
const step = (fields: { hasUAVisualTransition?: boolean } = {}) => window.dispatchEvent(Object.assign(new Event("popstate"), fields));

/** A fade that the test finishes, as the browser would after 180ms. */
function fade(name = "page-step") {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  animations.push(new FakeCSSAnimation(name, finished) as unknown as Animation);
  return finish;
}

describe("a page's content during a change between pages", () => {
  it("is drawn as it was, with nothing put around it", () => {
    const { container } = render(page("Save"));
    expect(container.innerHTML).toBe("<main><button>Save</button></main>");
  });

  it("ends a running change at the first touch, and at a key", () => {
    render(page("Save"));
    const skipTransition = vi.fn();
    active = { skipTransition };
    document.querySelector("button")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    expect(skipTransition).toHaveBeenCalledTimes(1);
    document.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    expect(skipTransition).toHaveBeenCalledTimes(2);
  });

  it("ends it once for each touch, however many pages have been drawn", () => {
    render(page("Save"));
    render(page("Back"));
    const skipTransition = vi.fn();
    active = { skipTransition };
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(skipTransition).toHaveBeenCalledTimes(1);
  });

  it("leaves a touch alone when no change is running", () => {
    render(page("Save"));
    expect(() => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))).not.toThrow();
  });
});

describe("a step through history", () => {
  it("marks the document until the page it lands on has faded in", async () => {
    render(page("Save"));
    const finish = fade();
    step();
    expect(marked()).toBe(true);
    await nextFrame();
    expect(marked()).toBe(true);
    finish();
    await nextFrame();
    expect(marked()).toBe(false);
  });

  it("takes the mark off at the next frame when the page isn't there to fade in, so it can't catch a later change", async () => {
    render(page("Save"));
    // Another animation on the page is not the step's fade.
    fade("sheet-up");
    step();
    expect(marked()).toBe(true);
    await nextFrame();
    expect(marked()).toBe(false);
  });

  it("keeps a later step's mark when an earlier step's fade finishes", async () => {
    render(page("Save"));
    const first = fade();
    step();
    await nextFrame();
    animations = [];
    const second = fade();
    step();
    first();
    await nextFrame();
    expect(marked()).toBe(true);
    second();
    await nextFrame();
    expect(marked()).toBe(false);
  });

  it("ends the fade at a touch or a key, which go to the page underneath", async () => {
    render(page("Save"));
    fade();
    step();
    document.querySelector("button")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    expect(marked()).toBe(false);
    step();
    document.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Tab" }));
    expect(marked()).toBe(false);
  });

  it("isn't faded after the browser has drawn its own change for it, as for a swipe back on Android", () => {
    render(page("Save"));
    step({ hasUAVisualTransition: true });
    expect(marked()).toBe(false);
  });

  it("isn't faded in a browser that can't play a change between pages", () => {
    render(page("Save"));
    Reflect.deleteProperty(document, "startViewTransition");
    step();
    expect(marked()).toBe(false);
  });
});
