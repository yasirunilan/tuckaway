import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, useLayoutEffect, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_IMPORT_STATUS, BUSY_IMPORT_TEXT } from "@/lib/auth/busy-words";
import { FakeLocks, type FakeTab } from "@/lib/import/fake-locks";
import { createUploadGate, type UploadGate } from "@/lib/import/gate";
import { sendingOf } from "@/lib/import/sending";
import { markSignedOut, SIGNED_OUT_KEY } from "@/lib/import/writer";
import { entryFor, newBatch, type Batch } from "@/lib/import/state";
import type { SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { focusWhenDrawn, focusWhenGone } from "../../../../tests/focus-when-gone";
import { keptLabel } from "../../../../tests/kept-space";
import { SaveProvider } from "../save-provider";
import { WhenCurrent } from "../top-bar-actions";
import { BatchView, type GoneWhy } from "./batch-view";

// A running import on a page that is left and shown again (USE-149). The
// router keeps a page that is left hidden in <Activity>; React runs the
// page's effect clean-ups when it hides it and the effects again when it
// shows it. Shown again, a kept import never carries on by itself: it shows
// paused, with "Resume", once this device has said it may still be carried
// on. "Resume" carries it on only after its checks. What is said keeps being
// said, the counts are drawn as they are when the page is shown, and a
// confirmation open as the page is left is closed.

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
const device = vi.hoisted(() => ({ records: new Map<string, unknown>(), puts: 0, failing: false, holdReads: false, reads: [] as (() => void)[], holdPuts: false, waitingPuts: [] as (() => void)[], discarded: false }));
vi.mock("@/lib/import/manifest", async (original) => {
  const real = await original<typeof import("@/lib/import/manifest")>();
  const store = {
    all: async () => {
      // A read the test lets finish later, as IndexedDB may take its time.
      if (device.holdReads) await new Promise<void>((resolve) => device.reads.push(resolve));
      if (device.failing) throw new Error("blocked");
      return [...device.records.values()];
    },
    put: async (record: { importId: string }) => {
      // A write the test lets land later; `discarded`: another tab deleted the record as it did.
      if (device.holdPuts) await new Promise<void>((resolve) => device.waitingPuts.push(resolve));
      device.puts += 1;
      if (!device.discarded) device.records.set(record.importId, record);
    },
    delete: async (importId: string) => void device.records.delete(importId),
    clear: async () => device.records.clear(),
  };
  return { ...real, browserRecordStore: () => store };
});
const records = device.records;

const OWNER = "11111111-1111-4111-8111-111111111111";
const IMPORT_ID = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const NOW = Date.parse("2026-12-10T12:00:00Z");
const ready: PreparedImage = { ok: true, image: { blob: new Blob([new Uint8Array([1])], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null } };
const SAVED: SaveResult = { outcome: "saved", skipAi: true };

const shots = (count: number) => Array.from({ length: count }, (_, n) => new File([new Uint8Array([n + 1])], `shot-${n + 1}.png`, { type: "image/png", lastModified: n + 1 }));
// A "don't analyze" batch: nothing asks the server how reading goes.
const begun = (files: File[]) => ({ batch: newBatch(IMPORT_ID, true, NOW, files.map((file, n) => entryFor(file, `7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0${n}`))), files, note: null });
const two = begun(shots(2));
const three = begun(shots(3));

/**
 * The page's upload gate (USE-149), as the import screen holds it. Each test
 * starts with it as "Import" leaves it when the server answered while the
 * page was shown: shown, and armed by that press. The batch view shows and
 * hides it with the page, as the import screen also does in the app.
 */
let gate: UploadGate;
function pressed(): UploadGate {
  const made = createUploadGate();
  made.show();
  made.arm(made.press());
  return made;
}

type Kept = { started?: ReturnType<typeof begun>; onGone?: (why: GoneWhy | null) => void; header?: boolean };
// With a mark that shows while the tab is current, as the top bar's actions do.
const view = ({ started = three, onGone = () => {} }: Kept) =>
  createElement(
    SaveProvider,
    null,
    createElement(WhenCurrent, null, createElement("span", { id: "tab-current" })),
    createElement(BatchView, { owner: OWNER, started, gate, onImportMore() {}, onOver() {}, onGone, budget: null, serverNow: NOW }),
  );
/** The page as the router keeps it, with the app's header, whose links ask before leaving an import. */
const kept = (mode: "visible" | "hidden", options: Kept = {}) =>
  createElement(Activity, { mode } as ActivityProps, options.header ? createElement("header", null, createElement("a", { href: "/" }, "Tuckaway")) : null, view(options));

const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const status = () => document.querySelector('p[role="status"]')!.textContent;
const alertText = () => document.querySelector('p[role="alert"]')!.textContent;
const first = () => document.getElementById("import-first") as HTMLButtonElement;
const settle = (ms = 10) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** The same for long enough to hear what a live region says: in steps, so that each text is drawn. */
async function listen(ms: number) {
  for (let passed = 0; passed < ms; passed += 250) await settle(250);
}
/** "Checking…" stays at least 600ms on a button whose press carries the import on (CHECKING_MIN_MS). */
const CHECKING_MS = 600;
/** Lets the checks of such a press end, and what follows them. */
const checked = () => settle(CHECKING_MS + 100);
const saved = (record: unknown) => (record as Pick<Batch, "entries">).entries.filter((entry) => entry.state === "saved").length;

/** Lets time pass, a little at a time, until `check` holds or 5 seconds are up: each text holds its live region 1.5 s. */
async function until(check: () => boolean) {
  for (let waited = 0; waited < 5000 && !check(); waited += 25) await settle(25);
}

/** Every text the status region holds from now on, in order, as a screen reader would meet them. */
function heard(): string[] {
  const texts: string[] = [];
  const region = document.querySelector('p[role="status"]')!;
  new MutationObserver(() => texts.push(region.textContent ?? "")).observe(region, { childList: true, characterData: true, subtree: true });
  return texts;
}

/** What `GET /api/session` answers: a status, no answer at all, or one the test gives later. */
const server = { session: (): Promise<Response> => Promise.resolve(new Response(null, { status: 204 })) };
const sessionAsks = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/session").length;
function serverSays(answer: number | "nothing") {
  server.session = () => (answer === "nothing" ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve(new Response(null, { status: answer })));
}
/** The session check waits until the test answers it. */
function serverWaits() {
  let reply: (status: number) => void = () => {};
  server.session = () => new Promise<Response>((resolve) => (reply = (code) => resolve(new Response(null, { status: code }))));
  return { answer: async (code: number) => act(async () => reply(code)) };
}

/** The browser's connection goes or comes back, and it says so. */
function connection(online: boolean) {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
  act(() => void window.dispatchEvent(new Event(online ? "online" : "offline")));
}

/** Answers every upload waiting, as saved, until none is left. */
async function saveAll() {
  while (work.saves.length > 0) {
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle();
  }
}

/** Shots 1 and 2 upload while shown; the page is hidden; both finish meanwhile. Shot 3 waits. */
async function leftWithTwoSaved(options: Kept = {}) {
  work.prepare = async () => ready;
  const shown = render(kept("visible", options));
  await settle();
  expect(work.saves).toHaveLength(2);
  expect(records.has(IMPORT_ID)).toBe(true);
  shown.rerender(kept("hidden", options));
  await settle();
  for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
  await settle();
  return shown;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  work.prepare = () => new Promise<PreparedImage>(() => {});
  work.saves = [];
  records.clear();
  device.puts = 0;
  device.failing = false;
  device.holdReads = false;
  device.reads = [];
  device.holdPuts = false;
  device.waitingPuts = [];
  device.discarded = false;
  localStorage.removeItem(SIGNED_OUT_KEY);
  serverSays(204);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/session") return server.session();
      throw new Error(`unexpected request ${String(input)}`);
    }),
  );
  gate = pressed();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a running import, left and shown again", () => {
  it("still says what happens after being hidden within 1.5 seconds of saying something", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = render(kept("visible", { started: two }));
    await settle(100);
    expect(status()).toBe("Import started: 2 images.");
    // Left while those words still hold the region.
    shown.rerender(kept("hidden", { started: two }));
    await settle();
    shown.rerender(kept("visible", { started: two }));
    await until(() => status() === "Import paused.");
    expect(status()).toBe("Import paused.");
    await user.click(first());
    await until(() => status() === "Import resumed.");
    expect(status()).toBe("Import resumed.");
  });

  it("draws the counts as they are when shown again: an upload that finished while hidden is counted", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started: two }));
    await settle();
    // Both files are uploading.
    expect(work.saves).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Pause" }));
    await settle();
    expect(screen.getByText("0 of 2 saved. Nothing more is uploaded until you resume.")).toBeTruthy();

    shown.rerender(kept("hidden", { started: two }));
    await settle();
    // The upload under way as the import was paused finishes while the page is hidden.
    await act(async () => work.saves[0](SAVED));
    shown.rerender(kept("visible", { started: two }));
    await settle();
    expect(screen.getByText("1 of 2 saved. Nothing more is uploaded until you resume.")).toBeTruthy();
  });

  it("closes a confirmation open as the page is left, and does not open it again when shown", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = render(kept("visible", { started: two }));
    await settle();
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    const confirm = document.querySelector<HTMLDialogElement>('dialog[role="alertdialog"]')!;
    expect(confirm.open).toBe(true);

    shown.rerender(kept("hidden", { started: two }));
    await settle();
    // Left open, the modal dialog would keep the page shown next from being used.
    expect(confirm.open).toBe(false);

    shown.rerender(kept("visible", { started: two }));
    await settle();
    expect(confirm.open).toBe(false);
    // The import was not stopped, and the confirmation opens again when asked.
    expect(heading()).toBe("Import paused");
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    expect(confirm.open).toBe(true);
    expect(screen.getByRole("heading", { level: 2, name: "Stop this import?" })).toBeTruthy();
  });
});

// The owner's decision of 11 December 2026: a kept import never carries on by
// itself when its page is shown again, however it was left. One more tap.
describe("a kept import, shown again", () => {
  it("shows paused, with 'Resume', sends nothing, and carries on once Resume's checks pass", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    const texts = heard();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(heading()).toBe("Import paused");
    expect(screen.getByText("2 of 3 saved. Nothing more is uploaded until you resume.")).toBeTruthy();
    expect(first().textContent).toBe("Resume");
    await until(() => texts.includes("Import paused."));
    expect(texts.filter(Boolean)).toEqual(["Import started: 3 images.", "Import paused."]);
    // Shot 3 is not sent, and no one asked the server anything.
    await settle(5000);
    expect(work.saves).toHaveLength(0);
    expect(sessionAsks()).toBe(0);

    await user.click(first());
    await checked();
    expect(sessionAsks()).toBe(1);
    expect(gone).not.toHaveBeenCalled();
    expect(work.saves).toHaveLength(1);
    expect(heading()).toBe("Importing 3 screenshots");
    // The same button keeps focus, and its label changes.
    expect(document.activeElement).toBe(first());
    expect(first().textContent).toBe("Pause");
    await saveAll();
    expect(heading()).toBe("3 screenshots imported");
  });

  it("writes its record once as it is hidden, then nothing when shown, on 'Leave', or hidden again, until Resume passes", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = await leftWithTwoSaved({ header: true });
    const atHide = device.puts;
    // The write as it was hidden: shots 1 and 2 were still on their way.
    expect(saved(records.get(IMPORT_ID))).toBe(0);
    shown.rerender(kept("visible", { header: true }));
    await settle(2000);
    expect(device.puts).toBe(atHide);
    // "Leave", from the app's own header.
    await user.click(screen.getByRole("link", { name: "Tuckaway" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    await settle();
    shown.rerender(kept("hidden", { header: true }));
    await settle();
    expect(device.puts).toBe(atHide);

    shown.rerender(kept("visible", { header: true }));
    await settle();
    await user.click(first());
    await checked();
    // Caught up first, then on as it goes.
    expect(device.puts).toBeGreaterThan(atHide);
    expect(saved(records.get(IMPORT_ID))).toBe(2);
  });

  it("drawn as it was left until this device has answered, says nothing for that drawing: no quarter saved, no wait", async () => {
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started: begun(shots(4)) }));
    await settle();
    // Shot 1 is turned away for a minute of too many requests, and waits it out; shot 2 is uploading.
    await act(async () => work.saves.shift()!({ outcome: "slow_down", slowDown: { retryAfter: 60, resetsAt: "2026-12-10T12:01:00Z", forTheDay: false, at: NOW } }));
    await until(() => status() === "Import waiting a minute.");
    shown.rerender(kept("hidden", { started: begun(shots(4)) }));
    await settle();
    // Shot 2 is saved while the page is hidden: a quarter of the import.
    await act(async () => work.saves.shift()!(SAVED));
    const texts = heard();
    shown.rerender(kept("visible", { started: begun(shots(4)) }));
    await until(() => texts.includes("Import paused."));
    await settle(2000);
    expect(texts.filter(Boolean)).toEqual(["Import paused."]);
  });

  it("left waiting for the connection, shows 'Import paused', not 'Connection lost', and the connection coming back changes nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started: two }));
    await settle();
    expect(work.saves).toHaveLength(2);
    connection(false);
    await settle();
    expect(heading()).toBe("Connection lost");
    await settle(2000);
    expect(alertText()).toMatch(/^Connection lost\./);
    // Both uploads lose their connection: they wait for it, and nothing is sent.
    for (const upload of work.saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();

    shown.rerender(kept("hidden", { started: two }));
    await settle();
    connection(true);
    shown.rerender(kept("visible", { started: two }));
    await settle(100);
    expect(heading()).toBe("Import paused");
    expect(first().textContent).toBe("Resume");
    await until(() => status() === "Import paused.");
    expect(status()).toBe("Import paused.");
    // The "Connection lost" alert is no longer true.
    expect(alertText()).toBe("");
    connection(true);
    await settle(5000);
    expect(heading()).toBe("Import paused");
    expect(work.saves).toHaveLength(0);
    expect(sessionAsks()).toBe(0);

    await user.click(first());
    await checked();
    expect(heading()).toBe("Importing 2 screenshots");
    expect(work.saves).toHaveLength(2);
  });

  it("left with 'Leave' while the connection was lost, is paused when shown again, with 'Resume', though the connection came back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = render(kept("visible", { started: two, header: true }));
    await settle();
    connection(false);
    await settle();
    await user.click(screen.getByRole("link", { name: "Tuckaway" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    await settle();

    shown.rerender(kept("hidden", { started: two, header: true }));
    await settle();
    connection(true);
    shown.rerender(kept("visible", { started: two, header: true }));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  });

  it("after 'Sign out' on this device while it was hidden, gives way, and asks the server nothing", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    // Another tab: "Sign out" (its marker, then every record goes), and a sign-in again as the same account.
    markSignedOut(Date.now());
    records.clear();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
    expect(work.saves).toHaveLength(0);
    expect(sessionAsks()).toBe(0);
    expect(records.size).toBe(0);
    // Left as it was, for the moment before the page moves on: never "Import paused", drawn or said.
    expect(heading()).toBe("Importing 3 screenshots");
    expect(status()).not.toBe("Import paused.");
  });

  it("after another tab discarded it while hidden, gives way: nothing is sent, written or drawn", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    records.delete(IMPORT_ID);
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
    expect(work.saves).toHaveLength(0);
    expect(records.size).toBe(0);
    expect(heading()).toBe("Importing 3 screenshots");
    expect(status()).not.toBe("Import paused.");
  });

  it("whose record can't be read, gives way", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    records.set(IMPORT_ID, { importId: IMPORT_ID, account: OWNER, entries: "not a list" });
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("unreadable");
    expect(work.saves).toHaveLength(0);
  });

  // The coordinator's decision for USE-149's last round: where the record
  // can't say whether another tab ended the import, it isn't asked.
  it("on a device whose records can't be read now, shows paused with 'Resume': the sign-out check still holds", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    device.failing = true;
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Import paused");
    expect(work.saves).toHaveLength(0);

    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    markSignedOut(Date.now());
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
    expect(work.saves).toHaveLength(0);
  });

  it("hidden again before this device answered, drops that answer and asks afresh when shown", async () => {
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    // Shown and hidden again at once, before its record was read.
    shown.rerender(kept("visible", { onGone: gone }));
    shown.rerender(kept("hidden", { onGone: gone }));
    records.delete(IMPORT_ID);
    await settle(100);
    // The first answer, read after the hide, is not acted on while hidden.
    expect(gone).not.toHaveBeenCalled();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
  });

  it("hidden at once as it arrived, reads its record once this page's own write has landed", async () => {
    const gone = vi.fn();
    // Hidden and shown again before the first write of its record could land.
    const shown = render(kept("visible", { onGone: gone }));
    shown.rerender(kept("hidden", { onGone: gone }));
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Import paused");
  });

  it("hidden before its first write had landed, waits for that write: one that another tab discarded then gives way", async () => {
    const gone = vi.fn();
    device.holdPuts = true;
    const shown = render(kept("visible", { onGone: gone }));
    await settle();
    expect(device.waitingPuts).toHaveLength(1);
    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    // The device hasn't taken the write: the page can't say yet, and shows the import as it was left.
    expect(heading()).toBe("Importing 3 screenshots");
    expect(gone).not.toHaveBeenCalled();
    device.holdPuts = false;
    for (const put of device.waitingPuts.splice(0)) put();
    records.clear();
    device.discarded = true;
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
  });

  it("hidden as its last uploads are under way, waits for Resume though they end meanwhile: it doesn't finish unseen", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started: two }));
    await settle();
    expect(work.saves).toHaveLength(2);
    shown.rerender(kept("hidden", { started: two }));
    await settle();
    await saveAll();
    shown.rerender(kept("visible", { started: two }));
    await settle(100);
    expect(heading()).toBe("Import paused");
    expect(screen.getByText("2 of 2 saved. Nothing more is uploaded until you resume.")).toBeTruthy();
    await user.click(first());
    await checked();
    expect(heading()).toBe("2 screenshots imported");
  });

  it("pressed before this device answered, does nothing: the page shows the import as it was left", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = await leftWithTwoSaved();
    act(() => shown.rerender(kept("visible")));
    // Drawn as it was left: the first button still reads "Pause".
    expect(first().textContent).toBe("Pause");
    act(() => first().click());
    await settle(100);
    expect(sessionAsks()).toBe(0);
    expect(heading()).toBe("Import paused");
    expect(first().textContent).toBe("Resume");
    await user.click(first());
    await settle();
    expect(sessionAsks()).toBe(1);
  });

  it("pressed as it is drawn, before its effects have run, does nothing: the button doesn't stay on 'Checking…'", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    // Drawn after the import: its layout effect runs as the page is shown, before the import's own effects.
    let press = () => {};
    const Early = () => {
      useLayoutEffect(() => press(), []);
      return null;
    };
    const page = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, view({}), createElement(Early));
    const shown = render(page("visible"));
    await settle();
    shown.rerender(page("hidden"));
    await settle();
    await saveAll();
    const pressedOn: (string | null)[] = [];
    press = () => {
      pressedOn.push(first().textContent);
      first().click();
    };
    shown.rerender(page("visible"));
    await settle(5000);
    // Drawn as it was left: the first button still read "Pause".
    expect(pressedOn).toEqual(["Pause"]);
    expect(first().textContent).toBe("Resume");
    expect(sessionAsks()).toBe(0);
    expect(work.saves).toHaveLength(0);
    // The next press is checked, and carries the import on.
    await user.click(first());
    await checked();
    expect(sessionAsks()).toBe(1);
    expect(work.saves).toHaveLength(1);
    expect(first().textContent).toBe("Pause");
  });

  it("paused while shown, writes that once, and not the uploads that end after it, so a record discarded meanwhile stays gone", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { onGone: gone }));
    await settle();
    await user.click(first());
    await settle();
    const atPause = device.puts;
    // Another tab discards it; the two uploads under way end after Pause.
    records.delete(IMPORT_ID);
    await saveAll();
    await settle(2000);
    expect(device.puts).toBe(atPause);
    expect(records.size).toBe(0);
    await user.click(first());
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
    expect(work.saves).toHaveLength(0);
  });

  it("paused with everything saved and shown again, ends with Resume after its checks", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started: two, onGone: gone }));
    await settle();
    await user.click(first());
    // The last two uploads end after Pause: nothing is left to send.
    await saveAll();
    await settle(300);
    expect(screen.getByText("2 of 2 saved. Nothing more is uploaded until you resume.")).toBeTruthy();
    shown.rerender(kept("hidden", { started: two, onGone: gone }));
    await settle();
    shown.rerender(kept("visible", { started: two, onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Import paused");

    await user.click(first());
    await checked();
    expect(sessionAsks()).toBe(1);
    expect(heading()).toBe("2 screenshots imported");
    // Caught up: the record says so, and nothing is left in it to carry on.
    expect(saved(records.get(IMPORT_ID))).toBe(2);
  });

  it("stopped with 'Stop import', stays its summary when shown again: its record was dropped on purpose", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    work.prepare = async () => ready;
    const shown = render(kept("visible", { onGone: gone }));
    await settle();
    // Shots 1 and 2 are uploading when the import is stopped; they finish, shot 3 never goes.
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    await user.click(screen.getByRole("button", { name: "Stop import" }));
    await saveAll();
    await settle(300);
    expect(heading()).toBe("2 of 3 imported");
    expect(records.size).toBe(0);

    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("2 of 3 imported");
  });

  it("holds in its record what was saved in the second before it is hidden", async () => {
    work.prepare = async () => ready;
    const shown = render(kept("visible"));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    // Written with the save, not up to a second later (USE-155).
    expect(saved(records.get(IMPORT_ID))).toBe(1);
    shown.rerender(kept("hidden"));
    await settle();
    expect(saved(records.get(IMPORT_ID))).toBe(1);
  });

  // "Don't analyze new items" was turned on, and the reading check brought it
  // back. No save writes that, so the write as the page is hidden has to.
  it("writes as it is hidden what changed in the second before, which no write had caught yet", async () => {
    work.prepare = async () => ready;
    let answerCheck: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => (String(input) === "/api/session" ? server.session() : new Promise<Response>((resolve) => (answerCheck = resolve)))),
    );
    const started = { ...three, batch: { ...three.batch, skipAi: false } };
    const stopped = () => (records.get(IMPORT_ID) as Pick<Batch, "analysisStopped">).analysisStopped;
    const shown = render(kept("visible", { started }));
    await settle();
    await act(async () => work.saves.shift()!({ outcome: "saved", skipAi: false }));
    // The check asks how reading goes every 30 seconds, once something is saved.
    await settle(30_500);
    await act(async () => answerCheck(Response.json({ ready: 0, pending: 1, failed: 0, skipAi: true })));
    expect(stopped()).toBe(false);
    shown.rerender(kept("hidden", { started }));
    await settle();
    expect(stopped()).toBe(true);
  });

  it("signed out when left, shows 'You've been signed out' while its record is here, and gives way once another tab discarded it", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    const shown = render(kept("visible", { onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!({ outcome: "signed_out" }));
    await settle();
    expect(heading()).toBe("You've been signed out");
    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("You've been signed out");

    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    records.delete(IMPORT_ID);
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
  });

  it("taken out while sending, as when the router lets a kept page go, stops sending", async () => {
    work.prepare = async () => ready;
    const shown = render(kept("visible"));
    await settle();
    expect(work.saves).toHaveLength(2);
    shown.unmount();
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle(100);
    // Shot 3 is not sent.
    expect(work.saves).toHaveLength(0);
  });

  it("stopped because the tab is signed in to another account, keeps 'Import stopped' and 'Reload', and reads no record", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    const shown = render(kept("visible", { onGone: gone }));
    await settle();
    expect(document.getElementById("tab-current")).not.toBeNull();
    await act(async () => work.saves[0]({ outcome: "account_changed" }));
    await settle();
    expect(heading()).toBe("Import stopped");
    // The whole tab is out of date (USE-172), so home brings back what isn't saved before any reload.
    expect(document.getElementById("tab-current")).toBeNull();
    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    // The other account's page cleared this account's record meanwhile.
    records.clear();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Import stopped");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });
});

describe("'Resume' and its checks", () => {
  /** A kept import shown again with shot 3 waiting, paused, and checked on the device. */
  async function backPaused(options: Kept = {}) {
    const shown = await leftWithTwoSaved(options);
    shown.rerender(kept("visible", options));
    await settle(100);
    expect(heading()).toBe("Import paused");
    return shown;
  }

  it("reads 'Checking…', marked busy and keeping focus, and a second press does nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    const server = serverWaits();
    await user.click(first());
    expect(first().textContent).toBe("Checking…");
    expect(first().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(first());
    await user.click(first());
    expect(sessionAsks()).toBe(1);
    expect(work.saves).toHaveLength(0);
    await server.answer(204);
    await checked();
    expect(first().textContent).toBe("Pause");
    expect(work.saves).toHaveLength(1);
  });

  it("always has room for 'Checking…', whatever it reads, and is named only by what it reads (USE-393)", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    const button = first();
    const reads = (label: string) => {
      expect(keptLabel(button)).toBe("Checking…");
      expect(screen.getByRole("button", { name: label })).toBe(button);
    };
    reads("Resume");
    await user.click(button);
    reads("Checking…");
    await checked();
    reads("Pause");
    connection(false);
    await settle();
    reads("Try now");
  });

  it("reads 'Checking…' for at least 600ms, and reads the record only then, so one discarded meanwhile gives way", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    await user.click(first());
    await settle(CHECKING_MS - 50);
    // The server answered at once.
    expect(sessionAsks()).toBe(1);
    expect(first().textContent).toBe("Checking…");
    expect(work.saves).toHaveLength(0);
    records.delete(IMPORT_ID);
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
    expect(work.saves).toHaveLength(0);
  });

  it("after 600ms of 'Checking…', carries on at once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    await user.click(first());
    await settle(CHECKING_MS - 50);
    expect(first().textContent).toBe("Checking…");
    expect(work.saves).toHaveLength(0);
    await settle(100);
    expect(first().textContent).toBe("Pause");
    expect(work.saves).toHaveLength(1);
  });

  it("with the server saying another account, stops the import, as a refused upload does", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    serverSays(409);
    await user.click(first());
    await until(() => heading() === "Import stopped");
    expect(heading()).toBe("Import stopped");
    expect(screen.getByText(/^This tab is signed in to a different account now\./)).toBeTruthy();
    expect(work.saves).toHaveLength(0);
  });

  it("with the server saying signed out, shows 'You've been signed out', and keeps the record", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    serverSays(401);
    await user.click(first());
    await until(() => heading() === "You've been signed out");
    expect(heading()).toBe("You've been signed out");
    expect(screen.getByText(/^2 of 3 saved\./)).toBeTruthy();
    expect(work.saves).toHaveLength(0);
    expect(records.has(IMPORT_ID)).toBe(true);
  });

  it("with no answer from the server, goes on to read the record, and carries on", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    serverSays("nothing");
    await user.click(first());
    await checked();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(work.saves).toHaveLength(1);
  });

  it("after 'Sign out' on this device, gives way and asks the server nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    markSignedOut(Date.now());
    await user.click(first());
    await settle();
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
    expect(sessionAsks()).toBe(0);
    expect(work.saves).toHaveLength(0);
  });

  it("tells a sign-out on this device while the server answered as a sign-out, whoever is signed in now", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    const server = serverWaits();
    await user.click(first());
    markSignedOut(Date.now());
    records.clear();
    await server.answer(401);
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
    expect(heading()).not.toBe("You've been signed out");
    expect(work.saves).toHaveLength(0);
  });

  it("reads the record on every press: after another tab discarded it, the next press gives way", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    await user.click(first());
    await checked();
    expect(work.saves).toHaveLength(1);
    await user.click(first());
    await settle();
    expect(heading()).toBe("Import paused");
    records.delete(IMPORT_ID);
    await act(async () => work.saves.splice(0)[0](SAVED));
    await settle();
    expect(records.size).toBe(0);
    await user.click(first());
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
  });

  it("with the record unreadable, gives way", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    records.set(IMPORT_ID, { importId: IMPORT_ID, account: OWNER, entries: "not a list" });
    await user.click(first());
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith("unreadable");
    expect(work.saves).toHaveLength(0);
  });

  it.each([
    ["still signed in", 204],
    ["signed out", 401],
  ])("hidden while the checks run, drops their answer (%s): nothing starts, and shown again it is paused and checked afresh", async (_said, answer) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = await backPaused();
    const server = serverWaits();
    await user.click(first());
    shown.rerender(kept("hidden"));
    await settle();
    await server.answer(answer);
    await checked();
    expect(work.saves).toHaveLength(0);
    serverSays(204);
    shown.rerender(kept("visible"));
    await settle(100);
    expect(heading()).toBe("Import paused");
    expect(first().textContent).toBe("Resume");
    expect(work.saves).toHaveLength(0);
  });

  it("hidden while the checks run and shown again, a check started since is not let go by the first one's answer", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = await backPaused();
    const before = serverWaits();
    await user.click(first());
    shown.rerender(kept("hidden"));
    await settle();
    shown.rerender(kept("visible"));
    await settle(100);
    const after = serverWaits();
    await user.click(first());
    expect(sessionAsks()).toBe(2);
    // The first check's answer comes back while the second is still waiting for its own.
    await before.answer(204);
    await settle();
    await user.click(first());
    expect(sessionAsks()).toBe(2);
    expect(first().textContent).toBe("Checking…");
    await after.answer(204);
    await checked();
    expect(heading()).toBe("Importing 3 screenshots");
  });

  it("stopped with 'Stop import' while its record is read, drops that answer and doesn't give way", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    device.holdReads = true;
    await user.click(first());
    await checked();
    // The server has answered; the record is being read.
    expect(device.reads.length).toBeGreaterThan(0);
    device.holdReads = false;
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    await user.click(screen.getByRole("button", { name: "Stop import" }));
    await settle();
    for (const read of device.reads.splice(0)) read();
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("2 of 3 imported");
  });

  it("passing while the browser is offline, carries on into 'Connection lost' at once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await backPaused();
    await settle(2000);
    const alerts: string[] = [];
    new MutationObserver(() => alerts.push(alertText())).observe(document.querySelector('p[role="alert"]')!, { childList: true, characterData: true, subtree: true });
    serverSays("nothing");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await user.click(first());
    await checked();
    expect(heading()).toBe("Connection lost");
    // Said once, as the import stops sending: not again for the press. In
    // small steps, so the region's emptying between two texts is drawn.
    for (let waited = 0; waited < 4000; waited += 25) await settle(25);
    expect(alerts.filter(Boolean)).toEqual(["Connection lost. 2 of 3 saved. The import carries on when you're back online."]);
  });

  it("stopped with 'Stop import' while the checks run, drops their answer, and stays stopped", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    await backPaused({ onGone: gone });
    const server = serverWaits();
    await user.click(first());
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    await user.click(screen.getByRole("button", { name: "Stop import" }));
    await settle();
    expect(records.size).toBe(0);
    await server.answer(204);
    await checked();
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("2 of 3 imported");
    expect(work.saves).toHaveLength(0);
  });

  it("after the person's own Pause, makes the same checks", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    render(kept("visible"));
    await settle();
    await user.click(first());
    await saveAll();
    expect(heading()).toBe("Import paused");
    serverSays(409);
    await user.click(first());
    await settle();
    expect(sessionAsks()).toBe(1);
    expect(heading()).toBe("Import stopped");
  });

  it("'Try now' and the connection coming back while the page is shown make the same checks", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(kept("visible", { started: two }));
    await settle();
    connection(false);
    await settle();
    expect(first().textContent).toBe("Try now");
    serverSays(401);
    await user.click(first());
    await settle();
    expect(sessionAsks()).toBe(1);
    expect(heading()).toBe("You've been signed out");
  });

  it("the connection coming back while the page is shown carries on after the checks", async () => {
    work.prepare = async () => ready;
    render(kept("visible", { started: two }));
    await settle();
    connection(false);
    for (const upload of work.saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();
    expect(heading()).toBe("Connection lost");
    const server = serverWaits();
    connection(true);
    await settle();
    expect(first().textContent).toBe("Checking…");
    expect(work.saves).toHaveLength(0);
    await server.answer(204);
    await checked();
    expect(sessionAsks()).toBe(1);
    expect(heading()).toBe("Importing 2 screenshots");
    expect(work.saves).toHaveLength(2);
  });
});

describe("'Try 9 again' and its checks", () => {
  /** Shots 1 and 3 saved; shot 2 failed on our side three times, so it can be tried again. */
  async function finishedWithOneToTry(options: Kept = {}) {
    work.prepare = async () => ready;
    const shown = render(kept("visible", options));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    await act(async () => work.saves.shift()!({ outcome: "server" }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    for (const wait of [2000, 10_000]) {
      await settle(wait);
      await act(async () => work.saves.shift()!({ outcome: "server" }));
      await settle();
    }
    expect(screen.getByRole("button", { name: "Try 1 again" })).toBeTruthy();
    return shown;
  }

  it("makes the checks first, reading 'Checking…', then tries again; a second press does nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await finishedWithOneToTry();
    const server = serverWaits();
    await user.click(screen.getByRole("button", { name: "Try 1 again" }));
    const busy = screen.getByRole("button", { name: "Checking…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    // It keeps its size, so "Done" beside it stays where it is (USE-393).
    expect(keptLabel(busy)).toBe("Try 1 again");
    await user.click(busy);
    expect(sessionAsks()).toBe(1);
    expect(work.saves).toHaveLength(0);
    await server.answer(204);
    await until(() => status() === "Trying 1 again.");
    expect(status()).toBe("Trying 1 again.");
    expect(work.saves).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("with the server saying signed out, shows 'You've been signed out', as a refused upload does", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await finishedWithOneToTry();
    serverSays(401);
    await user.click(screen.getByRole("button", { name: "Try 1 again" }));
    await settle(100);
    expect(heading()).toBe("You've been signed out");
    expect(work.saves).toHaveLength(0);
  });

  it("shown again after another tab discarded it, gives way", async () => {
    const gone = vi.fn();
    const shown = await finishedWithOneToTry({ onGone: gone });
    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    records.delete(IMPORT_ID);
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
  });

  it("pressed when shown again, before this device answered, does nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const shown = await finishedWithOneToTry();
    shown.rerender(kept("hidden"));
    await settle();
    act(() => shown.rerender(kept("visible")));
    act(() => screen.getByRole("button", { name: "Try 1 again" }).click());
    await settle(100);
    expect(sessionAsks()).toBe(0);
    await user.click(screen.getByRole("button", { name: "Try 1 again" }));
    await settle();
    expect(sessionAsks()).toBe(1);
  });
});

describe("in development's Strict Mode, which runs effects twice", () => {
  it("on arrival, starts and carries on: arrival is not a return", async () => {
    work.prepare = async () => ready;
    const gone = vi.fn();
    render(createElement(StrictMode, null, view({ onGone: gone })));
    await settle();
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Importing 3 screenshots");
    await saveAll();
    expect(heading()).toBe("3 screenshots imported");
  });

  it("shown again, is still checked, and shows paused with 'Resume'", async () => {
    work.prepare = async () => ready;
    const strict = (mode: "visible" | "hidden") => createElement(StrictMode, null, kept(mode));
    const shown = render(strict("visible"));
    await settle();
    expect(work.saves).toHaveLength(2);
    shown.rerender(strict("hidden"));
    await settle();
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    shown.rerender(strict("visible"));
    await settle(100);
    expect(heading()).toBe("Import paused");
    expect(work.saves).toHaveLength(0);
  });

  it("drawn while the page was hidden, says 'Import paused.' once when first shown, and sends nothing", async () => {
    work.prepare = async () => ready;
    gate = createUploadGate();
    const started = { ...three, batch: { ...three.batch, phase: "paused" as const } };
    const strict = (mode: "visible" | "hidden") => createElement(StrictMode, null, kept(mode, { started }));
    const shown = render(strict("hidden"));
    await settle();
    const texts = heard();
    shown.rerender(strict("visible"));
    await until(() => texts.includes("Import paused."));
    // In small steps, so the same words said twice would be heard twice.
    for (let waited = 0; waited < 2000; waited += 25) await settle(25);
    expect(texts.filter(Boolean)).toEqual(["Import paused."]);
    expect(work.saves).toHaveLength(0);
  });
});

// QA, final round of USE-149: a kept import that can't be carried on is still drawn from its store when shown
// again. These fail when the batch view's `hide = watch();` is taken out of its branch for an import it doesn't
// check (mutation BV14).
describe("QA: an import the page doesn't check, changed while hidden", () => {
  it("stopped with 'Stop import' and hidden while its uploads are under way, counts them when shown again", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    const shown = render(kept("visible"));
    await settle();
    expect(work.saves).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    await user.click(screen.getByRole("button", { name: "Stop import" }));
    await settle();
    expect(heading()).toBe("0 of 3 imported");
    shown.rerender(kept("hidden"));
    await settle();
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle(300);
    shown.rerender(kept("visible"));
    await settle(300);
    expect(heading()).toBe("2 of 3 imported");
  });

  it("stopped by a limit while hidden, shows the limit's end and no Resume when shown again", async () => {
    work.prepare = async () => ready;
    const shown = render(kept("visible"));
    await settle();
    expect(work.saves).toHaveLength(2);
    shown.rerender(kept("hidden"));
    await settle();
    await act(async () => work.saves.shift()!({ outcome: "daily_limit", limit: 50, resetsAt: "2026-12-11T00:00:00Z" }));
    await act(async () => work.saves.shift()!(SAVED));
    await settle(300);
    shown.rerender(kept("visible"));
    await settle(300);
    expect(heading()).toBe("1 of 3 imported");
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });
});

// Review, final round of USE-149: a running import whose tab misses "Sign out" in another tab, and a sign-in again
// there as the same account (a phone freezes a tab in the background). The upload gate reads the marker before each
// upload: the next one doesn't start, and the page gives way (USE-149's decision).
describe("a running import, shown, after this device signs out in another tab", () => {
  it("after another tab's Sign out and a sign-in again as the same account, sends nothing more", async () => {
    work.prepare = async () => ready;
    render(kept("visible", { started: begun(shots(6)) }));
    await settle();
    expect(work.saves).toHaveLength(2);
    // While this tab was frozen: another tab signed out (marker, every record gone) and signed in again as the same account.
    markSignedOut(Date.now());
    records.clear();
    // The tab wakes: the two uploads under way end, saved.
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle(2000);
    // No record is left on the device, and nothing more is sent.
    expect(records.size).toBe(0);
    expect(work.saves).toHaveLength(0);
  });

  it("after Resume passed, a later Sign out in another tab and a sign-in again: sends nothing more", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    const started = begun(shots(6));
    const shown = render(kept("visible", { started }));
    await settle();
    shown.rerender(kept("hidden", { started }));
    await settle();
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    shown.rerender(kept("visible", { started }));
    await settle(100);
    expect(heading()).toBe("Import paused");
    await user.click(first());
    await checked();
    expect(heading()).toBe("Importing 6 screenshots");
    expect(work.saves).toHaveLength(2);
    markSignedOut(Date.now());
    records.clear();
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle(2000);
    expect(records.size).toBe(0);
    expect(work.saves).toHaveLength(0);
  });

  it("gives way, as Resume's first check would, once the uploads under way have ended", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { started: begun(shots(6)), onGone: gone }));
    await settle();
    markSignedOut(Date.now());
    await act(async () => work.saves.shift()!(SAVED));
    await settle();
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
    // The other upload under way still ends, and nothing starts after it.
    await act(async () => work.saves.shift()!(SAVED));
    await settle(100);
    expect(gone).toHaveBeenCalledTimes(1);
    expect(work.saves).toHaveLength(0);
  });
});

// Design review, gate round of USE-149: the server turns the import away
// after a sign-out on this device, before the gate's next check. The sign-out
// took the record, so the page gives way and says so; "sign in again and
// choose the same images" would no longer carry the import on.
// USE-162: its own note under the counts, said once, and gone when a file is saved.
describe("an import while Tuckaway is busy", () => {
  it("says so once, shows the note while it waits, never the minute's words, and carries on by itself", async () => {
    work.prepare = async () => ready;
    render(kept("visible", { started: two }));
    await settle();
    expect(work.saves).toHaveLength(2);
    const texts = heard();
    await act(async () => work.saves.shift()!({ outcome: "session_busy", retryAfter: 60 }));
    await until(() => status() === BUSY_IMPORT_STATUS);
    expect(screen.getByText(BUSY_IMPORT_TEXT)).toBeTruthy();
    expect(screen.queryByText(/a minute of too many/i)).toBeNull();
    // The other file is saved: the import moved again, and the note goes at the next redraw.
    await act(async () => work.saves.shift()!(SAVED));
    await settle(300);
    expect(screen.queryByText(BUSY_IMPORT_TEXT)).toBeNull();
    // After the wait the busy file is sent again, and saved.
    await settle(60_000);
    expect(work.saves).toHaveLength(1);
    await act(async () => work.saves.shift()!(SAVED));
    await until(() => heading() === "Import finished");
    expect(texts.filter((text) => text === BUSY_IMPORT_STATUS)).toHaveLength(1);
    expect(texts).not.toContain("Import waiting a minute.");
  });
});

describe("an import the server turns away", () => {
  it.each(["signed_out", "account_changed"] as const)("after a sign-out on this device (%s), gives way as signed out, and leaves the gate to the next press", async (outcome) => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { onGone: gone }));
    await settle();
    markSignedOut(Date.now());
    records.clear();
    await act(async () => work.saves.shift()!({ outcome }));
    await settle(100);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
    expect(gate.closed()).toBe("signed_out");
    expect(work.saves).toHaveLength(1);
    expect(records.size).toBe(0);
  });

  it("with no sign-out on this device, shows 'You've been signed out' and keeps the record", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { onGone: gone }));
    await settle();
    // An earlier sign-out, before this import started, is not this one's.
    markSignedOut(NOW - 1000);
    await act(async () => work.saves.shift()!({ outcome: "signed_out" }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("You've been signed out");
    expect(records.has(IMPORT_ID)).toBe(true);
  });

  it("another account, signed out on this device only later: stays 'Import stopped'", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    const shown = render(kept("visible", { onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!({ outcome: "account_changed" }));
    await settle(100);
    expect(heading()).toBe("Import stopped");
    // The import was turned away before that sign-out: not as the other upload ends, nor shown again.
    markSignedOut(Date.now());
    await act(async () => work.saves.shift()!(SAVED));
    await settle(100);
    shown.rerender(kept("hidden", { onGone: gone }));
    await settle();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Import stopped");
  });

  it("at the reading check, after a sign-out on this device, gives way as signed out", async () => {
    const gone = vi.fn();
    const started = { ...three, batch: { ...three.batch, skipAi: false } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    work.prepare = async () => ready;
    render(kept("visible", { started, onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    await settle();
    markSignedOut(Date.now());
    // The check that runs every 30 seconds; the other uploads are still under way.
    await settle(30_000);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  // From USE-149's review: the page used to say that this import "stopped when you signed out".
  it("once it has finished, after a sign-out on this device and another account's sign-in, gives way with nothing to say", async () => {
    const gone = vi.fn();
    const started = { ...two, batch: { ...two.batch, skipAi: false } };
    const check = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", check);
    work.prepare = async () => ready;
    render(kept("visible", { started, onGone: gone }));
    await settle();
    await saveAll();
    expect(heading()).toBe("2 screenshots imported");
    markSignedOut(Date.now());
    records.clear();
    check.mockImplementation(async () => Response.json({ error: "account_changed" }, { status: 409 }));
    await settle(30_000);
    expect(gone).toHaveBeenCalledExactlyOnceWith(null);
  });
});

// The upload gate (USE-149): every path that starts an upload passes it. Each
// test below reaches the upload with every other guard let through, so only
// the gate stops it.
describe("the upload gate, on every path that starts an upload", () => {
  const SLOW: SaveResult = { outcome: "slow_down", slowDown: { retryAfter: 60, forTheDay: false, resetsAt: "2026-12-11T00:00:00Z", at: NOW } };

  /**
   * Holds this device's next record reads, and lets them go when told, a
   * moment later: the checks then end after anything the test did meanwhile.
   */
  function holdReads() {
    device.holdReads = true;
    return async () => {
      await settle(50);
      device.holdReads = false;
      for (const read of device.reads.splice(0)) read();
      await settle(100);
    };
  }

  it("arrival: a batch drawn while the page was hidden, after Import's press opened the gate, starts nothing when first shown", async () => {
    work.prepare = async () => ready;
    const gone = vi.fn();
    const shown = render(kept("hidden", { onGone: gone }));
    await settle();
    // The import screen's layout clean-up closed the gate as the page was hidden, before this view's first effect.
    gate.hide();
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(work.saves).toHaveLength(0);
    expect(gone).not.toHaveBeenCalled();
    expect(heading()).toBe("Import paused");
    expect(first().textContent).toBe("Resume");
  });

  it("Resume: a sign-out on this device while its record is read keeps the gate shut, so nothing is sent", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    const shown = await leftWithTwoSaved({ onGone: gone });
    shown.rerender(kept("visible", { onGone: gone }));
    await settle(100);
    expect(heading()).toBe("Import paused");
    const release = holdReads();
    await user.click(first());
    await checked();
    // The marker and the session have been checked; the record is being read.
    expect(device.reads.length).toBeGreaterThan(0);
    markSignedOut(Date.now());
    await release();
    expect(work.saves).toHaveLength(0);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  it("'Try now': the same", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { started: two, onGone: gone }));
    await settle();
    connection(false);
    for (const upload of work.saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();
    expect(first().textContent).toBe("Try now");
    const release = holdReads();
    await user.click(first());
    await checked();
    expect(device.reads.length).toBeGreaterThan(0);
    markSignedOut(Date.now());
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    await release();
    expect(work.saves).toHaveLength(0);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  it("the connection coming back: the same", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { started: two, onGone: gone }));
    await settle();
    connection(false);
    for (const upload of work.saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();
    expect(heading()).toBe("Connection lost");
    const release = holdReads();
    connection(true);
    await checked();
    expect(device.reads.length).toBeGreaterThan(0);
    markSignedOut(Date.now());
    await release();
    expect(work.saves).toHaveLength(0);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  it("'Try 1 again': the same", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    await act(async () => work.saves.shift()!({ outcome: "server" }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    for (const wait of [2000, 10_000]) {
      await settle(wait);
      await act(async () => work.saves.shift()!({ outcome: "server" }));
      await settle();
    }
    const release = holdReads();
    await user.click(screen.getByRole("button", { name: "Try 1 again" }));
    await checked();
    expect(device.reads.length).toBeGreaterThan(0);
    markSignedOut(Date.now());
    await release();
    expect(work.saves).toHaveLength(0);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  it("the driver's own try after a failed save: a sign-out during the wait, and the try is not sent", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!({ outcome: "server" }));
    await settle();
    markSignedOut(Date.now());
    await settle(2000);
    expect(work.saves).toHaveLength(1);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  it("the same file sent again after a minute of too many requests: a sign-out during the minute, and it is not", async () => {
    const gone = vi.fn();
    work.prepare = async () => ready;
    render(kept("visible", { onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!(SLOW));
    await settle();
    markSignedOut(Date.now());
    await settle(60_000);
    expect(work.saves).toHaveLength(1);
    expect(gone).toHaveBeenCalledExactlyOnceWith("signed_out");
  });

  it("a try that comes due as the page is hidden, after its layout clean-up and before this view's own, is not sent: the import pauses", async () => {
    work.prepare = async () => ready;
    render(kept("visible"));
    await settle();
    await act(async () => work.saves.shift()!({ outcome: "server" }));
    await settle();
    gate.hide();
    await settle(2000);
    expect(work.saves).toHaveLength(1);
    expect(heading()).toBe("Import paused");
  });

  it("closes for good once another account is signed in", async () => {
    work.prepare = async () => ready;
    render(kept("visible"));
    await settle();
    expect(gate.closed()).toBeNull();
    await act(async () => work.saves.shift()!({ outcome: "account_changed" }));
    await settle();
    expect(heading()).toBe("Import stopped");
    expect(gate.closed()).toBe("account_changed");
  });

  it("taken out, spends the press: the page's next import needs its own", async () => {
    work.prepare = async () => ready;
    const shown = render(kept("visible"));
    await settle();
    shown.unmount();
    expect(gate.closed()).toBe("unarmed");
  });
});

describe("'Try now' while the browser is still offline", () => {
  it("says 'Connection lost' again once its checks pass, with the counts as they are", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    render(kept("visible", { started: two }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    connection(false);
    await act(async () => work.saves.shift()!({ outcome: "failed" }));
    await until(() => alertText().startsWith("Connection lost"));
    await settle(2000);
    const alerts: string[] = [];
    new MutationObserver(() => alerts.push(alertText())).observe(document.querySelector('p[role="alert"]')!, { childList: true, characterData: true, subtree: true });
    serverSays("nothing");
    await user.click(first());
    await settle(CHECKING_MS - 50);
    expect(first().textContent).toBe("Checking…");
    await until(() => alerts.at(-1)?.startsWith("Connection lost") === true);
    expect(alerts.filter(Boolean)).toEqual(["Connection lost. 1 of 2 saved. The import carries on when you're back online."]);
    expect(first().textContent).toBe("Try now");
    expect(work.saves).toHaveLength(0);
  });
});

// Review and QA, final round of USE-149: shown again, the page asks this
// device first, and the server nothing until the device has answered.
describe("a kept import shown again, and the server", () => {
  const analyzed = (files: File[]) => ({ ...begun(files), batch: { ...begun(files).batch, skipAi: false } });
  const checks = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith("/check")).length;

  it("is asked how reading goes only once this device has answered", async () => {
    const started = analyzed(shots(3));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/session") return server.session();
        if (String(input).endsWith("/check")) return new Response(null, { status: 500 });
        throw new Error(`unexpected request ${String(input)}`);
      }),
    );
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started }));
    await settle();
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    shown.rerender(kept("hidden", { started }));
    await settle();
    const before = checks();
    device.holdReads = true;
    shown.rerender(kept("visible", { started }));
    await settle(100);
    expect(device.reads.length).toBeGreaterThan(0);
    expect(checks()).toBe(before);
    device.holdReads = false;
    for (const read of device.reads.splice(0)) read();
    await settle(100);
    expect(heading()).toBe("Import paused");
    expect(checks()).toBe(before + 1);
  });
});

// USE-251, docs/DESIGN.md, Accessibility checks: "Pause", or whatever had
// focus, goes in the task that draws the end, so a moment later is a moment on
// the page itself.
describe("an import that ends moves focus to its heading in the task that draws the end (USE-251)", () => {
  const h1 = () => screen.getByRole("heading", { level: 1 });

  /** Two uploads under way, with focus on "Pause". */
  async function underWay() {
    work.prepare = async () => ready;
    render(kept("visible", { started: two }));
    await settle();
    expect(work.saves).toHaveLength(2);
    act(() => first().focus());
    expect(document.activeElement).toBe(first());
    return first();
  }
  /** The first upload has been saved, so the next answer is the last. */
  async function oneLeft() {
    const pause = await underWay();
    await act(async () => work.saves.shift()!(SAVED));
    expect(pause.isConnected).toBe(true);
    return pause;
  }

  it.each<[string, SaveResult, string]>([
    ["everything is saved", SAVED, "2 screenshots imported"],
    ["one couldn't be", { outcome: "rejected" }, "1 of 2 imported"],
    ["the tab is signed out", { outcome: "signed_out" }, "You've been signed out"],
    ["the tab is signed in to another account", { outcome: "account_changed" }, "Import stopped"],
    ["the day's limit is reached", { outcome: "daily_limit", limit: 50, resetsAt: "2026-12-11T00:00:00Z" }, "1 of 2 imported"],
  ])("when %s", async (_why, last, words) => {
    const pause = await oneLeft();
    const focused = await focusWhenGone(pause, () => work.saves.shift()!(last));
    expect(heading()).toBe(words);
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
  });

  it("when it is stopped with 'Stop import', whose confirmation closes first", async () => {
    const pause = await underWay();
    act(() => screen.getByRole("button", { name: "Cancel import" }).click());
    const stop = screen.getByRole("button", { name: "Stop import" });
    const dialog = stop.closest("dialog")!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    let open: boolean | null = null;
    const focused = await focusWhenDrawn(
      () => !pause.isConnected && ((open ??= dialog.open), true),
      () => stop.click(),
    );
    expect(open).toBe(false);
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
  });

  it("when it ends under an open 'Stop this import?', which closes first", async () => {
    const pause = await oneLeft();
    act(() => screen.getByRole("button", { name: "Cancel import" }).click());
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
    expect(dialog.contains(document.activeElement)).toBe(true);
    let open: boolean | null = null;
    const focused = await focusWhenDrawn(
      () => !pause.isConnected && ((open ??= dialog.open), true),
      () => work.saves.shift()!(SAVED),
    );
    expect(open).toBe(false);
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
  });

  it("moves nothing when it is paused, or carries on", async () => {
    const pause = await underWay();
    act(() => pause.click());
    await settle();
    expect(heading()).toBe("Import paused");
    expect(document.activeElement).toBe(pause);
    act(() => pause.click());
    await checked();
    expect(pause.textContent).toBe("Pause");
    expect(document.activeElement).toBe(pause);
  });
});

// USE-253, docs/DESIGN.md, "A heading that takes focus is read once". Focus
// goes to the heading, which a screen reader reads with the paragraph that
// describes it, so an alert with the same words would be heard as well.
describe("an import that stops is read once, from its heading (USE-253)", () => {
  const h1 = () => screen.getByRole("heading", { level: 1 });
  /** What describes the heading, as a screen reader reads it with the heading. */
  const description = () => (h1().getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  /** Every text the alert region holds from now on. */
  function alarms(): string[] {
    const texts: string[] = [];
    new MutationObserver(() => texts.push(alertText() ?? "")).observe(document.querySelector('p[role="alert"]')!, { childList: true, characterData: true, subtree: true });
    return texts;
  }
  async function running() {
    work.prepare = async () => ready;
    render(kept("visible"));
    // Until "Import started: 3 images." has been said, with nothing waiting after it.
    await listen(2000);
    expect(work.saves).toHaveLength(2);
  }

  const STOPS: [string, SaveResult, string, RegExp][] = [
    ["signed out", { outcome: "signed_out" }, "You've been signed out", /^1 of 3 saved\. Sign in again, then open Import and choose the same images to carry on\.$/],
    ["signed in to another account", { outcome: "account_changed" }, "Import stopped", /^This tab is signed in to a different account now\. Nothing more was uploaded\. Reload to continue as that account\.$/],
    ["at the item limit", { outcome: "item_limit", limit: 500 }, "1 of 3 imported", /^Your library has reached its limit of 500 items, so the other 2 weren't imported\./],
    ["with no space left for images", { outcome: "storage_full", limitBytes: 26_214_400 }, "1 of 3 imported", /^There isn't enough space left for images, so the other 2 weren't imported\./],
  ];

  it.each(STOPS)("%s: the heading takes focus, described by its paragraph, and nothing else is said", async (_why, answer, words, paragraph) => {
    await running();
    await act(async () => work.saves.shift()!(SAVED));
    await listen(2000);
    const alerts = alarms();
    const statuses = heard();
    await act(async () => work.saves.shift()!(answer));
    await until(() => h1().textContent === words);
    expect(h1().textContent).toBe(words);
    expect(document.activeElement).toBe(h1());
    expect(description()).toMatch(paragraph);
    await listen(10_000);
    expect(alerts.filter(Boolean)).toEqual([]);
    expect(statuses.filter(Boolean)).toEqual([]);
  });

  // Focus stays on the heading from "Import 3 images" on, unless something
  // else is pressed. A screen reader hears of focus only as it moves.
  it.each(STOPS)("%s: focus that was on the running import's heading moves to a new one", async (_why, answer, words) => {
    await running();
    const before = h1();
    expect(document.activeElement).toBe(before);
    await act(async () => work.saves.shift()!(SAVED));
    await act(async () => work.saves.shift()!(answer));
    await until(() => h1().textContent === words);
    expect(before.isConnected).toBe(false);
    expect(document.activeElement).toBe(h1());
  });

  it.each<[string, SaveResult, string]>([
    ["finished", SAVED, "Import finished. 2 of 2 imported."],
    ["done for today", { outcome: "daily_limit", limit: 50, resetsAt: "2026-12-11T00:00:00Z" }, "Import done for today. 1 of 2 imported."],
  ])("%s: the status says what the heading doesn't, and nothing describes the heading", async (_why, last, said) => {
    work.prepare = async () => ready;
    render(kept("visible", { started: two }));
    await listen(2000);
    await act(async () => work.saves.shift()!(SAVED));
    await act(async () => work.saves.shift()!(last));
    await until(() => status() === said);
    expect(status()).toBe(said);
    expect(h1().hasAttribute("aria-describedby")).toBe(false);
  });
});

// USE-253: TalkBack read "Import started: 1 image." once more after "Stop
// import", because the region still held it as the page came back from behind
// the question.
describe("the import's status and its questions (USE-253)", () => {
  async function asked(options: { header?: boolean } = {}) {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    render(kept("visible", { started: begun(shots(4)), ...options }));
    await until(() => status() === "Import started: 4 images.");
    expect(status()).toBe("Import started: 4 images.");
    await user.click(screen.getByRole("button", { name: "Cancel import" }));
    // Nothing is left for a screen reader to find when the question closes.
    expect(status()).toBe("");
    return { user, texts: heard() };
  }

  it("'Stop import' is followed by its own status alone, also when another waited behind the question", async () => {
    const { user, texts } = await asked();
    // A quarter is saved while the question is open: it waits.
    await act(async () => work.saves.shift()!(SAVED));
    await listen(3000);
    expect(texts.filter(Boolean)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Stop import" }));
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await until(() => status() !== "");
    await listen(5000);
    expect(texts.filter(Boolean)).toEqual(["Import stopped. 3 saved."]);
  });

  it("'Connection lost' waits behind the question too, and 'Leave' drops what waited", async () => {
    const { user } = await asked({ header: true });
    await user.click(screen.getByRole("button", { name: "Keep importing" }));
    await listen(5000);
    await user.click(screen.getByRole("link", { name: "Tuckaway" }));
    expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
    const alerts: string[] = [];
    new MutationObserver(() => alerts.push(alertText() ?? "")).observe(document.querySelector('p[role="alert"]')!, { childList: true, characterData: true, subtree: true });
    connection(false);
    await listen(3000);
    expect(heading()).toBe("Connection lost");
    expect(alerts.filter(Boolean)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Leave" }));
    await listen(10_000);
    expect(alerts.filter(Boolean)).toEqual([]);
  });

  it("'Leave' is followed by 'Import paused.' alone, also when a count waited behind the question", async () => {
    const { user, texts } = await asked({ header: true });
    await user.click(screen.getByRole("button", { name: "Keep importing" }));
    await listen(5000);
    await user.click(screen.getByRole("link", { name: "Tuckaway" }));
    await act(async () => work.saves.shift()!(SAVED));
    await listen(3000);
    expect(texts.filter(Boolean)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Leave" }));
    await listen(5000);
    expect(texts.filter(Boolean)).toEqual(["Import paused."]);
  });

  it("'Keep importing' is followed by what waited, once a screen reader has landed", async () => {
    const { user, texts } = await asked();
    await act(async () => work.saves.shift()!(SAVED));
    await listen(3000);
    await user.click(screen.getByRole("button", { name: "Keep importing" }));
    await settle(1400);
    expect(texts.filter(Boolean)).toEqual([]);
    await until(() => status() !== "");
    expect(texts.filter(Boolean)).toEqual(["1 of 4 saved."]);
  });

  // The heading's paragraph says how many are saved: the count that waited would say it again.
  it.each<[string, SaveResult, string]>([
    ["signed out", { outcome: "signed_out" }, "You've been signed out"],
    ["signed in to another account", { outcome: "account_changed" }, "Import stopped"],
    ["the library is full", { outcome: "item_limit", limit: 500 }, "1 of 4 imported"],
  ])("%s while a question is open: a count that waited behind it isn't said after the heading", async (_why, stops, words) => {
    const { texts } = await asked();
    await act(async () => work.saves.shift()!(SAVED));
    await listen(3000);
    await act(async () => work.saves.shift()!(stops));
    await until(() => heading() === words);
    expect(heading()).toBe(words);
    await listen(10_000);
    expect(texts.filter(Boolean)).toEqual([]);
  });

  it("signed out while a count waits its turn, with no question open: the count isn't said after the heading", async () => {
    work.prepare = async () => ready;
    render(kept("visible", { started: begun(shots(4)) }));
    await until(() => status() === "Import started: 4 images.");
    // Behind "Import started: …", the count waits its 1.5 seconds.
    await act(async () => work.saves.shift()!(SAVED));
    await settle(300);
    const texts = heard();
    await act(async () => work.saves.shift()!({ outcome: "signed_out" }));
    await until(() => heading() === "You've been signed out");
    expect(heading()).toBe("You've been signed out");
    await listen(10_000);
    expect(texts.filter(Boolean)).toEqual([]);
  });
});

// USE-155: the record used to be written at most once a second, so what was
// saved in the second before a tab closed was missing from it.
describe("the device's record after each save (USE-155)", () => {
  const six = begun(shots(6));

  it("holds a save before the next file is sent, so a tab that closes loses at most the two on their way", async () => {
    work.prepare = async () => ready;
    render(kept("visible", { started: six }));
    await settle();
    for (let done = 1; done <= 4; done += 1) {
      expect(work.saves).toHaveLength(2);
      device.holdPuts = true;
      await act(async () => work.saves.shift()!(SAVED));
      // Not yet in the record: the lane that is free sends nothing more.
      expect(work.saves).toHaveLength(1);
      device.holdPuts = false;
      for (const put of device.waitingPuts.splice(0)) await act(async () => put());
      // No timer has run since the save.
      expect(saved(records.get(IMPORT_ID))).toBe(done);
      await act(async () => {});
      expect(work.saves).toHaveLength(2);
    }
  });

  it("goes on after 10 seconds when the device never takes the write", async () => {
    work.prepare = async () => ready;
    render(kept("visible", { started: six }));
    await settle();
    device.holdPuts = true;
    await act(async () => work.saves.shift()!(SAVED));
    await settle(9_900);
    expect(work.saves).toHaveLength(1);
    await settle(200);
    expect(work.saves).toHaveLength(2);
  });

  /** Another tab carried the import on from the record, and saved one more. */
  function anotherTabSaves(index: number) {
    const record = structuredClone(records.get(IMPORT_ID)) as { entries: { state: string }[] };
    record.entries[index].state = "saved";
    records.set(IMPORT_ID, record);
  }

  it("'Resume' first takes in what another tab saved, and never writes less than the record held", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    work.prepare = async () => ready;
    render(kept("visible", { started: six }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    await user.click(first());
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    const here = saved(records.get(IMPORT_ID));
    for (const index of [3, 4]) anotherTabSaves(index);
    const written: number[] = [];
    const set = records.set.bind(records);
    vi.spyOn(records, "set").mockImplementation((id, record) => {
      written.push(saved(record));
      return set(id, record);
    });
    await user.click(first());
    await checked();
    expect(written.length).toBeGreaterThan(0);
    expect(Math.min(...written)).toBeGreaterThanOrEqual(here + 2);
    await saveAll();
    expect(heading()).toBe("6 screenshots imported");
  });

  it("shown again, a paused import shows what another tab saved meanwhile", async () => {
    const shown = await leftWithTwoSaved({ started: six });
    for (const index of [0, 1, 2, 3]) anotherTabSaves(index);
    shown.rerender(kept("visible", { started: six }));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(document.body.textContent).toMatch(/Saved\s*4/);
  });

  it("isn't written by a save that ends once the page was taken out", async () => {
    work.prepare = async () => ready;
    const shown = render(kept("visible", { started: six }));
    await settle();
    shown.unmount();
    await settle();
    const puts = device.puts;
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle(20_000);
    expect(device.puts).toBe(puts);
    expect(saved(records.get(IMPORT_ID))).toBe(0);
  });
});

// One tab of a browser sends an account's import at a time (USE-155): it has
// the browser's lock while it sends, waits a minute, or waits for the
// connection, and no longer. The locks are made up here.
describe("the browser's lock, while an import is sent and after (USE-155)", () => {
  const six = begun(shots(6));
  let browser: FakeLocks;
  let here: FakeTab;
  let other: FakeTab;
  beforeEach(async () => {
    browser = new FakeLocks();
    here = browser.tab();
    other = browser.tab();
    Object.defineProperty(navigator, "locks", { configurable: true, value: here });
    // As the import screen leaves it for an import that starts sending.
    await sendingOf(OWNER, here).take();
    work.prepare = async () => ready;
  });
  afterEach(() => void Reflect.deleteProperty(navigator, "locks"));

  const locked = () => browser.names().length === 1;
  const otherSends = () => sendingOf(OWNER, other).take();
  const record = () => JSON.stringify([...records.values()]);
  const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const says = (target: Document | Window, type: string, fields = {}) => act(async () => void target.dispatchEvent(Object.assign(new Event(type), fields)));

  /** Six images, the first saved, then "Pause", with the two uploads under way ended. */
  async function pausedAfterOne(options: Kept = {}) {
    const shown = render(kept("visible", { started: six, ...options }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    await user().click(first());
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    expect(heading()).toBe("Import paused");
    return shown;
  }

  it("is held while it sends or waits for the connection, and let go when it has finished", async () => {
    render(kept("visible"));
    await settle();
    expect(locked()).toBe(true);
    connection(false);
    await settle();
    expect(heading()).toBe("Connection lost");
    expect(locked()).toBe(true);
    connection(true);
    await checked();
    expect(locked()).toBe(true);
    await saveAll();
    expect(heading()).toBe("3 screenshots imported");
    expect(locked()).toBe(false);
  });

  it("goes with 'Pause' only once the last write has landed", async () => {
    render(kept("visible", { started: six }));
    await settle();
    device.holdPuts = true;
    await user().click(first());
    await settle(5000);
    expect(locked()).toBe(true);
    for (const put of device.waitingPuts.splice(0)) await act(async () => put());
    await settle();
    expect(locked()).toBe(false);
  });

  it("goes 10 seconds after 'Pause' when the device never takes the last write", async () => {
    render(kept("visible", { started: six }));
    await settle();
    device.holdPuts = true;
    await user().click(first());
    await settle(9_900);
    expect(locked()).toBe(true);
    await settle(200);
    expect(locked()).toBe(false);
  });

  it.each(["hidden", "removed"])("goes when the page is %s, after its last write", async (how) => {
    const shown = render(kept("visible", { started: six }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    device.holdPuts = true;
    if (how === "hidden") shown.rerender(kept("hidden", { started: six }));
    else shown.unmount();
    await settle(1000);
    expect(locked()).toBe(true);
    for (const put of device.waitingPuts.splice(0)) await act(async () => put());
    await settle();
    expect(locked()).toBe(false);
    expect(saved(records.get(IMPORT_ID))).toBe(1);
  });

  it("stays through Strict Mode's extra clean-up, so no other tab can take it in between", async () => {
    const release = vi.spyOn(sendingOf(OWNER, here), "release");
    render(createElement(StrictMode, null, view({ started: six })));
    await settle();
    expect(release).not.toHaveBeenCalled();
    expect(work.saves).toHaveLength(2);
  });

  it("is taken by 'Resume', which then keeps other tabs from sending", async () => {
    await pausedAfterOne();
    expect(locked()).toBe(false);
    await user().click(first());
    await checked();
    expect(heading()).toBe("Importing 6 screenshots");
    expect(await otherSends()).toBe(false);
    expect(await sendingOf(OWNER, other).elsewhere()).toBe(true);
  });

  it("is taken by 'Resume' before the record is read, so what another tab saved until then stays in the next write", async () => {
    await pausedAfterOne();
    await otherSends();
    const written: number[] = [];
    const set = records.set.bind(records);
    const spy = vi.spyOn(records, "set").mockImplementation((id, record) => {
      written.push(saved(record));
      return set(id, record);
    });
    // The other tab saves its last image and lets go just as this one asks for the lock.
    const ask = here.request as (...all: unknown[]) => Promise<unknown>;
    here.request = (async (...all: unknown[]) => {
      const row = structuredClone(records.get(IMPORT_ID)) as { entries: { state: string }[] };
      for (const entry of row.entries.slice(0, 5)) entry.state = "saved";
      set(IMPORT_ID, row);
      sendingOf(OWNER, other).release();
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      return ask(...all);
    }) as FakeTab["request"];
    await user().click(first());
    await checked();
    expect(heading()).toBe("Importing 6 screenshots");
    spy.mockRestore();
    expect(written.length).toBeGreaterThan(0);
    expect(Math.min(...written)).toBe(5);
  });

  it("isn't given to 'Resume' while another tab sends: the page gives way, and nothing is sent or written", async () => {
    const gone = vi.fn();
    await pausedAfterOne({ onGone: gone });
    await otherSends();
    const before = record();
    await user().click(first());
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith(null);
    expect(work.saves).toHaveLength(0);
    expect(record()).toBe(before);
    expect(await otherSends()).toBe(true);
  });

  it("isn't given to 'Try 1 again' while another tab sends: the page gives way", async () => {
    const gone = vi.fn();
    render(kept("visible", { started: two, onGone: gone }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    for (const wait of [2000, 10_000, 0]) {
      await act(async () => work.saves.shift()!({ outcome: "server" }));
      await settle(wait);
    }
    await otherSends();
    await user().click(screen.getByRole("button", { name: "Try 1 again" }));
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith(null);
    expect(work.saves).toHaveLength(0);
  });

  it("is let go again when the checks say no, and when a hide overtakes them", async () => {
    const gone = vi.fn();
    const shown = await pausedAfterOne({ onGone: gone });
    await user().click(first());
    shown.rerender(kept("hidden", { started: six, onGone: gone }));
    await settle(1000);
    expect(locked()).toBe(false);
    shown.rerender(kept("visible", { started: six, onGone: gone }));
    await settle();
    records.clear();
    await user().click(first());
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
    expect(locked()).toBe(false);
  });

  it("'Stop import' takes it, drops the record and lets it go", async () => {
    await pausedAfterOne();
    await user().click(screen.getByRole("button", { name: "Cancel import" }));
    await user().click(screen.getByRole("button", { name: "Stop import" }));
    await settle();
    expect(heading()).toBe("3 of 6 imported");
    expect(records.size).toBe(0);
    expect(locked()).toBe(false);
  });

  it("'Stop import' on a paused import that another tab sends stops nothing, says nothing, and gives way", async () => {
    const gone = vi.fn();
    await pausedAfterOne({ onGone: gone });
    await listen(3000);
    await otherSends();
    const before = record();
    const texts = heard();
    await user().click(screen.getByRole("button", { name: "Cancel import" }));
    await user().click(screen.getByRole("button", { name: "Stop import" }));
    await listen(5000);
    expect(gone).toHaveBeenCalledExactlyOnceWith(null);
    expect(record()).toBe(before);
    expect(heading()).toBe("Import paused");
    expect(texts.filter((text) => text.startsWith("Import stopped"))).toEqual([]);
  });

  it("'Done' keeps the record while another tab sends that import", async () => {
    render(kept("visible", { started: two }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    for (const wait of [2000, 10_000, 0]) {
      await act(async () => work.saves.shift()!({ outcome: "server" }));
      await settle(wait);
    }
    await otherSends();
    await user().click(screen.getByRole("button", { name: "Done" }));
    await settle();
    expect(records.has(IMPORT_ID)).toBe(true);
  });

  it("goes at once when the browser freezes the tab, which carries on by itself when it wakes, and sends each image once", async () => {
    render(kept("visible", { started: six }));
    await settle();
    await act(async () => work.saves.shift()!(SAVED));
    await settle();
    // The last write hasn't landed: the frozen tab couldn't let go later.
    device.holdPuts = true;
    await says(document, "freeze");
    expect(locked()).toBe(false);
    device.holdPuts = false;
    for (const put of device.waitingPuts.splice(0)) await act(async () => put());
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    // Nothing more goes while it is frozen.
    expect(work.saves).toHaveLength(0);
    await says(document, "resume");
    await checked();
    expect(heading()).toBe("Importing 6 screenshots");
    expect(locked()).toBe(true);
    let sent = 3;
    while (work.saves.length > 0) {
      sent += work.saves.length;
      for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
      await settle();
    }
    expect(sent).toBe(6);
    expect(heading()).toBe("6 screenshots imported");
  });

  it("awake again after another tab took over, gives way", async () => {
    const gone = vi.fn();
    render(kept("visible", { started: six, onGone: gone }));
    await settle();
    await says(document, "freeze");
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await otherSends();
    await says(document, "resume");
    await checked();
    expect(gone).toHaveBeenCalledExactlyOnceWith(null);
    expect(work.saves).toHaveLength(0);
  });

  it("kept for 'Back' by the browser and shown again, carries on the same way; an import someone paused doesn't", async () => {
    render(kept("visible", { started: six }));
    await settle();
    await says(window, "pagehide", { persisted: true });
    expect(locked()).toBe(false);
    for (const save of work.saves.splice(0)) await act(async () => save(SAVED));
    await says(window, "pageshow", { persisted: true });
    await checked();
    expect(heading()).toBe("Importing 6 screenshots");
    await user().click(first());
    await says(document, "freeze");
    await says(document, "resume");
    await checked();
    expect(heading()).toBe("Import paused");
  });

  it("is the last word: without it no upload starts, and the import pauses", async () => {
    let finish = () => {};
    work.prepare = () => new Promise<PreparedImage>((resolve) => (finish = () => resolve(ready)));
    render(kept("visible", { started: six }));
    await settle();
    sendingOf(OWNER, here).release();
    await act(async () => finish());
    await settle();
    expect(work.saves).toHaveLength(0);
    expect(heading()).toBe("Import paused");
  });

  it("back at the front, a paused import takes in what another tab saved, and gives way once that tab ended it", async () => {
    const gone = vi.fn();
    await pausedAfterOne({ onGone: gone });
    const carried = structuredClone(records.get(IMPORT_ID)) as { entries: { state: string }[] };
    for (const entry of carried.entries.slice(0, 5)) entry.state = "saved";
    records.set(IMPORT_ID, carried);
    await says(document, "visibilitychange");
    // The counts are drawn at most every 250 ms.
    await settle(300);
    expect(screen.getByText("5 of 6 saved. Nothing more is uploaded until you resume.")).toBeTruthy();
    expect(heading()).toBe("Import paused");
    expect(gone).not.toHaveBeenCalled();
    records.clear();
    await says(document, "visibilitychange");
    await settle();
    expect(gone).toHaveBeenCalledExactlyOnceWith("ended");
  });
});
