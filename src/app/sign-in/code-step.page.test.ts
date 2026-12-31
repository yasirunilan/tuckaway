import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAID_AFTER_MS } from "@/components/late-alert";
import { WRONG_CODE_MESSAGE } from "@/lib/auth/sign-in-state";
import { NO_ROOM_AT_CODE_MESSAGE } from "@/lib/auth/sign-up-state";

import { whenDrawn } from "../../../tests/focus-when-gone";
import { CodeStep } from "./code-step";

// The code step itself, on a simulated page. The sign-in and create-account
// forms reach these answers only through it, so each is checked here once:
// the answer reaches the field's note, which describes the field, and focus
// goes to the button, since nothing typed needs changing. When it is said is
// in ../field-errors.page.test.ts.

const auth = vi.hoisted(() => ({ verifyCode: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: auth.verifyCode }));

const BUSY = "Sign-in is busy right now, so your code wasn't checked. Wait a few minutes, then try the same code again. If it has expired by then, choose “Send a new code”.";
const STOPPED = "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.";

beforeEach(() => {
  auth.verifyCode.mockReset();
});

describe("the code step, an answer that is no verdict on the code", () => {
  // USE-106: `info` is the no-room answer, drawn with the info icon (the
  // designer, 16 December 2026). `refusal` is USE-116's, `notice` USE-31's.
  it.each([
    ["info", NO_ROOM_AT_CODE_MESSAGE],
    ["refusal", STOPPED],
    ["notice", BUSY],
  ])("shows %s under the field, with the field left valid and focus on Continue", async (kind, words) => {
    auth.verifyCode.mockResolvedValue({ [kind]: words });
    const user = userEvent.setup();
    render(
      createElement(CodeStep, {
        email: "someone@example.com",
        receivedAt: 1,
        next: "",
        message: "Look in your email for a code from Tuckaway.",
        submitLabel: "Continue",
        busyLabel: "Checking…",
        onChange: () => {},
      }),
    );

    await user.type(screen.getByRole("textbox", { name: "10-digit code" }), "0123456789");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(words)).toBeTruthy();

    const field = screen.getByRole("textbox", { name: "10-digit code" });
    const note = document.getElementById(field.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toBe(words);
    // Focus moves as it shows, so it is no alert itself: a hidden one says it later (USE-364).
    expect(note?.closest("[role=alert], [aria-live]")).toBeNull();
    expect(note?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Continue" }));
  });

  // USE-362: once the error has gone, nothing says it.
  it("after a wrong code, a notice leaves the field with no error, and only the notice is said", async () => {
    auth.verifyCode.mockResolvedValueOnce({ error: WRONG_CODE_MESSAGE }).mockResolvedValueOnce({ notice: BUSY });
    const user = userEvent.setup();
    render(createElement(CodeStep, { email: "someone@example.com", receivedAt: 1, next: "", message: "Look in your email.", submitLabel: "Sign in", busyLabel: "Signing in…", onChange: () => {} }));
    const field = screen.getByRole("textbox", { name: "10-digit code" });
    await user.type(field, "0123456789");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText(WRONG_CODE_MESSAGE);
    // Focus moves in an effect that runs in a task of its own after the words
    // (tests/focus-when-gone.ts), so on a busy machine it can come a moment later.
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.getByRole("alert").textContent).toBe("");

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText(BUSY);
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(BUSY), { timeout: SAID_AFTER_MS + 2_000 });
  });
});

// USE-239: the code's button is a busy button while the code is checked
// (docs/DESIGN.md, "Busy button"). Sign-in's "Sign in", which the review
// sign-in uses too, and the create path's "Continue" are this one button.
describe("the code step, while the code is checked", () => {
  const LABELS = [
    ["Sign in", "Signing in…"],
    ["Continue", "Checking…"],
  ] as const;

  // Every check a test starts is answered: React holds back the answers of
  // later actions while an earlier one is still on its way.
  let check: { answer(state: object): Promise<void>; release(state: object): void } = { answer: async () => {}, release() {} };
  afterEach(async () => {
    await check.answer({});
  });

  /** The code step, with a check that waits until `answer` is called. */
  function draw(submitLabel: string, busyLabel: string) {
    check = { answer: async () => {}, release() {} };
    auth.verifyCode.mockImplementation(
      () =>
        new Promise((resolve) => {
          // Outside `act`, for `whenDrawn`.
          check.release = resolve;
          check.answer = async (state) => {
            resolve(state);
            await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
          };
        }),
    );
    render(
      createElement(CodeStep, {
        email: "someone@example.com",
        receivedAt: 1,
        next: "",
        message: "Look in your email for a code from Tuckaway.",
        submitLabel,
        busyLabel,
        onChange: () => {},
      }),
    );
  }

  type User = ReturnType<typeof userEvent.setup>;
  const field = () => screen.getByRole("textbox", { name: "10-digit code" });

  function expectBusy(button: HTMLElement, words: string) {
    expect(button.textContent).toBe(words);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.isConnected).toBe(true);
    // The look of a busy primary button, as `disabled` gave it before.
    expect(button.className).toContain("aria-disabled:bg-disabled");
    expect(button.className).toContain("aria-disabled:text-muted");
  }

  it.each(LABELS)("keeps %s focused and marked busy, and a second press, Space or Enter on it sends nothing", async (label, busyLabel) => {
    draw(label, busyLabel);
    const user = userEvent.setup();
    await user.type(field(), "0123456789");
    const button = screen.getByRole("button", { name: label });
    await user.click(button);
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(button);
    expectBusy(button, busyLabel);

    await user.click(button);
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(button);
    expectBusy(button, busyLabel);
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);

    // React would have queued a second check behind the first: none was.
    await check.answer({ notice: BUSY });
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe(label);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("disabled")).toBe(false);
    // A notice sent focus to the button before: it has it already, so nothing moves.
    expect(document.activeElement).toBe(button);
  });

  it.each(LABELS)("sends nothing for Enter in the field while %s is busy, and checks again once the answer has come", async (label, busyLabel) => {
    draw(label, busyLabel);
    const user = userEvent.setup();
    await user.type(field(), "0123456789");
    await user.keyboard("{Enter}");
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field());
    expectBusy(screen.getByRole("button", { name: busyLabel }), busyLabel);

    await user.keyboard("{Enter}");
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);

    // A wrong code sends focus to the field, as before.
    await check.answer({ error: "That code is wrong." });
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field());
    await user.keyboard("{Enter}");
    expect(auth.verifyCode).toHaveBeenCalledTimes(2);
  });

  it("sends nothing for a second press that comes before the busy label is drawn", async () => {
    draw("Sign in", "Signing in…");
    const user = userEvent.setup();
    await user.type(field(), "0123456789");
    const button = screen.getByRole("button", { name: "Sign in" });
    // Both presses reach the form before React draws anything.
    await act(async () => {
      button.click();
      button.click();
    });
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expectBusy(button, "Signing in…");
    await check.answer({ notice: BUSY });
    expect(auth.verifyCode).toHaveBeenCalledTimes(1);
    expect(button.textContent).toBe("Sign in");
  });

  it("checks again when pressed as soon as the answer shows", async () => {
    draw("Sign in", "Signing in…");
    const user = userEvent.setup();
    await user.type(field(), "0123456789");
    const button = screen.getByRole("button", { name: "Sign in" });
    await user.click(button);
    await check.answer({ refusal: STOPPED });
    await user.click(button);
    expect(auth.verifyCode).toHaveBeenCalledTimes(2);
    expectBusy(button, "Signing in…");
  });

  // USE-256: in a browser an answer can be painted, and pressed on, before
  // React's passive effects run. `act` runs them before it returns, so the
  // test above can't tell; here the press comes in the task that draws it.
  it.each([
    ["on Sign in", (user: User) => user.click(screen.getByRole("button", { name: "Sign in" }))],
    ["of Enter in the code field", (user: User) => user.type(field(), "{Enter}")],
  ])("checks the code again for a press %s the moment the answer shows", async (_where, press) => {
    draw("Sign in", "Signing in…");
    // No wait between the parts of a press, which would let the effects run.
    const user = userEvent.setup({ delay: null });
    await user.type(field(), "0123456789");
    await press(user);
    const button = screen.getByRole("button", { name: "Signing in…" });
    const checks = await whenDrawn(
      () => screen.queryByText(WRONG_CODE_MESSAGE) !== null,
      () => check.release({ error: WRONG_CODE_MESSAGE }),
      async () => {
        await press(user);
        return auth.verifyCode.mock.calls.map(([, form]) => (form as FormData).get("code"));
      },
    );
    expect(checks).toEqual(["0123456789", "0123456789"]);
    expectBusy(button, "Signing in…");
  });
});
