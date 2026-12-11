import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, StrictMode, type ActivityProps, type MouseEventHandler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordOf } from "@/lib/import/manifest";
import { entryFor, newBatch, type Entry } from "@/lib/import/state";
import { markSignedOut, SIGNED_OUT_KEY } from "@/lib/import/writer";
import type { SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { gaveWayText, ImportScreen } from "./import-screen";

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
// Uploading needs a server. Each upload waits until the test answers it, in the order they started.
const saves = vi.hoisted(() => [] as ((result: SaveResult) => void)[]);
vi.mock("@/lib/save/client", async (original) => ({
  ...(await original<typeof import("@/lib/save/client")>()),
  saveImage: () => new Promise<SaveResult>((resolve) => saves.push(resolve)),
}));

const records = vi.hoisted(() => new Map<string, unknown>());
// Reads the test lets finish later, as IndexedDB may take its time.
const reading = vi.hoisted(() => ({ hold: false, waiting: [] as (() => void)[] }));
vi.mock("@/lib/import/manifest", async (original) => {
  const real = await original<typeof import("@/lib/import/manifest")>();
  const store = {
    all: async () => {
      if (reading.hold) await new Promise<void>((resolve) => reading.waiting.push(resolve));
      return [...records.values()];
    },
    put: async (record: { importId: string }) => void records.set(record.importId, record),
    delete: async (importId: string) => void records.delete(importId),
    clear: async () => records.clear(),
  };
  return { ...real, browserRecordStore: () => store };
});

const prepare = vi.hoisted(() => ({ answer: null as (() => Promise<PreparedImage>) | null }));
// Decoding and shrinking need a real browser. Each test says what preparing a file gives.
vi.mock("@/lib/save/prepare", () => ({ prepareImage: () => prepare.answer!() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-10T12:00:00Z");

const page = (mode: "visible" | "hidden") =>
  createElement(Activity, { mode } as ActivityProps, createElement(ImportScreen, { owner: OWNER, skipAiByDefault: false, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null }));

/** Three screenshots: shots 1 to 3, or three others from `from` on. */
const shots = (from = 1) => [from, from + 1, from + 2].map((n) => new File([new Uint8Array([n, 2, 3])], `shot-${n}.png`, { type: "image/png", lastModified: n }));
const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
// Lets the page take in what it was given: a record read, a reply, a hide or a show.
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));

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
const ready: PreparedImage = { ok: true, image: { blob: new Blob([new Uint8Array([1])], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10 } };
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
    await settle();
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
    await settle();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByText(UNREADABLE).closest('[role="alert"]')).toBeTruthy();
    await settle();
    expect(status()).toBe("");
    // The import page's read deleted it, and said so.
    expect(records.size).toBe(0);
    expect(saves).toHaveLength(0);
  });

  it("after Resume when this device can't store records at all, says the record can't be read", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { mine } = await keptPaused(user);
    records.delete(mine);
    const manifest = await import("@/lib/import/manifest");
    const none = vi.spyOn(manifest, "browserRecordStore").mockReturnValue(null);
    await user.click(button("Resume"));
    await settle();
    none.mockRestore();
    expect(heading()).toBe("Import screenshots");
    expect(screen.getByText(UNREADABLE)).toBeTruthy();
    expect(saves).toHaveLength(0);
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
    await settle();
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
    await user.click(button("Import 3 images"));
    await settle();
    expect(heading()).toBe("Import stopped");
    // The other account's page cleared this account's records, and left one of its own.
    recordOfShots();
    await leaveAndComeBack(view);
    expect(heading()).toBe("Import stopped");
    expect(button("Reload")).toBeTruthy();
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
