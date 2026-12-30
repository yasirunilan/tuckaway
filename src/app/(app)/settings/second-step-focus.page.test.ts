import { act, render, screen } from "@testing-library/react";
import { createElement, useReducer } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initialSecondStepScreen, secondStepReducer } from "@/lib/auth/second-step-screen";

import { focusWhenDrawn, focusWhenGone } from "../../../../tests/focus-when-gone";
import { SecondStep } from "./second-step";

// Where focus is as each answer about the authenticator app is drawn
// (USE-251, docs/DESIGN.md, Accessibility checks): in its new place by the
// end of the task that draws it. The view the answer replaces takes its
// controls with it, and a sheet that closes takes focus from everything in it.

// Each server function answers only when the test lets it.
const server = vi.hoisted(() => ({ waiting: [] as ((result: unknown) => void)[] }));
const held = () => new Promise((resolve) => server.waiting.push(resolve));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("@/lib/auth/actions", () => ({ signInAgain: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: () => held(), startSecondStep: () => held(), confirmSecondStep: () => held(), cancelSecondStepSetup: () => held(), turnOffSecondStep: () => held() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const SIGNED_IN = Date.now();
const KEY = { ok: true, factorId: "22222222-2222-4222-8222-222222222222", key: "MADEUPKEYMADEUPKEY", qrSvg: "<svg></svg>", link: null, replacedUnfinished: false };

function Section({ on }: { on: boolean }) {
  const [state, act] = useReducer(secondStepReducer, initialSecondStepScreen({ on, since: null }));
  return createElement(SecondStep, {
    owner: OWNER,
    screen: state,
    act,
    signedInAt: SIGNED_IN,
    activeTokens: 0,
    importOnDevice: false,
    timeZone: "UTC",
    headingClassName: "",
    onAccountChanged() {},
    onSeeTokens() {},
    contactEmail: null,
  });
}

const dialog = () => document.querySelector("dialog")!;
const byId = (id: string) => document.getElementById(id);
const button = (name: string) => [...dialog().querySelectorAll("button")].find((element) => element.textContent === name)!;
const answer = (result: unknown) => () => server.waiting.shift()!(result);
const press = (element: HTMLElement) => act(async () => (element.focus(), element.click()));

/** Types a code the way a person's typing reaches React, and presses the button that checks it. */
async function check(name: string) {
  const field = byId("second-step-code") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "123456");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(button(name));
  expect(server.waiting).toHaveLength(1);
}

/** "Turn on", then "Continue": the setup key is on its way. */
async function toKey() {
  render(createElement(Section, { on: false }));
  await press(byId("second-step-opener")!);
  await press(button("Continue"));
  expect(server.waiting).toHaveLength(1);
}

/** The key is there, and its code is being checked. */
async function toCheck() {
  await toKey();
  await act(async () => answer(KEY)());
  await press(button("Next"));
  await check("Turn on");
}

async function toTurnOff() {
  render(createElement(Section, { on: true }));
  await press(byId("second-step-opener")!);
  await check("Turn off");
}

beforeEach(() => {
  server.waiting.length = 0;
});

describe("focus as an answer about the authenticator app is drawn", () => {
  it('is on "Sign in again" when the sign-in is too old for a setup', async () => {
    await toKey();
    const heading = byId("second-step-sheet-heading");
    expect(document.activeElement).toBe(heading);
    const focused = await focusWhenDrawn(() => byId("second-step-sign-in-again") !== null, answer({ ok: false, error: "too_old" }));
    expect(focused).toBe(byId("second-step-sign-in-again"));
    expect(document.activeElement).toBe(focused);
  });

  it("is on the heading when the setup can't be finished", async () => {
    await toCheck();
    const busy = document.activeElement!;
    expect(dialog().contains(busy)).toBe(true);
    const focused = await focusWhenGone(busy, answer({ ok: false, error: "too_late" }));
    expect(focused).toBe(byId("second-step-sheet-heading"));
    expect(document.activeElement).toBe(focused);
  });

  it("is in the field after a wrong code", async () => {
    await toCheck();
    const focused = await focusWhenDrawn(() => byId("second-step-code")!.getAttribute("aria-invalid") === "true", answer({ ok: false, error: "wrong" }));
    expect(focused).toBe(byId("second-step-code"));
    expect(document.activeElement).toBe(focused);
  });

  it("is on the done line once turned on, with the sheet closed", async () => {
    await toCheck();
    const focused = await focusWhenDrawn(() => byId("second-step-done") !== null, answer({ ok: true }));
    expect(focused).toBe(byId("second-step-done"));
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(focused);
  });

  it("is on the done line once turned off, with the sheet closed", async () => {
    await toTurnOff();
    const focused = await focusWhenDrawn(() => byId("second-step-done") !== null, answer({ ok: true }));
    expect(focused).toBe(byId("second-step-done"));
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(focused);
  });

  it('is on "Turn on" when it was off already, with the sheet closed', async () => {
    await toTurnOff();
    const focused = await focusWhenDrawn(() => screen.queryByText("Off") !== null, answer({ ok: false, error: "already_off" }));
    expect(focused).toBe(byId("second-step-opener"));
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(focused);
  });

  // A press draws in its own task, and React runs what follows a press before that task ends.
  it.each([
    ["the heading of the next view", "Continue", "second-step-sheet-heading"],
    ['"Turn on", with the sheet closed', "Cancel", "second-step-opener"],
  ])("is on %s after a press of %s", async (_where, name, id) => {
    render(createElement(Section, { on: false }));
    await press(byId("second-step-opener")!);
    const pressed = button(name);
    pressed.focus();
    const focused = await focusWhenDrawn(() => name === "Continue" ? !pressed.isConnected : dialog().inert || !dialog().open, () => pressed.click());
    expect(focused).toBe(byId(id));
  });
});
