import { act, render } from "@testing-library/react";
import { Activity, createElement, StrictMode, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LateAlert, SAID_AFTER_MS, SAID_FOR_MS } from "./late-alert";

// The hidden alert that says a field's error 2 seconds after it shows
// (USE-362, docs/DESIGN.md "When a field's error is said"). That every field
// has it, and says the same words again, is in src/app/field-errors.page.test.ts.
// Whether TalkBack says them is heard on a phone or an emulator, never here.

const WRONG = "That code is wrong or has expired.";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** What the region holds, or null when it isn't drawn. */
const said = () => document.querySelector('[role="alert"]')?.textContent ?? null;

/** A page as the router keeps it: shown, or hidden once it is left. */
const page = (answer: object, { words = WRONG as string | null, mode = "visible" as "visible" | "hidden", strict = false } = {}) => {
  const kept = createElement(Activity, { mode } as ActivityProps, words ? createElement(LateAlert, { words, answer }) : null);
  return strict ? createElement(StrictMode, null, kept) : kept;
};

describe.each([
  ["", false],
  [", in Strict Mode", true],
])("the hidden alert beside a field%s", (_mode, strict) => {
  const first = { id: 1 };
  const draw = (answer: object, props: Parameters<typeof page>[1] = {}) => page(answer, { ...props, strict });

  it("is empty until 2 seconds after the error shows, holds its words for 1.5 seconds, and is empty again", async () => {
    render(draw(first));
    expect(said()).toBe("");
    await settle(SAID_AFTER_MS - 1);
    expect(said()).toBe("");
    await settle(1);
    expect(said()).toBe(WRONG);
    await settle(SAID_FOR_MS - 1);
    expect(said()).toBe(WRONG);
    await settle(1);
    expect(said()).toBe("");
    await settle(60_000);
    expect(said()).toBe("");
    expect([SAID_AFTER_MS, SAID_FOR_MS]).toEqual([2000, 1500]);
  });

  it("says nothing once the error has gone", async () => {
    const view = render(draw(first));
    await settle(1_900);
    view.rerender(draw(first, { words: null }));
    await settle(5_000);
    expect(said()).toBeNull();
  });

  it("starts again with each answer, also one with the same words, and never because the page is drawn again", async () => {
    const view = render(draw(first));
    await settle(1_000);
    view.rerender(draw(first));
    await settle(1_000);
    expect(said()).toBe(WRONG);
    // The next answer comes while the words of the last are still in: they go, so that they are said again.
    const second = { id: 2 };
    view.rerender(draw(second));
    await settle(0);
    expect(said()).toBe("");
    await settle(1_500);
    const third = { id: 3 };
    view.rerender(draw(third));
    await settle(SAID_AFTER_MS - 1);
    expect(said()).toBe("");
    await settle(1);
    expect(said()).toBe(WRONG);
  });

  it("waits while the page is left, and starts the 2 seconds again when it is shown", async () => {
    const view = render(draw(first));
    await settle(1_500);
    view.rerender(draw(first, { mode: "hidden" }));
    await settle(30_000);
    expect(said()).toBe("");
    view.rerender(draw(first));
    await settle(SAID_AFTER_MS - 1);
    expect(said()).toBe("");
    await settle(1);
    expect(said()).toBe(WRONG);
  });

  it.each([
    ["after its words were said", SAID_AFTER_MS + SAID_FOR_MS + 1_000],
    ["while its words are in", SAID_AFTER_MS + 500],
  ])("says nothing again when a page left %s is shown", async (_when, left) => {
    const view = render(draw(first));
    await settle(left);
    view.rerender(draw(first, { mode: "hidden" }));
    await settle(1_000);
    expect(said()).toBe("");
    view.rerender(draw(first));
    for (const ms of [0, 1_000, 1_000, 1_000, 5_000]) {
      await settle(ms);
      expect(said()).toBe("");
    }
  });
});
