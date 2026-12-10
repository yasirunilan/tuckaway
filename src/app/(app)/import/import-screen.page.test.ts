import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type MouseEventHandler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { recordOf } from "@/lib/import/manifest";
import { entryFor, newBatch, type Entry } from "@/lib/import/state";
import type { SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { ImportScreen } from "./import-screen";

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

const prepare = vi.hoisted(() => ({ answer: null as (() => Promise<PreparedImage>) | null }));
// Decoding and shrinking need a real browser. Each test says what preparing a file gives.
vi.mock("@/lib/save/prepare", () => ({ prepareImage: () => prepare.answer!() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-10T12:00:00Z");

const page = (mode: "visible" | "hidden") =>
  createElement(Activity, { mode } as ActivityProps, createElement(ImportScreen, { owner: OWNER, skipAiByDefault: false, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null }));

const shots = () => [1, 2, 3].map((n) => new File([new Uint8Array([n, 2, 3])], `shot-${n}.png`, { type: "image/png", lastModified: n }));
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

/** This device's record of an import of the three shots, the first saved: another tab's, or one left earlier. */
function recordOfShots() {
  const entries: Entry[] = shots().map((file, n) => ({ ...entryFor(file, `7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0${n}`), state: n === 0 ? "saved" : "waiting" }));
  const record = recordOf(OWNER, newBatch(IMPORT_ID, true, NOW, entries), NOW);
  records.set(record.importId, record);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  records.clear();
  prepare.answer = null;
  saves.length = 0;
  router.push.mockClear();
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

  it("keeps a running import, which carries on, and never offers to continue it as the last import", async () => {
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
    expect(heading()).toBe("Importing 3 screenshots");
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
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

  it("goes to the heading of a running import", async () => {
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
    expect(heading()).toBe("Importing 3 screenshots");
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
