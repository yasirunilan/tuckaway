import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity, Component, createElement, type ActivityProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { BudgetStatus } from "@/lib/budget/status";
import type { ItemDetail } from "@/lib/items/detail";
import { PENDING_PARAGRAPH } from "@/lib/items/detail-view";
import { resetLiveHalt } from "@/lib/items/live";
import { resetOpened, seenFor, type SeenRow } from "@/lib/items/opened";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";

import { SaveProvider } from "../../save-provider";
import { ItemScreen } from "./item-view";

// The item page's waiting item turns into its finished form by itself while
// the page is on screen (USE-172's PR (b); the architect's refresh 2bc35931,
// section 7; docs/DESIGN.md, "Saving feels instant (USE-172)", section 5). A
// made-up clock and a made-up server: each request is answered at once with
// what the test says, and every request is recorded.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
const session = vi.hoisted(() => ({ checks: 0 }));
vi.mock("../../session-watch", async (original) => ({
  ...(await original<typeof import("../../session-watch")>()),
  checkSessionNow: () => void (session.checks += 1),
}));
const noted = vi.hoisted(() => ({ calls: [] as { id: string; status: string; fresh: boolean }[] }));
vi.mock("@/lib/items/opened", async (original) => {
  const real = await original<typeof import("@/lib/items/opened")>();
  return {
    ...real,
    noteSeen: (owner: string, id: string, row: SeenRow, options: { fresh?: boolean } = {}) => {
      noted.calls.push({ id, status: row.status, fresh: options.fresh === true });
      real.noteSeen(owner, id, row, options);
    },
  };
});

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
/** When the server read the page. */
const LOADED_AT = Date.parse("2026-12-05T13:00:00Z");
const stamp = (ms: number) => new Date(ms).toISOString().replace("Z", "000Z");

function detail(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: ID,
    kind: "note",
    status: "pending",
    readFailure: null,
    // A minute before the page was read: young.
    createdAt: stamp(LOADED_AT - 60_000),
    skipAi: false,
    title: "A made-up note",
    sharedTitle: null,
    titleChanged: false,
    tagsChanged: false,
    url: null,
    finalUrl: null,
    note: "kept",
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: false,
    ...change,
  };
}

const READY = detail({ status: "ready", summary: "A made-up summary.", tags: ["made-up"] });
const rowFor = (status: "ready" | "failed"): SeenRow => ({ status, title: "A made-up note", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "A made-up note" });

type Reply = { status: number; body: unknown } | (() => Response);

/**
 * The made-up server. A status ask is answered with the item waiting, or
 * finished as `finished` says, or left out, or `statusReply`. A read of the
 * item gives `item`, or `itemReply`. "Try again" starts a read.
 */
function server() {
  const asked: { method: string; path: string; ids: string[]; account: string | null; at: number }[] = [];
  const world = {
    finished: null as "ready" | "failed" | null,
    leftOut: false,
    budget: undefined as BudgetStatus | null | undefined,
    statusReply: null as Reply | null,
    owner: OWNER,
    item: READY,
    itemReply: null as Reply | null,
    /** The server's clock less the device's. */
    ahead: 0,
  };
  const answer = (reply: Reply) => (typeof reply === "function" ? reply() : Response.json(reply.body, { status: reply.status }));
  vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) => {
    const url = new URL(input, "https://tuckaway.example");
    asked.push({ method: init.method ?? "GET", path: url.pathname, ids: url.searchParams.getAll("id"), account: new Headers(init.headers).get("x-tuckaway-account"), at: Date.now() });
    if (url.pathname === "/api/items/status") {
      if (world.statusReply) return Promise.resolve(answer(world.statusReply));
      const items = world.leftOut ? [] : [world.finished ? { id: ID, status: world.finished, savedAt: stamp(LOADED_AT - 60_000), row: rowFor(world.finished) } : { id: ID, status: "pending", savedAt: stamp(LOADED_AT - 60_000) }];
      return Promise.resolve(Response.json({ items, now: new Date(Date.now() + world.ahead).toISOString(), owner: world.owner, ...(world.budget === undefined ? {} : { budget: world.budget }) }));
    }
    if (url.pathname === `/api/items/${ID}/retry` || url.pathname === `/api/items/${ID}/analyze`) return Promise.resolve(Response.json({ owner: OWNER, result: "queued" }));
    if (url.pathname === `/api/items/${ID}`) return Promise.resolve(world.itemReply ? answer(world.itemReply) : Response.json({ owner: OWNER, item: world.item }));
    return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
  });
  return {
    asked,
    world,
    statusAsks: () => asked.filter((one) => one.path === "/api/items/status"),
    reads: () => asked.filter((one) => one.path === `/api/items/${ID}`),
  };
}

/** Catches what the page throws while it draws: here, only the missing item's `notFound()`. */
class Caught extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    return this.state.error ? createElement("p", { "data-caught": this.state.error }) : this.props.children;
  }
}

function page(item: ItemDetail, mode: "visible" | "hidden" = "visible", budget: BudgetStatus | null = null, serverNow = LOADED_AT) {
  const screenOf = createElement(ItemScreen, { owner: OWNER, initial: item, serverNow, budget });
  return createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner: OWNER } }, createElement(Caught, null, createElement(Activity, { mode } as ActivityProps, screenOf)));
}

function draw(item: ItemDetail, mode: "visible" | "hidden" = "visible", budget: BudgetStatus | null = null, serverNow = LOADED_AT) {
  const view = render(page(item, mode, budget, serverNow));
  const status = document.querySelector<HTMLElement>('article > p[role="status"]');
  return { view, status: status! };
}

/** Every text the page's status and alert regions hold from now on, in order, as a screen reader would meet them. */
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

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const checkNow = () => screen.queryByRole("button", { name: "Check now" });
const deleteButton = () => screen.getByRole("button", { name: /^Delete/ });
const title = () => screen.getByRole("heading", { level: 1 });

beforeEach(() => {
  vi.useFakeTimers({ now: LOADED_AT });
  resetOpened();
  resetLiveHalt();
  session.checks = 0;
  noted.calls = [];
  setVisibility("visible");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the item page's waiting item changes by itself (USE-172's PR (b))", () => {
  it("asks about its own item 10 s after the page's read, naming the page's account, and makes no other request while it waits", async () => {
    const network = server();
    draw(detail());
    await wait(9_999);
    expect(network.asked).toEqual([]);
    await wait(1);
    expect(network.asked).toEqual([{ method: "GET", path: "/api/items/status", ids: [ID], account: OWNER, at: LOADED_AT + 10_000 }]);
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(2);
    expect(network.reads()).toEqual([]);
    expect(checkNow()).not.toBeNull();
  });

  it("on an answer that finds it ready, reads it once, draws the finished item, says Ready once, politely, and leaves focus where it was", async () => {
    const network = server();
    draw(detail());
    const texts = heard();
    act(() => deleteButton().focus());
    const focused = document.activeElement;
    network.world.finished = "ready";
    await wait(10_000);
    expect(network.asked.map((one) => one.path)).toEqual(["/api/items/status", `/api/items/${ID}`]);
    expect(checkNow()).toBeNull();
    expect(screen.getByText("A made-up summary.")).toBeTruthy();
    expect(texts).toEqual(["Ready"]);
    expect(document.querySelector('article > p[role="status"]')!.textContent).toBe("Ready");
    expect(document.activeElement).toBe(focused);
    // Nothing waits any more: nothing more is asked.
    await wait(3_600_000);
    expect(network.asked).toHaveLength(2);
  });

  it("with focus on \"Check now\", which goes, says Ready and moves focus to the title, as a press does", async () => {
    const network = server();
    draw(detail());
    act(() => checkNow()!.focus());
    network.world.finished = "ready";
    await wait(10_000);
    expect(network.reads()).toHaveLength(1);
    expect(document.activeElement).toBe(title());
    expect(document.querySelector('article > p[role="status"]')!.textContent).toBe("Ready");
  });

  it("says Not analyzed for an item the setting held back as it waited", async () => {
    const network = server();
    draw(detail());
    network.world.finished = "ready";
    network.world.item = detail({ status: "ready", skipAi: true });
    await wait(10_000);
    expect(document.querySelector('article > p[role="status"]')!.textContent).toBe("Not analyzed");
  });

  it("on an answer that finds it failed, with \"Try again\": says the failed words once and leaves focus; with focus on \"Check now\", moves it to \"Try again\"", async () => {
    const network = server();
    draw(detail());
    const texts = heard();
    act(() => deleteButton().focus());
    const focused = document.activeElement;
    network.world.finished = "failed";
    network.world.item = detail({ status: "failed", readFailure: "unreachable" });
    await wait(10_000);
    expect(network.reads()).toHaveLength(1);
    expect(screen.getByRole("button", { name: /^Try again/ })).toBeTruthy();
    expect(texts).toEqual(["Note couldn't be read"]);
    expect(document.activeElement).toBe(focused);
  });

  it("with focus on \"Check now\" and an item that failed with \"Try again\", moves focus to it and says the failed words, as a press does", async () => {
    const network = server();
    draw(detail());
    act(() => checkNow()!.focus());
    network.world.finished = "failed";
    network.world.item = detail({ status: "failed", readFailure: null });
    await wait(10_000);
    const tryAgain = screen.getByRole("button", { name: /^Try again/ });
    expect(document.activeElement).toBe(tryAgain);
    expect(document.querySelector('article > p[role="status"]')!.textContent).toBe("Note couldn't be read");
  });

  it("on an answer that finds it failed for good, with no \"Try again\", says the failed words, since nothing moves focus to them; with focus on \"Check now\", moves focus to the status and says nothing", async () => {
    const network = server();
    draw(detail());
    const texts = heard();
    network.world.finished = "failed";
    network.world.item = detail({ status: "failed", readFailure: "gone" });
    await wait(10_000);
    expect(screen.queryByRole("button", { name: /^Try again/ })).toBeNull();
    expect(texts).toEqual(["Note couldn't be read"]);
  });

  it("with focus on \"Check now\" and an item that failed for good, moves focus to the status line and paragraph and says nothing", async () => {
    const network = server();
    draw(detail());
    const texts = heard();
    act(() => checkNow()!.focus());
    network.world.finished = "failed";
    network.world.item = detail({ status: "failed", readFailure: "gone" });
    await wait(10_000);
    expect(document.activeElement?.textContent).toContain("Note couldn't be read");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    expect(texts).toEqual([]);
  });

  it("tells home of the finished item read fresh, so a row already noted the same still turns", async () => {
    const network = server();
    draw(detail());
    network.world.finished = "ready";
    await wait(10_000);
    // As the read lands; the note the page makes once it has drawn it is the same, and changes nothing.
    expect(noted.calls.find((one) => one.status === "ready")).toEqual({ id: ID, status: "ready", fresh: true });
  });

  it("on an answer that leaves the item out, reads it once, and shows the missing item for the page's 404", async () => {
    // React reports the error the boundary catches.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const network = server();
    draw(detail());
    network.world.leftOut = true;
    network.world.itemReply = { status: 404, body: { error: "not_found" } };
    await wait(10_000);
    expect(network.asked.map((one) => one.path)).toEqual(["/api/items/status", `/api/items/${ID}`]);
    expect(document.querySelector("[data-caught]")?.getAttribute("data-caught")).toBe("NEXT_NOT_FOUND");
  });

  it("on 401, has the session checked at once, reads nothing and asks no more", async () => {
    const network = server();
    draw(detail());
    network.world.statusReply = { status: 401, body: { error: "unauthorized" } };
    await wait(10_000);
    expect(session.checks).toBe(1);
    await wait(3_600_000);
    expect(network.asked.map((one) => one.path)).toEqual(["/api/items/status"]);
  });

  it.each([
    ["409 account_changed", (world: ReturnType<typeof server>["world"]) => void (world.statusReply = { status: 409, body: { error: "account_changed" } })],
    ["an answer for another account", (world: ReturnType<typeof server>["world"]) => void ((world.owner = OTHER), (world.finished = "ready"))],
  ])("on %s, shows the out-of-date notice, draws nothing of the answer, reads nothing and asks no more", async (_what, set) => {
    const network = server();
    draw(detail());
    set(network.world);
    await wait(10_000);
    expect(screen.getByText("This tab is out of date")).toBeTruthy();
    expect(document.body.textContent).not.toContain("A made-up note");
    await wait(3_600_000);
    expect(network.asked.map((one) => one.path)).toEqual(["/api/items/status"]);
  });

  it("follows the answers' ceilings: the whole app's pause notice takes the paragraph's place while it holds, the item is asked about at the slow pace, and the paragraph is back once it ends", async () => {
    const network = server();
    draw(detail());
    const section = () => checkNow()!.closest("section")!;
    expect(section().textContent).toContain(PENDING_PARAGRAPH);
    network.world.budget = { spentUsd: 3, ceilingUsd: 3, paused: "app", resumesAt: "2026-12-06T00:00:00.000Z" };
    await wait(10_000);
    expect(section().textContent).not.toContain(PENDING_PARAGRAPH);
    expect(section().querySelector("[data-fade-in]")).not.toBeNull();
    // Paused: the next ask comes 14 minutes after the answer, not 10 s.
    await wait(839_999);
    expect(network.statusAsks()).toHaveLength(1);
    network.world.budget = { spentUsd: 0, ceilingUsd: 3, paused: null, resumesAt: null };
    await wait(1);
    expect(network.statusAsks()).toHaveLength(2);
    expect(section().textContent).toContain(PENDING_PARAGRAPH);
    expect(section().querySelector("[data-fade-in]")).toBeNull();
  });

  // The owner's approval of 26 December 2026: the person's own pause, the AI
  // credit run out and reading turned off show on the item page too.
  it.each([
    ["the person's own daily limit", { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-06T00:00:00.000Z" }, /^Reading is paused until /],
    ["the AI credit run out", { spentUsd: 0, ceilingUsd: 0.3, paused: "credit", resumesAt: null }, /^Reading is paused: this Tuckaway's AI credit has run out\.$/],
    ["reading turned off", { spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null }, /^Reading is turned off$/],
  ] satisfies [string, BudgetStatus, RegExp][])("shows %s in place of the paragraph once an answer says so, says nothing of it, and gives the paragraph back once an answer ends it", async (_what, budget, line1) => {
    const network = server();
    draw(detail());
    const texts = heard();
    const section = () => checkNow()!.closest("section")!;
    network.world.budget = budget;
    await wait(10_000);
    expect(section().querySelector("[data-fade-in] p")?.textContent).toMatch(line1);
    expect(section().textContent).not.toContain(PENDING_PARAGRAPH);
    expect(section().querySelector(".animate-spin")).toBeNull();
    network.world.budget = { spentUsd: 0, ceilingUsd: 0.3, paused: null, resumesAt: null };
    await wait(840_000);
    expect(network.statusAsks()).toHaveLength(2);
    expect(section().querySelector("[data-fade-in]")).toBeNull();
    expect(section().textContent).toContain(PENDING_PARAGRAPH);
    expect(section().querySelector(".animate-spin")).not.toBeNull();
    expect(texts).toEqual([]);
  });

  it("ends the person's own pause at its time on the server's clock, with no answer, though the device's clock is 5 minutes ahead; the credit and off notices stay until an answer", async () => {
    // The device's clock is 5 minutes ahead of the server's.
    vi.setSystemTime(LOADED_AT + 300_000);
    const network = server();
    network.world.ahead = -300_000;
    // Ends 5 minutes 7 seconds after the page was read, by the server's clock: between two of the clock's 30-second steps.
    const resumesAt = new Date(LOADED_AT + 307_000).toISOString();
    draw(detail(), "visible", { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt });
    const texts = heard();
    const section = () => checkNow()!.closest("section")!;
    await wait(0);
    // By the device's clock the pause would be over already.
    expect(section().querySelector("[data-fade-in] p")?.textContent).toMatch(/^Reading is paused until /);
    await wait(306_999);
    expect(section().textContent).not.toContain(PENDING_PARAGRAPH);
    await wait(1);
    expect(section().querySelector("[data-fade-in]")).toBeNull();
    expect(section().textContent).toContain(PENDING_PARAGRAPH);
    expect(section().querySelector(".animate-spin")).not.toBeNull();
    expect(network.asked).toEqual([]);
    expect(texts).toEqual([]);

    for (const budget of [
      { spentUsd: 0, ceilingUsd: 0.3, paused: "credit", resumesAt: null },
      { spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null },
    ] satisfies BudgetStatus[]) {
      // The page before goes, with its asks.
      cleanup();
      resetLiveHalt();
      const again = server();
      again.world.budget = budget;
      draw(detail(), "visible", budget);
      await wait(839_999);
      expect(again.asked).toEqual([]);
      expect(checkNow()!.closest("section")!.querySelector("[data-fade-in]")).not.toBeNull();
      again.world.budget = { spentUsd: 0, ceilingUsd: 0.3, paused: null, resumesAt: null };
      await wait(1);
      expect(again.statusAsks()).toHaveLength(1);
      expect(checkNow()!.closest("section")!.querySelector("[data-fade-in]")).toBeNull();
      expect(checkNow()!.closest("section")!.textContent).toContain(PENDING_PARAGRAPH);
    }
  });

  it("says nothing of a pause and keeps the paragraph for an item saved \"don't analyze\", whatever the answers say", async () => {
    const network = server();
    draw(detail({ skipAi: true }));
    network.world.budget = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-06T00:00:00.000Z" };
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(1);
    expect(checkNow()!.closest("section")!.querySelector("[data-fade-in]")).toBeNull();
    expect(checkNow()!.closest("section")!.textContent).toContain(PENDING_PARAGRAPH);
  });

  it("asks at once, at the floor, when the router shows the page of an item saved long ago again, and shows it finished", async () => {
    const network = server();
    const old = detail({ createdAt: stamp(LOADED_AT - 86_400_000) });
    const { view } = draw(old);
    await wait(840_000);
    expect(network.statusAsks()).toHaveLength(1);
    // Back: the router hides the page. The item finishes meanwhile. Forward 2 minutes later.
    view.rerender(page(old, "hidden"));
    network.world.finished = "ready";
    await wait(120_000);
    expect(network.statusAsks()).toHaveLength(1);
    view.rerender(page(old, "visible"));
    await wait(0);
    expect(network.statusAsks()).toHaveLength(2);
    expect(network.reads()).toHaveLength(1);
    expect(checkNow()).toBeNull();
    expect(screen.getByText("A made-up summary.")).toBeTruthy();
  });

  it("starts at the slow pace while the page's own ceiling pauses reading", async () => {
    const network = server();
    draw(detail(), "visible", { spentUsd: 3, ceilingUsd: 3, paused: "app", resumesAt: null });
    await wait(839_999);
    expect(network.asked).toEqual([]);
    await wait(1);
    expect(network.statusAsks()).toHaveLength(1);
  });

  it("asks about an item saved long ago 14 minutes after the page's read", async () => {
    const network = server();
    draw(detail({ createdAt: stamp(LOADED_AT - 86_400_000) }));
    await wait(839_999);
    expect(network.asked).toEqual([]);
    await wait(1);
    expect(network.statusAsks()).toHaveLength(1);
  });

  it("after \"Try again\" sends an item saved long ago back to be read, asks 10 s after its answer, not 14 minutes", async () => {
    const network = server();
    draw(detail({ status: "failed", createdAt: stamp(LOADED_AT - 86_400_000) }));
    await wait(60_000);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Try again/ })));
    // "Starting…" stays 600 ms.
    await wait(600);
    expect(checkNow()).not.toBeNull();
    const pressedAt = Date.now();
    await wait(10_000);
    expect(network.statusAsks().map((one) => one.at - pressedAt)).toEqual([10_000]);
  });

  it("heads a link its page couldn't be read for with its shared title, with its host while \"Try again\" has it read, and with the shared title once it fails again (USE-209)", async () => {
    const network = server();
    const failed = detail({ kind: "link", status: "failed", readFailure: "unreachable", title: null, sharedTitle: "A made-up shared title", url: "https://www.example.com/a", note: null });
    draw(failed);
    expect(title().textContent).toBe("Link: A made-up shared title");
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Try again/ })));
    await wait(600);
    expect(checkNow()).not.toBeNull();
    expect(title().textContent).toBe("Link: www.example.com");
    expect(seenFor(OWNER).get(ID)).toMatchObject({ status: "pending", title: "www.example.com/a", titleFrom: "link", heading: "www.example.com" });
    network.world.finished = "failed";
    network.world.item = failed;
    await wait(10_000);
    expect(title().textContent).toBe("Link: A made-up shared title");
    expect(seenFor(OWNER).get(ID)).toMatchObject({ status: "failed", title: "A made-up shared title", titleFrom: "title", heading: "A made-up shared title" });
  });

  // USE-261: a link marked "don't analyze" shows the title its sharing app sent, and its host from the press on.
  it.each([
    ["read, with the page's own title", { status: "ready", title: "The page's own title", sharedTitle: null }, "The page's own title", "The page's own title"],
    ["not read, for a stored reason, with the shared title", { status: "failed", readFailure: "gone", title: null, sharedTitle: "A made-up shared title" }, "A made-up shared title", "A made-up shared title"],
    ["failed on Tuckaway's side, with its host", { status: "failed", readFailure: null, title: null, sharedTitle: null }, "www.example.com", "www.example.com/a"],
  ] as const)("heads a link marked don't analyze with its shared title, with its host while \"Analyze this\" has it read, and once it is %s", async (_end, end, heading, rowTitle) => {
    const network = server();
    const link = detail({ kind: "link", status: "ready", skipAi: true, title: null, sharedTitle: "A made-up shared title", url: "https://www.example.com/a", note: null, tags: [] });
    draw(link);
    expect(title().textContent).toBe("Link: A made-up shared title");
    expect(document.querySelector("article")!.textContent).toContain("Not analyzed. There is no summary, tags or page text, and search finds this only by its title, its link and your note.");
    expect(seenFor(OWNER).get(ID)).toMatchObject({ status: "ready", notAnalyzed: true, title: "A made-up shared title", titleFrom: "title", heading: "A made-up shared title" });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Analyze this/ })));
    await wait(600);
    expect(checkNow()).not.toBeNull();
    expect(title().textContent).toBe("Link: www.example.com");
    expect(document.querySelector("article")!.textContent).not.toContain("A made-up shared title");
    expect(seenFor(OWNER).get(ID)).toMatchObject({ status: "pending", title: "www.example.com/a", titleFrom: "link", heading: "www.example.com" });
    network.world.finished = end.status;
    network.world.item = { ...link, skipAi: false, ...end };
    await wait(10_000);
    expect(title().textContent).toBe(`Link: ${heading}`);
    expect(seenFor(OWNER).get(ID)).toMatchObject({ status: end.status, title: rowTitle, heading });
  });

  it("after \"Analyze this\" sends an item saved long ago to be read, asks 10 s after its answer, not 14 minutes", async () => {
    const network = server();
    draw(detail({ status: "ready", skipAi: true, createdAt: stamp(LOADED_AT - 86_400_000) }));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Analyze this/ })));
    await wait(600);
    expect(checkNow()).not.toBeNull();
    const pressedAt = Date.now();
    await wait(10_000);
    expect(network.statusAsks().map((one) => one.at - pressedAt)).toEqual([10_000]);
  });

  it("asks nothing while the router hides the page, and asks at once when it is shown again after the pace's time", async () => {
    const network = server();
    const { view } = draw(detail(), "hidden");
    await wait(3_600_000);
    expect(network.asked).toEqual([]);
    view.rerender(page(detail(), "visible"));
    await wait(0);
    expect(network.statusAsks().map((one) => one.at)).toEqual([LOADED_AT + 3_600_000]);
  });

  it("asks nothing while the tab is hidden; shown again, the page reads the item itself, and the next ask is 10 s after that read", async () => {
    const network = server();
    network.world.item = detail();
    draw(detail());
    setVisibility("hidden");
    await wait(60_000);
    expect(network.asked).toEqual([]);
    setVisibility("visible");
    await wait(0);
    // Two minutes after its save, the item is still young.
    expect(network.asked.map((one) => one.path)).toEqual([`/api/items/${ID}`]);
    await wait(9_999);
    expect(network.statusAsks()).toEqual([]);
    await wait(1);
    expect(network.statusAsks()).toHaveLength(1);
  });

  // Design review 52bc9cff, finding 1: coming back to the tab is the page
  // changing by itself too, and the usual way back on a phone, so what its
  // read finds is said once, as for the page's own ask.
  describe("coming back to the tab after the item finished", () => {
    async function comeBack(found: ItemDetail, focusOn: "delete" | "check") {
      const network = server();
      draw(detail());
      const texts = heard();
      act(() => (focusOn === "check" ? checkNow()! : deleteButton()).focus());
      const focused = document.activeElement;
      setVisibility("hidden");
      network.world.item = found;
      await wait(60_000);
      setVisibility("visible");
      await wait(0);
      expect(network.asked.map((one) => one.path)).toEqual([`/api/items/${ID}`]);
      return { texts, focused };
    }

    it("says Ready once, politely, and leaves focus where it was", async () => {
      const { texts, focused } = await comeBack(READY, "delete");
      expect(screen.getByText("A made-up summary.")).toBeTruthy();
      expect(texts).toEqual(["Ready"]);
      expect(document.activeElement).toBe(focused);
    });

    it("says Not analyzed for an item the setting held back", async () => {
      const { texts } = await comeBack(detail({ status: "ready", skipAi: true }), "delete");
      expect(texts).toEqual(["Not analyzed"]);
    });

    it("with focus on \"Check now\", says Ready and moves focus to the title", async () => {
      const { texts } = await comeBack(READY, "check");
      expect(texts).toEqual(["Ready"]);
      expect(document.activeElement).toBe(title());
    });

    it.each([
      ["with \"Try again\"", detail({ status: "failed", readFailure: "unreachable" })],
      ["for good", detail({ status: "failed", readFailure: "gone" })],
    ])("says the failed words once for an item that failed %s, and leaves focus where it was", async (_what, found) => {
      const { texts, focused } = await comeBack(found, "delete");
      expect(texts).toEqual(["Note couldn't be read"]);
      expect(document.activeElement).toBe(focused);
    });

    it("with focus on \"Check now\" and an item that failed for good, moves focus to the status line and says nothing", async () => {
      const { texts } = await comeBack(detail({ status: "failed", readFailure: "gone" }), "check");
      expect(document.activeElement?.textContent).toContain("Note couldn't be read");
      expect(texts).toEqual([]);
    });

    it("says nothing for an item still waiting", async () => {
      const { texts } = await comeBack(detail(), "delete");
      expect(checkNow()).not.toBeNull();
      expect(texts).toEqual([]);
    });
  });

  it("starts the pace again from \"Check now\"", async () => {
    const network = server();
    network.world.item = detail();
    draw(detail());
    await wait(5_000);
    await act(async () => void fireEvent.click(checkNow()!));
    await wait(600);
    expect(network.reads()).toHaveLength(1);
    const read = Date.now();
    await wait(9_999);
    expect(network.statusAsks()).toEqual([]);
    await wait(1);
    expect(network.statusAsks().map((one) => one.at - read)).toEqual([10_000]);
  });

  it("shows and says nothing for a busy answer to its asks, which nobody pressed for, leaves focus where it was, and asks again after the wait it gives", async () => {
    const network = server();
    draw(detail());
    const button = checkNow()!;
    act(() => button.focus());
    const texts = heard();
    // All the page draws but the item's age, which the time that passes moves on.
    const drawn = () => document.body.innerHTML.replaceAll(/\d+ minutes? ago/g, "a while ago");
    const before = drawn();
    network.world.statusReply = () => sessionBusyResponse();
    await wait(10_000);
    expect(network.statusAsks()).toHaveLength(1);
    await wait(59_999);
    expect(network.asked).toHaveLength(1);
    expect(texts).toEqual([]);
    expect(drawn()).toBe(before);
    expect(checkNow()).toBe(button);
    expect(document.activeElement).toBe(button);
    // No longer busy: the next ask finds the item finished.
    network.world.statusReply = null;
    network.world.finished = "ready";
    await wait(1);
    expect(network.statusAsks().map((one) => one.at)).toEqual([LOADED_AT + 10_000, LOADED_AT + 70_000]);
    expect(texts).toEqual(["Ready"]);
    expect(checkNow()).toBeNull();
  });

  // USE-201: a tap on its row shows the page the router keeps as it was, and
  // the server's new answer for the page comes in a moment later.
  describe("a kept page given the server's new answer (USE-201)", () => {
    const PAUSED: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-06T00:00:00.000Z" };
    const LIFTED: BudgetStatus = { spentUsd: 0, ceilingUsd: 0.3, paused: null, resumesAt: null };

    it.each([
      ["began", LIFTED, PAUSED],
      ["ended", PAUSED, LIFTED],
    ])("whose pause %s while it was hidden: shows it as the answer comes in, from that answer alone, and says nothing", async (_what, before, now) => {
      const network = server();
      const item = detail();
      const { view } = draw(item, "visible", before);
      const texts = heard();
      const paused = () => checkNow()!.closest("section")!.querySelector("[data-fade-in]") !== null;
      expect(paused()).toBe(before === PAUSED);
      view.rerender(page(item, "hidden", before));
      await wait(2_000);
      view.rerender(page(item, "visible", before));
      await wait(0);
      expect(paused()).toBe(before === PAUSED);
      view.rerender(page(detail(), "visible", now));
      expect(paused()).toBe(now === PAUSED);
      await wait(0);
      expect(paused()).toBe(now === PAUSED);
      expect(checkNow()!.closest("section")!.textContent!.includes(PENDING_PARAGRAPH)).toBe(now === LIFTED);
      expect(network.asked).toEqual([]);
      expect(texts).toEqual([]);
    });

    it("read before the page's own ask found the item finished, and in after it: the finished item stays, and the next tap's answer is taken", async () => {
      const network = server();
      const item = detail();
      const { view } = draw(item);
      view.rerender(page(item, "hidden"));
      await wait(60_000);
      network.world.finished = "ready";
      view.rerender(page(item, "visible"));
      await wait(0);
      expect(network.asked.map((one) => one.path)).toEqual(["/api/items/status", `/api/items/${ID}`]);
      expect(screen.getByText("A made-up summary.")).toBeTruthy();
      view.rerender(page(detail(), "visible"));
      expect(checkNow()).toBeNull();
      await wait(0);
      expect(checkNow()).toBeNull();
      expect(screen.getByText("A made-up summary.")).toBeTruthy();
      expect(seenFor(OWNER).get(ID)?.status).toBe("ready");

      const again = detail();
      view.rerender(page(again, "visible"));
      view.rerender(page(again, "hidden"));
      await wait(1_000);
      view.rerender(page(again, "visible"));
      expect(screen.getByText("A made-up summary.")).toBeTruthy();
      view.rerender(page({ ...READY, title: "A made-up title from another device" }, "visible"));
      await wait(0);
      expect(title().textContent).toBe("Note: A made-up title from another device");
    });
  });
});
