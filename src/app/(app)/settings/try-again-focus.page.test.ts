import { act, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SecondStepStatus } from "@/lib/auth/second-step-state";
import type { MyLimits } from "@/lib/limits/limits";
import type { TokenSummary } from "@/lib/tokens/types";

import { focusWhenGone } from "../../../../tests/focus-when-gone";
import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// "Try again" for a part of Settings that couldn't be read (USE-250,
// docs/DESIGN.md, Components). Focus never falls to the page from the press
// to the answer: it moves to what takes the place of the control it was on,
// in the task that takes that control away, and focus that was moved
// elsewhere meanwhile stays there.

// Each server function answers only when the test lets it.
const server = vi.hoisted(() => ({ waiting: [] as ((result: unknown) => void)[] }));
const held = () => new Promise((resolve) => server.waiting.push(resolve));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: unknown; children?: ReactNode; className?: string }) => createElement("a", { href: String(href), className }, children),
}));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: () => held(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: () => held(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: () => held() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: () => held(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-05T12:00:00Z");
const LIMITS: MyLimits = { items: 3, itemsMax: 500, itemsToday: 1, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-06T00:00:00.000Z" };
const TOKENS: TokenSummary[] = [
  { id: "00000000-0000-4000-8000-000000000001", label: "Made-up tablet", createdAt: "2026-12-01T09:00:00Z", lastUsedAt: null, revokedAt: null },
  { id: "00000000-0000-4000-8000-000000000002", label: "Made-up phone", createdAt: "2026-12-02T09:00:00Z", lastUsedAt: null, revokedAt: null },
];

const FAILED = { ok: false, error: "failed" };
const BUSY = { ok: false, error: "session_busy" };
const SIGNED_OUT = { ok: false, error: "signed_out" };

type Unread = "tokens" | "limits" | "setting" | "app";

/** The settings page with one part that couldn't be read, shown or kept hidden as the router keeps a page that was left. */
const page = (unread: Unread, reviewAccount = false, mode: "visible" | "hidden" = "visible") =>
  createElement(
    SaveProvider,
    null,
    createElement(
      "main",
      null,
      createElement(
        Activity,
        { mode } as ActivityProps,
        createElement(SettingsScreen, {
          owner: OWNER,
          email: "owner@example.com",
          initial: unread === "tokens" ? null : [],
          skipAiByDefault: unread === "setting" ? null : false,
          searchSendsQueries: false,
          secondStep: unread === "app" ? null : ({ on: false, since: null } satisfies SecondStepStatus),
          signedInAt: null,
          serverNow: NOW,
          limits: unread === "limits" ? null : LIMITS,
          importOnDevice: false,
          reviewAccount,
        }),
      ),
    ),
  );

/** That page drawn, and the section of the part that couldn't be read. */
function draw(unread: Unread, reviewAccount = false) {
  const view = render(page(unread, reviewAccount));
  const heading = { tokens: "tokens-heading", limits: "limits-heading", setting: "new-items-heading", app: "sign-in-heading" }[unread];
  return { view, section: document.querySelector<HTMLElement>(`section[aria-labelledby="${heading}"]`)! };
}

const tryAgain = (section: HTMLElement) => within(section).getByRole("button", { name: /^Try again/ });
const signInAgain = (section: HTMLElement) => within(section).getByRole("link", { name: "Sign in again" });
/** The setting's empty block, which takes the place of "Try again" while the setting is read. */
const loadingBlock = (section: HTMLElement) => section.querySelector<HTMLElement>(':scope > div > [aria-hidden="true"]')!;
const answer = (result: unknown) => () => server.waiting.shift()?.(result);
/** The pretend browser gives focus to any element. Chrome gives it only to a control, or to one with a tab index. */
const takesFocus = (element: Element | null) => element !== null && element.matches('button, a[href], [tabindex="-1"]');
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

/** One "Sign in again", which isn't in an alert, under the line that says why, which isn't either: it is said later (USE-392, ./try-again-said.page.test.ts). */
function expectOnSignInAgain(focused: Element | null, section: HTMLElement) {
  const link = signInAgain(section);
  expect(focused).toBe(link);
  expect(document.activeElement).toBe(link);
  expect(link.closest('[role="alert"]')).toBeNull();
  expect(within(section).getByText("You've been signed out. Sign in again to continue.").closest('[role="alert"]')).toBeNull();
  expect(within(section).getByRole("alert").textContent).toBe("");
}

beforeEach(() => {
  server.waiting.length = 0;
});

describe('"Try again" under "Don\'t analyze new items"', () => {
  const heading = () => document.getElementById("new-items-heading");

  /** Pressed with the keyboard's focus on it: the setting is being read. */
  async function pressed() {
    const user = userEvent.setup();
    const { view, section } = draw("setting");
    const button = tryAgain(section);
    button.focus();
    const focused = await focusWhenGone(button, () => button.click());
    expect(server.waiting).toHaveLength(1);
    return { user, view, section, focused };
  }

  it("moves focus to the section's heading in the task that puts the loading block in its place, without scrolling", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const { focused } = await pressed();
    expect(focused).toBe(heading());
    expect(document.activeElement).toBe(heading());
    expect(takesFocus(heading())).toBe(true);
    const calls = focus.mock.contexts.flatMap((element, at) => (element === heading() ? [focus.mock.calls[at]] : []));
    expect(calls).toEqual([[{ preventScroll: true }]]);
    focus.mockRestore();
  });

  it("then to the switch, in the task that draws it", async () => {
    const { section } = await pressed();
    const focused = await focusWhenGone(loadingBlock(section), answer({ ok: true, value: false, updatedAt: "2026-12-05T12:00:00Z" }));
    expect(focused).toBe(within(section).getByRole("switch"));
    expect(document.activeElement).toBe(within(section).getByRole("switch"));
  });

  it.each([
    ["another failure", FAILED],
    ["a busy answer", BUSY],
  ])('then back to "Try again" after %s', async (_name, result) => {
    const { section } = await pressed();
    const focused = await focusWhenGone(loadingBlock(section), answer(result));
    expect(focused).toBe(tryAgain(section));
    expect(document.activeElement).toBe(tryAgain(section));
  });

  it('then to "Sign in again" when signed out, outside the alert', async () => {
    const { section } = await pressed();
    expectOnSignInAgain(await focusWhenGone(loadingBlock(section), answer(SIGNED_OUT)), section);
  });

  it.each([
    ["the switch", { ok: true, value: false, updatedAt: "2026-12-05T12:00:00Z" }],
    ["another failure", FAILED],
    ["signed out", SIGNED_OUT],
  ])("leaves focus where it was moved while it loaded, when the answer is %s", async (_name, result) => {
    const { user, section } = await pressed();
    await user.tab();
    const moved = document.activeElement;
    expect(moved).not.toBe(heading());
    expect(moved).not.toBe(document.body);
    const focused = await focusWhenGone(loadingBlock(section), answer(result));
    expect(focused).toBe(moved);
    expect(document.activeElement).toBe(moved);
  });

  it("moves nothing for an answer that comes after the page was left, then or when it is shown again", async () => {
    const { view, section } = await pressed();
    await act(async () => view.rerender(page("setting", false, "hidden")));
    const moved = vi.spyOn(HTMLElement.prototype, "focus");
    await act(async () => answer({ ok: true, value: false, updatedAt: "2026-12-05T12:00:00Z" })());
    await act(async () => view.rerender(page("setting")));
    expect(within(section).getByRole("switch")).toBeTruthy();
    expect(moved).not.toHaveBeenCalled();
    moved.mockRestore();
  });
});

// These keep "Try again" in place, marked busy, while they read.
describe('"Try again" that stays while it reads', () => {
  const PLACES: [string, Unread, unknown, (section: HTMLElement) => Element | null][] = [
    ["capture tokens, to the first token's row", "tokens", { ok: true, tokens: TOKENS }, (section) => section.querySelector("li")],
    ["capture tokens, to the line that says there are none", "tokens", { ok: true, tokens: [] }, (section) => within(section).getByText(/^No tokens yet\./)],
    ["limits, to the first row", "limits", { ok: true, value: LIMITS }, (section) => section.querySelector("dl > div")],
    ["the authenticator app, to “Turn on”", "app", { ok: true, status: { on: false, since: null } }, (section) => within(section).getByRole("button", { name: "Turn on authenticator app" })],
    ["the authenticator app, to “Turn off”", "app", { ok: true, status: { on: true, since: "2026-12-01T09:00:00Z" } }, (section) => within(section).getByRole("button", { name: "Turn off authenticator app" })],
  ];
  const PARTS: [string, Unread][] = [
    ["capture tokens", "tokens"],
    ["limits", "limits"],
    ["the authenticator app", "app"],
  ];

  async function pressed(unread: Unread, reviewAccount = false) {
    const user = userEvent.setup();
    const { view, section } = draw(unread, reviewAccount);
    const button = tryAgain(section);
    await user.click(button);
    expect(server.waiting).toHaveLength(1);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    return { user, view, section, button };
  }

  it.each(PLACES)("moves focus in the task that draws what was read: %s", async (_name, unread, result, target) => {
    const { section, button } = await pressed(unread);
    const focused = await focusWhenGone(button, answer(result));
    expect(takesFocus(target(section))).toBe(true);
    expect(focused).toBe(target(section));
    expect(document.activeElement).toBe(target(section));
  });

  // Neither is a control, so no ring shows round it. A token's row shows one, since focus goes there after its token's sheet too.
  it.each([
    ["the first limit's row", "limits", { ok: true, value: LIMITS }, (section) => section.querySelector("dl > div")],
    ["the line that says there are no tokens", "tokens", { ok: true, tokens: [] }, (section) => within(section).getByText(/^No tokens yet\./)],
  ] as [string, Unread, unknown, (section: HTMLElement) => Element | null][])("puts no outline on %s when it takes focus", async (_name, unread, result, target) => {
    const { section, button } = await pressed(unread);
    expect(await focusWhenGone(button, answer(result))).toBe(target(section));
    expect([...target(section)!.classList].filter((name) => name.includes("outline"))).toEqual(["outline-none"]);
  });

  it.each([
    ["capture tokens", "tokens", { ok: true, tokens: [] }, "tokens-heading"],
    ["the authenticator app", "app", { ok: true, status: { on: false, since: null } }, "sign-in-heading"],
  ] as [string, Unread, unknown, string][])("on the review account, which has nothing there to focus, moves to the section's heading: %s", async (_name, unread, result, heading) => {
    const { button } = await pressed(unread, true);
    const focused = await focusWhenGone(button, answer(result));
    expect(takesFocus(document.getElementById(heading))).toBe(true);
    expect(focused).toBe(document.getElementById(heading));
    expect(document.activeElement).toBe(document.getElementById(heading));
  });

  it.each(PARTS)('moves focus to "Sign in again" when signed out, outside the alert: %s', async (_name, unread) => {
    const { section, button } = await pressed(unread);
    expectOnSignInAgain(await focusWhenGone(button, answer(SIGNED_OUT)), section);
  });

  it.each(PARTS.flatMap(([name, unread]) => [[name, "another failure", unread, FAILED], [name, "a busy answer", unread, BUSY]] as [string, string, Unread, unknown][]))(
    "keeps focus on it: %s, %s",
    async (_name, _answer, unread, result) => {
      const { section, button } = await pressed(unread);
      act(answer(result));
      await settle();
      expect(button.hasAttribute("aria-disabled")).toBe(false);
      expect(tryAgain(section)).toBe(button);
      expect(document.activeElement).toBe(button);
    },
  );

  it.each([...PLACES.map(([name, unread, result]) => [name, unread, result]), ...PARTS.map(([name, unread]) => [`${name}, signed out`, unread, SIGNED_OUT])] as [string, Unread, unknown][])(
    "leaves focus where it was moved meanwhile: %s",
    async (_name, unread, result) => {
      const { user, button } = await pressed(unread);
      await user.tab();
      const moved = document.activeElement;
      expect(moved).not.toBe(button);
      expect(moved).not.toBe(document.body);
      const focused = await focusWhenGone(button, answer(result));
      expect(focused).toBe(moved);
      expect(document.activeElement).toBe(moved);
    },
  );

  const LEFT: [string, (view: ReturnType<typeof render>) => Promise<void>][] = [
    [
      "after the page was left",
      async (view) => {
        await act(async () => view.rerender(page("limits", false, "hidden")));
        await act(async () => answer({ ok: true, value: LIMITS })());
      },
    ],
    [
      "as the page is left, before it could be drawn",
      async (view) => {
        await act(async () => {
          answer({ ok: true, value: LIMITS })();
          view.rerender(page("limits", false, "hidden"));
        });
      },
    ],
  ];
  it.each(LEFT)("moves nothing for an answer that comes %s, then or when it is shown again", async (_name, leave) => {
    const { view, section } = await pressed("limits");
    const moved = vi.spyOn(HTMLElement.prototype, "focus");
    await leave(view);
    await act(async () => view.rerender(page("limits")));
    expect(section.querySelector("dl")).not.toBeNull();
    expect(moved).not.toHaveBeenCalled();
    moved.mockRestore();
  });
});
