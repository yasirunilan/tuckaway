import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { entryFor, newBatch, type Batch } from "@/lib/import/state";
import type { SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { BatchView } from "./batch-view";

// A running import on a page that is left and shown again (USE-149). The
// router keeps a page that is left hidden in <Activity>; React runs the
// page's effect clean-ups when it hides it and the effects again when it
// shows it. What is said keeps being said, the counts are drawn as they are
// when the page is shown, and a confirmation open as the page is left is
// closed, so it is not modal over the page shown next.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {} }) }));

const work = vi.hoisted(() => ({
  prepare: null as (() => Promise<PreparedImage>) | null,
  saves: [] as ((result: SaveResult) => void)[],
}));
// Decoding and uploading need a real browser and a server. Each test says what they give.
vi.mock("@/lib/save/prepare", () => ({ prepareImage: () => work.prepare!() }));
vi.mock("@/lib/save/client", async (original) => ({
  ...(await original<typeof import("@/lib/save/client")>()),
  saveImage: () => new Promise<SaveResult>((resolve) => work.saves.push(resolve)),
}));
// The device's record, kept in memory as IndexedDB keeps it in a browser.
const records = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/lib/import/manifest", async (original) => {
  const real = await original<typeof import("@/lib/import/manifest")>();
  const store = {
    all: async () => [...records.values()],
    put: async (record: { importId: string }) => void records.set(record.importId, record),
    delete: async (importId: string) => void records.delete(importId),
    clear: async () => records.clear(),
  };
  return { ...real, browserRecordStore: () => store };
});

const OWNER = "11111111-1111-4111-8111-111111111111";
const IMPORT_ID = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const NOW = Date.parse("2026-12-10T12:00:00Z");
const ready: PreparedImage = { ok: true, image: { blob: new Blob([new Uint8Array([1])], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10 } };

const files = [1, 2].map((n) => new File([new Uint8Array([n])], `shot-${n}.png`, { type: "image/png", lastModified: n }));
// A "don't analyze" batch: nothing asks the server how reading goes.
const started = { batch: newBatch(IMPORT_ID, true, NOW, files.map((file, n) => entryFor(file, `7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0${n}`))), files, note: null };
const page = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement(BatchView, { owner: OWNER, started, onImportMore() {}, onOver() {}, onGone() {}, budget: null, serverNow: NOW }));

const status = () => document.querySelector('p[role="status"]')!.textContent;
const settle = (ms = 10) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  work.prepare = () => new Promise<PreparedImage>(() => {});
  work.saves = [];
  records.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a running import, left and shown again", () => {
  it("still says what happens after being hidden within 1.5 seconds of saying something", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle(100);
    expect(status()).toBe("Import started: 2 images.");
    // Left while those words still hold the region.
    view.rerender(page("hidden"));
    await settle();
    view.rerender(page("visible"));
    await settle();
    await user.click(screen.getByRole("button", { name: "Pause" }));
    await settle(100);
    expect(status()).toBe("Import paused.");
    await user.click(screen.getByRole("button", { name: "Resume" }));
    await settle(1600);
    expect(status()).toBe("Import resumed.");
  });

  it("draws the counts as they are when shown again: an upload that finished while hidden is counted", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    const view = render(page("visible"));
    await settle();
    // Both files are uploading.
    expect(work.saves).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Pause" }));
    await settle();
    expect(screen.getByText("0 of 2 saved. Nothing more is uploaded until you resume.")).toBeTruthy();

    view.rerender(page("hidden"));
    await settle();
    // The upload under way as the import was paused finishes while the page is hidden.
    await act(async () => work.saves[0]({ outcome: "saved", skipAi: true }));
    view.rerender(page("visible"));
    await settle();
    expect(screen.getByText("1 of 2 saved. Nothing more is uploaded until you resume.")).toBeTruthy();
  });

  it("closes a confirmation open as the page is left, and does not open it again when shown", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    const confirm = document.querySelector<HTMLDialogElement>('dialog[role="alertdialog"]')!;
    expect(confirm.open).toBe(true);

    view.rerender(page("hidden"));
    await settle();
    // Left open, the modal dialog would keep the page shown next from being used.
    expect(confirm.open).toBe(false);

    view.rerender(page("visible"));
    await settle();
    expect(confirm.open).toBe(false);
    // The import was not stopped, and the confirmation opens again when asked.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Importing 2 screenshots");
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    expect(confirm.open).toBe(true);
    expect(screen.getByRole("heading", { level: 2, name: "Stop this import?" })).toBeTruthy();
  });
});

// QA, fix round 2. On a phone the connection drops during an import, and the
// page says it carries on by itself when back online. The person leaves; the
// connection comes back while the page is hidden, and no one hears `online`.
describe("an import whose connection was lost, left and shown again", () => {
  // The app's own header, whose links ask before leaving an import.
  const withHeader = (mode: "visible" | "hidden") =>
    createElement(
      Activity,
      { mode } as ActivityProps,
      createElement("header", null, createElement("a", { href: "/" }, "Tuckaway")),
      createElement(BatchView, { owner: OWNER, started, onImportMore() {}, onOver() {}, onGone() {}, budget: null, serverNow: NOW }),
    );
  const heading = () => screen.getByRole("heading", { level: 1 }).textContent;

  /** The browser's connection goes or comes back, and it says so. */
  function connection(online: boolean) {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    act(() => void window.dispatchEvent(new Event(online ? "online" : "offline")));
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("carries on by itself when shown again, after the connection came back while it was hidden", async () => {
    work.prepare = async () => ready;
    const view = render(withHeader("visible"));
    await settle();
    expect(work.saves).toHaveLength(2);
    connection(false);
    await settle();
    expect(heading()).toBe("Connection lost");
    expect(screen.getByText("0 of 2 saved. The import carries on by itself when you're back online.")).toBeTruthy();
    // Both uploads lose their connection: they wait for it, and nothing is sent.
    for (const upload of work.saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();

    view.rerender(withHeader("hidden"));
    await settle();
    connection(true);
    view.rerender(withHeader("visible"));
    await settle();
    expect(heading()).toBe("Importing 2 screenshots");
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    // Sent again.
    expect(work.saves).toHaveLength(2);
  });

  it("shown again while still offline, waits for the connection, and carries on once it is back", async () => {
    const view = render(withHeader("visible"));
    await settle();
    connection(false);
    view.rerender(withHeader("hidden"));
    await settle();
    view.rerender(withHeader("visible"));
    await settle();
    expect(heading()).toBe("Connection lost");

    connection(true);
    await settle();
    expect(heading()).toBe("Importing 2 screenshots");
  });

  it("left with 'Leave', is paused when shown again, with 'Resume', though the connection came back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(withHeader("visible"));
    await settle();
    connection(false);
    await settle();
    await user.click(screen.getByRole("link", { name: "Tuckaway" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    await settle();

    view.rerender(withHeader("hidden"));
    await settle();
    connection(true);
    view.rerender(withHeader("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });
});

// Review, fix round 3. Shown again, an import carries on only while this
// device still holds its record: another tab may have discarded it meanwhile
// ("Discard this import" deletes the record) and imported the same images
// again, which carried on here would be stored twice.
describe("an import shown again, and the device's record of it", () => {
  const three = [1, 2, 3].map((n) => new File([new Uint8Array([n])], `shot-${n}.png`, { type: "image/png", lastModified: n }));
  const begun = { batch: newBatch(IMPORT_ID, true, NOW, three.map((file, n) => entryFor(file, `7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0${n}`))), files: three, note: null };
  const view = (onGone: () => void) => createElement(BatchView, { owner: OWNER, started: begun, onImportMore() {}, onOver() {}, onGone, budget: null, serverNow: NOW });
  const kept = (mode: "visible" | "hidden", onGone: () => void) => createElement(Activity, { mode } as ActivityProps, view(onGone));
  const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
  const saved = (record: unknown) => (record as Pick<Batch, "entries">).entries.filter((entry) => entry.state === "saved").length;

  /** Answers every upload waiting, as saved, until none is left. */
  async function saveAll() {
    while (work.saves.length > 0) {
      for (const save of work.saves.splice(0)) await act(async () => save({ outcome: "saved", skipAi: true }));
      await settle();
    }
  }

  /** Shots 1 and 2 upload while shown; the page is hidden; both finish meanwhile. */
  async function leftWithTwoSaved(onGone: () => void) {
    work.prepare = async () => ready;
    const shown = render(kept("visible", onGone));
    await settle();
    expect(work.saves).toHaveLength(2);
    expect(records.has(IMPORT_ID)).toBe(true);
    shown.rerender(kept("hidden", onGone));
    await settle();
    for (const save of work.saves.splice(0)) await act(async () => save({ outcome: "saved", skipAi: true }));
    await settle();
    return shown;
  }

  it("carries on while the device still holds its record", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved(gone);
    shown.rerender(kept("visible", gone));
    await settle();
    expect(gone).not.toHaveBeenCalled();
    // Shot 3 is sent, and the record is written as it is now.
    expect(work.saves).toHaveLength(1);
    expect(heading()).toBe("Importing 3 screenshots");
    expect(saved(records.get(IMPORT_ID))).toBe(2);
    await saveAll();
    expect(heading()).toBe("3 screenshots imported");
  });

  it("after another tab discarded it while hidden, is not carried on: nothing is sent, written or drawn, and the page is told", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved(gone);
    records.delete(IMPORT_ID);
    shown.rerender(kept("visible", gone));
    await settle(100);
    expect(gone).toHaveBeenCalledTimes(1);
    expect(work.saves).toHaveLength(0);
    expect(records.size).toBe(0);
    // Left as it was, for the moment before the page moves on: never "Import paused", drawn or said.
    expect(heading()).toBe("Importing 3 screenshots");
    expect(status()).not.toBe("Import paused.");
  });

  it("in development's Strict Mode, which runs its effects twice on arrival, starts and carries on", async () => {
    work.prepare = async () => ready;
    const gone = vi.fn();
    render(createElement(StrictMode, null, view(gone)));
    await settle();
    expect(gone).not.toHaveBeenCalled();
    await saveAll();
    expect(heading()).toBe("3 screenshots imported");
  });
});
