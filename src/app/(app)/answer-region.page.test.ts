import { act, render } from "@testing-library/react";
import { Activity, createElement, useEffect, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toListItem } from "@/lib/items/summary";
import { EMPTY_DRAFT, INITIAL_SAVE_STATE, saveReducer, type SaveAction, type SaveState } from "@/lib/save/state";

import { LANDING_MS, useSaveRegion } from "./answer-region";
import { REGION_GAP_MS, REGION_HOLD_MS, useRegion } from "./live-region";

// The add sheet's live region (USE-358): TalkBack drops a long line that
// comes while it lands on the Save button, as the sheet closes, and Chrome
// tells it nothing when "Not saved." is back a few milliseconds after a "Try
// again". What it holds is checked here with the state's own steps; the sheet
// and the row themselves, in not-saved.page.test.ts.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const FAILED = "Not saved. Something went wrong on our side. Try again.";

const fails = (id: string): SaveAction => ({ type: "fail", id, error: "server", announce: FAILED });
const saves = (id: string): SaveAction => ({ type: "saved", id, skipAi: false });

function Sheet({ save }: { save: SaveState }) {
  return createElement("p", { role: "status" }, useSaveRegion(save));
}

/** The region over a save state, which each step changes and draws again. */
function sheet() {
  let save = INITIAL_SAVE_STATE;
  let mode = "visible";
  const drawn = () => createElement(Activity, { mode } as ActivityProps, createElement(Sheet, { save }));
  const view = render(drawn());
  const held = view.container.querySelector("p[role=status]")!;
  const texts: string[] = [];
  new MutationObserver(() => texts.push(held.textContent!.trim())).observe(held, { childList: true, characterData: true, subtree: true });
  /** One step after another, all drawn at once: as when the page is too busy to draw between them. */
  const step = (...actions: SaveAction[]) => {
    save = actions.reduce(saveReducer, save);
    view.rerender(drawn());
  };
  return {
    step,
    /** Opens the sheet and presses its Save, which closes it. */
    add(id: string) {
      step({ type: "open" });
      this.addAnd(id);
    },
    /** Presses the open sheet's Save, with `more` drawn at the same time. */
    addAnd(id: string, ...more: SaveAction[]) {
      const item = toListItem({ id, kind: "note", status: "saving", sourceUrl: null, note: "n", skipAi: false, createdAt: "2026-12-05T11:00:00Z", title: null });
      step({ type: "start", key: save.key, item, draft: { ...EMPTY_DRAFT, id, text: "n" }, sending: { kind: "text", input: { kind: "note", id, note: "n" } }, quiet: false }, ...more);
    },
    fail: (id: string) => step(fails(id)),
    saved: (id: string) => step(saves(id)),
    show(next: "visible" | "hidden") {
      mode = next;
      view.rerender(drawn());
    },
    /** What the region holds now. */
    text: () => held.textContent!.trim(),
    /** Each text it was given, in order, as a screen reader meets them. */
    texts,
  };
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** Until nothing waits any more. In steps, because each wait starts when React has drawn the one before. */
const settle = async () => {
  for (let n = 0; n < 3; n++) await wait(LANDING_MS);
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the add sheet's live region", () => {
  it("holds Saving… at the close, and an answer that comes during the wait after it once the wait is up", async () => {
    const page = sheet();
    page.add(A);
    expect(page.text()).toBe("Saving…");
    await wait(100);
    page.fail(A);
    await wait(LANDING_MS - 101);
    expect(page.text()).toBe("Saving…");
    await wait(1);
    expect(page.text()).toBe(FAILED);
    await wait(60_000);
    expect(page.texts).toEqual(["Saving…", FAILED]);
  });

  it("holds an answer that comes later at once", async () => {
    const page = sheet();
    page.add(A);
    await wait(LANDING_MS);
    page.saved(A);
    expect(page.text()).toBe("Saved.");
  });

  it("holds Discarded. at once, and never the answer it was pressed on", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await wait(100);
    page.step({ type: "discard", id: A });
    expect(page.text()).toBe("Discarded.");
    await wait(60_000);
    expect(page.texts).toEqual(["Saving…", "Discarded."]);
  });

  it.each([
    ["saved", "Saved."],
    ["fail", FAILED],
  ] as const)("holds Saving… again at a Try again, never the answer it was pressed on, and then the new one (%s)", async (answer, words) => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await wait(100);
    page.step({ type: "retry", id: A });
    await wait(100);
    page[answer](A);
    await wait(60_000);
    expect(page.texts).toEqual(["Saving…", "Saving…", words]);
  });

  // With no network the answer came 4 to 5ms after "Saving…" at each second
  // press in QA's run, and Chrome told TalkBack of neither.
  it.each([
    ["4 ms after it", 4],
    ["a second after it", 1000],
  ])("holds Saving… for the whole wait at every Try again, and the same Not saved. after it, when that comes %s", async (_when, ms) => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await settle();
    page.texts.length = 0;
    for (let press = 1; press <= 3; press++) {
      page.step({ type: "retry", id: A });
      expect(page.text()).toBe("Saving…");
      await wait(ms);
      page.fail(A);
      await wait(LANDING_MS - ms - 1);
      expect(page.text()).toBe("Saving…");
      await wait(1);
      expect(page.text()).toBe(FAILED);
      await settle();
    }
    expect(page.texts).toEqual(["Saving…", FAILED, "Saving…", FAILED, "Saving…", FAILED]);
  });

  it("holds the answer to a Try again at once when it comes after the wait", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await settle();
    page.step({ type: "retry", id: A });
    await wait(LANDING_MS);
    page.fail(A);
    expect(page.text()).toBe(FAILED);
  });

  it("holds Saving… at once and the failure after the wait, when a Try again and its failure are drawn together", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await settle();
    page.step({ type: "retry", id: A }, fails(A));
    expect(page.text()).toBe("Saving…");
    await wait(LANDING_MS);
    expect(page.text()).toBe(FAILED);
  });

  it("starts the wait again at a second Try again during it, and holds only the newest answer", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await settle();
    page.texts.length = 0;
    page.step({ type: "retry", id: A });
    page.fail(A);
    await wait(1000);
    page.step({ type: "retry", id: A });
    page.fail(A);
    await wait(LANDING_MS - 1);
    expect(page.text()).toBe("Saving…");
    await settle();
    expect(page.texts).toEqual(["Saving…", "Saving…", FAILED]);
  });

  it.each([
    ["Try again", { type: "retry", id: A }, "Saving…"],
    ["Discard", { type: "discard", id: A }, "Discarded."],
  ] as const)("holds another row's failure that comes just after a %s once the wait is up, because TalkBack lands then too", async (_name, press, words) => {
    const page = sheet();
    page.add(A);
    page.add(B);
    page.fail(A);
    await settle();
    page.step(press);
    await wait(100);
    page.fail(B);
    await wait(LANDING_MS - 101);
    expect(page.text()).toBe(words);
    await wait(1);
    expect(page.text()).toBe(FAILED);
  });

  it("loses a failure to no other answer in the same wait, whichever comes first", async () => {
    const page = sheet();
    page.add(A);
    page.add(B);
    page.fail(A);
    page.saved(B);
    await wait(LANDING_MS);
    expect(page.text()).toBe(`${FAILED} Saved.`);

    const other = sheet();
    other.add(A);
    other.add(B);
    other.saved(B);
    other.fail(A);
    await wait(LANDING_MS);
    expect(other.text()).toBe(`Saved. ${FAILED}`);
  });

  it("loses a failure to no other answer that comes with it, or just after it went in", async () => {
    const page = sheet();
    page.add(A);
    page.add(B);
    await wait(60_000);
    page.step(fails(A), saves(B));
    expect(page.text()).toBe(`${FAILED} Saved.`);

    const other = sheet();
    other.add(A);
    other.add(B);
    await wait(60_000);
    other.fail(A);
    await wait(10);
    other.saved(B);
    await wait(LANDING_MS - 11);
    expect(other.text()).toBe(FAILED);
    await wait(1);
    expect(other.text()).toBe("Saved.");
  });

  // QA's case (qa301): the first answer went in when the wait was up.
  it("replaces no answer that went in when the wait was up until as long again", async () => {
    const page = sheet();
    page.add(A);
    page.add(B);
    page.fail(A);
    await wait(LANDING_MS);
    page.saved(B);
    await wait(LANDING_MS - 1);
    expect(page.text()).toBe(FAILED);
    await wait(1);
    expect(page.text()).toBe("Saved.");
  });

  it("holds a failure drawn together with the close once the wait is up, and Saving… at once", async () => {
    const page = sheet();
    page.step({ type: "open" });
    page.addAnd(A, fails(A));
    expect(page.text()).toBe("Saving…");
    await wait(LANDING_MS);
    expect(page.text()).toBe(FAILED);
  });

  it("keeps the other row's failure when one of two is discarded in the same wait", async () => {
    const page = sheet();
    page.add(A);
    page.add(B);
    page.fail(A);
    page.fail(B);
    page.step({ type: "discard", id: A });
    await wait(LANDING_MS);
    expect(page.text()).toBe(FAILED);
  });

  it("starts the wait again when the sheet closes again, and keeps what waits", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await wait(600);
    page.add(B);
    await wait(600);
    expect(page.text()).toBe("Saving…");
    await wait(LANDING_MS - 600);
    expect(page.text()).toBe(FAILED);
  });

  it("empties at once when the tab is out of date, and holds nothing of before afterwards", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await wait(100);
    page.step({ type: "account_changed" });
    expect(page.text()).toBe("");
    await wait(60_000);
    expect(page.texts).toEqual(["Saving…", ""]);
  });

  it("holds what still waited when home was left the whole wait after home is shown again", async () => {
    const page = sheet();
    page.add(A);
    page.fail(A);
    await wait(LANDING_MS - 100);
    page.show("hidden");
    await wait(60_000);
    page.show("visible");
    await wait(LANDING_MS - 1);
    expect(page.text()).toBe("Saving…");
    await wait(1);
    expect(page.texts).toEqual(["Saving…", FAILED]);
  });

  it("holds an answer that comes after home was left during the wait the whole wait after home is shown again, and an old one never", async () => {
    const page = sheet();
    page.add(A);
    page.add(B);
    page.fail(A);
    page.show("hidden");
    await wait(60_000);
    page.fail(B);
    page.show("visible");
    page.step({ type: "discard", id: A });
    await wait(LANDING_MS - 1);
    expect(page.text()).toBe("Discarded.");
    await wait(1);
    expect(page.texts).toEqual(["Saving…", "Discarded.", FAILED]);
  });

  // The most that TalkBack's two delays make together, worked out from QA's
  // log and TalkBack's public source: a shorter wait could lose the answer.
  it("waits longer than TalkBack may take to land", () => {
    const [LATE_TO_THE_CLOSE_MS, LANDING_PUT_OFF_MS] = [691, 550];
    expect(LANDING_MS).toBeGreaterThan(LATE_TO_THE_CLOSE_MS + LANDING_PUT_OFF_MS);
  });

  it("waits less than home's own region, which speaks after it (USE-336)", () => {
    expect(LANDING_MS).toBeLessThan(REGION_HOLD_MS);
  });

  it("holds the save's answer before home's own region holds the line that waited while the sheet was open", async () => {
    let save = saveReducer(INITIAL_SAVE_STATE, { type: "open" });
    let say: (text: string) => void = () => {};
    // Home's region first, as home draws it.
    function Home() {
      const [line, sayLine] = useRegion(save.open);
      useEffect(() => void (say = sayLine));
      return createElement("p", { "data-region": "home" }, line);
    }
    const drawn = () => createElement("div", null, createElement(Home), createElement(Sheet, { save }));
    const view = render(drawn());
    const texts: { at: number; text: string }[] = [];
    let closed = 0;
    new MutationObserver((changes) => {
      for (const { target } of changes) if (target.textContent) texts.push({ at: Date.now() - closed, text: target.textContent });
    }).observe(view.container, { childList: true, characterData: true, subtree: true });

    say("A page you saved is ready.");
    await wait(5_000);
    expect(texts).toEqual([]);
    const item = toListItem({ id: A, kind: "note", status: "saving", sourceUrl: null, note: "n", skipAi: false, createdAt: "2026-12-05T11:00:00Z", title: null });
    save = saveReducer(save, { type: "start", key: save.key, item, draft: { ...EMPTY_DRAFT, id: A, text: "n" }, sending: { kind: "text", input: { kind: "note", id: A, note: "n" } }, quiet: false });
    closed = Date.now();
    view.rerender(drawn());
    await wait(100);
    save = saveReducer(save, fails(A));
    view.rerender(drawn());
    // In small steps, so that each text is drawn when it comes.
    for (let ms = 0; ms < 5_000; ms += 10) await wait(10);
    expect(texts).toEqual([
      { at: 0, text: "Saving…" },
      { at: LANDING_MS, text: FAILED },
      { at: REGION_HOLD_MS + REGION_GAP_MS, text: "A page you saved is ready." },
    ]);
  });
});
