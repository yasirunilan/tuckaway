import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ComponentProps, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetInvitationMemory } from "@/lib/android/play-test-client";
import { BUSY_INVITATION_TEXT } from "@/lib/auth/busy-words";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { clearDeletedNotice, resetOpened } from "@/lib/items/opened";
import { toListItem, type ItemsPage, type ListItem } from "@/lib/items/summary";

import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

// The invitation to the Play test on home (USE-174; docs/DESIGN.md, "Play
// test invitation (USE-174)"). Whether it is drawn at all is the server's
// decision (src/lib/items/deps-invitation.test.ts); these tests are about
// what the person sees and what each press sends.

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const LOADED_AT = Date.parse("2026-12-19T09:00:00Z");
const LINKS = { optIn: "https://play.google.com/apps/testing/com.example.tuckaway", group: "https://groups.google.com/g/tuckaway-testers" };
const HEADING = "Help bring Tuckaway to Google Play";
const BETWEEN = "Opened in a new tab. When you've joined the group, go on to the next step.";
const FOLLOWED = "Opened in a new tab. This invitation won't show again.";
const HINT = 'If Google Play won\'t let you in, join the group above, then press "Become a tester" again.';
const CLOSED = "Invitation closed. It won't show again.";
const FAILED = "Invitation closed for now, but that couldn't be saved. It may show again next time.";
const SIGNED_OUT = "You've been signed out. Sign in again to continue.";
// What both ways out send: the same request, with no body.
const RECORD = { url: "/api/play-test-notice/close", method: "POST", headers: { "x-tuckaway-account": OWNER }, body: undefined, keepalive: true };

function item(n: number): ListItem {
  return toListItem({ id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, kind: "note", status: "ready", sourceUrl: null, note: null, skipAi: true, createdAt: `2026-12-19T08:${String(n).padStart(2, "0")}:00+00:00`, title: `Item ${n}` });
}
const pageOf = (ns: number[], nextCursor: string | null = null): ItemsPage => ({ items: ns.map(item), nextCursor });

type ListProps = ComponentProps<typeof ItemList>;
const HOME: ListProps = { owner: OWNER, initial: pageOf([3, 2, 1]), serverNow: LOADED_AT, importBacklog: null, playTest: LINKS };

/** Home as the router holds it, kept hidden when left and shown again by Back. */
function home(mode: "visible" | "hidden" = "visible", props: Partial<ListProps> = {}) {
  return createElement(SaveProvider, null, createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(ItemList, { ...HOME, ...props }))));
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));

type Sent = { url: string; method?: string; headers: Record<string, string>; body: unknown; keepalive?: boolean };

/**
 * A server that answers each record with the next of `answers`, when let go:
 * a missing answer is a request that fails. A search or a page of items
 * never answers: these tests are not about them.
 */
function server(...answers: (() => Response)[]) {
  const sent: Sent[] = [];
  const other: string[] = [];
  const waiting: (() => void)[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    if (url !== RECORD.url) {
      other.push(url);
      return new Promise<Response>(() => {});
    }
    sent.push({ url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), body: init.body, keepalive: init.keepalive });
    const answer = answers.shift();
    return new Promise<Response>((resolve, reject) => waiting.push(() => (answer ? resolve(answer()) : reject(new TypeError("Failed to fetch")))));
  });
  return {
    sent,
    other,
    /** The oldest record that waits is answered. */
    async answer() {
      waiting.shift()?.();
      await settle();
    },
  };
}

const ok = () => Response.json({ closed: true });
const status = (code: number, body: unknown = { error: "x" }, headers: Record<string, string> = {}) => () => Response.json(body, { status: code, headers });

const invitation = () => screen.queryByRole("region", { name: HEADING });
const groupLink = () => screen.getByRole("link", { name: "Join the group on Google Groups (opens in a new tab)" });
const playLink = () => screen.getByRole("link", { name: "Become a tester on Google Play (opens in a new tab)" });
const noThanks = () => screen.queryByRole("button", { name: "No thanks" });
/** The two polite regions: under the group link, then under the links row. */
const regions = () => within(invitation()!).getAllByRole("status");
const middleClick = (target: Element, button: number) => fireEvent(target, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button }));

beforeEach(() => {
  resetOpened();
  resetInvitationMemory();
});

describe("the invitation to the Play test", () => {
  it("shows two steps in order, the group first, with the exact words, and each link in a new tab", () => {
    server();
    render(home());
    const region = invitation()!;
    expect(within(region).getByRole("heading", { level: 2, name: HEADING })).toBeTruthy();
    expect([...region.querySelectorAll("p")].map((p) => p.textContent).filter(Boolean)).toEqual([
      "Before Tuckaway can be on Google Play, it needs testers. It's the same Tuckaway, with your Tuckaway account and items.",
      "First, join the test's Google Group. Joining shows whoever runs this Tuckaway your name, profile picture, email address, the date you joined and your email setting for the group.",
      "Then, once you're in the group, become a tester with the same Google account. Install Tuckaway from Google Play and stay in the test for 14 days.",
    ]);
    // The links in their order, with the owner's addresses as they are.
    expect(within(region).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([LINKS.group, LINKS.optIn]);
    for (const link of [groupLink(), playLink()]) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      // The name starts with what is seen: the rest is hidden text, not a label.
      expect(link.getAttribute("aria-label")).toBeNull();
    }
    expect(groupLink().textContent).toBe("Join the group on Google Groups (opens in a new tab)");
    expect(within(region).getByRole("button", { name: "No thanks" })).toBeTruthy();
    // The group's step comes before the Play step's words and its link.
    const step2 = within(region).getByText(/^Then, once you're in the group/);
    expect(groupLink().compareDocumentPosition(step2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(step2.compareDocumentPosition(playLink()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Under the search box, before "Recent".
    const recent = screen.getByText("Recent");
    expect(region.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Both regions are there from the start, empty.
    expect(regions().map((region) => region.textContent)).toEqual(["", ""]);
  });

  it("is not drawn when the server sends no links, or over the empty-library guide", () => {
    server();
    const view = render(home("visible", { playTest: null }));
    expect(invitation()).toBeNull();
    view.unmount();
    // A newer page from the server, so home draws it rather than asking again.
    render(home("visible", { initial: pageOf([]), serverNow: LOADED_AT + 1_000 }));
    expect(screen.getByRole("heading", { name: "Save your first item" })).toBeTruthy();
    expect(invitation()).toBeNull();
  });

  it("does not look at the device: it is drawn in an installed app too", () => {
    server();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    render(home());
    expect(window.matchMedia("(display-mode: standalone)").matches).toBe(true);
    expect(invitation()).not.toBeNull();
  });

  it("sits 16px below a notice above it, and 20px above Recent", () => {
    server();
    const view = render(home());
    expect(invitation()!.className).toMatch(/(^| )mt-4 mb-5 /);
    view.unmount();
    // A newer page from the server: one drawn before would be home made again, from what it held (USE-193).
    render(home("visible", { serverNow: LOADED_AT + 1_000, dataBudget: { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2026-12-24T00:00:00.000Z", reached: true } }));
    expect(screen.getByText(/^Images are paused/)).toBeTruthy();
    // The notice's 20px and this -4px collapse to 16px.
    expect(invitation()!.className).toMatch(/(^| )-mt-1 mb-5 /);
  });

  it("sends nothing for the group link, and says once to go on to the next step", async () => {
    const network = server();
    render(home());
    // Not prevented: the browser opens it.
    expect(fireEvent.click(groupLink())).toBe(true);
    await settle();
    expect(regions()[0].textContent).toBe(BETWEEN);
    fireEvent.click(groupLink());
    middleClick(groupLink(), 1);
    await settle();
    expect(within(invitation()!).getAllByText(BETWEEN)).toHaveLength(1);
    expect(network.sent).toEqual([]);
    expect(noThanks()).not.toBeNull();
  });

  it("shows the line under the group link for a middle click, not a right click", async () => {
    server();
    render(home());
    middleClick(groupLink(), 2);
    await settle();
    expect(regions()[0].textContent).toBe("");
    middleClick(groupLink(), 1);
    await settle();
    expect(regions()[0].textContent).toBe(BETWEEN);
  });

  it("sends the same one request for the Play link and for No thanks: the page's account, and no body", async () => {
    const network = server();
    render(home());
    expect(fireEvent.click(playLink())).toBe(true);
    await settle();
    expect(network.sent).toEqual([RECORD]);
    fireEvent.click(noThanks()!);
    await settle();
    expect(network.sent).toEqual([RECORD, RECORD]);
  });

  it("never stops the browser opening the Play link, and sends for a middle click only", async () => {
    const network = server();
    render(home());
    expect(middleClick(playLink(), 2)).toBe(true);
    await settle();
    expect(network.sent).toEqual([]);
    expect(middleClick(playLink(), 1)).toBe(true);
    await settle();
    expect(network.sent).toEqual([RECORD]);
    expect(fireEvent.click(playLink())).toBe(true);
    await settle();
    expect(network.sent).toEqual([RECORD, RECORD]);
  });

  it("after the Play link's record is saved: No thanks goes, the line and hint show, and focus stays on the link", async () => {
    const network = server(ok);
    render(home());
    playLink().focus();
    fireEvent.click(playLink());
    await settle();
    // Nothing changes until the server says so.
    expect(noThanks()).not.toBeNull();
    expect(regions()[1].textContent).toBe("");
    await network.answer();
    expect(noThanks()).toBeNull();
    expect(regions()[1].textContent).toBe(`${FOLLOWED}${HINT}`);
    // The line and the hint in one text column beside the icon, so that the
    // hint lines up with the line's words at any text size: no padding of
    // its own, which would grow with the text while the icon does not.
    const followed = within(regions()[1]).getByText(FOLLOWED);
    const hint = within(regions()[1]).getByText(HINT);
    expect(hint.parentElement).toBe(followed.parentElement);
    expect(followed.parentElement!.querySelector("svg")).toBeNull();
    expect(followed.parentElement!.parentElement!.querySelector(":scope > span > svg")).not.toBeNull();
    expect(hint.className).not.toMatch(/(^|\s)p[lsx]?-/);
    expect(document.activeElement).toBe(playLink());
    // Everything else stays, both links included.
    expect(groupLink()).toBeTruthy();
    expect(within(invitation()!).getByRole("heading", { name: HEADING })).toBeTruthy();
  });

  it.each([
    ["no answer", undefined],
    ["a server error", status(500)],
    ["a limit", status(429, { error: "slow_down", retryAfter: 30 }, { "retry-after": "30" })],
    ["the invitation turned off meanwhile", status(404)],
    ["a 200 that is not a record", () => Response.json({ closed: false })],
    // USE-226: "Become a tester" says nothing when its record fails, busy or not.
    ["the busy answer", () => sessionBusyResponse()],
  ])("after the Play link, %s changes nothing on screen", async (_what, answer) => {
    const network = server(...(answer ? [answer] : []));
    render(home());
    fireEvent.click(playLink());
    await settle();
    await network.answer();
    expect(invitation()).not.toBeNull();
    expect(noThanks()).not.toBeNull();
    expect(regions().map((region) => region.textContent)).toEqual(["", ""]);
  });

  it("after the Play link, a session that has ended shows the signed-out line and Sign in again", async () => {
    const network = server(status(401, { error: "unauthorized", message: "Sign in first." }));
    render(home());
    fireEvent.click(playLink());
    await network.answer();
    expect(within(regions()[1]).getByText(SIGNED_OUT)).toBeTruthy();
    expect(within(regions()[1]).getByRole("link", { name: "Sign in again" }).getAttribute("href")).toBe("/sign-in");
  });

  it.each(["Play link", "No thanks"])("after the %s, another account's session shows the tab out of date", async (way) => {
    const network = server(status(409, { error: "account_changed", message: "x" }));
    render(home());
    fireEvent.click(way === "No thanks" ? noThanks()! : playLink());
    await network.answer();
    expect(screen.getByRole("heading", { name: "This tab is out of date" })).toBeTruthy();
    expect(invitation()).toBeNull();
    expect(screen.queryByText(CLOSED)).toBeNull();
  });

  it("No thanks answers at once: the done line takes the invitation's place and focus, and stays once saved", async () => {
    const network = server(ok);
    render(home());
    fireEvent.click(noThanks()!);
    await settle();
    expect(invitation()).toBeNull();
    const line = screen.getByText(CLOSED).closest("p")!;
    expect(document.activeElement).toBe(line);
    expect(line.getAttribute("tabindex")).toBe("-1");
    await network.answer();
    expect(screen.getByText(CLOSED)).toBeTruthy();
    expect(document.activeElement).toBe(line);
  });

  it.each([
    ["no answer", undefined],
    ["a server error", status(500)],
    ["a limit", status(429, { error: "slow_down", retryAfter: 61_200 }, { "retry-after": "61200" })],
  ])("No thanks then %s: the failure line takes the done line's place and focus", async (_what, answer) => {
    const network = server(...(answer ? [answer] : []));
    render(home());
    fireEvent.click(noThanks()!);
    await settle();
    const done = screen.getByText(CLOSED).closest("p")!;
    expect(document.activeElement).toBe(done);
    const focused: EventTarget[] = [];
    const onFocus = (event: FocusEvent) => focused.push(event.target!);
    document.addEventListener("focusin", onFocus);
    try {
      await network.answer();
    } finally {
      document.removeEventListener("focusin", onFocus);
    }
    expect(screen.queryByText(CLOSED)).toBeNull();
    const line = screen.getByText(FAILED).closest("p")!;
    expect(document.activeElement).toBe(line);
    // A new element, and a move of focus a screen reader announces: new words
    // in the element that already had focus would be read by no one.
    expect(line).not.toBe(done);
    expect(focused).toEqual([line]);
  });

  it.each([
    ["no answer", undefined, FAILED],
    ["a session that has ended", status(401, { error: "unauthorized", message: "Sign in first." }), SIGNED_OUT],
  ])("No thanks then %s after focus has moved on: the line changes, and focus stays where the person put it", async (_what, answer, words) => {
    const network = server(...(answer ? [answer] : []));
    render(home());
    fireEvent.click(noThanks()!);
    await settle();
    const box = screen.getByRole("textbox", { name: "Search everything you've saved" });
    box.focus();
    await network.answer();
    expect(screen.getByText(words)).toBeTruthy();
    expect(document.activeElement).toBe(box);
  });

  // USE-226, B31: busy is never red. It takes the done line's place and focus, as the failure line does.
  it("No thanks then the busy answer: B31 takes the done line's place and focus, with the clock in `pending`", async () => {
    const network = server(() => sessionBusyResponse());
    render(home());
    fireEvent.click(noThanks()!);
    await settle();
    const done = screen.getByText(CLOSED).closest("p")!;
    expect(document.activeElement).toBe(done);
    await network.answer();
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(screen.queryByText(FAILED)).toBeNull();
    const line = screen.getByText(BUSY_INVITATION_TEXT).closest("p")!;
    expect(document.activeElement).toBe(line);
    expect(line).not.toBe(done);
    expect(line.className).toContain("text-pending");
    expect(line.className).not.toContain("text-danger");
    expect(line.hasAttribute("data-fade-in")).toBe(true);
    expect(line.querySelector("svg path")?.getAttribute("d")).toBe("M10 6v4l2.5 1.5");
  });

  it("No thanks then a plain 503: today's failure line", async () => {
    const network = server(status(503, { error: "unavailable" }));
    render(home());
    fireEvent.click(noThanks()!);
    await settle();
    await network.answer();
    expect(screen.getByText(FAILED)).toBeTruthy();
    expect(screen.queryByText(BUSY_INVITATION_TEXT)).toBeNull();
  });

  it("No thanks then the invitation turned off meanwhile: the done line stays, with no failure", async () => {
    const network = server(status(404, { error: "not_found", message: "There is nothing at this address." }));
    render(home());
    fireEvent.click(noThanks()!);
    await network.answer();
    expect(screen.getByText(CLOSED)).toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("No thanks then a session that has ended: the signed-out line takes focus, with Sign in again", async () => {
    const network = server(status(401, { error: "unauthorized", message: "Sign in first." }));
    render(home());
    fireEvent.click(noThanks()!);
    await network.answer();
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(document.activeElement).toBe(screen.getByText(SIGNED_OUT).closest("p"));
    expect(screen.getByRole("link", { name: "Sign in again" }).getAttribute("href")).toBe("/sign-in");
  });

  it("hides while the search box holds a query, and comes back as it was when the box is cleared", async () => {
    server();
    const user = userEvent.setup();
    render(home());
    fireEvent.click(groupLink());
    await settle();
    const box = screen.getByRole("textbox", { name: "Search everything you've saved" });
    await user.type(box, "ab");
    expect(invitation()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(invitation()).not.toBeNull();
    expect(regions()[0].textContent).toBe(BETWEEN);
  });

  it("the done line goes when the person types a search, and nothing takes its place", async () => {
    server(ok);
    const user = userEvent.setup();
    render(home());
    fireEvent.click(noThanks()!);
    await settle();
    await user.type(screen.getByRole("textbox", { name: "Search everything you've saved" }), "a");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(invitation()).toBeNull();
  });

  it("the done line goes on Show more, on a save, and the failure line too", async () => {
    const network = server(ok);
    render(home("visible", { initial: pageOf([3, 2], "after 2") }));
    fireEvent.click(noThanks()!);
    await network.answer();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await settle();
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(network.other).toEqual(["/api/items?cursor=after%202"]);

    // A save calls the same (add-control.tsx), and the failure line goes with it.
    resetInvitationMemory();
    const again = server();
    const view = render(home("visible", { owner: "22222222-2222-4222-8222-222222222222" }));
    fireEvent.click(within(view.container).getByRole("button", { name: "No thanks" }));
    await again.answer();
    expect(within(view.container).getByText(FAILED)).toBeTruthy();
    act(() => clearDeletedNotice());
    expect(within(view.container).queryByText(FAILED)).toBeNull();
  });

  it("is still there after leaving home and coming back while nothing was recorded", async () => {
    server();
    const view = render(home());
    fireEvent.click(groupLink());
    view.rerender(home("hidden"));
    await settle();
    view.rerender(home("visible"));
    await settle();
    expect(invitation()).not.toBeNull();
  });

  it.each([
    ["No thanks", () => fireEvent.click(noThanks()!)],
    ["the Play link", () => fireEvent.click(playLink())],
  ])("after %s and its record, home shown again by Back, or made again from the page drawn before, draws nothing", async (_way, press) => {
    const network = server(ok);
    const view = render(home());
    press();
    await network.answer();
    view.rerender(home("hidden"));
    await settle();
    view.rerender(home("visible"));
    await settle();
    expect(invitation()).toBeNull();
    expect(screen.queryByText(CLOSED)).toBeNull();
    expect(screen.queryByText(FOLLOWED)).toBeNull();
    // The router let go of home, and makes it again from the page it drew before.
    view.unmount();
    render(home());
    expect(invitation()).toBeNull();
  });

  it("keeps the links it was drawn with when home's data is read again, until home is next shown", async () => {
    const network = server(ok);
    const view = render(home());
    fireEvent.click(playLink());
    await network.answer();
    view.rerender(home("visible", { playTest: null }));
    await settle();
    expect(regions()[1].textContent).toBe(`${FOLLOWED}${HINT}`);
    expect(playLink().getAttribute("href")).toBe(LINKS.optIn);
    view.rerender(home("hidden", { playTest: null }));
    await settle();
    view.rerender(home("visible", { playTest: null }));
    await settle();
    expect(invitation()).toBeNull();
  });

  it("goes when home is shown again with no links, as after the owner turned it off", async () => {
    server();
    const view = render(home());
    view.rerender(home("hidden", { playTest: null, serverNow: LOADED_AT + 60_000 }));
    await settle();
    view.rerender(home("visible", { playTest: null, serverNow: LOADED_AT + 60_000 }));
    await settle();
    expect(invitation()).toBeNull();
  });
});
