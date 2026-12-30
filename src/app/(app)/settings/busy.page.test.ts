import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BUSY_LIMITS_TEXT,
  BUSY_SECOND_STEP_TEXT,
  BUSY_SETTING_CHANGE_TEXT,
  BUSY_SETTING_LOAD_TEXT,
  BUSY_SETUP_KEY_TEXT,
  BUSY_SIGN_OUT_EVERYWHERE_TEXT,
  BUSY_TOKEN_CREATE_TEXT,
  BUSY_TOKEN_REVOKE_TEXT,
  BUSY_TOKENS_TEXT,
} from "@/lib/auth/busy-words";
import { APP_CODE_BUSY_MESSAGE } from "@/lib/auth/second-step-state";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { SecondStepStatus } from "@/lib/auth/second-step-state";
import type { MyLimits } from "@/lib/limits/limits";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import type { TokenSummary } from "@/lib/tokens/types";

import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// USE-226, docs/DESIGN.md "Tuckaway is busy in the other places": Settings'
// places on a simulated page. Each server function first fails as Next.js's
// action client fails it on the proxy's busy answer, with an Error whose
// message is "session_busy"; the page then shows the busy line and never asks
// the session check. Then it fails for any other reason, such as a plain 503,
// and the session check says the session is live: today's words (Done when 4).

const server = vi.hoisted(() => ({
  createToken: vi.fn(),
  listTokens: vi.fn(),
  revokeToken: vi.fn(),
  getSkipAiByDefault: vi.fn(),
  setSkipAiByDefault: vi.fn(),
  getMyLimits: vi.fn(),
  readSecondStep: vi.fn(),
  startSecondStep: vi.fn(),
  confirmSecondStep: vi.fn(),
  cancelSecondStepSetup: vi.fn(),
  turnOffSecondStep: vi.fn(),
  signOutEverywhere: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, replace() {}, push() {} }) }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: server.createToken, listTokens: server.listTokens, revokeToken: server.revokeToken }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: server.getSkipAiByDefault, setSkipAiByDefault: server.setSkipAiByDefault }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: server.getMyLimits }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: server.signOutEverywhere, signInAgain: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({
  readSecondStep: server.readSecondStep,
  startSecondStep: server.startSecondStep,
  confirmSecondStep: server.confirmSecondStep,
  cancelSecondStepSetup: server.cancelSecondStepSetup,
  turnOffSecondStep: server.turnOffSecondStep,
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-22T12:00:00Z");
const LIMITS: MyLimits = { items: 12, itemsMax: 500, itemsToday: 2, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-23T00:00:00.000Z" };
const TOKEN: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-12-01T09:00:00Z", lastUsedAt: null, revokedAt: null };
// ClockIcon's hands, which the error icon doesn't have.
const CLOCK_HANDS = "M10 6v4l2.5 1.5";

/** How Next.js's action client rejects a call that the proxy answered busy. */
const busyAnswer = () => Promise.reject(new Error("session_busy"));
/** How it rejects a call answered with any other 503 that isn't text/plain. */
const plainAnswer = () => Promise.reject(new Error("An unexpected response was received from the server."));

type Options = { tokens?: TokenSummary[] | null; skipAi?: boolean | null; limits?: MyLimits | null; secondStep?: SecondStepStatus | null };

function draw({ tokens = [TOKEN], skipAi = false, limits = LIMITS, secondStep = { on: false, since: null } }: Options = {}) {
  const props = { owner: OWNER, email: "owner@example.com", initial: tokens, skipAiByDefault: skipAi, searchSendsQueries: false, secondStep, signedInAt: NOW, serverNow: NOW, limits };
  render(createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(SettingsScreen, props)));
}

/** The session check: live, so any failure is the call's own. */
function sessionLive() {
  const check = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", check);
  return check;
}

async function press(button: HTMLElement) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(button);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** `late`: said by the hidden alert after focus has moved, so the line itself is no alert (USE-392). */
function busyLine(words: string, late = false): HTMLElement {
  const line = screen.getByText(words).closest("p")!;
  expect(line.className).toContain("text-pending");
  expect(line.className).not.toContain("text-danger");
  // It fades in as the failure line in its place does (look A's moment 14).
  expect(line.hasAttribute("data-fade-in")).toBe(true);
  expect(line.querySelector("svg path")?.getAttribute("d")).toBe(CLOCK_HANDS);
  expect(line.closest('[role="alert"]') === null).toBe(late);
  return line;
}

function errorLine(words: string, late = false): HTMLElement {
  const line = screen.getByText(words).closest("p")!;
  expect(line.className).toContain("text-danger");
  expect(line.closest('[role="alert"]') === null).toBe(late);
  return line;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  for (const call of Object.values(server)) call.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Settings while Tuckaway is busy (USE-226)", () => {
  it("loading the tokens: B16 in place of the list, with Try again; another failure keeps today's words", async () => {
    draw({ tokens: null });
    const check = sessionLive();
    server.listTokens.mockImplementation(busyAnswer);
    await press(screen.getByRole("button", { name: "Try again" }));
    busyLine(BUSY_TOKENS_TEXT);
    expect(check).not.toHaveBeenCalled();

    server.listTokens.mockImplementation(plainAnswer);
    await press(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByText(BUSY_TOKENS_TEXT)).toBeNull();
    errorLine("Couldn't load your tokens. Check your connection and try again.");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("creating a token: B17 in the sheet, with the label kept; another failure keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw({ tokens: [] });
    const check = sessionLive();
    await user.click(screen.getByRole("button", { name: "Create a token" }));
    const sheet = screen.getByRole("dialog");
    const label = within(sheet).getByRole("textbox") as HTMLInputElement;
    await user.type(label, "Made-up tablet");
    server.createToken.mockImplementation(busyAnswer);
    await press(within(sheet).getByRole("button", { name: "Create token" }));
    busyLine(BUSY_TOKEN_CREATE_TEXT);
    expect(label.value).toBe("Made-up tablet");
    expect(check).not.toHaveBeenCalled();

    server.createToken.mockImplementation(plainAnswer);
    await press(within(sheet).getByRole("button", { name: "Create token" }));
    expect(screen.queryByText(BUSY_TOKEN_CREATE_TEXT)).toBeNull();
    errorLine("Couldn't create the token. Check your connection and try again.");
  });

  it("revoking a token: B18 in the confirmation; another failure keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw();
    const check = sessionLive();
    await user.click(screen.getByRole("button", { name: /^Revoke/ }));
    server.revokeToken.mockImplementation(busyAnswer);
    await press(screen.getByRole("button", { name: "Revoke token" }));
    busyLine(BUSY_TOKEN_REVOKE_TEXT);
    expect(check).not.toHaveBeenCalled();

    server.revokeToken.mockImplementation(plainAnswer);
    await press(screen.getByRole("button", { name: "Revoke token" }));
    expect(screen.queryByText(BUSY_TOKEN_REVOKE_TEXT)).toBeNull();
    errorLine("Couldn't revoke the token. It is still active. Check your connection and try again.");
  });

  it("the limits: B19 in their place, with Try again; another failure keeps today's words", async () => {
    draw({ limits: null });
    sessionLive();
    server.getMyLimits.mockImplementation(busyAnswer);
    await press(screen.getByRole("button", { name: "Try again" }));
    busyLine(BUSY_LIMITS_TEXT);

    server.getMyLimits.mockImplementation(plainAnswer);
    await press(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByText(BUSY_LIMITS_TEXT)).toBeNull();
    errorLine("Couldn't load your limits. Check your connection and try again.");
  });

  it("loading “Don't analyze new items”: B20 in place of the switch; another failure keeps today's words", async () => {
    draw({ skipAi: null });
    sessionLive();
    server.getSkipAiByDefault.mockImplementation(busyAnswer);
    await press(screen.getByRole("button", { name: "Try again loading this setting" }));
    busyLine(BUSY_SETTING_LOAD_TEXT, true);

    server.getSkipAiByDefault.mockImplementation(plainAnswer);
    await press(screen.getByRole("button", { name: "Try again loading this setting" }));
    expect(screen.queryByText(BUSY_SETTING_LOAD_TEXT)).toBeNull();
    errorLine("Couldn't load this setting. Check your connection and try again.", true);
  });

  it("changing “Don't analyze new items”: B21 under the switch, which keeps its state; another failure keeps today's words", async () => {
    draw({ skipAi: false });
    sessionLive();
    const toggle = screen.getByRole("switch", { name: /Don't analyze new items/ }) as HTMLInputElement;
    server.setSkipAiByDefault.mockImplementation(busyAnswer);
    await press(toggle);
    busyLine(BUSY_SETTING_CHANGE_TEXT.off);
    expect(toggle.checked).toBe(false);

    server.setSkipAiByDefault.mockImplementation(plainAnswer);
    await press(toggle);
    expect(screen.queryByText(BUSY_SETTING_CHANGE_TEXT.off)).toBeNull();
    errorLine("Couldn't change this setting. It is still off. Check your connection and try again.");
  });

  it("reading whether the authenticator app is on: B22, with Try again; another failure keeps today's words", async () => {
    draw({ secondStep: null });
    sessionLive();
    server.readSecondStep.mockImplementation(busyAnswer);
    await press(screen.getByRole("button", { name: "Try again to check the authenticator app" }));
    busyLine(BUSY_SECOND_STEP_TEXT);

    server.readSecondStep.mockImplementation(plainAnswer);
    await press(screen.getByRole("button", { name: "Try again to check the authenticator app" }));
    expect(screen.queryByText(BUSY_SECOND_STEP_TEXT)).toBeNull();
    errorLine("Couldn't check whether the authenticator app is on. Check your connection and try again.");
  });

  it("getting a setup key: B23 in the setup sheet; another failure keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw();
    sessionLive();
    await user.click(screen.getByRole("button", { name: "Turn on authenticator app" }));
    server.startSecondStep.mockImplementation(busyAnswer);
    await press(screen.getByRole("button", { name: "Continue" }));
    busyLine(BUSY_SETUP_KEY_TEXT);

    server.startSecondStep.mockImplementation(plainAnswer);
    await press(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByText(BUSY_SETUP_KEY_TEXT)).toBeNull();
    errorLine("Couldn't get a setup key. Nothing changed. Check your connection and try again.");
  });

  it("turning the authenticator app off with a code: the code field's busy notice, word for word, and the code stays", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw({ secondStep: { on: true, since: "2026-12-01T09:00:00Z" } });
    const check = sessionLive();
    await user.click(screen.getByRole("button", { name: "Turn off authenticator app" }));
    const field = screen.getByRole("textbox", { name: "6-digit code" }) as HTMLInputElement;
    await user.type(field, "123456");
    server.turnOffSecondStep.mockImplementation(busyAnswer);
    const sheet = field.closest("dialog")!;
    await press(within(sheet).getByRole("button", { name: "Turn off" }));
    expect(screen.getByText(APP_CODE_BUSY_MESSAGE)).toBeTruthy();
    expect(field.value).toBe("123456");
    // Not "Couldn't reach Tuckaway…": the busy answer is known for certain, so nothing is asked again.
    expect(check).not.toHaveBeenCalled();
    expect(server.readSecondStep).not.toHaveBeenCalled();
  });

  it("Sign out everywhere: B24 in the confirmation, stopping at “Nothing changed.”; another failure keeps today's words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw();
    const check = sessionLive();
    await user.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    const sheet = screen.getByRole("alertdialog");
    server.signOutEverywhere.mockImplementation(busyAnswer);
    await press(within(sheet).getByRole("button", { name: "Sign out everywhere" }));
    busyLine(BUSY_SIGN_OUT_EVERYWHERE_TEXT);
    expect(sheet.textContent).not.toContain("still signed in");
    expect(check).not.toHaveBeenCalled();

    server.signOutEverywhere.mockImplementation(plainAnswer);
    await press(within(sheet).getByRole("button", { name: "Sign out everywhere" }));
    expect(screen.queryByText(BUSY_SIGN_OUT_EVERYWHERE_TEXT)).toBeNull();
    errorLine("Couldn't sign out everywhere. Nothing changed: you're still signed in on every device. Check your connection and try again.");
  });
});

// The authenticator app's code steps (Done when 1 and 4), from qa206s's
// review of #208: "Turn on" with the busy answer and then a plain 503, "Turn
// off" with a plain 503, and the uncertain case. That is another failure
// whose session check meets busy. The code may have been checked then, so
// the page says it isn't known, never the code field's busy notice.
describe("the authenticator app's code steps while Tuckaway is busy (USE-226)", () => {
  const SETUP = { ok: true, factorId: "00000000-0000-4000-8000-0000000000f1", key: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", qrSvg: "<svg xmlns='http://www.w3.org/2000/svg'/>", link: null, replacedUnfinished: false };
  const TURN_ON_OFFLINE = "Couldn't turn on the authenticator app. Nothing changed. Check your connection, then try the newest code from your app.";
  const TURN_ON_UNKNOWN = "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned on. When you're back online, reload this page to see.";
  const TURN_OFF_OFFLINE = "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Check your connection, then try the newest code from your app.";

  /** The setup sheet draws its key's picture from an object URL, which the simulated page lacks. */
  function stubObjectUrls() {
    if (!URL.createObjectURL) vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:made-up", revokeObjectURL: () => {} }));
  }

  async function toCodeStep() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw();
    await user.click(screen.getByRole("button", { name: "Turn on authenticator app" }));
    server.startSecondStep.mockResolvedValue(SETUP);
    await press(screen.getByRole("button", { name: "Continue" }));
    await press(screen.getByRole("button", { name: "Next" }));
    const field = screen.getByRole("textbox", { name: "6-digit code" }) as HTMLInputElement;
    await user.type(field, "123456");
    return field;
  }

  it("Turn on: the busy answer gives the code field's busy notice with the code kept and no session check; a plain 503 doesn't", async () => {
    stubObjectUrls();
    const check = sessionLive();
    const field = await toCodeStep();
    const sheet = field.closest("dialog")!;
    server.confirmSecondStep.mockImplementation(busyAnswer);
    await press(within(sheet).getByRole("button", { name: "Turn on" }));
    expect(screen.getByText(APP_CODE_BUSY_MESSAGE)).toBeTruthy();
    expect(field.value).toBe("123456");
    expect(check).not.toHaveBeenCalled();
    expect(server.readSecondStep).not.toHaveBeenCalled();

    server.confirmSecondStep.mockImplementation(plainAnswer);
    server.readSecondStep.mockResolvedValue({ ok: true, status: { on: false, since: null } });
    await press(within(sheet).getByRole("button", { name: "Turn on" }));
    expect(screen.queryByText(APP_CODE_BUSY_MESSAGE)).toBeNull();
    expect(screen.getByText(TURN_ON_OFFLINE)).toBeTruthy();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("Turn on, another failure whose session check meets busy: not known, never the busy notice or anything about the session", async () => {
    stubObjectUrls();
    const check = vi.fn<typeof fetch>(async () => sessionBusyResponse());
    vi.stubGlobal("fetch", check);
    const field = await toCodeStep();
    const sheet = field.closest("dialog")!;
    server.confirmSecondStep.mockImplementation(plainAnswer);
    server.readSecondStep.mockImplementation(busyAnswer);
    await press(within(sheet).getByRole("button", { name: "Turn on" }));
    expect(screen.queryByText(APP_CODE_BUSY_MESSAGE)).toBeNull();
    expect(screen.getByText(TURN_ON_UNKNOWN)).toBeTruthy();
    expect(sheet.textContent).not.toMatch(/signed in|signed out|sign in again/i);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("Turn off: a plain 503 gives today's words, never the busy notice", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    draw({ secondStep: { on: true, since: "2026-12-01T09:00:00Z" } });
    const check = sessionLive();
    await user.click(screen.getByRole("button", { name: "Turn off authenticator app" }));
    const field = screen.getByRole("textbox", { name: "6-digit code" }) as HTMLInputElement;
    await user.type(field, "123456");
    server.turnOffSecondStep.mockImplementation(plainAnswer);
    server.readSecondStep.mockResolvedValue({ ok: true, status: { on: true, since: "2026-12-01T09:00:00Z" } });
    const sheet = field.closest("dialog")!;
    await press(within(sheet).getByRole("button", { name: "Turn off" }));
    expect(screen.queryByText(APP_CODE_BUSY_MESSAGE)).toBeNull();
    expect(screen.getByText(TURN_OFF_OFFLINE)).toBeTruthy();
    expect(check).toHaveBeenCalledTimes(1);
  });
});
