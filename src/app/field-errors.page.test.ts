import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { APP_CODE_BUSY_TEXT, APP_CODE_FORMAT_TEXT, APP_CODE_WRONG_TEXT, BUSY_TEXT, WRONG_CODE_TEXT } from "@/lib/account/delete-state";
import {
  APP_CODE_BUSY_MESSAGE,
  APP_CODE_FAILED_MESSAGE,
  APP_CODE_FORMAT_MESSAGE,
  APP_CODE_OFFLINE_MESSAGE,
  APP_CODE_WRONG_AGAIN_MESSAGE,
  APP_CODE_WRONG_MESSAGE,
  SETUP_CODE_WRONG_AGAIN_MESSAGE,
} from "@/lib/auth/second-step-state";
import { CODE_FORMAT_MESSAGE, INVALID_EMAIL_MESSAGE, REQUEST_LATER_MESSAGE, SIGN_IN_BUSY_MESSAGE, STOPPED_ACCOUNT_MESSAGE, WRONG_CODE_MESSAGE } from "@/lib/auth/sign-in-state";
import { AGREE_LABEL, MUST_AGREE_MESSAGE, NO_ROOM_AT_CODE_MESSAGE } from "@/lib/auth/sign-up-state";
import type { ItemDetail } from "@/lib/items/detail";

import { DeleteAccountScreen } from "./(app)/delete-account/delete-account-screen";
import { EditTitleAndTags } from "./(app)/items/[id]/edit-sheet";
import { SaveProvider } from "./(app)/save-provider";
import { SettingsScreen } from "./(app)/settings/settings-screen";
import { AppCodeForm } from "./sign-in/app-code/app-code-form";
import { CreateAccountForm } from "./sign-in/create/create-account-form";
import { SignInForm } from "./sign-in/sign-in-form";

// USE-362: every field in the app that can refuse what was typed
// (docs/DESIGN.md, "When a field's error is said"). The error shows and
// takes focus at once, and is no alert itself. 2 seconds after the answer a
// hidden alert beside the field says it, once; the same answer to the next
// press is said again. A new field that can be refused belongs in the list
// below. So it is with a message in the field's place that is no error, where
// focus goes to the button (USE-364): those are in the second list.

const server = vi.hoisted(() => ({
  requestCode: vi.fn(),
  verifyCode: vi.fn(),
  verifyAppCode: vi.fn(),
  deleteAccount: vi.fn(),
  startSignUp: vi.fn(),
  startSecondStep: vi.fn(),
  confirmSecondStep: vi.fn(),
  turnOffSecondStep: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }), unstable_rethrow() {} }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: unknown; children?: ReactNode }) => createElement("a", { href: String(href) }, children) }));
// The Google button's font is made by Next.js's compiler, which tests do not run.
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));
vi.mock("@/lib/auth/request-code", () => ({ requestCode: server.requestCode }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: server.verifyCode, verifyAppCode: server.verifyAppCode, deleteAccount: server.deleteAccount, signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/auth/sign-up-actions", () => ({ startSignUp: server.startSignUp }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({
  readSecondStep: vi.fn(),
  startSecondStep: server.startSecondStep,
  confirmSecondStep: server.confirmSecondStep,
  cancelSecondStepSetup: () => new Promise(() => {}),
  turnOffSecondStep: server.turnOffSecondStep,
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const EMAIL = "someone@example.com";
const noop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  // The setup's key picture is drawn from an object URL, which the simulated page lacks.
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:made-up", revokeObjectURL: () => {} }));
  server.requestCode.mockReset().mockImplementation(async (email: string) => (email === EMAIL ? { step: "code", email, message: "Look in your email." } : { step: "email", error: INVALID_EMAIL_MESSAGE }));
  server.verifyCode.mockReset().mockImplementation(async (_previous: unknown, form: FormData) => ({ error: String(form.get("code")).length === 10 ? WRONG_CODE_MESSAGE : CODE_FORMAT_MESSAGE }));
  server.verifyAppCode.mockReset().mockResolvedValue({ answer: "wrong" });
  server.deleteAccount.mockReset().mockImplementation(async (_owner: string, _code: string, appCode: string | null) => ({ ok: false, error: appCode === null ? "wrong" : "app_wrong" }));
  server.startSecondStep.mockReset().mockResolvedValue({ ok: true, factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key: "A".repeat(32), qrSvg: "<svg xmlns='http://www.w3.org/2000/svg'/>", link: null, replacedUnfinished: false });
  server.confirmSecondStep.mockReset().mockResolvedValue({ ok: false, error: "wrong" });
  server.turnOffSecondStep.mockReset().mockResolvedValue({ ok: false, error: "wrong" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function press(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
}
const type = (field: HTMLElement, value: string) => void fireEvent.change(field, { target: { value } });
const box = (name: string) => screen.getByRole("textbox", { name });

const settings = (on: boolean) =>
  render(
    createElement(
      SaveProvider,
      null,
      createElement(SettingsScreen, {
        owner: OWNER,
        email: EMAIL,
        initial: [],
        skipAiByDefault: false,
        searchSendsQueries: false,
        secondStep: on ? { on: true, since: "2026-12-01T00:00:00Z" } : { on: false, since: null },
        signedInAt: Date.now(),
        serverNow: Date.now(),
        limits: null,
        importOnDevice: false,
        phone: false,
      }),
    ),
  );
const createAccount = () => render(createElement(CreateAccountForm, { next: "", termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: "2026-12-01", checkSiteKey: null }));
const deleteAccount = (authenticator: boolean) =>
  render(createElement(SaveProvider, null, createElement(DeleteAccountScreen, { owner: OWNER, email: EMAIL, items: 3, authenticator, initial: { view: "code", sentAt: Date.now() } })));
function editSheet() {
  const item: ItemDetail = {
    id: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
    kind: "link",
    status: "ready",
    readFailure: null,
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A title",
    sharedTitle: null,
    titleChanged: false,
    tagsChanged: false,
    url: "https://www.example.com/page",
    finalUrl: null,
    note: null,
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: false,
  };
  render(createElement(EditTitleAndTags, { item, owner: OWNER, onSaved: noop, onItem: noop, onAccountChanged: noop, onGone: noop }));
  return press("Edit title and tags");
}

type Refused = {
  /** Draws the field, with what it will refuse typed in it. */
  draw(): Promise<void> | void;
  field(): HTMLElement;
  press: string;
  words: string;
  /** What the second press says, when it isn't the same. */
  again?: string;
};
const APP_CODE = "6-digit code";
const DELETE_APP_CODE = "6-digit code from your authenticator app";

async function signInCode(code: string) {
  render(createElement(SignInForm, { next: "/" }));
  type(box("Email"), EMAIL);
  await press("Send code");
  type(box("10-digit code"), code);
}
function signInAppCode(code: string) {
  render(createElement(AppCodeForm, { next: "/", email: EMAIL, timedOut: false, contactEmail: null }));
  type(box(APP_CODE), code);
}
async function turnOnCode(code: string) {
  settings(false);
  for (const name of ["Turn on authenticator app", "Continue", "Next"]) await press(name);
  type(box(APP_CODE), code);
}

const FIELDS: Record<string, Refused> = {
  "sign in, the email": {
    draw() {
      render(createElement(SignInForm, { next: "/" }));
      type(box("Email"), "abc");
    },
    field: () => box("Email"),
    press: "Send code",
    words: INVALID_EMAIL_MESSAGE,
  },
  "sign in, a wrong code": { draw: () => signInCode("0123456789"), field: () => box("10-digit code"), press: "Sign in", words: WRONG_CODE_MESSAGE },
  "sign in, too few digits": { draw: () => signInCode("123"), field: () => box("10-digit code"), press: "Sign in", words: CODE_FORMAT_MESSAGE },
  "create an account, the email": {
    draw() {
      createAccount();
      type(box("Email"), "abc");
      fireEvent.click(screen.getByRole("checkbox"));
    },
    field: () => box("Email"),
    press: "Send code",
    words: INVALID_EMAIL_MESSAGE,
  },
  "create an account, the agreement box": {
    draw() {
      createAccount();
      type(box("Email"), EMAIL);
    },
    field: () => screen.getByRole("checkbox", { name: AGREE_LABEL }),
    press: "Send code",
    words: MUST_AGREE_MESSAGE,
  },
  "the app code at sign-in, wrong and wrong again": { draw: () => signInAppCode("123456"), field: () => box(APP_CODE), press: "Sign in", words: APP_CODE_WRONG_MESSAGE, again: APP_CODE_WRONG_AGAIN_MESSAGE },
  "the app code at sign-in, too few digits": { draw: () => signInAppCode("123"), field: () => box(APP_CODE), press: "Sign in", words: APP_CODE_FORMAT_MESSAGE },
  "Settings, turning the authenticator app on": { draw: () => turnOnCode("123456"), field: () => box(APP_CODE), press: "Turn on", words: APP_CODE_WRONG_MESSAGE, again: SETUP_CODE_WRONG_AGAIN_MESSAGE },
  "Settings, turning it on, too few digits": { draw: () => turnOnCode("123"), field: () => box(APP_CODE), press: "Turn on", words: APP_CODE_FORMAT_MESSAGE },
  "Settings, turning it off, too few digits": {
    async draw() {
      settings(true);
      await press("Turn off authenticator app");
      type(box(APP_CODE), "123");
    },
    field: () => box(APP_CODE),
    press: "Turn off",
    words: APP_CODE_FORMAT_MESSAGE,
  },
  "Settings, a token's label": {
    async draw() {
      settings(false);
      await press("Create a token");
    },
    field: () => box("Label"),
    press: "Create token",
    words: "Enter a label.",
  },
  "the edit sheet, the title": {
    async draw() {
      await editSheet();
      type(box("Title"), "");
    },
    field: () => box("Title"),
    press: "Save",
    words: "Enter a title.",
  },
  "the edit sheet, a tag": {
    async draw() {
      await editSheet();
      type(box("Add a tag"), "Łódź");
    },
    field: () => box("Add a tag"),
    press: "Add tag",
    words: "Tags can't use “Ł”. Write the tag in English, or put this word in the title instead.",
  },
  "delete account, the email's code": {
    draw() {
      deleteAccount(false);
      type(box("10-digit code"), "0123456789");
    },
    field: () => box("10-digit code"),
    press: "Delete account",
    words: WRONG_CODE_TEXT,
  },
  "delete account, the email's code, too few digits": {
    draw() {
      deleteAccount(false);
      type(box("10-digit code"), "123");
    },
    field: () => box("10-digit code"),
    press: "Delete account",
    words: CODE_FORMAT_MESSAGE,
  },
  "delete account, the app code, too few digits": {
    draw() {
      deleteAccount(true);
      type(box("10-digit code"), "0123456789");
      type(box(DELETE_APP_CODE), "123");
    },
    field: () => box(DELETE_APP_CODE),
    press: "Delete account",
    words: APP_CODE_FORMAT_TEXT,
  },
};

/** The region just after the element that describes the field with its error. */
function parts(field: HTMLElement) {
  const note = document.getElementById((field.getAttribute("aria-describedby") ?? "").split(" ")[0])!;
  return { note, later: note.nextElementSibling as HTMLElement };
}

describe("a field that refuses what was typed", () => {
  it.each(Object.entries(FIELDS))("%s: shows why at once, and says it 2 seconds later, at each press", async (_name, { draw, field, press: button, words, again = words }) => {
    await draw();
    for (const expected of [words, again]) {
      await press(button);
      const { note, later } = parts(field());
      expect(document.activeElement).toBe(field());
      expect(field().getAttribute("aria-invalid")).toBe("true");
      expect(field().hasAttribute("aria-errormessage")).toBe(false);
      expect(note.textContent).toBe(expected);
      expect(note.closest('[role="alert"], [aria-live]')).toBeNull();
      expect(later.getAttribute("role")).toBe("alert");
      expect(later.className).toBe("sr-only");
      // In the same sheet as the field: while one is open, the rest of the page is inert.
      expect(later.closest("dialog")).toBe(field().closest("dialog"));

      expect(later.textContent).toBe("");
      await settle(1_999);
      expect(later.textContent).toBe("");
      await settle(1);
      expect(later.textContent).toBe(expected);
      await settle(1_500);
      expect(later.textContent).toBe("");
      expect(note.textContent).toBe(expected);
    }
  });

  // The token's label and Settings' app codes keep their error while the
  // next text is typed, and the sheet's state is new with each character.
  it.each(["Settings, a token's label", "Settings, turning the authenticator app on", "sign in, a wrong code"])("%s: typing after the error neither puts its words off nor says them again", async (name) => {
    const { draw, field, press: button, words } = FIELDS[name];
    await draw();
    await press(button);
    const { later } = parts(field());
    await settle(1_500);
    type(field(), "12");
    await settle(500);
    expect(later.textContent).toBe(words);
    type(field(), "1");
    expect(later.textContent).toBe(words);
    await settle(1_500);
    expect(later.textContent).toBe("");
    type(field(), "");
    await settle(5_000);
    expect(later.textContent).toBe("");
  });

  it("the delete page, a wrong app code: the email code goes, so the next press is about that field, and says its own words", async () => {
    deleteAccount(true);
    type(box("10-digit code"), "0123456789");
    type(box(DELETE_APP_CODE), "123456");
    await press("Delete account");
    const { note, later } = parts(box(DELETE_APP_CODE));
    expect(note.textContent).toBe(APP_CODE_WRONG_TEXT);
    await settle(2_000);
    expect(later.textContent).toBe(APP_CODE_WRONG_TEXT);
    await press("Delete account");
    expect(later.isConnected).toBe(false);
    await settle(2_000);
    expect(parts(box("10-digit code")).later.textContent).toBe(CODE_FORMAT_MESSAGE);
  });

  it("the edit sheet, both fields refused by one Save: the title's words come first, and a tag taken out puts off neither", async () => {
    await editSheet();
    type(box("Add a tag"), "recipes,");
    type(box("Title"), "");
    type(box("Add a tag"), "Łódź");
    await press("Save");
    const later = [parts(box("Title")).later, parts(box("Add a tag")).later];
    expect(later[0].compareDocumentPosition(later[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await settle(1_000);
    await press("Remove recipes");
    await settle(1_000);
    expect(later.map(({ textContent }) => textContent)).toEqual([FIELDS["the edit sheet, the title"].words, FIELDS["the edit sheet, a tag"].words]);
  });

  it("create an account, both refused: focus is in the email field, and the words of both are said, the email's first", async () => {
    createAccount();
    type(box("Email"), "abc");
    await press("Send code");
    expect(document.activeElement).toBe(box("Email"));
    await settle(2_000);
    const alerts = [...document.querySelectorAll('[role="alert"]')].map(({ textContent }) => textContent).filter(Boolean);
    expect(alerts).toEqual([INVALID_EMAIL_MESSAGE, MUST_AGREE_MESSAGE]);
  });

  it("says nothing of a box ticked, or a title typed, before the 2 seconds are up", async () => {
    createAccount();
    type(box("Email"), EMAIL);
    await press("Send code");
    await settle(1_900);
    fireEvent.click(screen.getByRole("checkbox"));
    await settle(5_000);
    expect(document.body.textContent).not.toContain(MUST_AGREE_MESSAGE);
    await editSheet();
    type(box("Title"), "");
    await press("Save");
    await settle(1_900);
    type(box("Title"), "Another title");
    await settle(5_000);
    expect(within(document.querySelector("dialog")!).queryByText("Enter a title.")).toBeNull();
  });
});

// What is no verdict on what was typed: focus goes to the button that was
// pressed, or stays on it, and TalkBack drops an alert that comes with that
// too (USE-364). The same words after another press are said again (USE-230).
describe("a message in the field's place that is no error", () => {
  type Noticed = Omit<Refused, "again"> & {
    /** The answer to every press. */
    given(): void;
    /** Focus goes to the field: the next try needs a new code there. */
    toField?: true;
    /** The second press is answered somewhere else. */
    once?: true;
  };
  const NOTICES: Record<string, Noticed> = {
    "sign in, no code sent just now": {
      given: () => server.requestCode.mockResolvedValue({ step: "email", notice: REQUEST_LATER_MESSAGE }),
      draw() {
        render(createElement(SignInForm, { next: "/" }));
        type(box("Email"), EMAIL);
      },
      field: () => box("Email"),
      press: "Send code",
      words: REQUEST_LATER_MESSAGE,
    },
    "sign in, busy": { given: () => server.verifyCode.mockImplementation(async () => ({ notice: SIGN_IN_BUSY_MESSAGE })), draw: () => signInCode("0123456789"), field: () => box("10-digit code"), press: "Sign in", words: SIGN_IN_BUSY_MESSAGE },
    "sign in, a refusal": {
      given: () => server.verifyCode.mockImplementation(async () => ({ refusal: STOPPED_ACCOUNT_MESSAGE })),
      draw: () => signInCode("0123456789"),
      field: () => box("10-digit code"),
      press: "Sign in",
      words: STOPPED_ACCOUNT_MESSAGE,
    },
    "sign in, no room for a new account": {
      given: () => server.verifyCode.mockImplementation(async () => ({ info: NO_ROOM_AT_CODE_MESSAGE })),
      draw: () => signInCode("0123456789"),
      field: () => box("10-digit code"),
      press: "Sign in",
      words: NO_ROOM_AT_CODE_MESSAGE,
    },
    "create an account, no code sent just now": {
      given: () => server.startSignUp.mockResolvedValue({ step: "refused", reason: "later" }),
      draw() {
        createAccount();
        type(box("Email"), EMAIL);
        fireEvent.click(screen.getByRole("checkbox"));
      },
      field: () => box("Email"),
      press: "Send code",
      words: REQUEST_LATER_MESSAGE,
    },
    "the app code at sign-in, busy": { given: () => server.verifyAppCode.mockImplementation(async () => ({ answer: "busy" })), draw: () => signInAppCode("123456"), field: () => box(APP_CODE), press: "Sign in", words: APP_CODE_BUSY_MESSAGE },
    "Settings, turning the authenticator app on, busy": {
      given: () => server.confirmSecondStep.mockResolvedValue({ ok: false, error: "busy" }),
      draw: () => turnOnCode("123456"),
      field: () => box(APP_CODE),
      press: "Turn on",
      words: APP_CODE_BUSY_MESSAGE,
    },
    "delete account, busy": {
      given: () => server.deleteAccount.mockResolvedValue({ ok: false, error: "busy" }),
      draw() {
        deleteAccount(false);
        type(box("10-digit code"), "0123456789");
      },
      field: () => box("10-digit code"),
      press: "Delete account",
      words: BUSY_TEXT,
    },
    "delete account, the app code, busy": {
      given: () => server.deleteAccount.mockResolvedValue({ ok: false, error: "app_busy" }),
      draw() {
        deleteAccount(true);
        type(box("10-digit code"), "0123456789");
        type(box(DELETE_APP_CODE), "123456");
      },
      field: () => box(DELETE_APP_CODE),
      press: "Delete account",
      words: APP_CODE_BUSY_TEXT,
      toField: true,
      once: true,
    },
  };

  it.each(Object.entries(NOTICES))("%s: shows at once, and is said 2 seconds later, at each press", async (_name, { given, draw, field, press: button, words, toField, once }) => {
    given();
    await draw();
    for (let presses = once ? 1 : 2; presses > 0; presses -= 1) {
      // As a press in a browser does, which leaves it there on the email step.
      act(() => screen.getByRole("button", { name: button }).focus());
      await press(button);
      const { note, later } = parts(field());
      expect(document.activeElement).toBe(toField ? field() : screen.getByRole("button", { name: button }));
      expect(field().hasAttribute("aria-invalid")).toBe(false);
      expect(note.textContent).toBe(words);
      expect(note.closest('[role="alert"], [aria-live]')).toBeNull();
      expect(later.getAttribute("role")).toBe("alert");
      expect(later.className).toBe("sr-only");
      expect(later.closest("dialog")).toBe(field().closest("dialog"));

      await settle(1_999);
      expect(later.textContent).toBe("");
      await settle(1);
      expect(later.textContent).toBe(words);
      await settle(1_500);
      expect(later.textContent).toBe("");
      expect(note.textContent).toBe(words);
    }
  });

  // This page's one message with a place of its own, above the button that takes focus.
  it.each([
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch")), APP_CODE_OFFLINE_MESSAGE],
    ["our side", async () => ({ answer: "failed" }), APP_CODE_FAILED_MESSAGE],
  ])("the app code at sign-in, a check that failed for %s: said 2 seconds after it shows, at each press", async (_name, reply, words) => {
    server.verifyAppCode.mockImplementation(reply);
    signInAppCode("123456");
    for (let presses = 2; presses > 0; presses -= 1) {
      await press("Sign in");
      const button = screen.getByRole("button", { name: "Sign in" });
      expect(document.activeElement).toBe(button);
      const later = button.previousElementSibling!;
      expect(later.previousElementSibling?.textContent).toBe(words);
      expect(later.previousElementSibling?.closest('[role="alert"], [aria-live]')).toBeNull();
      expect(later.getAttribute("role")).toBe("alert");
      await settle(1_999);
      expect(later.textContent).toBe("");
      await settle(1);
      expect(later.textContent).toBe(words);
      await settle(1_500);
      expect(later.textContent).toBe("");
    }
  });
});
