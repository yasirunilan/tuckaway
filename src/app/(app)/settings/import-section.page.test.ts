import { act, render, screen } from "@testing-library/react";
import { Activity, createElement, useEffect, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeLocks } from "@/lib/import/fake-locks";
import { recordOf } from "@/lib/import/manifest";
import { sendingOf } from "@/lib/import/sending";
import { entryFor, newBatch, type Entry } from "@/lib/import/state";

import { ImportSection, useUnfinishedImport } from "./import-section";

// Settings' Import section on a page that is left and shown again (USE-149).
// The router keeps a page that is left hidden in <Activity>, and React runs
// its effects again when it shows it. The import may have been carried on,
// finished or discarded meanwhile, so the line follows the device's record
// as it is then. The record is kept in memory here, as IndexedDB keeps it in
// a browser.

const records = vi.hoisted(() => new Map<string, unknown>());
/** How often the device's record was read, and what the next reads wait for. */
const device = vi.hoisted(() => ({ reads: 0, hold: null as Promise<void> | null }));
vi.mock("@/lib/import/manifest", async (original) => {
  const real = await original<typeof import("@/lib/import/manifest")>();
  const store = {
    all: async () => {
      device.reads += 1;
      const found = [...records.values()];
      await device.hold;
      return found;
    },
    put: async (record: { importId: string }) => void records.set(record.importId, record),
    delete: async (importId: string) => void records.delete(importId),
    clear: async () => records.clear(),
  };
  return { ...real, browserRecordStore: () => store };
});

const OWNER = "11111111-1111-4111-8111-111111111111";
const IMPORT_ID = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";

/** This device's record of an import of 3 images, `saved` of them saved and the rest waiting. */
function unfinishedImport(saved: number) {
  const entries: Entry[] = [1, 2, 3].map((n) => ({ ...entryFor({ name: `shot-${n}.png`, size: n, lastModified: n }, `7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0${n}`), state: n <= saved ? "saved" : "waiting" }));
  const record = recordOf(OWNER, newBatch(IMPORT_ID, false, Date.now(), entries), Date.now());
  records.set(record.importId, record);
}

function Section() {
  return createElement(ImportSection, { unfinished: useUnfinishedImport(OWNER), headingClassName: "" });
}

const page = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement(Section));
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
const line = () => document.querySelector("section p")?.textContent;

async function leaveAndComeBack(view: ReturnType<typeof render>, meanwhile: () => void) {
  view.rerender(page("hidden"));
  await settle();
  meanwhile();
  view.rerender(page("visible"));
  await settle();
}

beforeEach(() => {
  records.clear();
  device.reads = 0;
  device.hold = null;
});

describe("the Import section, left and shown again", () => {
  it("drops the unfinished import's line once the import was finished or discarded meanwhile", async () => {
    unfinishedImport(1);
    const view = render(page("visible"));
    await settle();
    expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");
    expect(screen.getByRole("link").textContent).toBe("Continue import");

    await leaveAndComeBack(view, () => records.clear());
    expect(line()).toBe("Bring in screenshots you already have, hundreds at a time.");
    expect(screen.getByRole("link").textContent).toBe("Import screenshots");
  });

  it("shows the counts as they are when the import was carried on meanwhile", async () => {
    unfinishedImport(1);
    const view = render(page("visible"));
    await settle();
    await leaveAndComeBack(view, () => unfinishedImport(2));
    expect(line()).toBe("Your last import didn't finish: 2 of 3 saved.");
  });

  it("shows the line when an import was left unfinished meanwhile", async () => {
    const view = render(page("visible"));
    await settle();
    expect(line()).toBe("Bring in screenshots you already have, hundreds at a time.");
    await leaveAndComeBack(view, () => unfinishedImport(1));
    expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");
  });

  // Review, round 3 (USE-149): Settings can't say that a record couldn't be
  // read, so it leaves it for the import page, which deletes it and says so.
  it("leaves a record that can't be read for the import page, on arrival and each time it is shown", async () => {
    records.set("unreadable", { importId: "unreadable", account: OWNER, entries: "not a list" });
    unfinishedImport(1);
    const view = render(page("visible"));
    await settle();
    expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");
    await leaveAndComeBack(view, () => {});
    expect(records.has("unreadable")).toBe(true);
  });
});

describe("the Import section while an import is being sent (USE-155)", () => {
  const browser = new FakeLocks();
  const [here, other] = [browser.tab(), browser.tab()];
  beforeEach(() => void Object.defineProperty(navigator, "locks", { configurable: true, value: here }));
  afterEach(() => void Reflect.deleteProperty(navigator, "locks"));

  /** What the settings page is told, beside what the section shows. */
  let told: ReturnType<typeof useUnfinishedImport> = null;
  /** How often it was drawn. */
  let drawn = 0;
  function Told() {
    const unfinished = useUnfinishedImport(OWNER);
    useEffect(() => {
      told = unfinished;
      drawn += 1;
    });
    return createElement(ImportSection, { unfinished, headingClassName: "" });
  }

  it("doesn't call it unfinished while another tab sends it, and does once that tab has stopped", async () => {
    unfinishedImport(1);
    await sendingOf(OWNER, other).take();
    const drawn = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement(Told));
    const view = render(drawn("visible"));
    await settle();
    expect(line()).toBe("Bring in screenshots you already have, hundreds at a time.");
    expect(screen.getByRole("link").textContent).toBe("Import screenshots");
    expect(screen.getByRole("link").getAttribute("href")).toBe("/import");
    // "Sign out everywhere" still says that the import stops.
    expect(told).toEqual({ saved: 1, total: 3, elsewhere: true });

    sendingOf(OWNER, other).release();
    view.rerender(drawn("hidden"));
    await settle();
    view.rerender(drawn("visible"));
    await settle();
    expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");
  });

  describe("on a page that stays open", () => {
    const PLAIN = "Bring in screenshots you already have, hundreds at a time.";
    /** The browser's tab goes behind another one, or comes to the front. */
    async function tabIs(state: "hidden" | "visible") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await settle();
    }
    afterEach(() => vi.restoreAllMocks());

    it("looks again as its tab comes to the front, and never while that stays in the background", async () => {
      unfinishedImport(1);
      render(createElement(Told));
      await settle();
      expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");
      expect(device.reads).toBe(1);
      const link = screen.getByRole("link");
      link.focus();

      // The other tab carries it on.
      await tabIs("hidden");
      await sendingOf(OWNER, other).take();
      unfinishedImport(2);
      await tabIs("hidden");
      expect(device.reads).toBe(1);
      expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");

      await tabIs("visible");
      expect(device.reads).toBe(2);
      expect(line()).toBe(PLAIN);
      expect(told).toEqual({ saved: 2, total: 3, elsewhere: true });
      // The same link with other words, so the focus stays.
      expect(link.textContent).toBe("Import screenshots");
      expect(document.activeElement).toBe(link);

      await tabIs("hidden");
      sendingOf(OWNER, other).release();
      await settle();
      expect(line()).toBe(PLAIN);
      await tabIs("visible");
      expect(line()).toBe("Your last import didn't finish: 2 of 3 saved.");
      expect(document.activeElement).toBe(link);
    });

    it.each([
      ["an unfinished import", () => unfinishedImport(1), "Your last import didn't finish: 1 of 3 saved."],
      ["no import", () => {}, PLAIN],
    ])("changes nothing on the page, and leaves the focus, when there is %s as before", async (_what, put, words) => {
      put();
      const { container } = render(createElement(Told));
      await settle();
      const link = screen.getByRole("link");
      link.focus();
      const changes: MutationRecord[] = [];
      const watch = new MutationObserver((seen) => void changes.push(...seen));
      watch.observe(container, { subtree: true, childList: true, characterData: true, attributes: true });
      const [before, drawnBefore] = [told, drawn];

      await tabIs("hidden");
      await tabIs("visible");
      changes.push(...watch.takeRecords());
      watch.disconnect();
      expect(device.reads).toBe(2);
      expect(line()).toBe(words);
      expect(changes).toEqual([]);
      expect(told).toBe(before);
      expect(drawn).toBe(drawnBefore);
      expect(document.activeElement).toBe(link);
    });

    it("keeps what a later look found when an earlier one answers after it", async () => {
      unfinishedImport(1);
      let letGo = () => {};
      device.hold = new Promise<void>((resolve) => (letGo = resolve));
      render(createElement(Told));
      await settle();
      expect(device.reads).toBe(1);
      device.hold = null;
      unfinishedImport(2);
      await tabIs("visible");
      expect(line()).toBe("Your last import didn't finish: 2 of 3 saved.");
      letGo();
      await settle();
      expect(line()).toBe("Your last import didn't finish: 2 of 3 saved.");
    });

    it("doesn't look for a page that was left, which the router keeps hidden", async () => {
      unfinishedImport(1);
      const view = render(page("visible"));
      await settle();
      view.rerender(page("hidden"));
      await settle();
      await tabIs("hidden");
      await tabIs("visible");
      expect(device.reads).toBe(1);
    });
  });

  it("isn't misled by this tab's own import page, which may still have the lock as it is left", async () => {
    unfinishedImport(1);
    await sendingOf(OWNER, here).take();
    render(page("visible"));
    await settle();
    expect(line()).toBe("Your last import didn't finish: 1 of 3 saved.");
    sendingOf(OWNER, here).release();
  });
});
