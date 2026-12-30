import { act, fireEvent, render } from "@testing-library/react";
import { Activity, createElement, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_BUSY } from "@/lib/auth/session-busy";
import { resetLiveHalt } from "@/lib/items/live";
import { handOffFor, resetOpened, type SeenRow } from "@/lib/items/opened";
import { toListItem, UNREADABLE_TITLE, type ListItem } from "@/lib/items/summary";
import type { ShrunkImage } from "@/lib/save/shrink";
import { EMPTY_DRAFT, INITIAL_SAVE_STATE, type Sending } from "@/lib/save/state";

import { AddControl } from "./add-control";
import { ItemList, LoadError } from "./item-list";
import { REGION_GAP_MS, REGION_HOLD_MS } from "./live-region";
import { SaveProvider, useSave } from "./save-provider";
import { resetPauseSaid } from "./waiting-rows";

// Home's waiting rows turn into their finished rows by themselves while home
// is on screen (USE-336; arch207's plan, tests 10 to 16). A made-up clock and
// a made-up server: each status ask is answered at once with what the test
// says, and every request is recorded.

vi.mock("next/link", () => ({
  default: ({ href, children, className, onNavigate }: { href: unknown; children?: ReactNode; className?: string; onNavigate?: () => void }) =>
    createElement("a", { href: String(href), className, onClick: (event: Event) => (event.preventDefault(), onNavigate?.()) }, children),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }));
// A chosen image is made smaller at once, with no small copy to send.
vi.mock("@/lib/save/shrink", async (original) => ({
  ...(await original<typeof import("@/lib/save/shrink")>()),
  shrinkImage: async (): Promise<ShrunkImage> => ({ blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null }),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");

const idOf = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;

/** A row saved `n` minutes after 12:50, the higher the newer: with the clock at 13:00, every one is young. */
function item(n: number, change: Partial<ListItem> = {}): ListItem {
  const minute = 50 + Math.floor(n / 10);
  return {
    ...toListItem({ id: idOf(n), kind: "link", status: "pending", sourceUrl: `https://example.com/made-up-${n}`, note: null, skipAi: false, createdAt: `2026-12-05T12:${minute}:${String(n % 10).padStart(2, "0")}+00:00`, title: null }),
    ...change,
  };
}

/** What the list itself would draw for row `n` finished: the row an answer carries. */
const READY: (n: number) => SeenRow = (n) => ({ status: "ready", title: `Made-up page ${n}`, titleFrom: "title", site: "example.com", notAnalyzed: false, unreadable: false, heading: `Made-up page ${n}` });
const FAILED: (n: number) => SeenRow = (n) => ({ status: "failed", title: `example.com/made-up-${n}`, titleFrom: "link", site: "example.com", notAnalyzed: false, unreadable: false, heading: "example.com" });
const UNREADABLE: SeenRow = { status: "ready", title: "", titleFrom: "kind", site: null, notAnalyzed: false, unreadable: true, heading: UNREADABLE_TITLE };
const asListItem = (n: number, row: SeenRow): ListItem => ({ ...item(n), status: row.status, title: row.title, site: row.site, notAnalyzed: row.notAnalyzed, unreadable: row.unreadable, thumbUrl: null, heading: row.heading });

type ListProps = ComponentProps<typeof ItemList>;
const HOME: ListProps = { owner: OWNER, initial: { items: [item(3), item(2, { status: "ready", title: "Made-up ready page" }), item(1)], nextCursor: null }, serverNow: LOADED_AT, importBacklog: null };

const saver: { dispatch: ReturnType<typeof useSave>["dispatch"] } = { dispatch: () => {} };
const save = (action: Parameters<ReturnType<typeof useSave>["dispatch"]>[0]) => saver.dispatch(action);
function Saver() {
  Object.assign(saver, { dispatch: useSave().dispatch });
  return null;
}

/** `row` saved in this visit as the sheet saves one: shown at the tap, saving (USE-172). Nothing is sent. */
function startSave(row: ListItem) {
  const sending: Sending =
    row.kind === "image"
      ? { kind: "image", input: { id: row.id, blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", note: "" } }
      : { kind: "text", input: { kind: "note", id: row.id, note: "x" } };
  save({ type: "start", key: 0, item: { ...row, status: "saving" }, draft: { ...EMPTY_DRAFT, id: row.id, text: "x" }, sending, quiet: false });
}

/** `row` saved in this visit, and its save answered: pending (USE-172). */
function saved(row: ListItem) {
  startSave(row);
  save({ type: "saved", id: row.id, skipAi: false });
}

/** Home as the router holds it, with the sheet after the list as on the page. */
function home(mode: "visible" | "hidden", props: Partial<ListProps> = {}) {
  const main = createElement("main", null, createElement(ItemList, { ...HOME, ...props }), createElement(AddControl));
  return createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, createElement(Activity, { mode } as ActivityProps, main), createElement(Saver));
}

type Finished = Record<string, SeenRow>;
type Reply = { status?: number; body?: Record<string, unknown>; headers?: Record<string, string> };

/**
 * The made-up server. A status ask is answered at once: `finished` rows with
 * their row, the others waiting, or `reply` as given. A page read waits for
 * `answerPage`, or for `failPage`. Every request is recorded.
 */
function server() {
  const asked: { path: string; ids: string[]; account: string | null; at: number }[] = [];
  const pages: ((response: Response | Promise<Response>) => void)[] = [];
  const world = { finished: {} as Finished, reply: null as Reply | null, owner: OWNER };
  /** The ids of the items saved through the sheet, in order. */
  const saved: string[] = [];
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const url = new URL(input, "https://tuckaway.example");
    asked.push({ path: url.pathname, ids: url.searchParams.getAll("id"), account: new Headers(init.headers).get("x-tuckaway-account"), at: Date.now() });
    if (url.pathname === "/api/capture/upload") return Promise.resolve(new Response(null, { status: 201 }));
    if (url.pathname === "/api/capture") {
      saved.push((JSON.parse(String(init.body)) as { id: string }).id);
      return Promise.resolve(Response.json({ skipAi: false }, { status: 201 }));
    }
    if (url.pathname !== "/api/items/status") return new Promise<Response>((resolve) => pages.push(resolve));
    if (world.reply) return Promise.resolve(Response.json(world.reply.body ?? {}, { status: world.reply.status ?? 200, headers: world.reply.headers }));
    const items = url.searchParams.getAll("id").map((id) => (world.finished[id] ? { id, status: world.finished[id].status, savedAt: "2026-12-05T12:50:00.000000Z", row: world.finished[id] } : { id, status: "pending", savedAt: "2026-12-05T12:59:00.000000Z" }));
    return Promise.resolve(Response.json({ items, now: new Date(Date.now()).toISOString(), owner: world.owner }));
  });
  return {
    asked,
    world,
    saved,
    statusAsks: () => asked.filter((one) => one.path === "/api/items/status"),
    async answerPage(body: Record<string, unknown>) {
      pages.shift()?.(Response.json({ importBacklog: null, budget: null, owner: OWNER, nextCursor: null, ...body }));
      await wait(0);
    },
    /** Answers the page read with no rows: `response` as it is, or a connection that was lost. */
    async failPage(response: Response | null) {
      pages.shift()?.(response ?? Promise.reject(new TypeError("Failed to fetch")));
      await wait(0);
    },
  };
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const rowOf = (n: number, inside: ParentNode = document) => inside.querySelector<HTMLAnchorElement>(`main li a[href="/items/${idOf(n)}"]`)!.closest("li")!;
const linkOf = (n: number) => document.querySelector<HTMLAnchorElement>(`main li a[href="/items/${idOf(n)}"]`)!;
/** The list's own "Show more": never a row's Delete (USE-214). */
const showMore = () => document.querySelector<HTMLButtonElement>("main section button:not([data-row-delete])")!;
/** The polite status region that said `text`, drawn outside the list. */
const regionSaying = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="status"]')].find((element) => element.textContent === text);

/** Every text a status region on the page holds from now on, in order, as a screen reader would meet them. */
function heard(): string[] {
  const texts: string[] = [];
  const last = new Map<Element, string>();
  new MutationObserver(() => {
    for (const element of document.querySelectorAll('[role="status"], [role="alert"]')) {
      const text = element.textContent ?? "";
      if (text && text !== last.get(element)) texts.push(text);
      last.set(element, text);
    }
  }).observe(document.body, { childList: true, characterData: true, subtree: true });
  return texts;
}

/**
 * The row as the list draws a row read already finished: what the answer's
 * row must look like. Looked up in its own drawing, because home's own row is
 * in the page too, before it (USE-366).
 */
function drawnFinished(n: number, row: SeenRow): string {
  const view = render(
    // A millisecond later, so it is a page new to home and asks for nothing.
    createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, createElement("main", null, createElement(ItemList, { ...HOME, serverNow: LOADED_AT + 1, initial: { items: [asListItem(n, row)], nextCursor: null } }))),
  );
  const fresh = rowOf(n, view.container);
  expect(fresh).not.toBe(rowOf(n));
  const html = fresh.outerHTML;
  view.unmount();
  return html;
}

/** Saves a note through the add sheet, as a person does: its row is the one this page builds. */
async function saveNote(text: string) {
  await act(async () => void fireEvent.click(document.querySelector<HTMLButtonElement>("main > button")!));
  const dialog = document.querySelector("dialog")!;
  await act(async () => void fireEvent.change(dialog.querySelector("textarea")!, { target: { value: text } }));
  await act(async () => void fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!));
  await wait(0);
}

/** Saves an image through the add sheet, as a person does. */
async function saveImage() {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:made-for-this-draft");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  await act(async () => void fireEvent.click(document.querySelector<HTMLButtonElement>("main > button")!));
  const dialog = document.querySelector("dialog")!;
  const picker = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => void fireEvent.change(picker, { target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })] } }));
  await wait(0);
  await act(async () => void fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!));
  await wait(0);
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers({ now: LOADED_AT });
  resetOpened();
  resetLiveHalt();
  resetPauseSaid();
  setVisibility("visible");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("home's waiting rows turn by themselves (USE-336)", () => {
  it("asks about the waiting rows 10 s after the page's answer, makes no other request, and draws a finished row exactly as a finished row is drawn", async () => {
    const network = server();
    render(home("visible"));
    await wait(9_999);
    expect(network.asked).toEqual([]);
    network.world.finished[idOf(3)] = READY(3);
    await wait(1);
    expect(network.asked).toEqual([{ path: "/api/items/status", ids: [idOf(3), idOf(1)], account: OWNER, at: LOADED_AT + 10_000 }]);
    expect(rowOf(3).outerHTML).toBe(drawnFinished(3, READY(3)));
    // The other still waits, and is asked about 10 s later, alone.
    await wait(10_000);
    expect(network.statusAsks().at(-1)!.ids).toEqual([idOf(1)]);
    expect(network.asked.filter((one) => one.path !== "/api/items/status")).toEqual([]);
  });

  it("turns a row saved in this visit 10 s after its save's answer, in place, with focus, the search text and the order unchanged", async () => {
    const network = server();
    render(home("visible", { initial: { items: [item(2, { status: "ready", title: "Made-up ready page" })], nextCursor: null } }));
    await wait(5_000);
    await act(async () => saved(item(9)));
    const search = document.querySelector<HTMLInputElement>("main input")!;
    act(() => linkOf(9).focus());
    const [li, link] = [rowOf(9), linkOf(9)];
    const order = [...document.querySelectorAll("main li")].map((row) => row.textContent);
    network.world.finished[idOf(9)] = FAILED(9);
    await wait(9_999);
    expect(network.statusAsks()).toEqual([]);
    await wait(1);
    expect(network.statusAsks().map((one) => one.ids)).toEqual([[idOf(9)]]);
    expect(rowOf(9)).toBe(li);
    expect(linkOf(9)).toBe(link);
    expect(document.activeElement).toBe(link);
    // The tint it arrived on (USE-312) fades over 600ms, long before this. The
    // simulated page never ends a fade, as a browser does, so it is ended
    // here, and home's own code then takes the tint away.
    expect(li.className).toContain("arrive-tint");
    const fades = li.getAnimations();
    expect(fades).toHaveLength(1);
    await act(async () => fades[0].finish());
    expect(li.className).not.toContain("arrive-tint");
    expect(rowOf(9).outerHTML).toBe(drawnFinished(9, FAILED(9)));
    expect([...document.querySelectorAll("main li")]).toHaveLength(order.length);
    expect(search.value).toBe("");
  });

  it("keeps a row's li and link, and focus on its link, when it turns \"can't be shown\"", async () => {
    const network = server();
    render(home("visible"));
    act(() => linkOf(3).focus());
    const [li, link] = [rowOf(3), linkOf(3)];
    network.world.finished[idOf(3)] = UNREADABLE;
    await wait(10_000);
    expect(rowOf(3)).toBe(li);
    expect(linkOf(3)).toBe(link);
    expect(document.activeElement).toBe(link);
    expect(li.textContent).toContain("This item can't be shown");
    expect(li.outerHTML).toBe(drawnFinished(3, UNREADABLE));
  });

  it("hands the item page, at a tap on a row an answer finished, the heading the answer carries (USE-313)", async () => {
    const network = server();
    render(home("visible"));
    expect(item(3).heading).toBe("example.com");
    network.world.finished[idOf(3)] = READY(3);
    network.world.finished[idOf(1)] = UNREADABLE;
    await wait(10_000);
    act(() => linkOf(3).click());
    expect(handOffFor(idOf(3))).toEqual({ id: idOf(3), kind: "link", heading: "Made-up page 3", unreadable: false });
    act(() => linkOf(1).click());
    expect(handOffFor(idOf(1))).toEqual({ id: idOf(1), kind: "link", heading: UNREADABLE_TITLE, unreadable: true });
  });

  it("turns a row from a \"Show more\" page too", async () => {
    const network = server();
    render(home("visible", { initial: { items: [item(2, { status: "ready", title: "Made-up ready page" })], nextCursor: "made-up-cursor" } }));
    await act(async () => showMore().click());
    await network.answerPage({ items: [item(1)] });
    network.world.finished[idOf(1)] = READY(1);
    await wait(10_000);
    expect(network.statusAsks().map((one) => one.ids)).toEqual([[idOf(1)]]);
    expect(rowOf(1).outerHTML).toBe(drawnFinished(1, READY(1)));
  });

  it("turns the rows saved in this visit on the screen for a list that couldn't be loaded", async () => {
    const network = server();
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, createElement("main", null, createElement(LoadError, { owner: OWNER, serverNow: LOADED_AT })), createElement(Saver)));
    await act(async () => saved(item(9)));
    network.world.finished[idOf(9)] = READY(9);
    const texts = heard();
    await wait(10_000);
    expect(network.statusAsks().map((one) => one.ids)).toEqual([[idOf(9)]]);
    expect(rowOf(9).textContent).toContain("Made-up page 9");
    await wait(REGION_GAP_MS);
    expect(texts).toContain("A page you saved is ready.");
  });
});

describe("a save on a device whose clock is slow (USE-336, QA's finding)", () => {
  // 30 rows wait that the server dated 12:50 to 12:53; the device's clock
  // says 12:45, 15 minutes behind the server's 13:00, so a row saved here is
  // dated before all of them. It is still named in the first ask after it.
  const waiting = (from: number, count: number) => Array.from({ length: count }, (_, n) => item(from + n));
  const SLOW = LOADED_AT - 15 * 60_000;

  it("names a row saved through the sheet, before home's first answer, in the first status ask", async () => {
    vi.setSystemTime(SLOW);
    const network = server();
    render(home("visible", { initial: { items: waiting(1, 30), nextCursor: null } }));
    await wait(5_000);
    await saveNote("A made-up note saved on a slow clock");
    expect(network.saved).toHaveLength(1);
    await wait(10_000);
    const [first] = network.statusAsks();
    expect(first.ids).toHaveLength(25);
    expect(first.ids[0]).toBe(network.saved[0]);
  });

  it("names an image saved through the sheet, before home's first answer, in the first status ask once it is stored", async () => {
    vi.setSystemTime(SLOW);
    const network = server();
    render(home("visible", { initial: { items: waiting(1, 30), nextCursor: null } }));
    await wait(5_000);
    await saveImage();
    expect(network.saved).toHaveLength(1);
    await wait(10_000);
    const [first] = network.statusAsks();
    expect(first.ids).toHaveLength(25);
    expect(first.ids[0]).toBe(network.saved[0]);
  });

  it("numbers two saves through the sheet in the order they were made: the later is named first, though its id is the lower", async () => {
    vi.setSystemTime(SLOW);
    const [higher, lower] = ["ffffffff-ffff-4fff-bfff-ffffffffffff", "00000000-0000-4000-8000-0000000000aa"];
    const ids = vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(higher).mockReturnValueOnce(lower);
    try {
      const network = server();
      render(home("visible", { initial: { items: waiting(1, 30), nextCursor: null } }));
      await wait(5_000);
      await saveNote("A first made-up note");
      await wait(1_000);
      await saveNote("A second made-up note");
      expect(network.saved).toEqual([higher, lower]);
      await wait(10_000);
      const [first] = network.statusAsks();
      // Saves with the same number, or numbers that don't grow, are put in the ids' order or the saves' own.
      expect(first.ids.slice(0, 2)).toEqual([lower, higher]);
    } finally {
      ids.mockRestore();
    }
  });

  it("names a row saved through the sheet after Show more first in the next status ask", async () => {
    vi.setSystemTime(SLOW);
    const network = server();
    render(home("visible", { initial: { items: waiting(31, 30), nextCursor: "made-up-cursor" } }));
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(1);
    // Older rows, waiting, that no answer has named.
    await act(async () => showMore().click());
    await network.answerPage({ items: waiting(1, 30) });
    await saveNote("Another made-up note saved on a slow clock");
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(2);
    expect(network.statusAsks()[1].ids[0]).toBe(network.saved[0]);
  });
});

describe("what QA found no test held (USE-336)", () => {
  const PAUSED = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user" as const, resumesAt: "2026-12-06T00:00:00.000Z" };
  const CLEAR = { spentUsd: 0.1, ceilingUsd: 0.3, paused: null, resumesAt: null };
  /** Home's pause notice itself, not a status region. */
  const pauseNoticeShown = () => [...document.querySelectorAll("main p")].some((p) => p.getAttribute("role") !== "status" && /Reading is paused/.test(p.textContent ?? ""));

  it("asks nothing about an image saved in this visit while it uploads, and asks about it once its upload is answered", async () => {
    const network = server();
    render(home("visible"));
    const image = { ...item(9), kind: "image" as const, thumbUrl: null };
    act(() => startSave(image));
    await wait(30_000);
    const whileUploading = network.statusAsks().flatMap((ask) => ask.ids);
    expect(whileUploading.length).toBeGreaterThan(0);
    expect(whileUploading).not.toContain(idOf(9));
    act(() => save({ type: "saved", id: idOf(9), skipAi: false }));
    network.world.finished[idOf(9)] = READY(9);
    await wait(11_000);
    expect(network.statusAsks().flatMap((ask) => ask.ids)).toContain(idOf(9));
    expect(linkOf(9).textContent).toContain("Made-up page 9");
  });

  it("shows home's pause notice when an answer says reading is now paused, and says a pause once a visit", async () => {
    const network = server();
    const texts = heard();
    render(home("visible"));
    const pending = (ids: string[]) => ids.map((id) => ({ id, status: "pending", savedAt: "2026-12-05T12:59:00.000000Z" }));
    const replyWith = (budget: unknown) => (network.world.reply = { body: { items: pending([idOf(3), idOf(1)]), now: new Date(Date.now()).toISOString(), owner: OWNER, budget } });
    expect(pauseNoticeShown()).toBe(false);
    replyWith(PAUSED);
    await wait(10_500);
    await wait(REGION_HOLD_MS + REGION_GAP_MS);
    expect(pauseNoticeShown()).toBe(true);
    // The pause ends by an answer, then starts again: not said a second time in this visit.
    replyWith(CLEAR);
    await wait(14 * 60_000 + 500);
    expect(pauseNoticeShown()).toBe(false);
    replyWith({ ...PAUSED, resumesAt: "2026-12-06T01:00:00.000Z" });
    await wait(15 * 60_000);
    await wait(REGION_HOLD_MS + REGION_GAP_MS);
    expect(pauseNoticeShown()).toBe(true);
    expect(texts.filter((text) => /^Reading paused/.test(text))).toHaveLength(1);
  });
});

describe("arch194's case (USE-336, test 11)", () => {
  it("shows a row finished when it finished, was sent back to wait by a first page, and finished the same way again", async () => {
    const network = server();
    const view = render(home("visible"));
    network.world.finished[idOf(3)] = READY(3);
    await wait(10_000);
    expect(rowOf(3).textContent).toContain("Made-up page 3");
    // Back: home's first page has it waiting again (sent back from another tab).
    view.rerender(home("hidden"));
    await wait(1_000);
    view.rerender(home("visible"));
    await wait(0);
    network.world.finished = {};
    await network.answerPage({ items: [item(3), item(2, { status: "ready", title: "Made-up ready page" }), item(1)] });
    expect(rowOf(3).textContent).toContain("Reading this page");
    // It finishes the same way again.
    network.world.finished[idOf(3)] = READY(3);
    await wait(10_000);
    expect(rowOf(3).textContent).toContain("Made-up page 3");
  });
});

describe("the takedown (USE-336, test 12)", () => {
  it.each([
    ["a 409", { status: 409, body: { error: "account_changed", message: "made-up" } }],
    ["an answer for another account", null],
  ])("on %s, shows the out-of-date notice, draws nothing and asks no more", async (_what, reply) => {
    const network = server();
    render(home("visible"));
    if (reply) network.world.reply = reply;
    else {
      network.world.owner = OTHER;
      network.world.finished[idOf(3)] = READY(3);
    }
    await wait(10_000);
    expect(document.body.textContent).toContain("This tab is out of date");
    expect(document.body.textContent).not.toContain("Made-up page 3");
    await wait(3_600_000);
    expect(network.statusAsks()).toHaveLength(1);
  });
});

describe("while Tuckaway is busy (USE-347)", () => {
  it("draws and says nothing for a busy answer, leaves the rows and focus as they are, and asks again after the wait it gives", async () => {
    const network = server();
    render(home("visible"));
    act(() => linkOf(3).focus());
    const link = linkOf(3);
    const texts = heard();
    // All the page draws but the rows' ages, which the time that passes moves on.
    const drawn = () => document.body.innerHTML.replaceAll(/\d+ minutes ago/g, "a while ago");
    const before = drawn();
    network.world.reply = { status: 503, body: { error: SESSION_BUSY, message: "made-up" }, headers: { "retry-after": "60", "x-tuckaway-busy": "1" } };
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(1);
    await wait(59_999);
    expect(network.asked).toHaveLength(1);
    expect(drawn()).toBe(before);
    expect(document.activeElement).toBe(link);
    expect(texts).toEqual([]);
    // No longer busy: the next ask turns the row.
    network.world.reply = null;
    network.world.finished[idOf(3)] = READY(3);
    await wait(1);
    expect(network.statusAsks().map((one) => one.at)).toEqual([LOADED_AT + 10_000, LOADED_AT + 70_000]);
    expect(rowOf(3).textContent).toContain("Made-up page 3");
    expect(linkOf(3)).toBe(link);
    expect(document.activeElement).toBe(link);
  });
});

// A page carries its rows' states, so home counts its next ask from it, as from an ask's own answer.
describe("when home asks next, after \"Show more\" (USE-348)", () => {
  const WITH_MORE: Partial<ListProps> = { initial: { ...HOME.initial, nextCursor: "made-up-cursor" } };
  const OLDER = { items: [item(0, { status: "ready", title: "An older made-up page" })] };
  const press = () => act(async () => showMore().click());
  /** When home asked about its waiting rows, in ms after its page was read. */
  const askedAt = (network: ReturnType<typeof server>) => network.statusAsks().map((one) => one.at - LOADED_AT);

  it("asks 10 s after a page's answer, not 10 s after the answer before it", async () => {
    const network = server();
    render(home("visible", WITH_MORE));
    await wait(7_000);
    await press();
    await wait(1_000);
    await network.answerPage(OLDER);
    expect(rowOf(0).textContent).toContain("An older made-up page");
    await wait(9_999);
    expect(askedAt(network)).toEqual([]);
    await wait(1);
    expect(askedAt(network)).toEqual([18_000]);
  });

  it("is back at 10 s after a page's answer, when asks that failed had slowed it", async () => {
    const network = server();
    render(home("visible", WITH_MORE));
    network.world.reply = { status: 500 };
    // Two fail, the second 16 s after the first. The next would come 32 s after that, at 58 s.
    await wait(30_000);
    expect(askedAt(network)).toEqual([10_000, 26_000]);
    await press();
    await wait(1_000);
    await network.answerPage(OLDER);
    await wait(9_999);
    expect(askedAt(network)).toHaveLength(2);
    await wait(1);
    expect(askedAt(network)).toEqual([10_000, 26_000, 41_000]);
  });

  it.each([
    ["an error", () => new Response(null, { status: 500 })],
    ["no connection", () => null],
    ["the minute's limit", () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "60" } })],
    ["a busy answer", () => Response.json({ error: SESSION_BUSY, message: "made-up" }, { status: 503, headers: { "retry-after": "60", "x-tuckaway-busy": "1" } })],
  ])("asks when it would have, before and after asks that failed, when \"Show more\" gets %s", async (_what, failure) => {
    const network = server();
    render(home("visible", WITH_MORE));
    network.world.reply = { status: 500 };
    await wait(7_000);
    await press();
    await wait(1_000);
    await network.failPage(failure());
    expect(showMore().textContent).toBe("Try again");
    await wait(1_999);
    expect(askedAt(network)).toEqual([]);
    await wait(1);
    expect(askedAt(network)).toEqual([10_000]);
    await wait(20_000);
    expect(askedAt(network)).toEqual([10_000, 26_000]);
    await press();
    await wait(1_000);
    await network.failPage(failure());
    expect(showMore().textContent).toBe("Try again");
    await wait(26_999);
    expect(askedAt(network)).toHaveLength(2);
    await wait(1);
    expect(askedAt(network)).toEqual([10_000, 26_000, 58_000]);
  });
});

describe("home hidden and shown again (USE-336, tests 13 and 14)", () => {
  it("asks nothing while the router hides home; shown again, waits for its first-page read, then asks only about the rows it didn't cover", async () => {
    const network = server();
    const view = render(home("visible"));
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(1);
    view.rerender(home("hidden"));
    await wait(3_600_000);
    expect(network.statusAsks()).toHaveLength(1);
    // Saved meanwhile from another page, then Back.
    await act(async () => saved(item(9)));
    view.rerender(home("visible"));
    await wait(60_000);
    expect(network.asked.map((one) => one.path)).toEqual(["/api/items/status", "/api/items"]);
    // The page holds the rows that were there, not the one saved after it was read.
    await network.answerPage({ items: [item(3), item(2, { status: "ready", title: "Made-up ready page" }), item(1)] });
    await wait(10_000);
    expect(network.statusAsks().at(-1)!.ids).toEqual([idOf(9)]);
  });

  it("asks nothing while the tab is hidden, and once at once when it is shown again", async () => {
    const network = server();
    render(home("visible"));
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(1);
    act(() => setVisibility("hidden"));
    await wait(3_600_000);
    expect(network.statusAsks()).toHaveLength(1);
    act(() => setVisibility("visible"));
    await wait(0);
    expect(network.statusAsks().map((one) => one.at)).toEqual([LOADED_AT + 10_000, LOADED_AT + 3_610_000]);
  });
});

describe("what a screen reader hears (USE-336, test 16)", () => {
  it("says one line, politely, for an answer that finishes rows, and focus stays where it was", async () => {
    const network = server();
    render(home("visible"));
    act(() => linkOf(2).focus());
    const texts = heard();
    network.world.finished[idOf(3)] = READY(3);
    network.world.finished[idOf(1)] = FAILED(1);
    await wait(10_000 + REGION_GAP_MS);
    expect(texts).toEqual(["1 item you saved is ready, and 1 couldn't be read."]);
    // Polite, and outside the list, so it outlasts the list drawn again.
    const said = regionSaying("1 item you saved is ready, and 1 couldn't be read.")!;
    expect(said.getAttribute("role")).toBe("status");
    expect(said.closest("ul, li, section")).toBeNull();
    expect(said.getAttribute("aria-live")).not.toBe("assertive");
    expect(document.activeElement).toBe(linkOf(2));
    // Nothing more: the rows are finished.
    await wait(3_600_000);
    expect(texts).toHaveLength(1);
  });

  it("holds the line while the add sheet is open, and says it 1.5 s after the sheet has closed", async () => {
    const network = server();
    render(home("visible"));
    await act(async () => save({ type: "open" }));
    const texts = heard();
    network.world.finished[idOf(3)] = READY(3);
    await wait(10_000 + 5_000);
    expect(rowOf(3).textContent).toContain("Made-up page 3");
    expect(texts).toEqual([]);
    await act(async () => save({ type: "close" }));
    await wait(REGION_HOLD_MS - 1);
    expect(texts).toEqual([]);
    await wait(1 + REGION_GAP_MS);
    expect(texts).toEqual(["A page you saved is ready."]);
  });

  // USE-369: the same on "Couldn't load your items", which has a region of its own.
  it.each([
    ["the add sheet", () => save({ type: "open" }), () => save({ type: "close" })],
    ["a row's Delete sheet", () => rowOf(8).querySelector<HTMLButtonElement>("[data-row-delete]")!.click(), () => [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find((button) => button.textContent === "Cancel")!.click()],
  ])("holds the line on the screen for a list that couldn't be loaded while %s is open, and says it 1.5 s after that has closed", async (_which, open, close) => {
    const network = server();
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, createElement("main", null, createElement(LoadError, { owner: OWNER, serverNow: LOADED_AT })), createElement(Saver)));
    await act(async () => saved(item(8)));
    await act(async () => saved(item(9)));
    await act(async () => open());
    // The screen's own words, in its alert since before the sheet opened, are none of the region's.
    const alert = document.querySelector('[role="alert"]')!.textContent;
    const texts = heard();
    const lines = () => texts.filter((text) => text !== alert);
    network.world.finished[idOf(9)] = READY(9);
    await wait(10_000 + 5_000);
    expect(rowOf(9).textContent).toContain("Made-up page 9");
    expect(lines()).toEqual([]);
    await act(async () => close());
    await wait(REGION_HOLD_MS - 1);
    expect(lines()).toEqual([]);
    await wait(1 + REGION_GAP_MS);
    expect(lines()).toEqual(["A page you saved is ready."]);
  });

  // USE-359: TalkBack may still be landing on the Save button, and drops a long line that comes then.
  it("holds a line that first comes 0.5 s after the add sheet closed until 1.5 s after it", async () => {
    const network = server();
    render(home("visible"));
    await act(async () => save({ type: "open" }));
    network.world.finished[idOf(3)] = READY(3);
    // Closed half a second before the first ask, at 10 seconds, is answered.
    await wait(9_500);
    await act(async () => save({ type: "close" }));
    const texts = heard();
    await wait(500);
    expect(rowOf(3).textContent).toContain("Made-up page 3");
    await wait(REGION_HOLD_MS - 500 - 1);
    expect(texts).toEqual([]);
    await wait(1 + REGION_GAP_MS);
    expect(texts).toEqual(["A page you saved is ready."]);
  });

  it("says nothing on a Back, even when the first page read brings finished rows", async () => {
    const network = server();
    const view = render(home("visible"));
    view.rerender(home("hidden"));
    await wait(1_000);
    view.rerender(home("visible"));
    await wait(0);
    const texts = heard();
    await network.answerPage({ items: [item(3, { status: "ready", title: "Made-up page 3" }), item(2, { status: "ready", title: "Made-up ready page" }), item(1, { status: "ready", title: "Made-up page 1" })] });
    await wait(60_000);
    expect(texts).toEqual([]);
    expect(network.statusAsks()).toEqual([]);
  });
});
