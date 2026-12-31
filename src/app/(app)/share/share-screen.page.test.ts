import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { CheckIcon, ClockIcon, ErrorIcon, InfoIcon, PadlockIcon, PauseCircleIcon, ShareIcon, SpinnerIcon } from "@/components/icons";
import { BUSY_SHARE_WAITING_STATUS, BUSY_SHARE_WAITING_TEXT } from "@/lib/auth/busy-words";
import { breakFile, FakeCacheStorage } from "@/lib/share/fake-caches";
import { fileKey, MAX_AGE_MS, metaKey, pruneInbox, SHARE_CACHE } from "@/lib/share/inbox";
import type { ShareSaveInput, ShareSaveResult } from "@/lib/share/save";

import { defaultLocale } from "../../../../tests/default-locale";
import { focusWhenGone } from "../../../../tests/focus-when-gone";

import { ShareScreen } from "./share-screen";

// The share page's preview on a page that is left and shown again (USE-149),
// as USE-130 did for the item page's picture. The router keeps a page that is
// left hidden in <Activity>; React runs the page's effect clean-ups when it
// hides it and the effects again when it shows it. The preview's `blob:`
// address is let go on leaving, so one is made again from the same bytes on
// coming back, and that one is drawn: in the check, while saving and on the
// saved row.

const saving = vi.hoisted(() => ({ answers: [] as ((result: ShareSaveResult) => void)[], ids: [] as string[], inputs: [] as ShareSaveInput[] }));
// What the page sends is tested in src/lib/share/save.test.ts; here each save waits for the test's answer.
vi.mock("@/lib/share/save", () => ({
  saveShare: (input: ShareSaveInput) =>
    new Promise<ShareSaveResult>((resolve) => {
      saving.ids.push(input.id);
      saving.inputs.push(input);
      saving.answers.push(resolve);
    }),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const SHARE = "5b2c9d1e-3f4a-4b6c-8d7e-9f0a1b2c3d4e";
const NOW = Date.parse("2026-12-10T12:00:00Z");

const page = (mode: "visible" | "hidden") => createElement(Activity, { mode } as ActivityProps, createElement(ShareScreen, { owner: OWNER, shareId: SHARE, missed: false, skipAiByDefault: false }));
const picture = () => document.querySelector<HTMLImageElement>("main img, section img, ul img");
const settle = (ms = 10) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function until(check: () => boolean) {
  for (let waited = 0; waited < 3000 && !check(); waited += 25) await settle(25);
}

/** A picture shared from another app a moment ago, as the service worker keeps it. */
async function shared(): Promise<FakeCacheStorage> {
  const storage = new FakeCacheStorage();
  const cache = await storage.open(SHARE_CACHE);
  const meta = { id: SHARE, receivedAt: NOW - 1000, title: "", text: "", url: "", problem: null, fileType: "image/png", fileSize: 4, fileCount: 1 };
  await cache.put(metaKey(SHARE), Response.json(meta));
  await cache.put(fileKey(SHARE), new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" })));
  return storage;
}

let made: string[];
let revoked: string[];
let createAddress: MockInstance<typeof URL.createObjectURL>;
const live = () => made.filter((address) => !revoked.includes(address));

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  saving.answers = [];
  saving.ids = [];
  saving.inputs = [];
  made = [];
  revoked = [];
  const create = URL.createObjectURL.bind(URL);
  createAddress = vi.spyOn(URL, "createObjectURL").mockImplementation((bytes) => {
    const address = create(bytes);
    made.push(address);
    return address;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((address) => void revoked.push(address));
  // Pictures have drawn, as a browser's would: the saved row keeps a thumbnail that loaded.
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(160);
  vi.stubGlobal("caches", (await shared()).asCacheStorage());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The page, asking first: not the installed app, so nothing is saved without a press. */
async function drawn() {
  const view = render(page("visible"));
  await until(() => screen.queryByRole("heading", { level: 1, name: "Save this to Tuckaway?" }) !== null);
  expect(made).toHaveLength(1);
  expect(picture()?.getAttribute("src")).toBe(made[0]);
  return view;
}

async function leaveAndComeBack(view: ReturnType<typeof render>) {
  view.rerender(page("hidden"));
  await settle();
  expect(live()).toEqual([]);
  view.rerender(page("visible"));
  await settle();
}

describe("the share page's preview, left and shown again", () => {
  it("is let go while the page is hidden, and made again from the same file when it is shown", async () => {
    const view = await drawn();
    const element = picture();
    await leaveAndComeBack(view);
    expect(made).toHaveLength(2);
    expect(createAddress.mock.calls[1][0]).toBe(createAddress.mock.calls[0][0]);
    expect(revoked).toEqual([made[0]]);
    expect(picture()).toBe(element);
    expect(picture()?.getAttribute("src")).toBe(made[1]);
    expect(live()).toEqual([made[1]]);
  });

  it("is drawn from the live address while saving and on the saved row, after coming back", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await leaveAndComeBack(view);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    expect(screen.getByRole("heading", { level: 1, name: "Saving to Tuckaway" })).toBeTruthy();
    expect(picture()?.getAttribute("src")).toBe(made[1]);

    await act(async () => saving.answers[0]({ outcome: "saved", skipAi: false }));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Saved to Tuckaway" }) !== null);
    expect(picture()?.getAttribute("src")).toBe(made[1]);
    expect(live()).toEqual([made[1]]);
  });

  it("is 64px while saving, as a row's picture is, at any text size (USE-323)", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    const preview = screen.getByRole("region", { name: "What was shared" }).querySelector("img");
    expect(preview?.className.split(" ")).toEqual(expect.arrayContaining(["size-[64px]", "shrink-0", "rounded-control"]));
  });

  it("is made again for the saved row when the page is left and shown again after the save", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = await drawn();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    await act(async () => saving.answers[0]({ outcome: "saved", skipAi: false }));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Saved to Tuckaway" }) !== null);
    expect(picture()?.getAttribute("src")).toBe(made[0]);
    // Home's row once saved (USE-172, R1): saved, then still being read.
    const row = document.querySelector("ul li")?.textContent ?? "";
    expect(row).toContain("Saved just now");
    expect(row).toContain("Reading this image…");

    await leaveAndComeBack(view);
    expect(picture()?.getAttribute("src")).toBe(made[1]);
    expect(live()).toEqual([made[1]]);
  });

  it("is let go, every address once, when the page goes away", async () => {
    const view = await drawn();
    await leaveAndComeBack(view);
    view.unmount();
    expect(revoked).toEqual(made);
    expect(new Set(revoked).size).toBe(revoked.length);
  });
});

// USE-166: an image saved while the account's image allowance is reached
// (docs/DESIGN.md, "Image allowance (USE-166)", section 7).
describe("the share page's saved image while the image allowance is reached", () => {
  // The time comes with the save's reply, in the browser's own clock style: a browser in en-GB.
  defaultLocale("en-GB");

  // 00:00 UTC on 24 December, which the browser writes in its own zone, here
  // the machine's: the 24th in UTC and east of it, the 23rd west of it (USE-231).
  const WAITS_UNTIL = "2026-12-24T00:00:00.000Z";
  const LINE = new RegExp(`^Your image allowance for this month is reached, so this image is read after .+ on ${new Date(WAITS_UNTIL).getDate()} December\\.$`);
  const saved = async (result: ShareSaveResult) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    await act(async () => saving.answers[0](result));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Saved to Tuckaway" }) !== null);
  };

  it("says when it will be read, under the privacy line, and stops the row's spinner", async () => {
    await saved({ outcome: "saved", skipAi: false, imageWaitsUntil: WAITS_UNTIL });
    const line = screen.getByText(LINE);
    const privacy = screen.getByText(/It will be sent to an AI provider/);
    expect(privacy.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.closest("[role=status], [role=alert], [aria-live]")).toBeNull();
    expect(document.querySelector("ul .animate-spin")).toBeNull();
    // "Saved." is announced as before.
    expect(screen.getByText("Saved.")).toBeTruthy();
  });

  it("says nothing more when the reply gives no time, or the image is not analyzed", async () => {
    await saved({ outcome: "saved", skipAi: false });
    expect(screen.queryByText(/image allowance/)).toBeNull();
    expect(document.querySelector("ul .animate-spin")).not.toBeNull();
  });

  it("says nothing for an image stored as not analyzed, whatever the reply says", async () => {
    await saved({ outcome: "saved", skipAi: true, imageWaitsUntil: WAITS_UNTIL });
    expect(screen.queryByText(/image allowance/)).toBeNull();
  });
});

// USE-162: a save that meets "Tuckaway is busy" stays Saving with its own
// line, keeps the share, and sends the same save again after each wait.
// USE-399, docs/DESIGN.md, Accessibility checks: "Discard" goes once the share
// has been let go, after the press is done with.
describe("the share page, Discard", () => {
  it("has focus on the heading from the task that takes the button away", async () => {
    await drawn();
    const discard = screen.getByRole("button", { name: "Discard" });
    act(() => discard.focus());
    const focused = await focusWhenGone(discard, () => discard.click());
    expect(focused).toBe(screen.getByRole("heading", { level: 1, name: "Discarded" }));
    expect(document.activeElement).toBe(focused);
  });
});

describe("the share page while Tuckaway is busy", () => {
  const busy: ShareSaveResult = { outcome: "session_busy", retryAfter: 60 };
  const status = () => document.querySelector("p[role=status]")?.textContent;

  it("waits, says so once, keeps the share, and saves the same share again each minute until it goes through", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    await act(async () => saving.answers[0](busy));
    await until(() => screen.queryByText(BUSY_SHARE_WAITING_TEXT) !== null);
    expect(screen.getByRole("heading", { level: 1, name: "Saving to Tuckaway" })).toBeTruthy();
    // The busy line takes the image line's place.
    expect(screen.queryByText("Made smaller and location removed before upload.")).toBeNull();
    expect(status()).toBe(BUSY_SHARE_WAITING_STATUS);
    // The share is kept.
    expect(await (await caches.open(SHARE_CACHE)).match(metaKey(SHARE))).toBeDefined();

    // Nothing is sent until the wait is over, then the same share again.
    await settle(50_000);
    expect(saving.answers).toHaveLength(1);
    await settle(10_000);
    await until(() => saving.answers.length === 2);
    await act(async () => saving.answers[1](busy));
    await settle(60_000);
    await until(() => saving.answers.length === 3);
    expect(saving.ids).toEqual([SHARE, SHARE, SHARE]);
    // Said once: the status has not changed between the tries.
    expect(status()).toBe(BUSY_SHARE_WAITING_STATUS);
    expect(await (await caches.open(SHARE_CACHE)).match(metaKey(SHARE))).toBeDefined();

    await act(async () => saving.answers[2]({ outcome: "saved", skipAi: false }));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Saved to Tuckaway" }) !== null);
    expect(screen.queryByText(BUSY_SHARE_WAITING_TEXT)).toBeNull();
  });
});

describe("a share past its ten minutes", () => {
  it("isn't offered when its page opens, and is gone from the device with its picture", async () => {
    const storage = await shared();
    vi.stubGlobal("caches", storage.asCacheStorage());
    vi.setSystemTime(NOW - 1000 + MAX_AGE_MS + 1);
    render(page("visible"));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Nothing to save" }) !== null);
    expect(screen.queryByRole("heading", { level: 1 })?.textContent).toBe("Nothing to save");
    expect((await storage.open(SHARE_CACHE)).paths()).toEqual([]);
  });

  // Every page cleans what waits when it is seen again (src/app/share-worker.tsx, USE-404), and this one may have been left open.
  it.each<[string, object, object]>([
    ["a link", { text: "https://example.com/a", fileType: null, fileCount: 0 }, { kind: "link", url: "https://example.com/a" }],
    ["a note", { text: "a made-up note", fileType: null, fileCount: 0 }, { kind: "note", note: "a made-up note" }],
    ["a picture", {}, { kind: "image" }],
  ])("is still saved from the page that was open on it, though the device has let go of it: %s. A save that fails says to share it again", async (_what, fields, what) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const storage = await shared();
    const cache = await storage.open(SHARE_CACHE);
    await cache.put(metaKey(SHARE), Response.json({ ...(await (await cache.match(metaKey(SHARE)))!.json()), ...fields }));
    if ("fileType" in fields) await cache.delete(fileKey(SHARE));
    vi.stubGlobal("caches", storage.asCacheStorage());
    render(page("visible"));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Save this to Tuckaway?" }) !== null);
    vi.setSystemTime(NOW - 1000 + MAX_AGE_MS + 1);
    await pruneInbox(storage.asCacheStorage());
    expect(cache.paths()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    expect(saving.inputs[0]).toMatchObject({ id: SHARE, owner: OWNER, what });
    await act(async () => saving.answers[0]({ outcome: "failed" }));
    await until(() => screen.queryByRole("heading", { level: 1, name: "This wasn't saved" }) !== null);
    expect(screen.getByText("Tuckaway couldn't be reached. Share it again from the other app.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("region", { name: "What was shared" })).not.toBeNull();
  });
});

// USE-212 (threats 98 and 194, decision 187): the page saves without asking
// only for a share made in the installed app on Android, whose page load
// followed the worker's 303 to this share's address. A page the app opened
// from a hand-off is a new page load, with no redirect, and asks.
describe("saving without asking, by how the share page was reached", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 17; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

  /** An installed app's window (`standalone`) on this device, whose page load followed `redirectCount` redirects to this share's address. */
  function installedWindow(agent: string, redirectCount: number, type = "navigate") {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    vi.spyOn(navigator, "maxTouchPoints", "get").mockReturnValue(agent === ANDROID ? 5 : 0);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)", media: query, addEventListener() {}, removeEventListener() {} }));
    const entry = { type, redirectCount, name: `${location.origin}/share?id=${SHARE}` };
    vi.spyOn(window.performance, "getEntriesByType").mockImplementation((type: string) => (type === "navigation" ? [entry] : []) as unknown as PerformanceEntryList);
  }

  const heading = (name: string) => screen.queryByRole("heading", { level: 1, name });

  it("asks in a standalone Android window when the page was a new page load, as after a hand-off, and sends nothing until Save", async () => {
    installedWindow(ANDROID, 0);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(page("visible"));
    await until(() => heading("Save this to Tuckaway?") !== null);
    // Well past anything a save would wait for: still nothing sent.
    await settle(5_000);
    expect(saving.answers).toHaveLength(0);
    expect(heading("Save this to Tuckaway?")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    expect(heading("Saving to Tuckaway")).not.toBeNull();
  });

  // A page of a new version can tidy while an old worker, which stores the file first, is still in charge.
  it("never saves the words that came with a picture as a note when its file isn't there, and leaves its description, as the file may be on its way (USE-400)", async () => {
    installedWindow(ANDROID, 1);
    const storage = await shared();
    const cache = await storage.open(SHARE_CACHE);
    await cache.delete(fileKey(SHARE));
    const described = { ...(await (await cache.match(metaKey(SHARE)))!.json()), text: "shot.png" };
    await cache.put(metaKey(SHARE), Response.json(described));
    vi.stubGlobal("caches", storage.asCacheStorage());
    render(page("visible"));
    await until(() => heading("Nothing to save") !== null);
    expect(heading("Nothing to save")).not.toBeNull();
    await settle(5_000);
    expect(saving.answers).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(cache.paths()).toEqual([metaKey(SHARE)]);
    expect(await (await cache.match(metaKey(SHARE)))!.json()).toEqual(described);

    // The file comes after all: loading the page again offers the picture, and saves it as one.
    cleanup();
    expect(made).toEqual([]);
    await cache.put(fileKey(SHARE), new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" })));
    installedWindow(ANDROID, 1, "reload");
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    expect((createAddress.mock.calls[0][0] as Blob).size).toBe(4);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    expect(saving.inputs[0]).toMatchObject({ id: SHARE, what: { kind: "image" } });
  });

  it.each([
    ["saves without asking", 1],
    ["asks first", 0],
  ])("says at once that there is nothing to save when a picture can't be read, and never stays on Saving, where it %s (USE-404)", async (_what, redirectCount) => {
    installedWindow(ANDROID, redirectCount);
    const storage = await shared();
    breakFile(await storage.open(SHARE_CACHE), fileKey(SHARE));
    vi.stubGlobal("caches", storage.asCacheStorage());
    render(page("visible"));
    await until(() => heading("Nothing to save") !== null);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Nothing to save");
    expect(document.body.textContent).toContain("If you still want it, share it again from the other app.");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(saving.inputs).toEqual([]);
  });

  it("saves at once in the same window when the page followed the share's redirect", async () => {
    installedWindow(ANDROID, 1);
    render(page("visible"));
    await until(() => saving.answers.length === 1);
    expect(heading("Saving to Tuckaway")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    await act(async () => saving.answers[0]({ outcome: "saved", skipAi: false }));
    await until(() => heading("Saved to Tuckaway") !== null);
    expect(saving.answers).toHaveLength(1);
  });

  it("asks in a standalone window on a computer, even when the page followed the share's redirect", async () => {
    installedWindow(MAC, 1);
    render(page("visible"));
    await until(() => heading("Save this to Tuckaway?") !== null);
    await settle(5_000);
    expect(saving.answers).toHaveLength(0);
  });

  // USE-209: the title Chrome sent with a link goes only with a share saved
  // without asking, on every try of it. A share the page asks about may come
  // from a form on another website (threat 271).
  describe("with the title its sharing app sent", () => {
    beforeEach(async () => {
      const storage = new FakeCacheStorage();
      const cache = await storage.open(SHARE_CACHE);
      const meta = { id: SHARE, receivedAt: NOW - 1000, title: "A shared page", text: "https://example.com/a", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 };
      await cache.put(metaKey(SHARE), Response.json(meta));
      vi.stubGlobal("caches", storage.asCacheStorage());
    });

    const link = { kind: "link", url: "https://example.com/a", sharedTitle: "A shared page" };

    it("sends it when the share is saved without asking, and again with Try again and after the minute's wait", async () => {
      installedWindow(ANDROID, 1);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(page("visible"));
      await until(() => saving.answers.length === 1);
      expect(saving.inputs[0]).toMatchObject({ what: link, withTitle: true });

      await act(async () => saving.answers[0]({ outcome: "failed" }));
      await until(() => screen.queryByRole("button", { name: "Try again" }) !== null);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await until(() => saving.answers.length === 2);
      expect(saving.inputs[1]).toMatchObject({ what: link, withTitle: true });

      await act(async () => saving.answers[1]({ outcome: "slow_down", slowDown: { retryAfter: 60, resetsAt: "2026-12-10T12:01:00.000Z", forTheDay: false, at: NOW } }));
      await settle(61_000);
      await until(() => saving.answers.length === 3);
      expect(saving.inputs[2]).toMatchObject({ what: link, withTitle: true });
    });

    it("never sends it when the page asked first, Try again included", async () => {
      installedWindow(ANDROID, 0);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(page("visible"));
      await until(() => heading("Save this to Tuckaway?") !== null);
      await user.click(screen.getByRole("button", { name: "Save" }));
      await until(() => saving.answers.length === 1);
      expect(saving.inputs[0]).toMatchObject({ what: link, withTitle: false });

      await act(async () => saving.answers[0]({ outcome: "failed" }));
      await until(() => screen.queryByRole("button", { name: "Try again" }) !== null);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await until(() => saving.answers.length === 2);
      expect(saving.inputs[1]).toMatchObject({ what: link, withTitle: false });
    });

    it("shows the address, not the title, in what was shared and on the saved row of a link to be read", async () => {
      installedWindow(ANDROID, 1);
      render(page("visible"));
      await until(() => saving.answers.length === 1);
      await act(async () => saving.answers[0]({ outcome: "saved", skipAi: false }));
      await until(() => heading("Saved to Tuckaway") !== null);
      expect(document.body.textContent).not.toContain("A shared page");
      expect(document.body.textContent).toContain("example.com/a");
    });

    // USE-261: as home shows it, so the link doesn't change its name between the two.
    it("shows the title, beside its site, on the saved row of a link saved as don't analyze", async () => {
      installedWindow(ANDROID, 1);
      render(page("visible"));
      await until(() => saving.answers.length === 1);
      // Not before the server says so: until then the link may be read.
      expect(document.body.textContent).not.toContain("A shared page");
      await act(async () => saving.answers[0]({ outcome: "saved", skipAi: true }));
      await until(() => heading("Saved to Tuckaway") !== null);
      const row = screen.getByRole("listitem").textContent;
      expect(row).toContain("A shared page");
      expect(row).toContain("example.com");
      expect(row).not.toContain("example.com/a");
    });

    it("shows the address on that row when the page asked first, since the title isn't sent", async () => {
      installedWindow(ANDROID, 0);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(page("visible"));
      await until(() => heading("Save this to Tuckaway?") !== null);
      await user.click(screen.getByRole("button", { name: "Save" }));
      await until(() => saving.answers.length === 1);
      await act(async () => saving.answers[0]({ outcome: "saved", skipAi: true }));
      await until(() => heading("Saved to Tuckaway") !== null);
      expect(screen.getByRole("listitem").textContent).toContain("example.com/a");
      expect(document.body.textContent).not.toContain("A shared page");
    });
  });
});

// The words of the screens that show what came in (USE-213). Another website
// can open this page with its own content (threat 271), and the page can't
// tell that from a real share, so none of them says the person shared it.
describe("the share page's words, true whether or not the person shared anything", () => {
  const heading = (name: string) => screen.queryByRole("heading", { level: 1, name });
  const block = () => screen.queryByRole("region", { name: "What was shared" });

  it("asks with words that tell someone who shared nothing to discard it", async () => {
    await drawn();
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(screen.getByText("Nothing is saved until you choose Save. If you didn't share this, choose Discard.")).toBeTruthy();
    expect(block()?.querySelector("img")?.getAttribute("src")).toBe(made[0]);
    expect(screen.getByText("If you save it, it will be sent to an AI provider to describe it for search.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/you shared|you meant/i);
  });

  it.each<[string, ShareSaveResult, string]>([
    ["a save that failed", { outcome: "server" }, "This wasn't saved"],
    ["a save refused by a limit", { outcome: "item_limit", limit: 500 }, "Your library is full"],
  ])("labels the block the same while saving and after %s", async (_, result, ending) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    expect(heading("Saving to Tuckaway")).not.toBeNull();
    expect(block()).not.toBeNull();

    await act(async () => saving.answers[0](result));
    await until(() => heading(ending) !== null);
    expect(block()).not.toBeNull();
    expect(document.body.textContent).not.toMatch(/you shared/i);
  });
});

// USE-325 (docs/DESIGN.md, A5, "Share page"): one status line for every state,
// its icon in a box of its own. What the line and the circle measure on a
// phone is checked in tests/built/share-saved-check.test.ts.
describe("the share page's status line", () => {
  const line = () => screen.getByRole("heading", { level: 1 }).previousElementSibling!;
  const box = () => line().children[0];
  const icons = () => [...box().querySelectorAll("svg")];
  /** The classes of the line but its colour, and of its box but the circle: they give both their size and place, which no state may change. */
  const layout = () => [line(), box()].map((element) => [...element.classList].filter((name) => !/^text-(foreground|danger)$/.test(name) && !CIRCLE.includes(name)));
  let first: string[][];
  const CIRCLE = ["rounded-full", "bg-accent-tint", "text-accent"];
  /** What an icon draws, without its size and classes. */
  const drawing = (icon: ComponentType) => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(createElement(icon));
    return box.firstElementChild!.innerHTML;
  };

  /** `iconColor`: the icon's own colour, or null for its line's. */
  function expectLine(words: string, color: "text-foreground" | "text-danger", circled: boolean, drawn: ComponentType[], iconColor: "text-pending" | null = null) {
    expect(icons().map((icon) => icon.innerHTML)).toEqual(drawn.map(drawing));
    for (const icon of icons()) expect([...icon.classList].filter((name) => name.startsWith("text-"))).toEqual(iconColor ? [iconColor] : []);
    expect(layout()).toEqual(first);
    expect([...line().classList].filter((name) => /^text-(foreground|danger)$/.test(name))).toEqual([color]);
    expect(line().hasAttribute("data-fade-in")).toBe(true);
    expect(line().children).toHaveLength(2);
    expect(line().children[1].textContent).toBe(words);
    expect(CIRCLE.filter((name) => box().classList.contains(name))).toEqual(circled ? CIRCLE : []);
    // Decoration: neither the box nor its icon is read.
    expect(box().getAttribute("aria-hidden")).toBe("true");
    expect(box().textContent).toBe("");
    for (const icon of icons()) expect(icon.getAttribute("width")).toBe(circled ? "24" : "20");
  }

  it("keeps its size and place from asking to saved, and puts a check in the green circle only once saved", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    first = layout();
    expect(first[1]).toContain("size-[40px]");
    expectLine("Not saved yet", "text-foreground", false, [ShareIcon]);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    // The spinner, and the clock that stands in for it with reduced motion.
    expectLine("Saving…", "text-foreground", false, [SpinnerIcon, ClockIcon]);
    const savingLine = line();

    await act(async () => saving.answers[0]({ outcome: "server" }));
    await until(() => screen.queryByRole("heading", { level: 1, name: "This wasn't saved" }) !== null);
    expectLine("Not saved", "text-danger", false, [ErrorIcon]);
    // Put in afresh, which is what makes it fade in (look A, moment 14).
    expect(line()).not.toBe(savingLine);

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await until(() => saving.answers.length === 2);
    await act(async () => saving.answers[1]({ outcome: "saved", skipAi: false }));
    await until(() => screen.queryByRole("heading", { level: 1, name: "Saved to Tuckaway" }) !== null);
    expectLine("Saved", "text-foreground", true, [CheckIcon]);
    expect(document.querySelector("p[role=status]")?.textContent).toBe("Saved.");
  });

  it.each<[string, ShareSaveResult, string, "text-foreground" | "text-danger", ComponentType, "text-pending" | null]>([
    ["signed out: the padlock", { outcome: "signed_out" }, "This wasn't saved", "text-foreground", PadlockIcon, null],
    ["a full library: the info icon", { outcome: "item_limit", limit: 500 }, "Your library is full", "text-foreground", InfoIcon, null],
    ["no room for an image: the info icon", { outcome: "storage_full", limitBytes: null }, "No space for this image", "text-foreground", InfoIcon, null],
    ["today's limit: the pause icon", { outcome: "daily_limit", limit: 50, resetsAt: "2026-12-11T00:00:00.000Z" }, "Today's saving limit is reached", "text-foreground", PauseCircleIcon, "text-pending"],
    ["saving slowed for the day: the pause icon", { outcome: "slow_down", slowDown: { retryAfter: 43_200, resetsAt: "2026-12-11T00:00:00.000Z", forTheDay: true, at: NOW } }, "This wasn't saved", "text-foreground", PauseCircleIcon, "text-pending"],
    ["a save refused for good: the error icon", { outcome: "rejected" }, "This can't be saved", "text-danger", ErrorIcon, null],
  ])("is the same line after %s", async (_, result, ending, color, icon, iconColor) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await drawn();
    first = layout();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await until(() => saving.answers.length === 1);
    await act(async () => saving.answers[0](result));
    await until(() => screen.queryByRole("heading", { level: 1, name: ending }) !== null);
    expectLine("Not saved", color, false, [icon], iconColor);
  });
});
