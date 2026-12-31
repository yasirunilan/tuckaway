import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps, type MouseEventHandler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAID_AFTER_MS } from "@/components/late-alert";
import { BUSY_IMPORT_SETTING_TEXT, BUSY_IMPORT_START_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { FakeLocks, type FakeTab } from "@/lib/import/fake-locks";
import { recordOf } from "@/lib/import/manifest";
import { sendingOf } from "@/lib/import/sending";
import { entryFor, newBatch, type Entry } from "@/lib/import/state";
import { markSignedOut, SIGNED_OUT_KEY } from "@/lib/import/writer";
import type { SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { focusWhenDrawn, focusWhenGone } from "../../../../tests/focus-when-gone";
import { renderKept } from "../../../../tests/kept-page";
import { SaveProvider } from "../save-provider";
import { WhenCurrent } from "../top-bar-actions";
import { gaveWayText, ImportScreen } from "./import-screen";
import { FailureList } from "./parts";

// The import page on a page that is left and shown again (USE-149). The
// router keeps a page that is left hidden in <Activity>, and shows the same
// one again on Back, Forward or a link to it; React runs the page's effect
// clean-ups when it hides it and the effects again when it shows it. The page
// comes back as it was left while it holds the person's place: the images
// chosen, the import running, or its summary. Otherwise it reads the device's
// record again, as on arrival. The record is kept in memory here, as
// IndexedDB keeps it in a browser, so showing the page again could find it.

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push: router.push, back() {}, replace() {} }) }));
// Outside the App Router a Link has no router to talk to: a plain link, which goes nowhere in a page test.
vi.mock("next/link", () => ({
  default: ({ href, children, className, onClick }: { href: unknown; children?: ReactNode; className?: string; onClick?: MouseEventHandler<HTMLAnchorElement> }) =>
    createElement("a", { href: String(href), className, onClick: (event: Parameters<MouseEventHandler<HTMLAnchorElement>>[0]) => (event.preventDefault(), onClick?.(event)) }, children),
}));
// Asked when images are chosen; a failed read keeps the limits the page has (none here).
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn(async () => ({ ok: false, error: "failed" })) }));
// Only USE-226's tests read the setting again.
const settingsServer = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: settingsServer.get }));
// Uploading needs a server. Each upload waits until the test answers it, in the order they started.
const saves = vi.hoisted(() => [] as ((result: SaveResult) => void)[]);
vi.mock("@/lib/save/client", async (original) => ({
  ...(await original<typeof import("@/lib/save/client")>()),
  saveImage: () => new Promise<SaveResult>((resolve) => saves.push(resolve)),
}));

const records = vi.hoisted(() => new Map<string, unknown>());
// Reads the test lets finish later, as IndexedDB may take its time.
const reading = vi.hoisted(() => ({ hold: false, waiting: [] as (() => void)[] }));
// Removals the test lets finish later, as when the page is left before IndexedDB has answered.
const dropping = vi.hoisted(() => ({ hold: false, waiting: [] as (() => void)[] }));
vi.mock("@/lib/import/manifest", async (original) => {
  const real = await original<typeof import("@/lib/import/manifest")>();
  const store = {
    all: async () => {
      if (reading.hold) await new Promise<void>((resolve) => reading.waiting.push(resolve));
      return [...records.values()];
    },
    put: async (record: { importId: string }) => void records.set(record.importId, record),
    delete: async (importId: string) => {
      if (dropping.hold) await new Promise<void>((resolve) => dropping.waiting.push(resolve));
      records.delete(importId);
    },
    clear: async () => records.clear(),
  };
  // The module's own clears call its own `browserRecordStore`, not this one:
  // here they work on the same store, as in a browser (review, final round).
  const quietly = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch {
      // As the module's own: they never throw.
    }
  };
  return {
    ...real,
    browserRecordStore: () => store,
    clearOtherImportRecords: (account: string) => quietly(() => real.clearOtherAccounts(store, account)),
    clearAllImportRecords: () => quietly(() => store.clear()),
  };
});

const prepare = vi.hoisted(() => ({ answer: null as (() => Promise<PreparedImage>) | null }));
// Decoding and shrinking need a real browser. Each test says what preparing a file gives.
vi.mock("@/lib/save/prepare", () => ({ prepareImage: () => prepare.answer!() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-10T12:00:00Z");

// With a mark that shows while the tab is current, as the top bar's actions do.
const page = (mode: "visible" | "hidden") =>
  createElement(
    Activity,
    { mode } as ActivityProps,
    createElement(
      SaveProvider,
      null,
      createElement(WhenCurrent, null, createElement("span", { id: "tab-current" })),
      createElement(ImportScreen, { owner: OWNER, skipAiByDefault: false, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null }),
    ),
  );

/** Three screenshots: shots 1 to 3, or three others from `from` on. */
const shots = (from = 1) => [from, from + 1, from + 2].map((n) => new File([new Uint8Array([n, 2, 3])], `shot-${n}.png`, { type: "image/png", lastModified: n }));
const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
// Lets the page take in what it was given: a record read, a reply, a hide or a show.
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));
/** Lets the checks before an import is carried on end, and what follows them: "Checking…" stays at least 600ms. */
const checked = () => act(async () => void (await vi.advanceTimersByTimeAsync(700)));

async function leaveAndComeBack(view: ReturnType<typeof render>) {
  view.rerender(page("hidden"));
  await settle();
  view.rerender(page("visible"));
  await settle();
}

/** The import's start, answered by the server: the batch is "don't analyze", so nothing asks how reading goes. */
function serverStarts() {
  const stub = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/imports") return Response.json({ skipAi: true }, { status: 201 });
    // Asked before an import is carried on (USE-149): still signed in as this account.
    if (String(input) === "/api/session") return new Response(null, { status: 204 });
    throw new Error(`unexpected request ${String(input)}`);
  });
  vi.stubGlobal("fetch", stub);
  return stub;
}

const IMPORT_ID = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const ready: PreparedImage = { ok: true, image: { blob: new Blob([new Uint8Array([1])], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null } };
const SAVED: SaveResult = { outcome: "saved", skipAi: true };
const button = (name: string) => screen.getByRole("button", { name });
type User = ReturnType<typeof userEvent.setup>;
const status = () => document.querySelector('p[role="status"]')?.textContent ?? null;
const UNREADABLE = "An earlier import on this device couldn't be read, so it can't be carried on. The images it saved stay in Tuckaway.";
const ENDED = "Your import of 3 screenshots ended in another tab. Anything it saved stays in Tuckaway.";
const SIGNED_OUT = "Your import of 3 screenshots stopped when you signed out. Anything it saved stays in Tuckaway.";
/** The line under the paragraph, drawn, apart from the same words in the status region. */
const line = (text: string) => screen.queryByText(text, { selector: "span" });

/** Lets time pass, a little at a time, until `check` holds or 5 seconds are up: each text holds its live region 1.5 s. */
async function until(check: () => boolean) {
  for (let waited = 0; waited < 5000 && !check(); waited += 100) await settle();
}

/** Chooses the three shots and imports them; each file is ready at once and waits for its upload's answer. */
async function importShots(user: User) {
  serverStarts();
  prepare.answer = async () => ready;
  await user.upload(picker(), shots());
  await settle();
  await user.click(button("Import 3 images"));
  await settle();
}

/** Answers the oldest upload still waiting. */
async function answer(result: SaveResult) {
  await act(async () => saves.shift()!(result));
  await settle();
}

/**
 * This device's record of an import of the three shots, the first saved:
 * another tab's, or one left earlier. Started now, so it is newer than any
 * import this page started before it.
 */
function recordOfShots(from = 1, importId = IMPORT_ID) {
  const entries: Entry[] = shots(from).map((file, n) => ({ ...entryFor(file, `7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0${n}`), state: n === 0 ? "saved" : "waiting" }));
  const record = recordOf(OWNER, newBatch(importId, true, Date.now(), entries), Date.now());
  records.set(record.importId, record);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  records.clear();
  prepare.answer = null;
  saves.length = 0;
  router.push.mockClear();
  reading.hold = false;
  reading.waiting = [];
  dropping.hold = false;
  dropping.waiting = [];
  // A "Sign out" marker left by a test would stop every later test's import.
  localStorage.removeItem(SIGNED_OUT_KEY);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the import page, left and shown again", () => {
  it("keeps the images that were chosen", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    await user.upload(picker(), shots());
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();

    await leaveAndComeBack(view);
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Import 3 images" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Choose images" })).toBeNull();
  });

  it("keeps the same images chosen again to carry on the last import", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    const view = render(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");

    await leaveAndComeBack(view);
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
  });

  it("keeps a running import, shown paused with 'Resume', and never offers to continue it as the last import", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    // Each file is still being made ready: the import stays running.
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(screen.getByRole("button", { name: "Import 3 images" }));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(records.size).toBe(1);

    await leaveAndComeBack(view);
    // It never carries on by itself (the owner's decision, 11 Dec 2026).
    expect(heading()).toBe("Import paused");
    expect(button("Resume")).toBeTruthy();
    expect(screen.queryByText("Your last import didn't finish")).toBeNull();
    expect(screen.queryByText("Continue your last import")).toBeNull();
    // One import, started once.
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("keeps a finished import's summary", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    serverStarts();
    // None of the files can be imported, so the import finishes at once.
    prepare.answer = async () => ({ ok: false, cause: "unsupported_type" });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(screen.getByRole("button", { name: "Import 3 images" }));
    await settle();
    expect(heading()).toBe("Nothing was imported");

    await leaveAndComeBack(view);
    expect(heading()).toBe("Nothing was imported");
    expect(screen.getByText("None of the 3 images could be saved. They are listed below.")).toBeTruthy();
  });

  it("still reads the device's record when the page was hidden before it had", async () => {
    const view = render(page("visible"));
    // Hidden at once, before the record was read: it is read once the page is shown.
    view.rerender(page("hidden"));
    await settle();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByRole("button", { name: "Choose images" })).toBeTruthy();
  });
});

describe("the import page, shown again once it no longer holds the person's place", () => {
  it("on Start, offers to carry on an import that another tab left meanwhile, so the same images are not imported twice", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");

    view.rerender(page("hidden"));
    await settle();
    // Another tab of the same account imports the three shots and is closed after one was saved.
    recordOfShots();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");

    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
  });

  it.each([
    ["'Go to your items'", true],
    ["the browser's Back", false],
  ])("after an import a limit stopped, left by %s, offers to carry it on with the same images", async (_how, byLink) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    // The first is saved; the second meets the day's limit, which stops the import.
    await answer(SAVED);
    await answer({ outcome: "daily_limit", limit: 50, resetsAt: "2026-12-11T00:00:00Z" });
    expect(heading()).toBe("1 of 3 imported");
    expect(screen.queryByRole("button", { name: "Choose the same images" })).toBeNull();
    // The device's record stays, for another day.
    if (byLink) await user.click(screen.getByRole("link", { name: "Go to your items" }));
    expect(records.size).toBe(1);

    await leaveAndComeBack(view);
    expect(heading()).toBe("Your last import didn't finish");
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
  });

  it("after Done, opens on Start", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    serverStarts();
    // None of the files can be imported: the import finishes at once, with nothing to try again.
    prepare.answer = async () => ({ ok: false, cause: "unsupported_type" });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Nothing was imported");
    await user.click(button("Done"));
    await settle();
    expect(router.push).toHaveBeenCalledWith("/");

    await leaveAndComeBack(view);
    expect(heading()).toBe("Import screenshots");
    expect(button("Choose images")).toBeTruthy();
    expect(screen.queryByText("None of the 3 images could be saved. They are listed below.")).toBeNull();
  });

  it("after 'Go to your items' on a finished import, opens on Start", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
    await user.click(screen.getByRole("link", { name: "Go to your items" }));
    await settle();
    expect(records.size).toBe(0);

    await leaveAndComeBack(view);
    expect(heading()).toBe("Import screenshots");
    expect(button("Choose images")).toBeTruthy();
  });

  it("after 'Go to your items' that did not leave, as when it opened another tab, keeps what is chosen after 'Import more'", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    await user.click(screen.getByRole("link", { name: "Go to your items" }));
    await user.click(button("Import more"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    await user.upload(picker(), shots());
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();

    await leaveAndComeBack(view);
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(button("Import 3 images")).toBeTruthy();
  });

  it("after Done on 'This image is imported already', opens on Start", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    const view = render(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    // Only the one already saved is chosen again.
    await user.upload(picker(), shots().slice(0, 1));
    await settle();
    expect(heading()).toBe("This image is imported already");
    await user.click(button("Done"));
    await settle();
    expect(router.push).toHaveBeenCalledWith("/");

    await leaveAndComeBack(view);
    expect(heading()).toBe("Import screenshots");
    expect(button("Choose images")).toBeTruthy();
  });
});

// USE-201: "Done" goes home once this device's record of the import has
// gone. Left by then, the page doesn't move the person off the page they
// went to.
describe("Done, on a page left before the device's record has gone", () => {
  /** Done pressed, then Back to home before the record has gone; then it has. */
  async function leaveBeforeDropped(view: ReturnType<typeof render>, user: User) {
    dropping.hold = true;
    await user.click(button("Done"));
    await settle();
    expect(dropping.waiting).toHaveLength(1);
    window.history.replaceState(null, "", "/settings");
    view.rerender(page("hidden"));
    await settle();
    await act(async () => dropping.waiting.shift()!());
    await settle();
  }

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("on the summary of an import that finished: home is not opened, and the record has gone", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    window.history.replaceState(null, "", "/import");
    serverStarts();
    prepare.answer = async () => ({ ok: false, cause: "unsupported_type" });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Nothing was imported");
    await leaveBeforeDropped(view, user);
    expect(router.push).not.toHaveBeenCalled();
    expect(records.size).toBe(0);
  });

  it("on 'This image is imported already': home is not opened, and the record has gone", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    window.history.replaceState(null, "", "/import");
    recordOfShots();
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots().slice(0, 1));
    await settle();
    expect(heading()).toBe("This image is imported already");
    await leaveBeforeDropped(view, user);
    expect(router.push).not.toHaveBeenCalled();
    expect(records.size).toBe(0);
  });
});

// QA, fix round 2: two tabs of one account. The page kept in this tab holds
// images chosen or a summary; meanwhile another tab imports shots 4 to 6 and
// is closed after one was saved, leaving its record. Settings in this tab
// then says "Your last import didn't finish" and links here. Whatever the
// page shows, those images must carry that import on, never start another.
describe("the import page, after another tab left an import unfinished", () => {
  const created = (network: ReturnType<typeof serverStarts>) => network.mock.calls.filter(([input]) => String(input) === "/api/imports").length;

  it("with images chosen, carries that import on with them once shown again, and starts no other", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots(4));
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();

    view.rerender(page("hidden"));
    await settle();
    recordOfShots(4);
    view.rerender(page("visible"));
    await settle();
    // The images chosen stay, matched with that import: the one it saved is skipped.
    expect(heading()).toBe("Continue your last import");
    expect(screen.getByText("You chose 3 images. 1 was saved last time and is skipped.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));

    await user.click(button("Import 2 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(created(network)).toBe(0);
  });

  it("with images chosen that weren't in it, offers to carry it on or start a new import with them", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots(7));
    await settle();

    view.rerender(page("hidden"));
    await settle();
    recordOfShots(4);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("None of these were in your last import");
    expect(button("Start a new import")).toBeTruthy();
  });

  it("with images chosen and a record that couldn't be read, keeps them and says so", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();

    view.rerender(page("hidden"));
    await settle();
    records.set("unreadable", { account: OWNER, importId: "unreadable", entries: "not a list" });
    view.rerender(page("visible"));
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(screen.getByText("An earlier import on this device couldn't be read, so it can't be carried on. The images it saved stay in Tuckaway.").closest('[role="alert"]')).toBeTruthy();
    expect(records.size).toBe(0);
  });

  it("showing a summary, gives way to 'Your last import didn't finish', whose images then carry that import on", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
    const network = vi.mocked(fetch);
    expect(created(network)).toBe(1);

    view.rerender(page("hidden"));
    await settle();
    recordOfShots(4);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));

    await user.upload(picker(), shots(4));
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
    expect(created(network)).toBe(1);
  });

  it("showing the summary of an import whose own record is unfinished, stays as it was", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    // The first and third are saved. The second fails on our side three times, so it can be tried again.
    await answer(SAVED);
    await answer({ outcome: "server" });
    await answer(SAVED);
    for (const wait of [2000, 10_000]) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(wait)));
      await answer({ outcome: "server" });
    }
    expect(heading()).toBe("2 of 3 imported");
    expect(button("Try 1 again")).toBeTruthy();
    // The device keeps the import's record, which is unfinished: one image can still be imported.
    expect(records.size).toBe(1);

    await leaveAndComeBack(view);
    expect(heading()).toBe("2 of 3 imported");
    expect(button("Try 1 again")).toBeTruthy();
  });

  it("'Import more' reads the device's record first, as on arrival", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");

    // Left while the summary was shown: it comes back as it was.
    await leaveAndComeBack(view);
    expect(heading()).toBe("3 screenshots imported");
    // Meanwhile, with this tab still showing it, another tab leaves an import unfinished.
    recordOfShots(4);
    await user.click(button("Import more"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("'Import more' with no other import left, shows Start", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    await user.click(button("Import more"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(button("Choose images")).toBeTruthy();
    expect(records.size).toBe(0);
  });

  it("Import on Chosen carries on an import that another tab left while this one was open, and starts no other", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots(4));
    await settle();
    recordOfShots(4);
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
    expect(created(network)).toBe(0);
  });

  it("keeps a running import, shown paused, whose own record is still there", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    await importShots(user);
    expect(heading()).toBe("Importing 3 screenshots");

    view.rerender(page("hidden"));
    await settle();
    recordOfShots(4);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(button("Resume")).toBeTruthy();
  });

  it.each([
    ["'Start a new import'", false],
    ["'Discard this import'", true],
  ])("after %s, Import starts the new one, even when the old import's record comes back meanwhile", async (_how, discard) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    recordOfShots(4);
    render(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    if (discard) {
      await user.click(button("Discard this import"));
      await user.click(button("Discard"));
      await settle();
      await user.upload(picker(), shots(7));
    } else {
      await user.upload(picker(), shots(7));
      await settle();
      expect(heading()).toBe("None of these were in your last import");
      await user.click(button("Start a new import"));
    }
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(records.size).toBe(0);
    // The tab still running that import writes its record again.
    recordOfShots(4);

    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(created(network)).toBe(1);
  });

  // QA, fix round 3: a decline holds for the visit. Shown again, the page
  // offers what the record holds, as Settings does, so the images carry that
  // import on instead of starting a second one.
  it("after Done on 'This image is imported already', offers that import again once shown, when another tab wrote its record back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots().slice(0, 1));
    await settle();
    await user.click(button("Done"));
    await settle();
    expect(records.size).toBe(0);
    recordOfShots();

    await leaveAndComeBack(view);
    expect(heading()).toBe("Your last import didn't finish");
  });
});

// QA, fix round 3. Another tab of the same account is importing shots; this
// page declines that import ("Discard this import", or "Start a new import"
// for other images). The other tab writes its record back and is closed part
// of the way, so Settings says "Your last import didn't finish" and links
// here. The decline held only for that visit: shown again, the page offers
// the import, and its images carry it on rather than start a second one.
describe("the import page, after an import declined here comes back from another tab", () => {
  const created = (network: ReturnType<typeof serverStarts>) => network.mock.calls.filter(([input]) => String(input) === "/api/imports").length;

  it("after 'Discard', shown again, offers it, and its images carry it on", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    recordOfShots();
    const view = render(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    await user.click(button("Discard this import"));
    await user.click(button("Discard"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    // The other tab writes its record again, and is closed part of the way.
    recordOfShots();

    await leaveAndComeBack(view);
    expect(heading()).toBe("Your last import didn't finish");
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
    expect(created(network)).toBe(0);
  });

  it("after 'Start a new import' of other images, their summary shown again gives way to it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots(4);
    const view = render(page("visible"));
    await settle();
    serverStarts();
    prepare.answer = async () => ready;
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("None of these were in your last import");
    await user.click(button("Start a new import"));
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
    const network = vi.mocked(fetch);
    expect(created(network)).toBe(1);
    recordOfShots(4);

    await leaveAndComeBack(view);
    expect(heading()).toBe("Your last import didn't finish");
    await user.upload(picker(), shots(4));
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(created(network)).toBe(1);
  });
});

// Review, fix round 3: the summary of an import stopped with "Stop import"
// gives way as a finished import's summary does.
describe("the import page, showing the summary of an import stopped with 'Stop import'", () => {
  it("gives way to 'Your last import didn't finish' when another tab left an import unfinished meanwhile", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    await importShots(user);
    await user.click(button("Cancel import"));
    await user.click(button("Stop import"));
    await settle();
    expect(heading()).toBe("0 of 3 imported");
    expect(records.size).toBe(0);

    view.rerender(page("hidden"));
    await settle();
    recordOfShots(4);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
  });
});

// Review, fix round 3. This page holds an import: running, paused, its
// summary, or images chosen again to carry it on. Meanwhile another tab of
// the same account discards that import ("Discard this import" deletes its
// record) and imports the same shots again as a new import. Carried on here,
// the same pictures would be stored twice: it is not, and the page shows
// what the record holds, as on arrival.
describe("the import page, after another tab discarded the import it holds", () => {
  /** The id of the one import this page started, from the device's record. */
  const startedHere = () => {
    expect(records.size).toBe(1);
    return [...records.keys()][0];
  };
  const EARLIER_ID = "5e0c1b2a-3948-4d5e-9f6a-7b8c9d0e1f2a";

  it("does not carry on a running import left by Back, nor write its record back, and offers the other tab's import", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    expect(heading()).toBe("Importing 3 screenshots");
    const mine = startedHere();
    // Two lanes: shots 1 and 2 are uploading, shot 3 waits.
    expect(saves).toHaveLength(2);

    view.rerender(page("hidden"));
    await settle();
    // The two uploads finish while the page is hidden.
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    // Another tab discards it and imports the same shots again; one is saved there so far.
    records.delete(mine);
    recordOfShots();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(screen.getByText(/^1 of 3 images was saved on/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    // Under the paragraph, and said in the page's own status region.
    expect(line(ENDED)).toBeTruthy();
    await until(() => status() === ENDED);
    expect(status()).toBe(ENDED);
    // Shot 3 was not sent, and the discarded import's record did not come back.
    expect(saves).toHaveLength(0);
    expect([...records.keys()]).toEqual([IMPORT_ID]);
  });

  it("does not carry on a paused import, nor write its record back, and shows Start when nothing else is left", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    await importShots(user);
    await user.click(button("Pause"));
    await settle();
    const mine = startedHere();

    view.rerender(page("hidden"));
    await settle();
    records.delete(mine);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(button("Choose images")).toBeTruthy();
    expect(line(ENDED)).toBeTruthy();
    expect(records.size).toBe(0);
  });

  it("does not offer 'Try again' for it: the summary gives way, as on arrival", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    // The first and third are saved. The second fails on our side three times, so it can be tried again.
    await answer(SAVED);
    await answer({ outcome: "server" });
    await answer(SAVED);
    for (const wait of [2000, 10_000]) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(wait)));
      await answer({ outcome: "server" });
    }
    expect(button("Try 1 again")).toBeTruthy();
    const mine = startedHere();

    view.rerender(page("hidden"));
    await settle();
    records.delete(mine);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(screen.queryByRole("button", { name: "Try 1 again" })).toBeNull();
    expect(line(ENDED)).toBeTruthy();
    expect(records.size).toBe(0);
  });

  it("kept on 'Continue your last import', does not carry it on once shown, and offers the other tab's import", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    // An import of the three shots, left unfinished earlier.
    recordOfShots(1, EARLIER_ID);
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");

    view.rerender(page("hidden"));
    await settle();
    records.delete(EARLIER_ID);
    recordOfShots();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(screen.queryByRole("button", { name: /^Import \d/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("kept on 'Continue your last import', stays while its import is on the device, even with a newer one", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots(1, EARLIER_ID);
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();

    view.rerender(page("hidden"));
    await settle();
    recordOfShots(4);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 2 images")).toBeTruthy();
  });

  it("Import on 'Continue your last import' reads the record first, and does not carry on an import discarded meanwhile", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    prepare.answer = async () => ready;
    recordOfShots(1, EARLIER_ID);
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    // Another tab, open beside this one, discards it.
    records.delete(EARLIER_ID);

    await user.click(button("Import 2 images"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(saves).toHaveLength(0);
    expect(records.size).toBe(0);
  });
});

// QA round 4 of USE-149, adapted to the owner's decision of 11 December 2026.
// A running import is left by the browser's Back, so the router keeps the
// page, hidden, with the import paused. Frozen in the background, as a phone
// freezes a tab, the page misses "Sign out" or "Sign out everywhere" in
// another tab, which both leave the marker and then delete every import
// record, and a sign-in again there as the same account. Shown again, the
// import never carries on: the page gives way to what the record holds,
// says why, and uploads nothing.
describe("a kept import after a sign-out in another tab and a sign-in again as the same account", () => {
  it.each(["Sign out", "Sign out everywhere"])("after %s, gives way to Start, says why, and uploads nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    expect(heading()).toBe("Importing 3 screenshots");
    // Shots 1 and 2 are uploading; shot 3 waits.
    expect(saves).toHaveLength(2);

    view.rerender(page("hidden"));
    await settle();
    // The two uploads finish while the page is hidden.
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    // Another tab: the marker, then every record goes; then a sign-in again as the same account.
    markSignedOut(Date.now());
    records.clear();
    // Preparing a file takes a moment in a browser (decoding and shrinking), more than reading the record.
    prepare.answer = () => new Promise<PreparedImage>((resolve) => setTimeout(() => resolve(ready), 50));

    view.rerender(page("visible"));
    await settle();
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(line(SIGNED_OUT)).toBeTruthy();
    await until(() => status() === SIGNED_OUT);
    expect(status()).toBe(SIGNED_OUT);
    // Nothing more was sent, and no record came back.
    expect(saves).toHaveLength(0);
    expect(records.size).toBe(0);
  });
});

// Why the page gave way from a kept import (USE-149): a line under the
// paragraph, said once in the status region of the screen shown.
describe("the line that says why a kept import wasn't carried on", () => {
  /** A kept import of the three shots, shown again paused with shot 3 waiting. */
  async function keptPaused(user: User) {
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    view.rerender(page("hidden"));
    await settle();
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    return { view, mine: [...records.keys()][0] };
  }

  it("names one screenshot in the singular", () => {
    expect(gaveWayText({ why: "ended", total: 1 })).toBe("Your import of 1 screenshot ended in another tab. Anything it saved stays in Tuckaway.");
    expect(gaveWayText({ why: "signed_out", total: 1_000 })).toBe("Your import of 1,000 screenshots stopped when you signed out. Anything it saved stays in Tuckaway.");
  });

  it("after Resume finds the record gone, shows it on 'Your last import didn't finish' when another tab left one", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { mine } = await keptPaused(user);
    records.delete(mine);
    recordOfShots(4);
    await user.click(button("Resume"));
    await checked();
    expect(heading()).toBe("Your last import didn't finish");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(line(ENDED)).toBeTruthy();
    await until(() => status() === ENDED);
    expect(status()).toBe(ENDED);
    expect(saves).toHaveLength(0);
  });

  it("after Resume finds the record can't be read, shows that line on Start, in the alert region and not in status", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { mine } = await keptPaused(user);
    records.set(mine, { importId: mine, account: OWNER, entries: "not a list" });
    await user.click(button("Resume"));
    await checked();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByText(UNREADABLE).closest('[role="alert"]')).toBeTruthy();
    await settle();
    expect(status()).toBe("");
    // The import page's read deleted it, and said so.
    expect(records.size).toBe(0);
    expect(saves).toHaveLength(0);
  });

  // The coordinator's decision for USE-149's last round: with nowhere
  // reliable to keep the record, Resume skips only the record check.
  it("after Resume when this device can't read its records now, carries on after the sign-out and session checks", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await keptPaused(user);
    const manifest = await import("@/lib/import/manifest");
    const none = vi.spyOn(manifest, "browserRecordStore").mockReturnValue(null);
    const asked = vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/session").length;
    await user.click(button("Resume"));
    await checked();
    none.mockRestore();
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/session").length).toBe(asked + 1);
    expect(heading()).toBe("Importing 3 screenshots");
    expect(screen.queryByText(UNREADABLE)).toBeNull();
    // Shot 3, which waited, is on its way.
    expect(saves).toHaveLength(1);
  });

  it("goes when images are chosen", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { mine } = await keptPaused(user);
    records.delete(mine);
    await user.click(button("Resume"));
    await until(() => status() === ENDED);
    await user.upload(picker(), shots(4));
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(line(ENDED)).toBeNull();
    expect(status()).toBe("");
  });

  it("goes when the page is left, and is not drawn again when it is shown", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { view, mine } = await keptPaused(user);
    records.delete(mine);
    await user.click(button("Resume"));
    await checked();
    expect(line(ENDED)).toBeTruthy();
    view.rerender(page("hidden"));
    await settle();
    // Drawn as it was left, for the moment the record is read again: without the line.
    act(() => view.rerender(page("visible")));
    expect(line(ENDED)).toBeNull();
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(line(ENDED)).toBeNull();
    await settle();
    expect(status()).toBe("");
  });

  it("goes when the page is left before it could be drawn", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { view } = await keptPaused(user);
    // "Sign out" in another tab: its marker, then every record goes.
    markSignedOut(Date.now());
    records.clear();
    // The read as on arrival, after the page gave way, takes its time.
    reading.hold = true;
    await user.click(button("Resume"));
    await settle();
    expect(reading.waiting.length).toBeGreaterThan(0);
    view.rerender(page("hidden"));
    await settle();
    reading.hold = false;
    for (const read of reading.waiting.splice(0)) read();
    await settle();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(line(SIGNED_OUT)).toBeNull();
  });
});

// Review, round 3: a record that can't be read is deleted only by a read
// after which the page says so (docs/DESIGN.md, "A record that can't be read").
describe("the import page, with a record that can't be read", () => {
  const unreadable = () => records.set("unreadable", { account: OWNER, importId: "unreadable", entries: "not a list" });

  it("found by the read before Import on Chosen, starts nothing and says so; the next press starts the import", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    unreadable();
    await user.click(button("Import 3 images"));
    await settle();
    expect(network).not.toHaveBeenCalled();
    expect(screen.getByText(UNREADABLE).closest('[role="alert"]')).toBeTruthy();
    expect(records.size).toBe(0);
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("shows on 'Your last import didn't finish' and on 'Continue your last import'", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    unreadable();
    render(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    expect(records.size).toBe(1);
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
  });

  it("is left by a summary shown again, for the import page's next read, which says so", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
    view.rerender(page("hidden"));
    await settle();
    unreadable();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("3 screenshots imported");
    expect(records.has("unreadable")).toBe(true);
    await user.click(button("Import more"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    expect(records.has("unreadable")).toBe(false);
  });

  // QA's mutation IS10: a read that a hide cut short is dropped. Applied
  // while hidden, it would turn the summary into another screen, whose read
  // as on arrival then deletes the record that can't be read.
  it("is still left by a summary whose read a hide cut short: that read is dropped, and the next is a summary's", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
    view.rerender(page("hidden"));
    await settle();
    // Another tab leaves an import of other shots unfinished, beside a record that can't be read.
    recordOfShots(4);
    unreadable();
    reading.hold = true;
    view.rerender(page("visible"));
    await settle();
    expect(reading.waiting.length).toBeGreaterThan(0);
    // Hidden again while that read waits; it ends while the page is hidden.
    view.rerender(page("hidden"));
    await settle();
    reading.hold = false;
    for (const read of reading.waiting.splice(0)) read();
    await settle();
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(screen.queryByText(UNREADABLE)).toBeNull();
    expect(records.has("unreadable")).toBe(true);
  });

  it.each([
    ["doesn't parse", false],
    ["can't be read at all", true],
  ])("as the record of the import 'Continue your last import' would carry on (it %s), fails its check, and the page says so", async (_how, noStore) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    prepare.answer = async () => ready;
    recordOfShots();
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    const manifest = await import("@/lib/import/manifest");
    const none = noStore ? vi.spyOn(manifest, "browserRecordStore").mockReturnValue(null) : null;
    if (!noStore) records.set(IMPORT_ID, { importId: IMPORT_ID, account: OWNER, entries: "not a list" });
    await user.click(button("Import 2 images"));
    await settle();
    none?.mockRestore();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    expect(saves).toHaveLength(0);
  });

  it.each([
    ["doesn't parse", false],
    ["can't be read at all", true],
  ])("as the record of images chosen again on a kept page (it %s), gives way when shown, and says so", async (_how, noStore) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    view.rerender(page("hidden"));
    await settle();
    const manifest = await import("@/lib/import/manifest");
    const none = noStore ? vi.spyOn(manifest, "browserRecordStore").mockReturnValue(null) : null;
    if (!noStore) records.set(IMPORT_ID, { importId: IMPORT_ID, account: OWNER, entries: "not a list" });
    view.rerender(page("visible"));
    await settle();
    none?.mockRestore();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    if (!noStore) expect(records.size).toBe(0);
  });
});

// Review, round 4: "Import more" reads the record as on arrival, so an import
// declined earlier on this page, whose record another tab wrote back, is
// offered, and its images carry it on rather than start a second import.
describe("the import page, after 'Import more'", () => {
  it("offers an import declined earlier on this page, when another tab wrote its record back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    // Another tab is running an import of shots 1 to 3.
    recordOfShots();
    render(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    serverStarts();
    prepare.answer = async () => ready;
    await user.upload(picker(), shots(7));
    await settle();
    await user.click(button("Start a new import"));
    await settle();
    // That tab, still running, writes its record back.
    recordOfShots();
    await user.click(button("Import 3 images"));
    await settle();
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");

    await user.click(button("Import more"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
  });
});

// The import page keeps these as they were left: no record is read for them.
describe("the import page, shown again on an import it can't carry on", () => {
  it("keeps the summary of an import stopped with 'Stop import' while uploads were under way", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    expect(saves).toHaveLength(2);
    await user.click(button("Cancel import"));
    await user.click(button("Stop import"));
    await settle();
    // The two uploads finish; shot 3 never goes.
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    await settle();
    await settle();
    expect(heading()).toBe("2 of 3 imported");

    await leaveAndComeBack(view);
    expect(heading()).toBe("2 of 3 imported");
  });

  it("keeps 'Import stopped' and 'Reload' when the tab is signed in to another account", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "account_changed" }, { status: 409 })),
    );
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    expect(document.getElementById("tab-current")).not.toBeNull();
    const before = screen.getByRole("heading", { level: 1 });
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Import stopped");
    // Read once, from a new heading that its paragraph describes: no alert says it again (USE-253).
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(before.isConnected).toBe(false);
    expect(document.activeElement).toBe(h1);
    expect(document.getElementById(h1.getAttribute("aria-describedby")!)?.textContent).toMatch(/^This tab is signed in to a different account now\. Nothing more was uploaded\./);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    // The whole tab is out of date (USE-172), so home brings back what isn't saved before any reload.
    expect(document.getElementById("tab-current")).toBeNull();
    // The other account's page cleared this account's records, and left one of its own.
    recordOfShots();
    await leaveAndComeBack(view);
    expect(heading()).toBe("Import stopped");
    // Nothing added on home waits, so it loads the page again.
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    await user.click(button("Reload"));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("the import page in development's Strict Mode, which runs effects twice", () => {
  it("does not pause an import that has just started: arrival is not a return", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    serverStarts();
    prepare.answer = async () => ready;
    render(createElement(StrictMode, null, page("visible")));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(saves).toHaveLength(2);
    for (let n = 0; n < 3; n += 1) await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
  });
});

describe("the import page's focus when shown again", () => {
  /** Hidden and shown with focus on the page itself, as a browser leaves it once the focused control is hidden. */
  async function leaveAndComeBackFromTheBody(view: ReturnType<typeof render>) {
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(document.activeElement).toBe(document.body);
    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    await leaveAndComeBack(view);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(document.activeElement).toBe(h1);
    // Moved there by the page, without scrolling it, as on arrival.
    expect(focused.mock.contexts.at(-1)).toBe(h1);
    expect(focused.mock.lastCall).toEqual([{ preventScroll: true }]);
    focused.mockRestore();
  }

  it("goes to the heading on Start", async () => {
    const view = render(page("visible"));
    await settle();
    await leaveAndComeBackFromTheBody(view);
    expect(heading()).toBe("Import screenshots");
  });

  it("goes to the heading with images chosen", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await leaveAndComeBackFromTheBody(view);
    expect(screen.getByText("3 images chosen")).toBeTruthy();
  });

  it("goes to the heading of a kept import, shown paused", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    serverStarts();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    await leaveAndComeBackFromTheBody(view);
    expect(heading()).toBe("Import paused");
  });

  it("goes to the heading of a finished import's summary", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    serverStarts();
    prepare.answer = async () => ({ ok: false, cause: "unsupported_type" });
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    await leaveAndComeBackFromTheBody(view);
    expect(heading()).toBe("Nothing was imported");
  });
});

// QA, final round of USE-149: the page is left while "Import 3 images" waits for the server to create the import.
// The batch view is drawn into the hidden page, and its effects first run when the page is shown again, as if it
// had just arrived. The owner's decision: a kept import never carries on by itself when shown again, and nothing is
// uploaded until Resume's checks pass.
describe("QA: the page left while Import waits for the server to create the import", () => {
  async function leftWhileStarting() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    prepare.answer = async () => ready;
    let create: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/imports") return new Promise<Response>((resolve) => (create = resolve));
        if (String(input) === "/api/session") return new Response(null, { status: 204 });
        throw new Error(`unexpected request ${String(input)}`);
      }),
    );
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(screen.getByRole("button", { name: "Starting…" })).toBeTruthy();
    // Left while "Starting…"; the server creates the import meanwhile.
    view.rerender(page("hidden"));
    await settle();
    await act(async () => create(Response.json({ skipAi: true }, { status: 201 })));
    await settle();
    expect(saves).toHaveLength(0);
    return view;
  }

  it("uploads nothing when shown again, and shows the import paused with Resume", async () => {
    const view = await leftWhileStarting();
    view.rerender(page("visible"));
    await settle();
    expect(saves).toHaveLength(0);
    expect(heading()).toBe("Import paused");
  });

  it("after Sign out in another tab while hidden (and a sign-in again as the same account), uploads nothing when shown again", async () => {
    const view = await leftWhileStarting();
    markSignedOut(Date.now());
    await settle();
    view.rerender(page("visible"));
    await settle();
    expect(saves).toHaveLength(0);
  });
});

// The upload gate (USE-149): Import opens it only when the page is still
// shown when the server creates the import, and has stayed shown since the
// press. Otherwise the import starts paused and waits for "Resume".
describe("the upload gate, opened by Import", () => {
  /** The server creates the import when the test says so; the session check says this account. */
  function serverCreatesLater() {
    let create: (response: Response) => void = () => {};
    const stub = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/imports") return new Promise<Response>((resolve) => (create = resolve));
      if (String(input) === "/api/session") return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${String(input)}`);
    });
    vi.stubGlobal("fetch", stub);
    return {
      answer: () => create(Response.json({ skipAi: true }, { status: 201 })),
      sessions: () => stub.mock.calls.filter(([input]) => String(input) === "/api/session").length,
    };
  }

  /** Chooses the three shots and presses Import; the server hasn't answered. */
  async function pressed(user: User) {
    const server = serverCreatesLater();
    prepare.answer = async () => ready;
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(button("Starting…")).toBeTruthy();
    return { view, server };
  }

  it("answered while the page is shown, starts sending at once", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { server } = await pressed(user);
    await act(async () => server.answer());
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(saves).toHaveLength(2);
  });

  it("answered while hidden, starts paused: shown again it says so and writes nothing, and Resume carries it on after its checks, one item per image", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { view, server } = await pressed(user);
    view.rerender(page("hidden"));
    await settle();
    await act(async () => server.answer());
    await settle();
    // Drawn paused into the hidden page, so it never shows "Importing" while nothing is sent.
    expect(document.querySelector("h1")?.textContent).toBe("Import paused");
    act(() => view.rerender(page("visible")));
    expect(heading()).toBe("Import paused");
    await settle();
    expect(heading()).toBe("Import paused");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    await until(() => status() === "Import paused.");
    expect(status()).toBe("Import paused.");
    expect(saves).toHaveLength(0);
    expect(records.size).toBe(0);

    await user.click(button("Resume"));
    await checked();
    expect(server.sessions()).toBe(1);
    expect(heading()).toBe("Importing 3 screenshots");
    expect(records.size).toBe(1);
    let sent = 0;
    while (saves.length > 0) {
      sent += 1;
      await answer(SAVED);
    }
    expect(sent).toBe(3);
    expect(heading()).toBe("3 screenshots imported");
  });

  it("hidden and shown again before the server answered, still starts paused: any hide closes the gate", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { view, server } = await pressed(user);
    await leaveAndComeBack(view);
    await act(async () => server.answer());
    await settle();
    expect(heading()).toBe("Import paused");
    expect(saves).toHaveLength(0);
  });

  it("hidden as the server answered, before the import was first drawn, starts nothing when shown", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { view, server } = await pressed(user);
    const uuids = vi.spyOn(crypto, "randomUUID");
    await act(async () => {
      server.answer();
      // The page makes the import's entries once the server has answered, then
      // draws it: the page is hidden in the same moment, before its first effect.
      for (let turn = 0; turn < 50 && uuids.mock.calls.length < 3; turn += 1) await vi.advanceTimersByTimeAsync(0);
      view.rerender(page("hidden"));
    });
    await settle();
    uuids.mockRestore();
    // The import was drawn, sending, into the hidden page.
    expect(document.querySelector("h1")?.textContent).toBe("Importing 3 screenshots");
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(saves).toHaveLength(0);
  });

  it("after a sign-out on this device while the server answered, uploads nothing and gives way, saying why", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { server } = await pressed(user);
    // Another tab: "Sign out", then a sign-in again as the same account, so the server still creates the import.
    markSignedOut(Date.now());
    // The answer comes a moment after the sign-out.
    await settle();
    await act(async () => server.answer());
    await settle();
    expect(saves).toHaveLength(0);
    expect(heading()).toBe("Import screenshots");
    expect(line(SIGNED_OUT)).toBeTruthy();
  });

  it("closes on a running import when the server turns an upload away after this device signed out: the page says the import stopped then", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(page("visible"));
    await settle();
    await importShots(user);
    const headings: (string | undefined)[] = [];
    const seen = new MutationObserver(() => headings.push(document.querySelector("h1")?.textContent));
    seen.observe(document.body, { childList: true, characterData: true, subtree: true });
    markSignedOut(Date.now());
    records.clear();
    // Both uploads under way are refused, before the gate is asked again.
    for (const save of saves.splice(0)) await act(async () => save({ outcome: "signed_out" }));
    await settle();
    seen.disconnect();
    expect(heading()).toBe("Import screenshots");
    expect(line(SIGNED_OUT)).toBeTruthy();
    expect(headings).not.toContain("You've been signed out");
    await until(() => status() === SIGNED_OUT);
    expect(status()).toBe(SIGNED_OUT);
    // Focus goes to the heading, as when the checks fail.
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(saves).toHaveLength(0);
    expect(records.size).toBe(0);
  });

  it("closes on a running import when this device signs out: the next upload doesn't start, and the page says why", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(page("visible"));
    await settle();
    await importShots(user);
    expect(saves).toHaveLength(2);
    markSignedOut(Date.now());
    records.clear();
    await answer(SAVED);
    expect(heading()).toBe("Import screenshots");
    expect(line(SIGNED_OUT)).toBeTruthy();
    await until(() => status() === SIGNED_OUT);
    expect(status()).toBe(SIGNED_OUT);
    // The other upload under way ends; nothing starts after it, and no record comes back.
    await answer(SAVED);
    expect(saves).toHaveLength(0);
    expect(records.size).toBe(0);
  });
});

// QA and review, gate round of USE-149: "Continue your last import" drawn
// paused into a hidden page. Unlike a new import drawn hidden, it has a
// record, the one it carries on: read when the page is shown, and at Resume.
describe("'Continue your last import', left before its record was read", () => {
  const EARLIER = "5e0c1b2a-3948-4d5e-9f6a-7b8c9d0e1f2a";
  const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

  /** Shot 1 of the earlier import is saved; Import is pressed, and its record is still being read. */
  async function pressed(user: User) {
    prepare.answer = async () => ready;
    serverStarts();
    recordOfShots(1, EARLIER);
    const view = render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    reading.hold = true;
    await user.click(button("Import 2 images"));
    await settle();
    expect(reading.waiting).toHaveLength(1);
    return view;
  }
  async function readAnswers() {
    reading.hold = false;
    for (const read of reading.waiting.splice(0)) read();
    await settle();
  }
  /** Drawn paused into the hidden page, with nothing written yet. */
  async function drawnHidden(user: User) {
    const view = await pressed(user);
    view.rerender(page("hidden"));
    await settle();
    await readAnswers();
    expect(document.querySelector("h1")?.textContent).toBe("Import paused");
    return view;
  }

  it("with its record still there, shows paused, and Resume carries it on", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawnHidden(user);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(saves).toHaveLength(0);
    await user.click(button("Resume"));
    await checked();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(saves).toHaveLength(2);
  });

  it("hidden and shown again before the read answered, still starts paused: any hide closes the gate", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await pressed(user);
    view.rerender(page("hidden"));
    await settle();
    view.rerender(page("visible"));
    await settle();
    await readAnswers();
    await settle();
    expect(heading()).toBe("Import paused");
    expect(button("Resume")).toBeTruthy();
    expect(saves).toHaveLength(0);
  });

  it("shown again after another tab discarded it and imported the same images again, gives way: nothing is uploaded or written back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawnHidden(user);
    records.delete(EARLIER);
    recordOfShots(1, OTHER);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    expect(line(ENDED)).toBeTruthy();
    await checked();
    expect(saves).toHaveLength(0);
    expect([...records.keys()]).toEqual([OTHER]);
  });

  it("Resume after another tab finished it while the page was shown paused, gives way: nothing is uploaded or written back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawnHidden(user);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    records.delete(EARLIER);
    await user.click(button("Resume"));
    await checked();
    expect(heading()).toBe("Import screenshots");
    expect(line(ENDED)).toBeTruthy();
    expect(saves).toHaveLength(0);
    expect(records.size).toBe(0);
  });
});

// Review, final round of USE-149: a browser with no IndexedDB, as in a private
// window in some browsers. The record can't tell whether another tab ended
// the import, so Resume skips only that check (the coordinator's decision).
describe("on a device that can't keep records, a page never left", () => {
  beforeEach(async () => {
    const manifest = await import("@/lib/import/manifest");
    vi.spyOn(manifest, "browserRecordStore").mockReturnValue(null);
    serverStarts();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const imports = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input) === "/api/imports").length;

  it("Pause then Resume carries the import on, and nothing is imported twice", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    prepare.answer = async () => ready;
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    // Shots 1 and 2 are saved; shot 3 is on its way when the person presses Pause.
    for (const upload of saves.splice(0)) await act(async () => upload(SAVED));
    await settle();
    await user.click(button("Pause"));
    await settle();
    for (const upload of saves.splice(0)) await act(async () => upload(SAVED));
    await settle();
    expect(heading()).toBe("Import paused");
    await user.click(button("Resume"));
    await checked();
    await settle();
    expect(heading()).toBe("3 screenshots imported");
    expect(screen.queryByText(UNREADABLE)).toBeNull();
    expect(imports()).toBe(1);
    expect(saves).toHaveLength(0);
  });

  it("Pause then Resume, with shots still to send, carries the import on", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    prepare.answer = async () => ready;
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    await user.click(button("Pause"));
    await settle();
    expect(heading()).toBe("Import paused");
    await user.click(button("Resume"));
    await checked();
    await settle();
    const shown = document.body.textContent;
    expect(heading(), shown ?? "").toBe("Importing 3 screenshots");
  });

  it("'Connection lost' carries on by itself when the connection comes back", async () => {
    prepare.answer = async () => ready;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    for (const upload of saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();
    expect(heading()).toBe("Connection lost");
    expect(screen.getByText(/The import carries on by itself when you're back online\./)).toBeTruthy();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("online")));
    await checked();
    await settle();
    const shown = document.body.textContent;
    expect(heading(), shown ?? "").toBe("Importing 3 screenshots");
  });

  it("'Try now' and 'Try 1 again' carry the import on too", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    prepare.answer = async () => ready;
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    for (const upload of saves.splice(0)) await act(async () => upload({ outcome: "failed" }));
    await settle();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    await user.click(button("Try now"));
    await checked();
    expect(heading()).toBe("Importing 3 screenshots");
    // Shot 1 is saved; shot 2 fails on our side three times; shot 3 is saved.
    await answer(SAVED);
    await answer({ outcome: "server" });
    await answer(SAVED);
    for (const wait of [2000, 10_000]) {
      await act(async () => void (await vi.advanceTimersByTimeAsync(wait)));
      await answer({ outcome: "server" });
    }
    expect(heading()).toBe("2 of 3 imported");
    await user.click(button("Try 1 again"));
    await checked();
    expect(saves).toHaveLength(1);
    await answer(SAVED);
    expect(heading()).toBe("3 screenshots imported");
  });
});

// Review, final round of USE-149: on a shared computer, a kept import page of
// one account gives way after a sign-out, with another account signed in now.
describe("a kept import page of one account, after another account signed in on this device", () => {
  const BOB = "33333333-3333-4333-8333-333333333333";
  const BOB_IMPORT = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

  it("gives way without deleting the record of the account signed in now", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    expect(heading()).toBe("Importing 3 screenshots");
    view.rerender(page("hidden"));
    await settle();
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    // Another tab: "Sign out" (marker, every record goes), then Bob signs in and leaves an import unfinished.
    markSignedOut(Date.now());
    records.clear();
    const entries: Entry[] = shots(7).map((file, n) => ({ ...entryFor(file, `5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8${n}`), state: n === 0 ? "saved" : "waiting" }));
    const bobs = recordOf(BOB, newBatch(BOB_IMPORT, true, Date.now(), entries), Date.now());
    records.set(bobs.importId, bobs);
    // This tab, still drawn for the first account, is shown again by Forward.
    view.rerender(page("visible"));
    await settle();
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(records.has(BOB_IMPORT)).toBe(true);
  });

  it("gives way without deleting it when no sign-out left a marker, as after a session that expired", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = render(page("visible"));
    await settle();
    await importShots(user);
    view.rerender(page("hidden"));
    await settle();
    for (const save of saves.splice(0)) await act(async () => save(SAVED));
    await settle();
    // Another tab: Bob signs in, his home deletes every other account's record, and he leaves an import unfinished.
    records.clear();
    const entries: Entry[] = shots(7).map((file, n) => ({ ...entryFor(file, `5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8${n}`), state: n === 0 ? "saved" : "waiting" }));
    records.set(BOB_IMPORT, recordOf(BOB, newBatch(BOB_IMPORT, true, Date.now(), entries), Date.now()));
    view.rerender(page("visible"));
    await settle();
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(line(ENDED)).toBeTruthy();
    expect(records.has(BOB_IMPORT)).toBe(true);
  });

  it("drawn after that sign-out, deletes the other account's record, as any page drawn for an account does", async () => {
    const entries: Entry[] = shots(7).map((file, n) => ({ ...entryFor(file, `5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8${n}`), state: n === 0 ? "saved" : "waiting" }));
    markSignedOut(Date.now() - 1000);
    records.set(BOB_IMPORT, recordOf(BOB, newBatch(BOB_IMPORT, true, Date.now(), entries), Date.now()));
    render(page("visible"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(records.has(BOB_IMPORT)).toBe(false);
  });
});

// USE-226, docs/DESIGN.md "Tuckaway is busy in the other places": starting an
// import (B34) and reading the setting for new items (B35). The busy answer
// shows the Notice look, never `danger`; a plain 503 keeps today's words.
describe("the import page while Tuckaway is busy (USE-226)", () => {
  function busyLine(words: string) {
    const line = screen.getByText(words).closest("p")!;
    expect(line.className).toContain("text-pending");
    expect(line.className).not.toContain("text-danger");
    // It fades in as the failure line in its place does (look A's moment 14).
    expect(line.hasAttribute("data-fade-in")).toBe(true);
    expect(line.closest('[role="alert"]')).not.toBeNull();
  }

  it("Import: B34 under the chosen images, which stay chosen; a plain 503 keeps today's words, and too many imports has its own", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let start = () => sessionBusyResponse();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/imports") return start();
        if (String(input) === "/api/session") return new Response(null, { status: 204 });
        throw new Error(`unexpected request ${String(input)}`);
      }),
    );
    prepare.answer = async () => ready;
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    busyLine(BUSY_IMPORT_START_TEXT);
    expect(button("Import 3 images")).toBeTruthy();
    expect(saves).toHaveLength(0);

    start = () => Response.json({ error: "unavailable" }, { status: 503 });
    await user.click(button("Import 3 images"));
    await settle();
    expect(screen.queryByText(BUSY_IMPORT_START_TEXT)).toBeNull();
    expect(screen.getByText("Couldn't start the import. Check your connection and try again.").closest('[role="alert"]')).not.toBeNull();
    expect(button("Import 3 images")).toBeTruthy();

    // USE-395: too many started. Nothing is imported, and the images stay chosen.
    start = () => Response.json({ error: "import_limit" }, { status: 429 });
    await user.click(button("Import 3 images"));
    await settle();
    const line = screen.getByText("Couldn't start the import. Too many were started in the last 8 days. Try again in about a week.").closest("p")!;
    expect(line.className).toContain("text-danger");
    expect(line.closest('[role="alert"]')!.textContent).toBe(line.textContent);
    expect(button("Import 3 images")).toBeTruthy();
    expect(saves).toHaveLength(0);
  });

  it("the setting for new items: B35 in place of the choice, with Try again; another failure keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const check = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", check);
    // Inside the shared state of saves, as the app's layout draws every page since USE-172.
    render(createElement(SaveProvider, null, createElement(ImportScreen, { owner: OWNER, skipAiByDefault: null, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null })));
    await settle();
    settingsServer.get.mockRejectedValue(new Error("session_busy"));
    await user.click(button("Try again"));
    await settle();
    busyLine(BUSY_IMPORT_SETTING_TEXT);
    // Known for certain from the action's answer: the session check isn't asked.
    expect(check.mock.calls.filter(([input]) => String(input) === "/api/session")).toHaveLength(0);

    settingsServer.get.mockRejectedValue(new Error("An unexpected response was received from the server."));
    await user.click(button("Try again"));
    await settle();
    expect(screen.queryByText(BUSY_IMPORT_SETTING_TEXT)).toBeNull();
    expect(screen.getByText("Couldn't load your setting for new items. Check your connection and try again.").closest('[role="alert"]')).not.toBeNull();
  });
});

// USE-250, docs/DESIGN.md, Components: "Try again" for the setting stays,
// marked busy, while the setting is read. What takes its place then takes
// focus too, in the same task, unless focus was moved elsewhere meanwhile.
describe('"Try again" for the setting for new items, and where focus goes (USE-250)', () => {
  const SIGNED_OUT = "You've been signed out. Sign in again to continue.";

  /** Pressed, with the setting's answer waiting for the test. */
  async function pressed() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let answer!: (result: unknown) => void;
    settingsServer.get.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    render(createElement(SaveProvider, null, createElement(ImportScreen, { owner: OWNER, skipAiByDefault: null, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null })));
    await settle();
    const tryAgain = button("Try again");
    await user.click(tryAgain);
    expect(document.activeElement).toBe(tryAgain);
    expect(tryAgain.getAttribute("aria-disabled")).toBe("true");
    return { tryAgain, answer: (result: unknown) => () => answer(result) };
  }

  it("goes to the switch, in the task that draws it", async () => {
    const { tryAgain, answer } = await pressed();
    const focused = await focusWhenGone(tryAgain, answer({ ok: true, value: false }));
    expect(focused).toBe(screen.getByRole("switch"));
    expect(document.activeElement).toBe(screen.getByRole("switch"));
  });

  it('goes to "Sign in again" when signed out, outside the alert', async () => {
    const { tryAgain, answer } = await pressed();
    const focused = await focusWhenGone(tryAgain, answer({ ok: false, error: "signed_out" }));
    const link = screen.getByRole("link", { name: "Sign in again" });
    expect(focused).toBe(link);
    expect(document.activeElement).toBe(link);
    // The line above it isn't an alert: it is said 2 seconds later, once a screen reader has landed on the link (USE-392).
    expect(screen.getByText(SIGNED_OUT).closest('[role="alert"]')).toBeNull();
    const said = () => screen.getByRole("alert").textContent;
    const pass = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 100) await settle();
    };
    await pass(1_800);
    expect(said()).toBe("");
    await pass(300);
    expect(said()).toBe(SIGNED_OUT);
    await pass(1_500);
    expect(said()).toBe("");
  });

  it.each(["failed", "session_busy"])("stays on it after another answer that reads nothing: %s", async (error) => {
    const { tryAgain, answer } = await pressed();
    act(answer({ ok: false, error }));
    await settle();
    expect(button("Try again")).toBe(tryAgain);
    expect(tryAgain.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(tryAgain);
  });

  it.each([
    ["the setting", { ok: true, value: false }],
    ["signed out", { ok: false, error: "signed_out" }],
  ])("stays where it was moved while it read, when the answer is %s", async (_name, result) => {
    const { tryAgain, answer } = await pressed();
    // The page has no other control yet: this one stands for the top bar's "Back".
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      act(() => elsewhere.focus());
      const focused = await focusWhenGone(tryAgain, answer(result));
      expect(focused).toBe(elsewhere);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });
});

// USE-251, docs/DESIGN.md, Accessibility checks: focus moves in the task that
// draws the change. The button that was pressed goes with that task, or the
// page it was on does, so a moment later is a moment on the page itself.
describe("the import page moves focus in the task that draws the change (USE-251)", () => {
  const h1 = () => screen.getByRole("heading", { level: 1 });
  const setUp = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  /** Whether the page is shown, as the router shows and hides it. */
  const shown = () => document.querySelector<HTMLElement>("#tab-current")!.style.display !== "none";

  /** The page as it was left, shown again. */
  async function shownAgain(show: ReturnType<typeof renderKept>) {
    act(() => show("hidden"));
    await settle();
    expect(shown()).toBe(false);
    // As a browser leaves it once the control that led away is hidden.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    return focusWhenDrawn(shown, () => show("visible"));
  }

  async function chosen(user: User) {
    const show = renderKept(page);
    await settle();
    await user.upload(picker(), shots());
    await settle();
    return show;
  }

  it("to the import's heading, as Import 3 images goes", async () => {
    const user = setUp();
    let start!: () => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (start = () => resolve(Response.json({ skipAi: true }, { status: 201 }))))));
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    await chosen(user);
    await user.click(button("Import 3 images"));
    await settle();
    const pressed = button("Starting…");
    expect(document.activeElement).toBe(pressed);
    const focused = await focusWhenGone(pressed, start);
    expect(focused).toBe(h1());
    expect(heading()).toBe("Importing 3 screenshots");
    expect(document.activeElement).toBe(focused);
  });

  it("to the heading of another tab's import, as Import 3 images goes", async () => {
    const user = setUp();
    const network = serverStarts();
    await chosen(user);
    recordOfShots();
    reading.hold = true;
    await user.click(button("Import 3 images"));
    await settle();
    const pressed = button("Starting…");
    const focused = await focusWhenGone(pressed, () => reading.waiting.splice(0).forEach((read) => read()));
    expect(heading()).toBe("Continue your last import");
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
    expect(network).not.toHaveBeenCalled();
  });

  it("to the heading, as Import more goes, and it stays there once the device's record is read", async () => {
    const user = setUp();
    prepare.answer = async () => ready;
    render(page("visible"));
    await settle();
    await importShots(user);
    for (let n = 0; n < 3; n++) await answer(SAVED);
    const more = button("Import more");
    act(() => more.focus());
    dropping.hold = true;
    reading.hold = true;
    act(() => more.click());
    await settle();
    expect(more.isConnected).toBe(true);
    const focused = await focusWhenGone(more, () => dropping.waiting.splice(0).forEach((drop) => drop()));
    expect(heading()).toBe("Import screenshots");
    expect(focused).toBe(h1());
    // The button that chooses images comes once the record is read.
    expect(screen.queryByRole("button", { name: "Choose images" })).toBeNull();
    await act(async () => reading.waiting.splice(0).forEach((read) => read()));
    await settle();
    expect(button("Choose images")).toBeTruthy();
    expect(document.activeElement).toBe(h1());
  });

  it("to the heading, shown again on Start", async () => {
    const show = renderKept(page);
    await settle();
    expect(await shownAgain(show)).toBe(h1());
    expect(heading()).toBe("Import screenshots");
  });

  it("to the heading, shown again with images chosen", async () => {
    const show = await chosen(setUp());
    expect(await shownAgain(show)).toBe(h1());
    expect(screen.getByText("3 images chosen")).toBeTruthy();
  });

  it("to the heading, shown again on a kept import", async () => {
    const user = setUp();
    serverStarts();
    prepare.answer = () => new Promise<PreparedImage>(() => {});
    const show = await chosen(user);
    await user.click(button("Import 3 images"));
    await settle();
    expect(await shownAgain(show)).toBe(h1());
    await settle();
    expect(heading()).toBe("Import paused");
  });
});

// The file list's "Show all" (USE-251). React runs what follows a press
// before the press's own task ends, so focus is on time without more.
describe('"Show all" files that couldn\'t be imported', () => {
  it("has focus on the first new row by the end of the task that takes the button away", async () => {
    const rows = Array.from({ length: 60 }, (_, index) => ({ index, name: `made-up-${index + 1}.heic`, reason: "unsupported_type" as const }));
    render(createElement(FailureList, { id: "import-permanent", label: "Can't be imported", rows, showAllName: "that can't be imported" }));
    const all = screen.getByRole("button", { name: /^Show all 60/ });
    all.focus();
    const focused = await focusWhenGone(all, () => all.click());
    expect(focused).toBe(screen.getAllByRole("listitem")[50]);
    expect(focused?.textContent).toContain("made-up-51.heic");
    expect(document.activeElement).toBe(focused);
  });
});

// USE-155: another tab may carry the import on from the device's record, and
// pause it, while this page shows "Continue your last import".
describe('"Import 2 images" after another tab carried the import on (USE-155)', () => {
  type Row = { importId: string; entries: { state: string }[] };
  const held = () => [...records.values()][0] as Row;
  const savedIn = (row: Row) => row.entries.filter((entry) => entry.state === "saved").length;

  async function continuing() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    return user;
  }

  it("sends only what is left now, and never writes fewer saved than the record held", async () => {
    const user = await continuing();
    const row = structuredClone(held());
    row.entries[1].state = "saved";
    records.set(row.importId, row);
    const written: number[] = [];
    const set = records.set.bind(records);
    const spy = vi.spyOn(records, "set").mockImplementation((id, record) => {
      written.push(savedIn(record as Row));
      return set(id, record);
    });
    prepare.answer = async () => ready;
    await user.click(button("Import 2 images"));
    await settle();
    expect(saves).toHaveLength(1);
    await answer(SAVED);
    spy.mockRestore();
    expect(written.length).toBeGreaterThan(0);
    expect(Math.min(...written)).toBe(2);
    expect(heading()).toBe("3 screenshots imported");
  });

  it("sends nothing yet when some of the images are no longer in it, and offers them as others to import", async () => {
    const user = await continuing();
    // The other tab carried it on without shot 3.
    const row = structuredClone(held());
    row.entries.pop();
    records.set(row.importId, row);
    await user.click(button("Import 2 images"));
    await settle();
    expect(saves).toHaveLength(0);
    expect(heading()).toBe("Continue your last import");
    expect(button("Import 1 image")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("sends nothing when all the chosen images are saved by now", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    recordOfShots();
    render(page("visible"));
    await settle();
    await user.upload(picker(), shots().slice(0, 2));
    await settle();
    const row = structuredClone(held());
    row.entries[1].state = "saved";
    records.set(row.importId, row);
    await user.click(button("Import 1 image"));
    await settle();
    expect(saves).toHaveLength(0);
    expect(heading()).toBe("These are all imported already");
    expect(savedIn(held())).toBe(2);
  });
});

// One tab of a browser sends an account's import at a time (USE-155). The
// browser's locks are made up here; a real browser's are tested in the built
// app (tests/built/import-elsewhere.test.ts).
describe("while another tab sends an import (USE-155)", () => {
  const OTHER = "33333333-3333-4333-8333-333333333333";
  const ELSEWHERE = "Importing in another tab";
  const NOT_HERE = "Another tab is importing now, so nothing was imported here. Try again once it's done.";
  type Row = { importId: string; entries: { state: string }[] };

  let browser: FakeLocks;
  let other: FakeTab;
  beforeEach(() => {
    browser = new FakeLocks();
    other = browser.tab();
    Object.defineProperty(navigator, "locks", { configurable: true, value: browser.tab() });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "locks");
  });

  const h1 = () => screen.getByRole("heading", { level: 1 });
  const paragraph = () => h1().nextElementSibling?.textContent;
  const bar = () => document.querySelector<HTMLElement>('[aria-hidden="true"].overflow-hidden > div')!.style.width;
  const importLock = `tuckaway-import:${OWNER}`;

  /** The other tab sends the import, whose record says that shot 1 is saved. */
  async function otherSends() {
    recordOfShots();
    expect(await sendingOf(OWNER, other).take()).toBe(true);
  }
  /** The other tab saves `count` of the three shots in all. */
  function otherSaves(count: number) {
    const row = structuredClone([...records.values()][0]) as Row;
    row.entries.forEach((entry, n) => (entry.state = n < count ? "saved" : "waiting"));
    records.set(row.importId, row);
  }
  const otherStops = () => sendingOf(OWNER, other).release();
  /** This tab goes behind another, or comes to the front. */
  function tab(state: "visible" | "hidden") {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  }
  /** Two seconds: how soon this page follows the other tab. */
  async function twoSeconds() {
    for (let passed = 0; passed < 2000; passed += 100) await settle();
  }

  async function arrived() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const network = serverStarts();
    prepare.answer = async () => ready;
    const view = render(page("visible"));
    await settle();
    return { user, network, view };
  }

  it("says so on arrival, with the saved count and nothing to press, and asks the server nothing", async () => {
    await otherSends();
    const { network } = await arrived();
    expect(heading()).toBe(ELSEWHERE);
    expect(paragraph()).toBe("1 of 3 saved. To pause or cancel the import, go to that tab. You can't start another import until it's done.");
    expect(screen.getByText("Importing…")).toBeTruthy();
    expect(bar()).toBe("33.33%");
    expect(document.activeElement).toBe(h1());
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  });

  it("asks who sends before it reads the record: a last save between the two is shown", async () => {
    await otherSends();
    const locks = navigator.locks as FakeTab;
    const ask = locks.query.bind(locks);
    let ended = false;
    locks.query = async () => {
      const answer = await ask();
      if (!ended) {
        ended = true;
        otherSaves(2);
        otherStops();
      }
      return answer;
    };
    await arrived();
    expect(paragraph()).toMatch(/^2 of 3 /);
    await twoSeconds();
    expect(heading()).toBe("Your last import didn't finish");
    expect(paragraph()).toMatch(/^2 of 3 images were saved/);
  });

  it("follows the saved count within 2 seconds, and says and moves nothing", async () => {
    await otherSends();
    const { network } = await arrived();
    const before = h1();
    otherSaves(2);
    await twoSeconds();
    expect(paragraph()).toMatch(/^2 of 3 saved\./);
    expect(bar()).toBe("66.67%");
    expect(h1()).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(status()).toBe("");
    expect(network).not.toHaveBeenCalled();
    // A record that can't be found for a moment changes nothing while the other tab sends.
    const row = [...records.values()][0] as Row;
    records.clear();
    await twoSeconds();
    expect(paragraph()).toMatch(/^2 of 3 saved\./);
    records.set(row.importId, row);
  });

  it.each<[string, () => void]>([
    ["is paused or left", otherStops],
    ["is closed", () => other.close()],
  ])("when the other tab %s with something left, shows 'Your last import didn't finish' within 2 seconds, with focus on its heading", async (_how, ends) => {
    await otherSends();
    await arrived();
    const before = h1();
    otherSaves(2);
    ends();
    await twoSeconds();
    expect(heading()).toBe("Your last import didn't finish");
    expect(paragraph()).toMatch(/^2 of 3 images were saved/);
    expect(before.isConnected).toBe(false);
    expect(document.activeElement).toBe(h1());
  });

  it.each<[string, () => void, string]>([
    ["finishes it", () => otherSaves(3), ENDED],
    ["stops it", () => records.clear(), ENDED],
    ["is stopped by a sign-out on this device", () => (markSignedOut(Date.now()), records.clear()), SIGNED_OUT],
  ])("when the other tab %s, shows Start within 2 seconds, with the line that says why", async (_how, ends, why) => {
    await otherSends();
    await arrived();
    const before = h1();
    await twoSeconds();
    ends();
    otherStops();
    await twoSeconds();
    expect(heading()).toBe("Import screenshots");
    expect(line(why)).toBeTruthy();
    expect(before.isConnected).toBe(false);
    expect(document.activeElement).toBe(h1());
    await until(() => status() === why);
    expect(status()).toBe(why);
  });

  it("looks no more while this tab is behind another, and at once when it comes to the front", async () => {
    await otherSends();
    await arrived();
    tab("hidden");
    await twoSeconds();
    otherSaves(2);
    await twoSeconds();
    expect(paragraph()).toMatch(/^1 of 3 saved\./);
    tab("visible");
    await settle();
    expect(paragraph()).toMatch(/^2 of 3 saved\./);
  });

  it("starts nothing on Import, keeps the images and focus, says why, and starts once the other tab is done", async () => {
    const { user, network } = await arrived();
    await user.upload(picker(), shots(4));
    await settle();
    await otherSends();
    network.mockClear();
    await user.click(button("Import 3 images"));
    await settle();
    const notice = screen.getByText(NOT_HERE);
    // No alert itself: the next tests hold when it is said.
    expect(notice.closest('[role="alert"]')).toBeNull();
    expect(notice.closest("p")!.className).toContain("text-pending");
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(document.activeElement).toBe(button("Import 3 images"));
    expect(network).not.toHaveBeenCalled();
    expect([...records.keys()]).toEqual([IMPORT_ID]);

    otherSaves(3);
    otherStops();
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
    expect(saves).toHaveLength(2);
    // Now this tab sends, and the other one can't.
    expect(await sendingOf(OWNER, other).take()).toBe(false);
  });

  /** Chosen, with "Import 3 images", while the other tab sends an import. */
  async function chosenWhileOtherSends() {
    const { user, network } = await arrived();
    await user.upload(picker(), shots(4));
    await settle();
    await otherSends();
    return { user, network, pressImport: () => user.click(button("Import 3 images")) };
  }
  /** What the page's alerts say while `ms` pass: each text once for each time it is put in. */
  async function alerts(ms: number) {
    const said: string[] = [];
    let last = "";
    for (let passed = 0; passed < ms; passed += 100) {
      const text = [...document.querySelectorAll('[role="alert"]')].map((region) => region.textContent).join("");
      if (text !== last && text !== "") said.push(text);
      last = text;
      await settle();
    }
    return said;
  }

  // TalkBack lands on the pressed button as the notice shows, and drops what
  // an alert says then. It was heard only at the second press, whose button
  // already had focus (USE-423).
  it("says why at each press, the first too: once, 2 seconds after the notice shows, with focus on the button", async () => {
    const { pressImport } = await chosenWhileOtherSends();
    for (const press of ["first", "second", "third"]) {
      await pressImport();
      await settle();
      expect(line(NOT_HERE), press).toBeTruthy();
      expect(await alerts(SAID_AFTER_MS - 200), press).toEqual([]);
      expect(await alerts(6_000), press).toEqual([NOT_HERE]);
      expect(line(NOT_HERE), press).toBeTruthy();
      expect(document.activeElement, press).toBe(button("Import 3 images"));
    }
  });

  it("says another answer as it shows, once, and then no longer says the notice it took the place of", async () => {
    const NOT_STARTED = "Couldn't start the import. Check your connection and try again.";
    const { network, pressImport } = await chosenWhileOtherSends();
    await pressImport();
    await settle();
    expect(line(NOT_HERE)).toBeTruthy();
    expect(await alerts(1_000)).toEqual([]);

    otherSaves(3);
    otherStops();
    network.mockImplementation(async () => Response.json({ error: "unavailable" }, { status: 503 }));
    await pressImport();
    await settle();
    expect(line(NOT_STARTED)!.closest('[role="alert"]')).not.toBeNull();
    expect(line(NOT_HERE)).toBeNull();
    expect(await alerts(6_000)).toEqual([NOT_STARTED]);
  });

  it("keeps the notice's space while the next press waits, and draws its answer afresh", async () => {
    const { pressImport } = await chosenWhileOtherSends();
    await pressImport();
    await settle();
    const before = line(NOT_HERE)!;
    expect(before.closest(".invisible")).toBeNull();

    const locks = navigator.locks as FakeTab;
    const ask = locks.request.bind(locks) as (...given: unknown[]) => Promise<unknown>;
    let go = () => {};
    locks.request = (async (...given: unknown[]) => {
      await new Promise<void>((resolve) => (go = resolve));
      return ask(...given);
    }) as FakeTab["request"];
    await pressImport();
    await settle();
    expect(button("Starting…")).toBeTruthy();
    const kept = line(NOT_HERE)!;
    expect(kept.closest(".invisible")).not.toBeNull();

    go();
    await settle();
    const after = line(NOT_HERE)!;
    expect(after.closest(".invisible")).toBeNull();
    expect([before, kept]).not.toContain(after);
  });

  it("keeps the images chosen when the page is shown again meanwhile", async () => {
    const { user, view } = await arrived();
    await user.upload(picker(), shots());
    await settle();
    view.rerender(page("hidden"));
    await settle();
    await otherSends();
    view.rerender(page("visible"));
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(button("Import 3 images")).toBeTruthy();
  });

  it("carries nothing on after 'Import 2 images' on 'Continue your last import', and shows the other tab's import", async () => {
    recordOfShots();
    const { user } = await arrived();
    await user.upload(picker(), shots());
    await settle();
    expect(heading()).toBe("Continue your last import");
    await otherSends();
    const before = JSON.stringify([...records.values()]);
    await user.click(button("Import 2 images"));
    await settle();
    expect(heading()).toBe(ELSEWHERE);
    expect(document.activeElement).toBe(h1());
    expect(saves).toHaveLength(0);
    expect(JSON.stringify([...records.values()])).toBe(before);
  });

  it("discards nothing: 'Discard' shows the other tab's import, and its record stays", async () => {
    recordOfShots();
    const { user } = await arrived();
    await user.click(button("Discard this import"));
    await otherSends();
    await user.click(button("Discard"));
    await settle();
    expect(heading()).toBe(ELSEWHERE);
    expect(document.activeElement).toBe(h1());
    expect(records.has(IMPORT_ID)).toBe(true);
  });

  it("discards as before when no tab sends, and lets go of the lock", async () => {
    recordOfShots();
    const { user } = await arrived();
    await user.click(button("Discard this import"));
    await user.click(button("Discard"));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(records.size).toBe(0);
    expect(browser.names()).toEqual([]);
  });

  it("keeps the record at 'Start a new import' and 'Done', which go on as before", async () => {
    recordOfShots();
    const { user } = await arrived();
    await user.upload(picker(), shots(4));
    await settle();
    expect(heading()).toBe("None of these were in your last import");
    await otherSends();
    await user.click(button("Start a new import"));
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();
    expect(records.has(IMPORT_ID)).toBe(true);
  });

  it("keeps the record at 'Done' on images that are imported already", async () => {
    recordOfShots();
    const { user } = await arrived();
    await user.upload(picker(), shots()[0]);
    await settle();
    expect(heading()).toBe("This image is imported already");
    await otherSends();
    await user.click(button("Done"));
    await settle();
    expect(router.push).toHaveBeenCalledWith("/");
    expect(records.has(IMPORT_ID)).toBe(true);
  });

  it("shows it when this tab comes to the front on Start, and on 'Your last import didn't finish'", async () => {
    await arrived();
    expect(heading()).toBe("Import screenshots");
    const before = h1();
    tab("hidden");
    await otherSends();
    tab("visible");
    await settle();
    expect(heading()).toBe(ELSEWHERE);
    expect(before.isConnected).toBe(false);
    expect(document.activeElement).toBe(h1());

    otherStops();
    await twoSeconds();
    expect(heading()).toBe("Your last import didn't finish");
    tab("hidden");
    expect(await sendingOf(OWNER, other).take()).toBe(true);
    tab("visible");
    await settle();
    expect(heading()).toBe(ELSEWHERE);
  });

  it("closes 'Discard this import?' when it turns to the other tab's import, for good", async () => {
    recordOfShots();
    const { user } = await arrived();
    await user.click(button("Discard this import"));
    tab("hidden");
    await otherSends();
    tab("visible");
    await settle();
    expect(heading()).toBe(ELSEWHERE);
    otherStops();
    await twoSeconds();
    expect(heading()).toBe("Your last import didn't finish");
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("leaves images chosen as they are when this tab comes to the front", async () => {
    const { user } = await arrived();
    await user.upload(picker(), shots());
    await settle();
    await otherSends();
    tab("visible");
    await settle();
    expect(screen.getByText("3 images chosen")).toBeTruthy();
  });

  it("on 'Your last import didn't finish', takes in at the front what another tab did with it, and moves nothing when nothing changed", async () => {
    recordOfShots();
    await arrived();
    const before = h1();
    tab("visible");
    await settle();
    expect(h1()).toBe(before);
    otherSaves(2);
    tab("visible");
    await settle();
    expect(h1()).toBe(before);
    expect(paragraph()).toMatch(/^2 of 3 images were saved/);
    records.clear();
    tab("visible");
    await settle();
    expect(heading()).toBe("Import screenshots");
  });

  it("neither shows nor waits for another account's import", async () => {
    expect(await sendingOf(OTHER, other).take()).toBe(true);
    recordOfShots();
    const { user } = await arrived();
    expect(heading()).toBe("Your last import didn't finish");
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 2 images"));
    await settle();
    expect(heading()).toBe("Importing 3 screenshots");
  });

  it("lets the other tab send again when the server can't start the import", async () => {
    const { user } = await arrived();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "failed" }, { status: 500 })));
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(screen.getByText("Couldn't start the import. Check your connection and try again.")).toBeTruthy();
    expect(browser.names()).toEqual([]);
  });

  it("lets the other tab send when the page is left while the server creates the import", async () => {
    const { user, view } = await arrived();
    let reply = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (reply = () => resolve(Response.json({ skipAi: true }, { status: 201 }))))));
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(browser.names()).toEqual([importLock]);
    view.rerender(page("hidden"));
    await settle();
    await act(async () => reply());
    await settle();
    expect(browser.names()).toEqual([]);
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
  });

  it("lets the other tab send when the page is left just as the import starts, before it is drawn", async () => {
    const { user, view } = await arrived();
    let reply = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (reply = () => resolve(Response.json({ skipAi: true }, { status: 201 }))))));
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    // React draws once this has ended: the import and the page's hide together.
    await act(async () => {
      reply();
      await vi.advanceTimersByTimeAsync(10);
      expect(browser.names()).toEqual([importLock]);
      view.rerender(page("hidden"));
    });
    await settle();
    expect(browser.names()).toEqual([]);
    expect(saves).toHaveLength(0);
  });

  it("has the lock while it sends, and lets it go as the page is left", async () => {
    const { user, view } = await arrived();
    await user.upload(picker(), shots());
    await settle();
    await user.click(button("Import 3 images"));
    await settle();
    expect(browser.names()).toEqual([importLock]);
    view.rerender(page("hidden"));
    await settle();
    expect(browser.names()).toEqual([]);
    // Shown again and paused, it doesn't have it either: another tab can carry the import on.
    view.rerender(page("visible"));
    await settle();
    expect(heading()).toBe("Import paused");
    expect(browser.names()).toEqual([]);
  });
});

// Threat 106: a page drawn for an account deletes every other account's
// record, once for each account it is drawn for (USE-155, from USE-149's review).
describe("an import page given another account", () => {
  it("deletes the record of the account it was drawn for before, and shows it no more", async () => {
    const BOB = "33333333-3333-4333-8333-333333333333";
    const drawnFor = (owner: string) => createElement(SaveProvider, null, createElement(ImportScreen, { owner, skipAiByDefault: false, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null }));
    recordOfShots();
    const view = render(drawnFor(OWNER));
    await settle();
    expect(heading()).toBe("Your last import didn't finish");
    view.rerender(drawnFor(BOB));
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(records.size).toBe(0);
  });
});
