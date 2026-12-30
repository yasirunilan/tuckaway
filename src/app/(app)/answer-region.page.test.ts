import { act, render } from "@testing-library/react";
import { Activity, createElement, useEffect, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toListItem } from "@/lib/items/summary";
import { EMPTY_DRAFT, INITIAL_SAVE_STATE, saveReducer, type SaveAction, type SaveState } from "@/lib/save/state";

import { CUT_OFF_MS, LANDING_MS, useSaveRegion } from "./answer-region";
import { REGION_GAP_MS, REGION_HOLD_MS, useRegion } from "./live-region";

// The add sheet's live region (USE-358): TalkBack drops a long line that
// comes while it lands on the Save button, as the sheet closes, and Chrome
// tells it nothing when "Not saved." is back a few milliseconds after a "Try
// again". And nothing said under an open sheet, or on a home that is hidden,
// is heard (USE-359). What it holds is checked here with the state's own steps; the sheet
// and the row themselves, in not-saved.page.test.ts.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const FAILED = "Not saved. Something went wrong on our side. Try again.";
const NO_NETWORK = "Not saved. Tuckaway couldn't be reached. Check your connection and try again.";

const fails = (id: string, announce = FAILED): SaveAction => ({ type: "fail", id, error: "server", announce });
const saves = (id: string): SaveAction => ({ type: "saved", id, skipAi: false });

/** `rowSheet`: a row's Delete sheet is open over home. */
function Sheet({ save, rowSheet = false }: { save: SaveState; rowSheet?: boolean }) {
  return createElement("p", { role: "status" }, useSaveRegion(save, save.open || rowSheet));
}

/** The region over a save state, which each step changes and draws again. */
function sheet() {
  let save = INITIAL_SAVE_STATE;
  let mode = "visible";
  let rowSheet = false;
  let made = 0;
  const drawn = () => createElement(Activity, { mode } as ActivityProps, createElement(Sheet, { key: made, save, rowSheet }));
  const view = render(drawn());
  const text = () => view.container.querySelector("p[role=status]")?.textContent?.trim() ?? "";
  const texts: string[] = [];
  new MutationObserver(() => texts.push(text())).observe(view.container, { childList: true, characterData: true, subtree: true });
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
    fail: (id: string, announce?: string) => step(fails(id, announce)),
    saved: (id: string) => step(saves(id)),
    /** A row's Delete opens its sheet, or that sheet closes. */
    rowSheet(open: boolean) {
      rowSheet = open;
      view.rerender(drawn());
    },
    show(next: "visible" | "hidden") {
      mode = next;
      view.rerender(drawn());
    },
    /** Home is shown again after the router let it go: drawn afresh, over the same save state. */
    showAfresh() {
      made += 1;
      this.show("visible");
    },
    /** What the region holds now. */
    text,
    /** Each text it was given, in order. Empty as a sheet opens and as home is left. */
    texts,
    /** The lines a screen reader meets, in order. */
    lines: () => texts.filter(Boolean),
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

  it("loses a failure to no other answer in the same wait, whichever comes first, and holds Saved. before it", async () => {
    const page = sheet();
    page.add(A);
    page.add(B);
    page.fail(A);
    page.saved(B);
    await wait(LANDING_MS);
    expect(page.text()).toBe(`Saved. ${FAILED}`);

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
    expect(page.text()).toBe(`Saved. ${FAILED}`);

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
    expect(page.text()).toBe("");
    await wait(1);
    expect(page.text()).toBe(FAILED);
    expect(page.lines()).toEqual(["Saving…", FAILED]);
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
    expect(page.lines()).toEqual(["Discarded.", FAILED]);
  });

  // A line said under a sheet is lost, and what the region still holds as the
  // sheet closes is read again (USE-359).
  describe("with a sheet open over home, or home left", () => {
    /** The add sheet opened again, and closed by "Close", Back or a tap on the scrim, all one step of the state. */
    const reopen = (page: ReturnType<typeof sheet>) => page.step({ type: "open" });
    const close = (page: ReturnType<typeof sheet>) => page.step({ type: "close", draft: { ...EMPTY_DRAFT, text: "the next note" } });

    it.each([
      ["the sheet's Save", (page: ReturnType<typeof sheet>) => page.addAnd(B), "Saving…"],
      ["a close", close, ""],
    ])("holds a failure that came while the add sheet was open once the wait after %s is up", async (_how, shut, atOnce) => {
      const page = sheet();
      page.add(A);
      await wait(3_000);
      reopen(page);
      expect(page.text()).toBe("");
      await wait(500);
      page.fail(A);
      await wait(20_000);
      expect(page.text()).toBe("");
      shut(page);
      expect(page.text()).toBe(atOnce);
      await wait(LANDING_MS - 1);
      expect(page.text()).toBe(atOnce);
      await wait(1);
      expect(page.text()).toBe(FAILED);
      await settle();
      expect(page.lines().filter((line) => line === FAILED)).toHaveLength(1);
    });

    // QA's third case: with no network the answer comes at once, and the sheet is opened again before it is said.
    it("holds a failure that still waited when the sheet was opened again, once", async () => {
      const page = sheet();
      page.add(A);
      await wait(200);
      page.fail(A);
      await wait(600);
      reopen(page);
      await wait(60_000);
      close(page);
      await settle();
      expect(page.lines()).toEqual(["Saving…", FAILED]);
    });

    it.each([
      ["3 seconds after the close, when TalkBack hasn't begun it", 3_000 - LANDING_MS, true],
      ["just before it can't have been cut off any more", CUT_OFF_MS - 1, true],
      ["later", CUT_OFF_MS, false],
    ])("holds a failure again after the add sheet, when that opened %s", async (_when, ms, again) => {
      const page = sheet();
      page.add(A);
      page.fail(A);
      await wait(LANDING_MS);
      expect(page.text()).toBe(FAILED);
      await wait(ms);
      reopen(page);
      expect(page.text()).toBe("");
      await wait(5_000);
      close(page);
      await settle();
      expect(page.lines()).toEqual(["Saving…", FAILED, ...(again ? [FAILED] : [])]);
    });

    it("holds a failure again each time it may have been cut off, and no more once it wasn't", async () => {
      const page = sheet();
      page.add(A);
      page.fail(A);
      for (let time = 1; time <= 3; time++) {
        await wait(LANDING_MS);
        expect(page.text()).toBe(FAILED);
        await wait(1_000);
        reopen(page);
        close(page);
        expect(page.text()).toBe("");
      }
      await wait(LANDING_MS);
      expect(page.text()).toBe(FAILED);
      await wait(CUT_OFF_MS);
      reopen(page);
      close(page);
      await settle();
      expect(page.lines().filter((line) => line === FAILED)).toHaveLength(4);
    });

    it("never holds a cut-off failure again once its row was tried again and saved, or discarded", async () => {
      for (const steps of [[{ type: "retry", id: A }, saves(A)], [{ type: "discard", id: A }]] as SaveAction[][]) {
        const page = sheet();
        page.add(A);
        page.fail(A);
        await wait(LANDING_MS);
        expect(page.text()).toBe(FAILED);
        page.step(...steps);
        reopen(page);
        page.texts.length = 0;
        close(page);
        await settle();
        expect(page.lines()).toEqual([]);
      }
    });

    it("holds every failure that waited in one line, in the order they failed, also with the same reason", async () => {
      const page = sheet();
      page.add(A);
      page.add(B);
      await settle();
      reopen(page);
      page.fail(B, NO_NETWORK);
      page.fail(A);
      close(page);
      await wait(LANDING_MS);
      expect(page.text()).toBe(`${NO_NETWORK} ${FAILED}`);

      const same = sheet();
      same.add(A);
      same.add(B);
      await settle();
      reopen(same);
      same.fail(A);
      same.fail(B);
      close(same);
      await wait(LANDING_MS);
      expect(same.text()).toBe(`${FAILED} ${FAILED}`);
    });

    it("holds a cut-off failure before one that came later", async () => {
      const page = sheet();
      page.add(A);
      page.add(B);
      page.fail(A);
      await wait(LANDING_MS);
      reopen(page);
      page.fail(B, NO_NETWORK);
      close(page);
      await wait(LANDING_MS);
      expect(page.text()).toBe(`${FAILED} ${NO_NETWORK}`);
    });

    it.each([
      ["was said", LANDING_MS],
      ["still waited", 100],
    ])("never holds an earlier Saved. after the add sheet, when it %s before that opened", async (_name, ms) => {
      const page = sheet();
      page.add(A);
      page.saved(A);
      await wait(ms);
      reopen(page);
      page.texts.length = 0;
      close(page);
      await settle();
      expect(page.lines()).toEqual([]);
    });

    // USE-369: the add sheet comes back to copy first, and nobody pressed anything.
    it("never holds an earlier Saved. that still waited when the add sheet came back by itself", async () => {
      const page = sheet();
      page.add(A);
      page.add(B);
      page.saved(A);
      await wait(100);
      expect(page.text()).toBe("Saving…");
      page.step({ type: "fail", id: B, error: "signed_out", announce: "" });
      expect(page.text()).toBe("");
      await wait(5_000);
      page.texts.length = 0;
      close(page);
      await settle();
      expect(page.lines()).toEqual([]);
    });

    // USE-369: only a "Not saved." that may have been cut off is said again.
    it.each([
      ["a row's Delete sheet closed", (page: ReturnType<typeof sheet>) => page.rowSheet(true), (page: ReturnType<typeof sheet>) => page.rowSheet(false)],
      ["home was left and shown again", (page: ReturnType<typeof sheet>) => page.show("hidden"), (page: ReturnType<typeof sheet>) => page.show("visible")],
      ["home was left and drawn afresh", (page: ReturnType<typeof sheet>) => page.show("hidden"), (page: ReturnType<typeof sheet>) => page.showAfresh()],
    ])("holds Saved. no second time after %s", async (_what, leave, back) => {
      const page = sheet();
      page.add(A);
      page.saved(A);
      await wait(LANDING_MS);
      expect(page.text()).toBe("Saved.");
      await wait(1_000);
      leave(page);
      await wait(5_000);
      page.texts.length = 0;
      back(page);
      expect(page.text()).toBe("");
      await settle();
      expect(page.lines()).toEqual([]);
    });

    // USE-369: what was saved is no longer this page's to speak of.
    it.each([
      ["removes a Saved. that is being said", LANDING_MS, "Saved."],
      ["drops a Saved. that still waited", 100, "Saving…"],
    ])("%s when the page goes out of date", async (_what, ms, held) => {
      const page = sheet();
      page.add(A);
      page.saved(A);
      await wait(ms);
      expect(page.text()).toBe(held);
      page.texts.length = 0;
      page.step({ type: "account_changed" });
      expect(page.text()).toBe("");
      await settle();
      expect(page.lines()).toEqual([]);
    });

    it("never holds a Saved. that came while the add sheet was open, and still holds the failure that came with it", async () => {
      const page = sheet();
      page.add(A);
      page.add(B);
      await settle();
      reopen(page);
      page.saved(A);
      page.fail(B);
      close(page);
      await wait(LANDING_MS);
      expect(page.text()).toBe(FAILED);
    });

    it("holds Saved. once, first, when two were saved and one failed after the add sheet closed", async () => {
      const C = "00000000-0000-4000-8000-00000000000c";
      const page = sheet();
      page.add(A);
      page.add(B);
      page.add(C);
      page.saved(A);
      page.fail(B);
      page.saved(C);
      await wait(LANDING_MS);
      expect(page.text()).toBe(`Saved. ${FAILED}`);
    });

    it.each([
      ["a failure", "fail", FAILED],
      ["Saved.", "saved", "Saved."],
    ] as const)("holds %s that came while a row's Delete sheet was open once the wait after it closes is up", async (_name, answer, words) => {
      const page = sheet();
      page.add(A);
      await wait(3_000);
      page.rowSheet(true);
      expect(page.text()).toBe("");
      page[answer](A);
      await wait(20_000);
      expect(page.text()).toBe("");
      page.rowSheet(false);
      await wait(LANDING_MS - 1);
      expect(page.text()).toBe("");
      await wait(1);
      expect(page.text()).toBe(words);
    });

    it("holds an answer that first comes in the wait after a row's Delete sheet closed once that is up", async () => {
      const page = sheet();
      page.add(A);
      await settle();
      page.rowSheet(true);
      page.rowSheet(false);
      await wait(100);
      page.fail(A);
      expect(page.text()).toBe("");
      await wait(LANDING_MS - 100);
      expect(page.text()).toBe(FAILED);
    });

    it("holds an answer that comes while another page is shown once the wait after home is shown again is up, once", async () => {
      const page = sheet();
      page.add(A);
      await settle();
      page.show("hidden");
      page.fail(A);
      await wait(60_000);
      page.show("visible");
      expect(page.text()).toBe("");
      await wait(LANDING_MS - 1);
      expect(page.text()).toBe("");
      await wait(1);
      expect(page.text()).toBe(FAILED);
      await wait(CUT_OFF_MS);
      page.show("hidden");
      await wait(1_000);
      page.show("visible");
      await settle();
      expect(page.lines()).toEqual(["Saving…", FAILED]);
    });

    it.each([
      ["less than 10 seconds after it went in: again", CUT_OFF_MS - 1, true],
      ["10 seconds after it went in: not again", CUT_OFF_MS, false],
    ])("home left %s", async (_name, ms, again) => {
      for (const afresh of [false, true]) {
        const page = sheet();
        page.add(A);
        page.fail(A);
        await wait(LANDING_MS);
        await wait(ms);
        page.show("hidden");
        await wait(60_000);
        page.texts.length = 0;
        if (afresh) page.showAfresh();
        else page.show("visible");
        await wait(LANDING_MS - 1);
        expect(page.text()).toBe("");
        await settle();
        expect(page.lines(), afresh ? "drawn afresh" : "kept").toEqual(again ? [FAILED] : []);
      }
    });

    it("holds what came while the router had let home go, and nothing that was said before", async () => {
      const page = sheet();
      page.add(A);
      page.saved(A);
      page.add(B);
      await settle();
      page.show("hidden");
      page.fail(B);
      page.texts.length = 0;
      page.showAfresh();
      await settle();
      expect(page.lines()).toEqual([FAILED]);
    });

    it("keeps a cut-off failure through sheets that come back one after another, and holds it after the last one's own Saved.", async () => {
      const C = "00000000-0000-4000-8000-00000000000c";
      const page = sheet();
      page.add(A);
      page.add(B);
      // Signed out: both come back in the sheet. Each is sent again from there and closed before its answer.
      page.step({ type: "fail", id: A, error: "signed_out", announce: "" }, fails(B));
      page.addAnd(A);
      close(page);
      page.addAnd(B);
      close(page);
      // Another save fails, and is said.
      page.add(C);
      page.fail(C);
      await wait(LANDING_MS);
      expect(page.text()).toBe(FAILED);
      // Both are refused, so both come back again.
      page.step(fails(A), fails(B));
      expect(page.text()).toBe("");
      page.texts.length = 0;
      page.addAnd(A);
      page.saved(A);
      await wait(5_000);
      expect(page.lines()).toEqual([]);
      page.addAnd(B);
      page.saved(B);
      expect(page.text()).toBe("Saved.");
      await wait(LANDING_MS - 1);
      expect(page.text()).toBe("Saved.");
      await wait(1);
      expect(page.lines()).toEqual(["Saved.", FAILED]);
    });

    it("never holds the failure of a row that has come back in the sheet, to copy first", async () => {
      const page = sheet();
      page.add(A);
      page.add(B);
      page.fail(A);
      await wait(LANDING_MS);
      page.step({ type: "fail", id: B, error: "signed_out", announce: "" });
      page.texts.length = 0;
      close(page);
      close(page);
      await settle();
      expect(page.lines()).toEqual([]);
    });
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
