import { act, render, screen } from "@testing-library/react";
import { Activity, createElement, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { BUSY_EXPORT_COUNT_TEXT, BUSY_EXPORT_STATUS, BUSY_EXPORT_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { EXPORT_WAITING_STATUS, EXPORT_WAITING_TEXT } from "@/lib/limits/slow-down";

import { focusWhenDrawn, focusWhenGone } from "../../../../tests/focus-when-gone";
import { renderKept } from "../../../../tests/kept-page";
import { SaveProvider } from "../save-provider";
import { ExportScreen } from "./export-screen";

// The export page on a page that is left and shown again (USE-149). The
// router keeps a page that is left hidden in <Activity>; React runs the
// page's effect clean-ups when it hides it and the effects again when it
// shows it. The export lets go of what it holds when hidden and counts again
// when shown, and what it says about that must still be said.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {} }) }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-10T12:00:00Z");

const plan = {
  asOf: "2026-12-10T12:00:00.000Z",
  items: 3,
  images: 0,
  bytes: 0,
  missingIds: [],
  parts: [{ number: 1, bytes: 0, images: [] }],
  imageAllowance: { left: 200, fullExportFrom: null, cap: 200, today: "2026-12-10", week: [] },
  owner: OWNER,
};

const page = (mode: "visible" | "hidden") => createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, createElement(ExportScreen, { owner: OWNER })));
// The app's own header, whose links ask before leaving an export.
const withHeader = (mode: "visible" | "hidden") =>
  createElement(
    SaveProvider,
    null,
    createElement("header", null, createElement("a", { href: "/settings" }, "Back")),
    createElement(Activity, { mode } as ActivityProps, createElement(ExportScreen, { owner: OWNER })),
  );
const region = () => document.querySelector<HTMLElement>('p[role="status"]')!;
const settle = (ms = 10) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** The same for long enough to hear what a live region says: in steps, so that each text is drawn. */
async function listen(ms: number) {
  for (let passed = 0; passed < ms; passed += 250) await settle(250);
}

/** Lets time pass, a little at a time, until `check` holds or 3 seconds are up. */
async function until(check: () => boolean) {
  for (let waited = 0; waited < 3000 && !check(); waited += 25) await settle(25);
}

/** Every text the region holds from now on, in order, as a screen reader would meet them. */
function heard(element: HTMLElement): string[] {
  const texts: string[] = [];
  new MutationObserver(() => texts.push(element.textContent ?? "")).observe(element, { childList: true, characterData: true, subtree: true });
  return texts;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/export") return Response.json(plan);
      throw new Error(`unexpected request ${String(input)}`);
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the export page, left and shown again", () => {
  it("says the export is ready again after being hidden within 1.5 seconds of saying it", async () => {
    const view = render(page("visible"));
    await until(() => region().textContent !== "");
    const ready = region().textContent;
    expect(ready).toMatch(/^Ready to export: 3 items/);

    // Left while those words still hold the region, and shown again: it counts afresh.
    const texts = heard(region());
    view.rerender(page("hidden"));
    await settle();
    view.rerender(page("visible"));
    await until(() => texts.at(-1) === ready);
    expect(screen.getByRole("button", { name: "Start export" })).toBeTruthy();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    // Emptied first, so the same words are read out again.
    expect(texts.slice(-2)).toEqual(["", ready]);
  });

  // Design review, round 4: the export counts afresh when shown again, so
  // what was still to be said of the build it left is no longer true.
  it("left within 1.5 seconds of 'Export started.', never says what was still to be said of that build", async () => {
    const note = { id: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d", kind: "note", status: "ready", createdAt: plan.asOf, updatedAt: plan.asOf, url: null, finalUrl: null, note: "a made-up note", analyze: false, description: null, edited: null };
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/export") return Response.json({ ...plan, items: 1 });
      if (url.startsWith("/api/export/items")) return Response.json({ items: [note], nextCursor: null, owner: OWNER });
      throw new Error(`unexpected request ${url}`);
    });
    const view = render(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    await settle(2000);
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await until(() => region().textContent === "Export started.");
    // The part is built at once: its line waits its turn behind "Export started.".
    await until(() => screen.queryByRole("heading", { level: 1, name: "Building your export" }) === null);
    expect(region().textContent).toBe("Export started.");

    view.rerender(page("hidden"));
    await settle();
    const texts = heard(region());
    view.rerender(page("visible"));
    await until(() => texts.at(-1)?.startsWith("Ready to export") === true);
    await settle(2000);
    expect(screen.getByRole("button", { name: "Start export" })).toBeTruthy();
    expect(texts.filter(Boolean)).toEqual(["Ready to export: 1 item and 0 images, in one file."]);
  });

  it("shown again, no longer holds the alert of what went wrong before it counted afresh", async () => {
    // The failed count's own alert, which says it 2 seconds after it shows (USE-392).
    const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent).join("");
    let failing = true;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/export") return failing ? new Response(null, { status: 500 }) : Response.json(plan);
      throw new Error(`unexpected request ${String(input)}`);
    });
    const view = render(page("visible"));
    await until(() => alerts() !== "");
    expect(alerts()).toMatch(/^Couldn't count what you've saved\./);

    view.rerender(page("hidden"));
    await settle();
    failing = false;
    view.rerender(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    expect(alerts()).toBe("");
    await settle(5000);
    expect(alerts()).toBe("");
  });

  // Design review, fix round 2: a state with a heading of its own, such as a
  // build or Done, is replaced by counting when the page is shown again, and
  // focus went with the heading it left.
  it("left while building, puts focus on the heading once it has counted again", async () => {
    // The items never come: the build goes on until the page lets it go.
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/export") return Response.json(plan);
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    });
    const view = render(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await settle(50);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Building your export");

    view.rerender(page("hidden"));
    await settle();
    const focused = vi.spyOn(HTMLElement.prototype, "focus");
    view.rerender(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Download everything");
    expect(document.activeElement).toBe(h1);
    // Without scrolling the page, as on arrival.
    expect(focused.mock.contexts.at(-1)).toBe(h1);
    expect(focused.mock.lastCall).toEqual([{ preventScroll: true }]);
    focused.mockRestore();
  });
});

// Review, fix round 3. The browser's own prompt shows while a part builds or
// a built part has not been sent, and is skipped only after the app's own
// "Leave", in case the router falls back to loading the next page. That
// "Leave" was for the build it left: shown again, the page counts afresh and
// asks again.
describe("the export page, shown again after the app's own 'Leave'", () => {
  /** The tab is closed: true when the page asks first. */
  function closeTab(): boolean {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  /** Starts a build, whose items never come: it goes on until the page lets it go. */
  async function build() {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/export") return Response.json(plan);
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    });
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await settle(50);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Building your export");
  }

  async function leave() {
    act(() => screen.getByRole("link", { name: "Back" }).click());
    await settle();
    act(() => screen.getByRole("button", { name: "Leave" }).click());
    await settle();
  }

  it("asks again while a part builds, once the router shows the page again", async () => {
    const view = render(withHeader("visible"));
    await build();
    expect(closeTab()).toBe(true);
    await leave();

    view.rerender(withHeader("hidden"));
    await settle();
    view.rerender(withHeader("visible"));
    await build();
    expect(closeTab()).toBe(true);
  });

  it("asks again while a part builds, once the browser shows the page again from its back-forward cache", async () => {
    render(withHeader("visible"));
    await build();
    await leave();

    // The router fell back to loading the next page, and Back brings this one out of the browser's cache.
    act(() => void window.dispatchEvent(new Event("pagehide")));
    act(() => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
    await build();
    expect(closeTab()).toBe(true);
  });
});

// Review, final round of USE-149: effects that speak run again when the page
// is shown, while it still draws the build it left. Shown again, the page
// counts afresh, and says nothing of that build.
describe("the export page, shown again, of the build it dropped", () => {
  const one = { ...plan, items: 1 };
  const alertRegion = () => document.querySelector<HTMLElement>('p[role="alert"]')!;
  let items: () => Promise<Response>;

  beforeEach(() => {
    items = () => new Promise<Response>(() => {});
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/export") return Response.json(one);
      if (url.startsWith("/api/export/items")) return items();
      throw new Error(`unexpected request ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("left while its connection was lost: says nothing of a build it dropped (no 'Export resumed.')", async () => {
    const view = render(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    await settle(2000);
    // The connection goes, then Start export: the build waits for it.
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await until(() => alertRegion().textContent?.startsWith("Connection lost") === true);
    expect(alertRegion().textContent).toMatch(/^Connection lost/);
    await settle(2000);

    view.rerender(page("hidden"));
    await settle();
    const texts = heard(region());
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    view.rerender(page("visible"));
    await until(() => texts.at(-1)?.startsWith("Ready to export") === true);
    await settle(2000);
    expect(screen.getByRole("button", { name: "Start export" })).toBeTruthy();
    expect(texts.filter(Boolean)).toEqual(["Ready to export: 1 item and 0 images, in one file."]);
  });

  it("left while waiting out a minute of too many requests: says nothing of a build it dropped", async () => {
    items = async () => Response.json({ error: "slow_down", retryAfter: 60 }, { status: 429, headers: { "retry-after": "60" } });
    const view = render(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    await settle(2000);
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await until(() => region().textContent?.includes("minute") === true);
    const waitingLine = region().textContent;
    await settle(2000);

    view.rerender(page("hidden"));
    await settle();
    const texts = heard(region());
    view.rerender(page("visible"));
    await until(() => texts.at(-1)?.startsWith("Ready to export") === true);
    await settle(2000);
    expect(screen.getByRole("button", { name: "Start export" })).toBeTruthy();
    expect(texts.filter(Boolean), `waiting line was: ${waitingLine}`).toEqual(["Ready to export: 1 item and 0 images, in one file."]);
  });

  it("still says 'Export resumed.' when the connection comes back during a build", async () => {
    render(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    await settle(2000);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await until(() => alertRegion().textContent?.startsWith("Connection lost") === true);
    await settle(2000);
    const texts = heard(region());
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("online")));
    await until(() => texts.includes("Export resumed."));
    expect(texts).toContain("Export resumed.");
  });
});

// USE-162: the export's own note while busy, said once, and the same request
// sent again by itself after each wait. Never the minute's words.
describe("the export page while Tuckaway is busy", () => {
  const one = { ...plan, items: 1 };
  let busyAnswers = 2;

  beforeEach(() => {
    busyAnswers = 2;
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/export") return Response.json(one);
      if (url.startsWith("/api/export/items")) {
        if (busyAnswers-- > 0) return Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } });
        return new Promise<Response>(() => {});
      }
      throw new Error(`unexpected request ${url}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows its note, says so once, and asks again after each wait", async () => {
    render(page("visible"));
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    await settle(2000);
    const texts = heard(region());
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    await until(() => screen.queryByText(BUSY_EXPORT_TEXT) !== null);
    expect(screen.getByText(BUSY_EXPORT_TEXT)).toBeTruthy();
    // Never the minute's words, which would give the wrong reason (the plan, 1f).
    expect(screen.queryByText(EXPORT_WAITING_TEXT)).toBeNull();
    const asked = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).startsWith("/api/export/items")).length;
    expect(asked()).toBe(1);
    await settle(60_000);
    expect(asked()).toBe(2);
    await settle(60_000);
    expect(asked()).toBe(3);
    // Still waiting on the third answer: the note stays, and was said once.
    expect(screen.getByText(BUSY_EXPORT_TEXT)).toBeTruthy();
    expect(screen.queryByText(EXPORT_WAITING_TEXT)).toBeNull();
    expect(texts.filter((text) => text === BUSY_EXPORT_STATUS)).toHaveLength(1);
    expect(texts).not.toContain(EXPORT_WAITING_STATUS);
  });
});

// USE-226, B36: the count before the export starts. The busy line in place of
// the counting line, with "Try again", announced once from an alert; a plain
// 503 keeps today's words. Counting never tries again by itself.
describe("counting while Tuckaway is busy (USE-226)", () => {
  it("shows B36 in the Notice look with Try again, never counts again by itself, and a plain 503 keeps today's words", async () => {
    const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent).join("");
    let answer = () => sessionBusyResponse();
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/export") return answer();
      throw new Error(`unexpected request ${String(input)}`);
    });
    render(page("visible"));
    await until(() => screen.queryByText(BUSY_EXPORT_COUNT_TEXT) !== null);
    const line = screen.getByText(BUSY_EXPORT_COUNT_TEXT).closest("p")!;
    expect(line.className).toContain("text-pending");
    expect(line.className).not.toContain("text-danger");
    expect(line.hasAttribute("data-fade-in")).toBe(true);
    expect(line.querySelector("svg path")?.getAttribute("d")).toBe("M10 6v4l2.5 1.5");
    // Announced once, 2 seconds after it shows, as the count's other failures are (USE-392).
    expect(alerts()).toBe("");
    await until(() => alerts() !== "");
    expect(alerts()).toBe(BUSY_EXPORT_COUNT_TEXT);
    const asked = vi.mocked(fetch).mock.calls.length;
    await settle(5 * 60_000);
    expect(vi.mocked(fetch).mock.calls.length).toBe(asked);

    answer = () => Response.json({ error: "unavailable" }, { status: 503 });
    act(() => screen.getByRole("button", { name: "Try again" }).click());
    await until(() => screen.queryByText(BUSY_EXPORT_COUNT_TEXT) === null && screen.queryByRole("button", { name: "Try again" }) !== null);
    expect(screen.getByText("Couldn't count what you've saved. Something went wrong on our side. Try again.").closest("p")!.className).toContain("text-danger");
  });
});

// USE-250, docs/DESIGN.md, Components: the counting line takes the place of
// "Try again", so focus goes to the page's heading, as on arrival, and comes
// back to "Try again" if that comes back. Each move is in the task that takes
// away what had focus.
describe('"Try again" after a count that failed, and where focus goes (USE-250)', () => {
  const heading = () => screen.getByRole("heading", { level: 1 });
  const tryAgain = () => screen.getByRole("button", { name: "Try again" });
  const countingLine = () => screen.getByText("Counting what you've saved…").closest("p")!;
  const FAILURE = () => Response.json({ error: "unavailable" }, { status: 503 });
  // A slow-down for the day: its line comes with no button.
  const DAY = () => Response.json({ error: "slow_down", retryAfter: 6 * 60 * 60 }, { status: 429, headers: { "retry-after": String(6 * 60 * 60) } });
  let waiting: ((response: Response) => void)[];

  /** The count on arrival has failed, and nothing was pressed. */
  async function failedOnArrival() {
    waiting = [];
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) =>
      String(input) === "/api/export" ? new Promise<Response>((resolve) => waiting.push(resolve)) : Promise.reject(new Error(`unexpected request ${String(input)}`)),
    );
    const view = render(page("visible"));
    await settle();
    expect(document.activeElement).toBe(heading());
    await act(async () => waiting.shift()!(FAILURE()));
    await until(() => screen.queryByRole("button", { name: "Try again" }) !== null);
    return view;
  }

  /** The count failed on arrival, and "Try again" was pressed: the next count waits for the test. */
  async function pressed() {
    const view = await failedOnArrival();
    const button = tryAgain();
    act(() => button.focus());
    const focused = await focusWhenGone(button, () => button.click());
    expect(waiting).toHaveLength(1);
    return { view, focused };
  }
  const answer = (response: () => Response) => () => waiting.shift()!(response());

  it("goes to the heading in the task that puts the counting line in its place", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const { focused } = await pressed();
    expect(focused).toBe(heading());
    // Without scrolling the page, as on arrival.
    expect(focus.mock.contexts.at(-1)).toBe(heading());
    expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
    focus.mockRestore();
    expect(document.activeElement).toBe(heading());
    // The pretend browser gives focus to any element, Chrome to a heading only with this.
    expect(heading().getAttribute("tabindex")).toBe("-1");
  });

  it('isn\'t moved to "Try again" when the count on arrival fails', async () => {
    await failedOnArrival();
    await settle(100);
    expect(document.activeElement).toBe(heading());
  });

  it("isn't moved to it either when the page was left after a press, and the count as it is shown again fails", async () => {
    const { view } = await pressed();
    view.rerender(page("hidden"));
    await settle();
    waiting.length = 0;
    view.rerender(page("visible"));
    await settle();
    expect(waiting).toHaveLength(1);
    expect(document.activeElement).toBe(heading());
    await act(async () => answer(FAILURE)());
    await until(() => screen.queryByRole("button", { name: "Try again" }) !== null);
    await settle(100);
    expect(document.activeElement).toBe(heading());
  });

  it.each([
    ["once it has counted", () => Response.json(plan)],
    ["when the answer is the day's line, which has no button", DAY],
    // These two draw the heading afresh.
    ["when there is nothing to export", () => Response.json({ ...plan, items: 0 })],
    ["when signed out", () => Response.json({ error: "signed_out" }, { status: 401 })],
  ])("stays on the heading %s", async (_name, response) => {
    await pressed();
    const focused = await focusWhenGone(countingLine(), answer(response));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(focused).toBe(heading());
    await settle(100);
    expect(document.activeElement).toBe(heading());
  });

  it.each([
    ["another failure", FAILURE],
    ["a busy answer", () => sessionBusyResponse()],
  ])('goes back to "Try again" after %s', async (_name, response) => {
    await pressed();
    const focused = await focusWhenGone(countingLine(), answer(response));
    expect(focused).toBe(tryAgain());
    expect(document.activeElement).toBe(tryAgain());
  });

  it("stays where it was moved while it counted, after another failure", async () => {
    await pressed();
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      act(() => elsewhere.focus());
      const focused = await focusWhenGone(countingLine(), answer(FAILURE));
      expect(focused).toBe(elsewhere);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });
});

// USE-251, docs/DESIGN.md, Accessibility checks: focus moves in the task that
// draws the change. Each state draws its own buttons, so the one with focus
// goes with that task, and a frame later is a frame on the page itself.
describe("the export page moves focus in the task that draws the change (USE-251)", () => {
  const h1 = () => screen.getByRole("heading", { level: 1 });
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const note = { id: "00000000-0000-4000-8000-000000000001", kind: "note", status: "ready", createdAt: plan.asOf, updatedAt: plan.asOf, url: null, finalUrl: null, sharedTitle: null, unreadable: false, note: "a made-up note", analyze: false, description: null, edited: null };
  let waiting: { url: string; resolve(response: Response): void }[];
  /** Answers the oldest request for `path` once the page has asked, outside `act`. */
  const answer = (path: string, response: Response) => () => {
    const at = waiting.findIndex((request) => request.url.startsWith(path));
    if (at < 0) throw new Error(`nothing asked for ${path}`);
    waiting.splice(at, 1)[0].resolve(response);
  };
  const asked = (path: string) => until(() => waiting.some((request) => request.url.startsWith(path)));

  beforeEach(() => {
    waiting = [];
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => new Promise<Response>((resolve) => waiting.push({ url: String(input), resolve })));
  });

  /** Counted, with "Start export" on offer and in focus. */
  async function counted() {
    const show = renderKept(page);
    await asked("/api/export");
    await act(async () => answer("/api/export", Response.json({ ...plan, items: 1 }))());
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    act(() => button("Start export").focus());
    return show;
  }

  /** Pressed: the export is building, and waits for the items. */
  async function started() {
    const show = await counted();
    const start = button("Start export");
    const focused = await focusWhenGone(start, () => start.click());
    await asked("/api/export/items");
    return { show, focused };
  }
  /** Building, with focus on "Cancel export", which every other state draws afresh or not at all. */
  async function onCancelExport() {
    await started();
    const cancel = button("Cancel export");
    act(() => cancel.focus());
    return cancel;
  }
  const items = () => Response.json({ items: [note], nextCursor: null, owner: OWNER });

  it("to the heading, when the count on arrival finds nothing to export", async () => {
    render(page("visible"));
    await asked("/api/export");
    const before = h1();
    expect(document.activeElement).toBe(before);
    const focused = await focusWhenGone(before, answer("/api/export", Response.json({ ...plan, items: 0 })));
    expect(screen.getByText("Nothing to export yet")).toBeTruthy();
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
  });

  it("to the heading, as the build starts", async () => {
    const { focused } = await started();
    expect(h1().textContent).toBe("Building your export");
    expect(focused).toBe(h1());
  });

  it("to Save export, as it is ready, and to the heading once it is sent", async () => {
    const saveFocused = await focusWhenGone(await onCancelExport(), answer("/api/export/items", items()));
    expect(h1().textContent).toBe("Your export is ready");
    const save = button("Save export");
    expect(saveFocused).toBe(save);
    act(() => save.click());
    await asked("/api/session");
    const doneFocused = await focusWhenGone(save, answer("/api/session", new Response(null, { status: 204 })));
    expect(h1().textContent).toBe("Export finished");
    expect(doneFocused).toBe(h1());
    expect(document.activeElement).toBe(doneFocused);
  });

  it.each([
    ["signed out", Response.json({ error: "signed_out" }, { status: 401 }), "You've been signed out"],
    ["signed in to another account", Response.json({ error: "account_changed" }, { status: 409 }), "Export stopped"],
  ])("to the heading, when the build stops because the tab is %s", async (_why, response, words) => {
    const focused = await focusWhenGone(await onCancelExport(), answer("/api/export/items", response));
    expect(h1().textContent).toBe(words);
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
  });

  it("to the heading, when the build stops under an open Stop this export?, which closes first", async () => {
    const cancel = await onCancelExport();
    act(() => cancel.click());
    const dialog = document.querySelector("dialog[open]") as HTMLDialogElement;
    expect(dialog.contains(document.activeElement)).toBe(true);
    let open: boolean | null = null;
    const focused = await focusWhenDrawn(
      () => !cancel.isConnected && ((open ??= dialog.open), true),
      answer("/api/export/items", Response.json({ error: "signed_out" }, { status: 401 })),
    );
    expect(open).toBe(false);
    expect(focused).toBe(h1());
    expect(document.activeElement).toBe(focused);
  });

  // USE-399: either way the page goes back to counting, whose button is gone too.
  const COUNTS: [string, () => Response][] = [
    ["once it has counted", () => Response.json(plan)],
    ["when counting fails", () => Response.json({ error: "unavailable" }, { status: 503 })],
  ];
  /** Back to counting, with focus on its heading, which the page scrolls to; and still there after the count's answer. */
  async function expectCounting(focused: Element | null, focus: MockInstance<HTMLElement["focus"]>, response: Response) {
    expect(h1().textContent).toBe("Download everything");
    expect(focused).toBe(h1());
    expect(focus.mock.contexts.at(-1)).toBe(h1());
    expect(focus.mock.lastCall).toEqual([]);
    focus.mockRestore();
    await asked("/api/export");
    const line = screen.getByText("Counting what you've saved…").closest("p")!;
    expect(await focusWhenGone(line, answer("/api/export", response))).toBe(h1());
    await settle(100);
    expect(document.activeElement).toBe(h1());
  }

  it.each(COUNTS)("to the heading, as Stop export goes back to counting, and stays %s", async (_when, response) => {
    const cancel = await onCancelExport();
    act(() => cancel.click());
    const stop = button("Stop export");
    act(() => stop.focus());
    waiting = [];
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await expectCounting(await focusWhenGone(cancel, () => stop.click()), focus, response());
  });

  it.each(COUNTS)("to the heading, as Cancel export on Export stopped goes back to counting, and stays %s", async (_when, response) => {
    await started();
    for (let tries = 0; tries < 20 && h1().textContent !== "Export stopped"; tries += 1) {
      for (const request of waiting.splice(0)) request.resolve(new Response(null, { status: 500 }));
      await settle(5_000);
    }
    expect(h1().textContent).toBe("Export stopped");
    const cancel = button("Cancel export");
    act(() => cancel.focus());
    waiting = [];
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await expectCounting(await focusWhenGone(cancel, () => cancel.click()), focus, response());
  });

  it("to the heading, as the page is shown again, and to counting's own once that is drawn", async () => {
    const { show } = await started();
    const building = h1();
    act(() => show("hidden"));
    await settle();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    const at = building.closest<HTMLElement>("[style]")!;
    expect(at.style.display).toBe("none");
    expect(await focusWhenDrawn(() => at.style.display !== "none", () => show("visible"))).toBe(building);
    await until(() => !building.isConnected);
    expect(h1().textContent).toBe("Download everything");
    expect(document.activeElement).toBe(h1());
  });
});

// USE-253, docs/DESIGN.md, "A heading that takes focus is read once". Focus
// goes to the heading, which a screen reader reads with the paragraph that
// describes it, so an alert with the same words would be heard as well.
describe("an export that stops is read once, from its heading (USE-253)", () => {
  const IMAGE = "00000000-0000-4000-8000-000000000002";
  const note = { id: "00000000-0000-4000-8000-000000000001", kind: "note", status: "ready", createdAt: plan.asOf, updatedAt: plan.asOf, url: null, finalUrl: null, sharedTitle: null, unreadable: false, note: "a made-up note", analyze: false, description: null, edited: null };
  const h1 = () => screen.getByRole("heading", { level: 1 });
  /** What describes the heading, as a screen reader reads it with the heading. */
  const description = () => (h1().getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  const alertRegion = () => document.querySelector<HTMLElement>('p[role="alert"]')!;
  let answers: { plan: object; items: () => Response; links: () => Response };

  beforeEach(() => {
    answers = {
      plan: { ...plan, items: 1 },
      items: () => Response.json({ items: [note], nextCursor: null, owner: OWNER }),
      links: () => Response.json({ error: "export_limit", allowance: { cap: 200, today: "2026-12-10", week: [{ day: "2026-12-10", images: 200 }] } }, { status: 429 }),
    };
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/export") return Response.json(answers.plan);
      if (url.startsWith("/api/export/items")) return answers.items();
      if (url === "/api/export/links") return answers.links();
      if (url === "/api/session") return new Response(null, { status: 204 });
      throw new Error(`unexpected request ${url}`);
    });
  });

  async function start(tree = page("visible")) {
    render(tree);
    await until(() => screen.queryByRole("button", { name: "Start export" }) !== null);
    // Until "Ready to export: …" has been said, with nothing waiting after it.
    await listen(2000);
    const heardThere = { alerts: heard(alertRegion()), statuses: heard(region()) };
    act(() => screen.getByRole("button", { name: "Start export" }).click());
    return heardThere;
  }

  const withImage = { ...plan, items: 1, images: 1, bytes: 1000, parts: [{ number: 1, bytes: 1000, images: [{ id: IMAGE, bytes: 1000 }] }] };
  // The last: what the status said before the heading took focus. An export that stops at once never says that it started.
  const STOPS: [string, () => void, string, RegExp, string[]][] = [
    ["at the weekly image limit", () => (answers.plan = withImage), "Weekly image limit reached", /^Nothing has been saved yet\. .*Then start the export again; it begins from part 1\.$/, []],
    ["for the day", () => (answers.items = () => Response.json({ error: "slow_down", retryAfter: 6 * 60 * 60 }, { status: 429, headers: { "retry-after": String(6 * 60 * 60) } })), "Export stopped for today", /^Nothing was saved\. You've reached today's limit for exporting\./, []],
    ["after an error on our side", () => (answers.items = () => new Response(null, { status: 500 })), "Export stopped", /^Something went wrong on our side while building your export\.$/, ["Export started."]],
    ["signed out", () => (answers.items = () => Response.json({ error: "signed_out" }, { status: 401 })), "You've been signed out", /^Nothing was saved\. Sign in again, then start the export again\.$/, []],
    ["signed in to another account", () => (answers.items = () => Response.json({ error: "account_changed" }, { status: 409 })), "Export stopped", /^This tab is signed in to a different account now\./, []],
  ];

  it.each(STOPS)("%s: focus moves to a new heading, described by its paragraph, and nothing is said after it", async (_why, set, words, paragraph, saidBefore) => {
    set();
    const { alerts, statuses } = await start();
    const before = h1();
    for (let waited = 0; waited < 60_000 && h1().textContent !== words; waited += 500) await settle(500);
    expect(h1().textContent).toBe(words);
    expect(document.activeElement).toBe(h1());
    // Focus may be on the building state's heading: a screen reader hears of it only as it moves to another element.
    expect(before.isConnected).toBe(false);
    expect(description()).toMatch(paragraph);
    await listen(10_000);
    expect(alerts.filter(Boolean)).toEqual([]);
    expect(statuses.filter(Boolean)).toEqual(saidBefore);
  });

  it.each(STOPS)("%s while a question is open: 'Export started.', which waited behind it, isn't said after the heading", async (_why, set, words) => {
    set();
    const { alerts, statuses } = await start();
    act(() => screen.getByRole("button", { name: "Cancel export" }).click());
    for (let waited = 0; waited < 60_000 && h1().textContent !== words; waited += 500) await settle(500);
    expect(h1().textContent).toBe(words);
    await listen(10_000);
    expect(statuses.filter(Boolean)).toEqual([]);
    expect(alerts.filter(Boolean)).toEqual([]);
  });

  /** Sent to the downloads: Done. */
  async function done() {
    const texts = await start();
    await until(() => screen.queryByRole("button", { name: "Save export" }) !== null);
    await listen(5000);
    texts.statuses.length = 0;
    act(() => screen.getByRole("button", { name: "Save export" }).click());
    await until(() => h1().textContent === "Export finished");
    expect(h1().textContent).toBe("Export finished");
    await listen(5000);
    return texts;
  }

  it("Done says no status when it would only repeat the heading, whose paragraph, with file names, isn't read out", async () => {
    const { statuses, alerts } = await done();
    expect(statuses.filter(Boolean)).toEqual([]);
    expect(alerts.filter(Boolean)).toEqual([]);
    expect(h1().hasAttribute("aria-describedby")).toBe(false);
  });

  it("Done says what couldn't be included", async () => {
    answers.plan = { ...plan, items: 1, missingIds: [IMAGE] };
    const { statuses } = await done();
    expect(statuses.filter(Boolean)).toEqual(["Export finished. 1 image couldn't be included."]);
  });

  // TalkBack read "Export started." once more after "Stop export", because
  // the region still held it as the page came back from behind the question.
  it("'Stop export' is followed by nothing that was said before it", async () => {
    // The items never come: the build goes on until it is stopped.
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/export") return Response.json(answers.plan);
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    });
    const { statuses } = await start();
    await until(() => region().textContent === "Export started.");
    expect(region().textContent).toBe("Export started.");
    act(() => screen.getByRole("button", { name: "Cancel export" }).click());
    expect(region().textContent).toBe("");
    await listen(3000);
    statuses.length = 0;
    act(() => screen.getByRole("button", { name: "Stop export" }).click());
    await until(() => region().textContent !== "");
    await listen(5000);
    expect(statuses.filter(Boolean)).toEqual(["Ready to export: 1 item and 0 images, in one file."]);
  });

  // A part got ready while the question was open. Its words wait until the
  // question closes, and aren't true any more once the export is stopped or left.
  it.each<[string, () => HTMLElement, string[]]>([
    ["Stop export", () => screen.getByRole("button", { name: "Cancel export" }), ["Ready to export: 1 item and 0 images, in one file."]],
    ["Leave", () => screen.getByRole("link", { name: "Back" }), []],
  ])("'%s' drops what waited behind the question", async (answer, asks, after) => {
    let answerItems: (response: Response) => void = () => {};
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/export") return Response.json(answers.plan);
      if (url.startsWith("/api/export/items")) return new Promise<Response>((resolve) => (answerItems = resolve));
      throw new Error(`unexpected request ${url}`);
    });
    const { statuses } = await start(withHeader("visible"));
    await until(() => region().textContent === "Export started.");
    act(() => asks().click());
    statuses.length = 0;
    await act(async () => answerItems(answers.items()));
    await until(() => screen.queryByRole("button", { name: "Save export", hidden: true }) !== null);
    expect(screen.queryByRole("button", { name: "Save export", hidden: true })).not.toBeNull();
    await listen(3000);
    expect(statuses.filter(Boolean)).toEqual([]);
    act(() => screen.getByRole("button", { name: answer }).click());
    await until(() => region().textContent !== "");
    await listen(8000);
    expect(statuses.filter(Boolean)).toEqual(after);
  });

  // The question is still open when the tab turns out to be signed out. "Your
  // export is ready to save." waited behind it, and isn't true any more.
  it.each<[string, Response, string]>([
    ["signed out", Response.json({ error: "signed_out" }, { status: 401 }), "You've been signed out"],
    ["signed in to another account", Response.json({ error: "account_changed" }, { status: 409 }), "Export stopped"],
  ])("%s while a question is open: what waited behind it isn't said after the heading", async (_why, session, words) => {
    let answerItems: (response: Response) => void = () => {};
    let checked = new Response(null, { status: 204 });
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/export") return Response.json(answers.plan);
      if (url.startsWith("/api/export/items")) return new Promise<Response>((resolve) => (answerItems = resolve));
      if (url === "/api/session") return checked.clone();
      throw new Error(`unexpected request ${url}`);
    });
    const { alerts, statuses } = await start();
    await until(() => region().textContent === "Export started.");
    act(() => screen.getByRole("button", { name: "Cancel export" }).click());
    await act(async () => answerItems(answers.items()));
    await listen(3000);
    expect(screen.queryByRole("button", { name: "Save export", hidden: true })).not.toBeNull();
    statuses.length = 0;
    checked = session;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await until(() => h1().textContent === words);
    expect(h1().textContent).toBe(words);
    await listen(10_000);
    expect(statuses.filter(Boolean)).toEqual([]);
    expect(alerts.filter(Boolean)).toEqual([]);
  });
});

// USE-392. TalkBack drops what is waiting to be said as it lands on what took
// focus, so a count that failed again is said once it has landed, and the
// first press of "Try again" must move focus to an element that it hasn't
// been told of yet.
describe('"Try again" after a count that failed, and what is said (USE-392)', () => {
  const h1 = () => screen.getByRole("heading", { level: 1 });
  const FAILED = "Couldn't count what you've saved. Something went wrong on our side. Try again.";
  /** What the page's alerts hold now. */
  const said = () => [...document.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent).join("");
  let waiting: ((response: Response) => void)[];
  const answer = (response: Response) => act(async () => waiting.shift()!(response));

  beforeEach(async () => {
    waiting = [];
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>((resolve) => waiting.push(resolve)));
    render(page("visible"));
    await settle();
    await answer(Response.json({ error: "unavailable" }, { status: 503 }));
    await until(() => screen.queryByRole("button", { name: "Try again" }) !== null);
    // Past what the count on arrival says.
    await listen(5000);
  });

  it("the first press moves focus to a heading other than the one that had it on arrival", async () => {
    const onArrival = h1();
    const button = screen.getByRole("button", { name: "Try again" });
    act(() => button.focus());
    act(() => button.click());
    expect(onArrival.isConnected).toBe(false);
    expect(h1().textContent).toBe("Download everything");
    expect(document.activeElement).toBe(h1());
    // The same one once it has counted: focus isn't lost with it.
    const counting = h1();
    await answer(Response.json(plan));
    expect(screen.getByRole("button", { name: "Start export" })).toBeTruthy();
    expect(h1()).toBe(counting);
    expect(document.activeElement).toBe(counting);
  });

  it("a press that left focus on the heading moves it to the new one, and another failure to the button", async () => {
    const onArrival = h1();
    expect(document.activeElement).toBe(onArrival);
    act(() => screen.getByRole("button", { name: "Try again" }).click());
    expect(onArrival.isConnected).toBe(false);
    expect(document.activeElement).toBe(h1());
    await answer(Response.json({ error: "unavailable" }, { status: 503 }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
  });

  it("focus moved elsewhere before the press stays there", async () => {
    const other = document.body.appendChild(document.createElement("button"));
    act(() => other.focus());
    act(() => screen.getByRole("button", { name: "Try again" }).click());
    expect(document.activeElement).toBe(other);
    await answer(Response.json({ error: "unavailable" }, { status: 503 }));
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("another failure is said once, 2 seconds after it shows, when focus is back on the button", async () => {
    const button = screen.getByRole("button", { name: "Try again" });
    act(() => button.focus());
    act(() => button.click());
    await answer(Response.json({ error: "unavailable" }, { status: 503 }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText(FAILED).closest('[role="alert"]')).toBeNull();
    await settle(1900);
    expect(said()).toBe("");
    await settle(200);
    expect(said()).toBe(FAILED);
    await settle(1500);
    expect(said()).toBe("");
    await listen(60_000);
    expect(said()).toBe("");
  });
});
