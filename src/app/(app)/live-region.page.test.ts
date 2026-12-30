import { act, render } from "@testing-library/react";
import { Activity, createElement, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REGION_GAP_MS, REGION_HOLD_MS, useRegion } from "./live-region";

// The import and export pages' live region (USE-149): each text stays 1.5 s,
// the same words twice are read twice, and the router hiding the page and
// showing it again neither loses a text nor stops the ones after it.

type Controls = { say(text: string): void; clear(): void };

function Region({ controls }: { controls: Controls }) {
  const [text, say, clear] = useRegion();
  Object.assign(controls, { say, clear });
  return createElement("p", { role: "status" }, text);
}

const controls: Controls = { say() {}, clear() {} };
const page = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement(Region, { controls }));
const region = () => document.querySelector('p[role="status"]')!.textContent;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const say = (text: string) => act(() => controls.say(text));

/** Every text the region holds from now on, in order, as a screen reader would meet them. */
function heard(): string[] {
  const element = document.querySelector('p[role="status"]')!;
  const texts: string[] = [];
  new MutationObserver(() => texts.push(element.textContent ?? "")).observe(element, { childList: true, characterData: true, subtree: true });
  return texts;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the live region", () => {
  it("holds each text 1.5 seconds, and empties itself first so the same words twice are read twice", async () => {
    render(page("visible"));
    await say("Import paused.");
    await say("Import paused.");
    await wait(REGION_GAP_MS);
    expect(region()).toBe("Import paused.");
    await wait(REGION_HOLD_MS - 10);
    expect(region()).toBe("Import paused.");
    await wait(10);
    expect(region()).toBe("");
    await wait(REGION_GAP_MS);
    expect(region()).toBe("Import paused.");
  });

  it("keeps speaking after being hidden while a text still held it, and shown again", async () => {
    const view = render(page("visible"));
    await say("Import started: 2 images.");
    await wait(REGION_GAP_MS + 200);
    view.rerender(page("hidden"));
    await wait(10);
    view.rerender(page("visible"));
    await wait(10);
    await say("Import paused.");
    await wait(REGION_GAP_MS);
    expect(region()).toBe("Import paused.");
  });

  it("says nothing while hidden, and says what was asked for meanwhile once shown again", async () => {
    const view = render(page("visible"));
    view.rerender(page("hidden"));
    await wait(10);
    const texts = heard();
    await say("Export resumed.");
    await wait(REGION_HOLD_MS);
    expect(texts).toEqual([]);
    view.rerender(page("visible"));
    await wait(REGION_GAP_MS);
    expect(region()).toBe("Export resumed.");
  });

  it("says a text that hiding cut off before it was written, once shown again", async () => {
    const view = render(page("visible"));
    await say("Import finished. 2 of 2 imported.");
    // Hidden in the moment the region is empty, before the words are in it.
    view.rerender(page("hidden"));
    await wait(REGION_HOLD_MS);
    view.rerender(page("visible"));
    await wait(REGION_GAP_MS);
    expect(region()).toBe("Import finished. 2 of 2 imported.");
  });

  it("clear empties the region and drops what was waiting", async () => {
    render(page("visible"));
    await say("Connection lost.");
    await say("Import paused.");
    await wait(REGION_GAP_MS);
    act(() => controls.clear());
    expect(region()).toBe("");
    await wait(REGION_HOLD_MS + REGION_GAP_MS);
    expect(region()).toBe("");
  });
});

// Home's region waits while a sheet is open over home, which makes the rest
// of it inert, and goes on once it has closed, after the sheet's own word
// (USE-336). It is emptied as a sheet opens and as home is left (USE-359).
describe("the live region, held", () => {
  function Held({ held }: { held: boolean }) {
    const [text, say, clear] = useRegion(held);
    Object.assign(controls, { say, clear });
    return createElement("p", { role: "status" }, text);
  }
  const held = (value: boolean, mode = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(Held, { held: value }));

  it("holds a text while held, and says it REGION_HOLD_MS after it is let go", async () => {
    const view = render(held(true));
    await say("A page you saved is ready.");
    await wait(60_000);
    expect(region()).toBe("");
    view.rerender(held(false));
    await wait(REGION_HOLD_MS - 1);
    expect(region()).toBe("");
    await wait(1 + REGION_GAP_MS);
    expect(region()).toBe("A page you saved is ready.");
  });

  it("says a text at once when nothing holds it, as before", async () => {
    render(held(false));
    await say("A page you saved is ready.");
    await wait(REGION_GAP_MS);
    expect(region()).toBe("A page you saved is ready.");
  });

  it("empties itself of a text already said when it becomes held, never says that one again, and holds the next", async () => {
    const view = render(held(false));
    const texts = heard();
    await say("A page you saved is ready.");
    await say("A note you saved is ready.");
    await wait(REGION_GAP_MS);
    expect(region()).toBe("A page you saved is ready.");
    view.rerender(held(true));
    expect(region()).toBe("");
    await wait(REGION_HOLD_MS + REGION_GAP_MS + 60_000);
    expect(region()).toBe("");
    view.rerender(held(false));
    await wait(REGION_HOLD_MS + REGION_GAP_MS);
    expect(region()).toBe("A note you saved is ready.");
    expect(texts.filter(Boolean)).toEqual(["A page you saved is ready.", "A note you saved is ready."]);
  });

  it("holds a text that was about to be written when it became held", async () => {
    const view = render(held(false));
    await say("A page you saved is ready.");
    view.rerender(held(true));
    await wait(60_000);
    expect(region()).toBe("");
    view.rerender(held(false));
    await wait(REGION_HOLD_MS + REGION_GAP_MS);
    expect(region()).toBe("A page you saved is ready.");
  });

  it("holds a text that first comes just after it is let go until REGION_HOLD_MS after that", async () => {
    const view = render(held(true));
    view.rerender(held(false));
    await wait(500);
    await say("A page you saved couldn't be read.");
    await wait(REGION_HOLD_MS - 500 - 1);
    expect(region()).toBe("");
    await wait(1 + REGION_GAP_MS);
    expect(region()).toBe("A page you saved couldn't be read.");
    // Said at once again from then on.
    await wait(REGION_HOLD_MS);
    await say("A note you saved is ready.");
    await wait(REGION_GAP_MS);
    expect(region()).toBe("A note you saved is ready.");
  });

  // "Loading…" is taken back when "Show more" is answered (USE-363).
  it("clear drops what was waiting, and what is said next still waits until REGION_HOLD_MS after it was let go", async () => {
    const view = render(held(true));
    await say("Loading…");
    view.rerender(held(false));
    await wait(500);
    act(() => controls.clear());
    await say("More items loaded.");
    const texts = heard();
    await wait(REGION_HOLD_MS - 500 - 1);
    expect(texts).toEqual([]);
    await wait(1 + REGION_GAP_MS);
    expect(texts).toEqual(["More items loaded."]);
  });

  it("is empty when home is shown again after a text was said, and the import and export pages' region isn't", async () => {
    const view = render(held(false));
    await say("A page you saved is ready.");
    await wait(REGION_GAP_MS + REGION_HOLD_MS);
    view.rerender(held(false, "hidden"));
    await wait(1_000);
    view.rerender(held(false));
    await wait(60_000);
    expect(region()).toBe("");
    view.unmount();

    const other = render(page("visible"));
    await say("Import paused.");
    await wait(REGION_GAP_MS + REGION_HOLD_MS);
    other.rerender(page("hidden"));
    await wait(1_000);
    other.rerender(page("visible"));
    expect(region()).toBe("Import paused.");
  });
});
