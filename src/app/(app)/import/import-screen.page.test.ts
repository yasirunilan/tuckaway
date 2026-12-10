import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PreparedImage } from "@/lib/save/prepare";

import { ImportScreen } from "./import-screen";

// The import page on a page that is left and shown again (USE-149). The
// router keeps a page that is left hidden in <Activity>, and shows the same
// one again on Back, Forward or a link to it; React runs the page's effect
// clean-ups when it hides it and the effects again when it shows it. The page
// must come back as it was left: the images chosen, the import running, or
// its summary. The device's record is kept in memory here, as IndexedDB keeps
// it in a browser, so showing the page again could find it.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {} }) }));
// Asked when images are chosen; a failed read keeps the limits the page has (none here).
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn(async () => ({ ok: false, error: "failed" })) }));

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

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  records.clear();
  prepare.answer = null;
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
