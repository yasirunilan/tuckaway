import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_TEXT, SEND_PROBLEM_TEXT, SIGNED_IN_JUST_NOW_TEXT } from "@/lib/account/delete-state";
import { BUSY_BOTH_CODES_TEXT, BUSY_IMPORT_SETTING_TEXT, BUSY_IMPORT_START_TEXT, BUSY_LIMITS_TEXT } from "@/lib/auth/busy-words";
import { SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { APP_CODE_BUSY_MESSAGE, APP_CODE_WRONG_MESSAGE, SETUP_CODE_WRONG_AGAIN_MESSAGE } from "@/lib/auth/second-step-state";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { INVALID_EMAIL_MESSAGE, REQUEST_LATER_MESSAGE } from "@/lib/auth/sign-in-state";
import type { ItemDetail } from "@/lib/items/detail";

import { keptLabel, keptText, shownText } from "../../tests/kept-space";

import { DeleteAccountScreen } from "./(app)/delete-account/delete-account-screen";
import { ImportScreen } from "./(app)/import/import-screen";
import { DeleteItem } from "./(app)/items/[id]/delete-item";
import { EditTitleAndTags } from "./(app)/items/[id]/edit-sheet";
import { SaveProvider } from "./(app)/save-provider";
import { SettingsScreen } from "./(app)/settings/settings-screen";
import { CreateAccountForm } from "./sign-in/create/create-account-form";
import { SignInForm } from "./sign-in/sign-in-form";

// USE-241: every button with a busy label that has a message above it
// (docs/DESIGN.md, Components, "Busy button", "Nothing moves while it
// waits"). Pressed again after a refusal, its message goes but leaves its
// space, unseen, until the answer, which is put in afresh; the line above the
// two "Try again" that read something again stays as it is instead. The add
// sheet's "Save" is in (app)/add-control.page.test.ts. A new busy button
// with a message above it belongs in a list below. That nothing moves needs
// the stylesheet: tests/built/pressed-again.test.ts.

const server = vi.hoisted(() => ({
  /** Every call to the server waits here until the test answers the oldest. */
  waiting: [] as { resolve(value: unknown): void; reject(error: Error): void }[],
  notice: null as string | null,
}));
const held = vi.hoisted(() => () => new Promise<unknown>((resolve, reject) => server.waiting.push({ resolve, reject })));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }), unstable_rethrow() {} }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: unknown; children?: ReactNode }) => createElement("a", { href: String(href) }, children) }));
// The Google button's font is made by Next.js's compiler, which tests do not run.
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));
vi.mock("@/lib/auth/ended-marker", async (original) => ({ ...(await original<typeof import("@/lib/auth/ended-marker")>()), signInNoticeOnce: () => server.notice }));
vi.mock("@/lib/auth/request-code", () => ({ requestCode: held }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: vi.fn(), deleteAccount: held, signOut: vi.fn(), signOutEverywhere: held, signInAgain: vi.fn() }));
vi.mock("@/lib/auth/sign-up-actions", () => ({ startSignUp: held }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: held, setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: held, listTokens: vi.fn(), revokeToken: held }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: held }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: held, confirmSecondStep: held, cancelSecondStepSetup: () => new Promise(() => {}), turnOffSecondStep: held }));
// This device holds no record of an import.
vi.mock("@/lib/import/manifest", async (original) => ({
  ...(await original<typeof import("@/lib/import/manifest")>()),
  browserRecordStore: () => ({ all: async () => [], put: async () => {}, delete: async () => {}, clear: async () => {} }),
  clearOtherImportRecords: async () => {},
  clearAllImportRecords: async () => {},
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const EMAIL = "someone@example.com";
const NOW = Date.parse("2026-12-29T12:00:00Z");
const noop = () => {};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  server.waiting.length = 0;
  server.notice = null;
  // The setup's key picture is drawn from an object URL, which the simulated page lacks.
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:made-up", revokeObjectURL: () => {} }));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sign-in-service.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "made-up");
  // The session check finds the session live. Every other request waits.
  vi.stubGlobal("fetch", (input: unknown) => (String(input) === SESSION_CHECK_PATH ? Promise.resolve(new Response(null, { status: 204 })) : held()));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole("button", { name });
async function press(element: HTMLElement) {
  fireEvent.click(element);
  await settle();
}
const type = (name: string, value: string) => void fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

/** How the oldest call to the server is answered. An `Error` is thrown, as a lost or refused reply is. */
type Answer = () => unknown;
async function answer(give: Answer) {
  const call = server.waiting.shift();
  if (!call) throw new Error("Nothing was asked of the server.");
  const value = give();
  if (value instanceof Error) call.reject(value);
  else call.resolve(value);
  await settle();
}
const says = (error: string) => () => ({ ok: false, error });
const status = (code: number) => () => new Response(null, { status: code });
/** How Next.js's action client rejects a call that the proxy answered busy. */
const busyAnswer = () => new Error("session_busy");

// ---------------------------------------------------------------------------
// The places
// ---------------------------------------------------------------------------

const ITEM: ItemDetail = {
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
const inApp = (screenToDraw: ReactNode) => render(createElement(SaveProvider, null, screenToDraw));

function settings({ on = false, limits = null }: { on?: boolean; limits?: null } = {}) {
  inApp(
    createElement(SettingsScreen, {
      owner: OWNER,
      email: EMAIL,
      initial: [{ id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-12-01T09:00:00Z", lastUsedAt: null, revokedAt: null }],
      skipAiByDefault: false,
      searchSendsQueries: false,
      secondStep: on ? { on: true, since: "2026-12-01T00:00:00Z" } : { on: false, since: null },
      signedInAt: NOW,
      serverNow: NOW,
      limits,
      importOnDevice: false,
      phone: false,
    }),
  );
}
async function turningOn() {
  settings();
  await press(button("Turn on authenticator app"));
  await press(button("Continue"));
  await answer(() => ({ ok: true, factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key: "A".repeat(32), qrSvg: "<svg xmlns='http://www.w3.org/2000/svg'/>", link: null, replacedUnfinished: false }));
  await press(button("Next"));
  type("6-digit code", "123456");
}
async function turningOff() {
  settings({ on: true });
  await press(button("Turn off authenticator app"));
  type("6-digit code", "123456");
}
function signingIn(notice: string | null = null) {
  server.notice = notice;
  render(createElement(SignInForm, { next: "/" }));
  type("Email", EMAIL);
}
function creating() {
  render(createElement(CreateAccountForm, { next: "", termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: "2026-12-01", checkSiteKey: null }));
  type("Email", EMAIL);
  fireEvent.click(screen.getByRole("checkbox"));
}
function deleting(props: Partial<Parameters<typeof DeleteAccountScreen>[0]> = {}) {
  inApp(createElement(DeleteAccountScreen, { owner: OWNER, email: EMAIL, items: 3, authenticator: false, ...props }));
}
async function withCode(authenticator = false) {
  deleting({ authenticator, initial: { view: "code", sentAt: NOW - 120_000 } });
  type("10-digit code", "0123456789");
  if (authenticator) type("6-digit code from your authenticator app", "123456");
  // The page counts the wait for a new code twice a second: it is over.
  await settle(500);
}
async function importing(skipAiByDefault: boolean | null) {
  inApp(createElement(ImportScreen, { owner: OWNER, skipAiByDefault, backlogWaiting: 0, budget: null, serverNow: NOW, limits: null }));
  await settle(100);
}

type Place = {
  /** Draws the place, up to its button's first press. */
  draw(): Promise<void> | void;
  button(): HTMLElement;
  /** What the message shows in: an alert region, a field's note, or sign-in's status region. */
  place(): HTMLElement;
  /** The answers to one press, in the order they are asked for. */
  refused: Answer[];
  words: string | RegExp;
  /** The words after the second press, when they aren't the same. */
  again?: string;
  /** The message is there before the first press, which nothing refused. */
  already?: boolean;
  /** The refused field, for a message under one. */
  field?(): HTMLElement;
};
const area = () => screen.getByRole("alert");
const sheet = () => document.querySelector<HTMLDialogElement>("dialog[open]")!;
const sheetArea = () => within(sheet()).getAllByRole("alert").at(-1)!;
const note = (id: string) => document.getElementById(`${id}-note`)!;
const CODE_FIELD = () => within(sheet()).getByRole("textbox", { name: "6-digit code" });
const codeNote = () => note(CODE_FIELD().id);

const SIGNED_OUT = /You've been signed out.*Sign in again to continue\.Sign in again$/;

const SPACES: Record<string, Place> = {
  "the delete sheet": {
    async draw() {
      render(createElement(DeleteItem, { item: ITEM, owner: OWNER, onDeleted: noop, onAccountChanged: noop }));
      await press(button("Delete item"));
    },
    button: () => button(/^Delet/, sheet()),
    place: sheetArea,
    refused: [status(401)],
    words: SIGNED_OUT,
  },
  "the edit sheet": {
    async draw() {
      render(createElement(EditTitleAndTags, { item: ITEM, owner: OWNER, onSaved: noop, onItem: noop, onAccountChanged: noop, onGone: noop }));
      await press(button("Edit title and tags"));
      type("Title", "Another title");
    },
    button: () => button(/^Sav/, sheet()),
    place: sheetArea,
    refused: [status(401)],
    words: SIGNED_OUT,
  },
  "Create token": {
    async draw() {
      settings();
      await press(button("Create a token"));
      type("Label", "Made-up tablet");
    },
    button: () => button(/^Creat/, sheet()),
    place: sheetArea,
    refused: [says("signed_out")],
    words: SIGNED_OUT,
  },
  "Create token, a label the server refuses": {
    async draw() {
      settings();
      await press(button("Create a token"));
      type("Label", "Made-up tablet");
    },
    button: () => button(/^Creat/, sheet()),
    place: () => note("token-label"),
    refused: [says("invalid_label")],
    words: "This label has a line break, a tab or a hidden character in it. Type it again instead of pasting it.",
    field: () => screen.getByRole("textbox", { name: "Label" }),
  },
  "Revoke token": {
    async draw() {
      settings();
      await press(button(/^Revoke/));
    },
    button: () => button(/^Revok/, sheet()),
    place: sheetArea,
    refused: [says("signed_out")],
    words: SIGNED_OUT,
  },
  "Sign out everywhere": {
    async draw() {
      settings();
      await press(button("Sign out everywhere"));
    },
    button: () => button(/^Sign(ing)? out/, sheet()),
    place: sheetArea,
    refused: [says("signed_out")],
    words: /^You've been signed out here.*Sign in again$/,
  },
  "the authenticator app, Turn on": { draw: turningOn, button: () => button(/^Turn(ing)? on/, sheet()), place: sheetArea, refused: [says("signed_out")], words: SIGNED_OUT },
  "the authenticator app, Turn on, a wrong code": {
    draw: turningOn,
    button: () => button(/^Turn(ing)? on/, sheet()),
    place: codeNote,
    refused: [says("wrong")],
    words: APP_CODE_WRONG_MESSAGE,
    again: SETUP_CODE_WRONG_AGAIN_MESSAGE,
    field: CODE_FIELD,
  },
  "the authenticator app, Turn off": { draw: turningOff, button: () => button(/^Turn(ing)? off/, sheet()), place: sheetArea, refused: [says("signed_out")], words: SIGNED_OUT },
  "the authenticator app, Turn off, a code that wasn't checked": {
    draw: turningOff,
    button: () => button(/^Turn(ing)? off/, sheet()),
    place: codeNote,
    refused: [busyAnswer],
    words: APP_CODE_BUSY_MESSAGE,
    field: CODE_FIELD,
  },
  "sign in, Send code": {
    draw: () => signingIn(),
    button: () => button(/^Send/),
    place: () => note("email"),
    refused: [() => ({ step: "email", notice: REQUEST_LATER_MESSAGE })],
    words: REQUEST_LATER_MESSAGE,
    field: () => screen.getByRole("textbox", { name: "Email" }),
  },
  "create an account, Send code": {
    draw: creating,
    button: () => button(/^Send/),
    place: () => note("email"),
    refused: [() => ({ step: "refused", reason: "later" })],
    words: REQUEST_LATER_MESSAGE,
    field: () => screen.getByRole("textbox", { name: "Email" }),
  },
  "delete account, Email me a code": { draw: () => deleting(), button: () => button(/^(Email me|Sending)/), place: area, refused: [status(503)], words: SEND_PROBLEM_TEXT.server_error },
  "delete account, Delete account": {
    draw: () => withCode(),
    button: () => button(/^Delet/),
    place: area,
    refused: [says("signed_out")],
    words: SIGNED_OUT,
  },
  "delete account, Delete account, an email code that wasn't checked": {
    draw: () => withCode(),
    button: () => button(/^Delet/),
    place: () => note("delete-code"),
    refused: [busyAnswer],
    words: BUSY_TEXT,
    field: () => screen.getByRole("textbox", { name: "10-digit code" }),
  },
  "delete account, Delete account, codes that weren't checked": {
    draw: () => withCode(true),
    button: () => button(/^Delet/),
    place: () => note("delete-app-code"),
    refused: [busyAnswer],
    words: BUSY_BOTH_CODES_TEXT,
    field: () => screen.getByRole("textbox", { name: "6-digit code from your authenticator app" }),
  },
  "delete account, Send a new code": { draw: () => withCode(), button: () => button(/^Send/), place: area, refused: [status(503)], words: SEND_PROBLEM_TEXT.server_error },
  "the import page, Import 1 image": {
    async draw() {
      await importing(false);
      fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File(["x"], "made-up.png", { type: "image/png" })] } });
      await settle(100);
      // Asked as images are chosen; a failed read keeps the limits the page has.
      if (server.waiting.length > 0) await answer(says("failed"));
    },
    button: () => button(/^(Import 1|Starting)/),
    place: area,
    refused: [() => sessionBusyResponse()],
    words: BUSY_IMPORT_START_TEXT,
  },
  "the import page, Import 1 image, after too many imports": {
    draw: () => SPACES["the import page, Import 1 image"].draw(),
    button: () => button(/^(Import 1|Starting)/),
    place: area,
    refused: [() => Response.json({ error: "import_limit" }, { status: 429 })],
    words: "Couldn't start the import. Too many were started in the last 8 days. Try again in about a week.",
  },
};

const LINES: Record<string, Pick<Place, "draw" | "button" | "place"> & { before: string; busy: string }> = {
  "Settings, the limits": {
    draw: () => settings(),
    button: () => button(/^(Try again|Loading…)$/),
    place: () => screen.getByText(/^Couldn't load your limits/).closest<HTMLElement>('[role="alert"]')!,
    before: "Couldn't load your limits. Check your connection and try again.",
    busy: BUSY_LIMITS_TEXT,
  },
  "the import page, the setting for new items": {
    draw: () => importing(null),
    button: () => button(/^(Try again|Loading…)$/),
    place: () => screen.getByText(/^Couldn't load your setting/).closest<HTMLElement>('[role="alert"]')!,
    before: "Couldn't load your setting for new items. Check your connection and try again.",
    busy: BUSY_IMPORT_SETTING_TEXT,
  },
};

const message = (place: HTMLElement) => [...place.querySelectorAll("[data-fade-in]")].find((line) => line.closest(".invisible") === null) ?? null;
const expectWords = (text: string, words: string | RegExp) => (typeof words === "string" ? expect(text).toBe(words) : expect(text).toMatch(words));

describe("a button pressed again after its message (USE-241)", () => {
  it.each(Object.entries(SPACES))("%s: the message leaves its space until the answer, which is put in afresh", async (_name, { draw, button: pressed, place, refused, words, again = words, field }) => {
    await draw();
    // Nothing is kept for a first press: there was no message.
    await press(pressed());
    expect(pressed().getAttribute("aria-disabled")).toBe("true");
    expect(keptText(place())).toBeNull();
    for (const give of refused) await answer(give);
    expect(pressed().hasAttribute("aria-disabled")).toBe(false);
    const before = message(place())!;
    expectWords(shownText(place()), words);
    expect(keptText(place())).toBeNull();

    await press(pressed());
    expect(pressed().getAttribute("aria-disabled")).toBe("true");
    expect(before.isConnected).toBe(false);
    expect(shownText(place())).toBe("");
    expectWords(keptText(place())!, words);
    if (field) {
      // As before: the field looks as if nothing was refused, and nothing says the words during the wait. Its helper stays away.
      expect(field().hasAttribute("aria-invalid")).toBe(false);
      expect((field().getAttribute("aria-describedby") ?? "").split(" ")).not.toContain(place().id);
      expect(place().hasAttribute("role")).toBe(false);
      expect(place().nextElementSibling).toBeNull();
      await settle(3_000);
      expect(shownText(place())).toBe("");
    }
    const kept = place().querySelector(".invisible [data-fade-in]")!;

    for (const give of refused) await answer(give);
    expect(keptText(place())).toBeNull();
    expectWords(shownText(place()), again);
    // A new element, never the kept one shown again: a screen reader says it, even when its words are the same.
    expect(kept.isConnected).toBe(false);
    expect(message(place())).not.toBe(kept);
    expect(message(place())).not.toBe(before);
  });

  it.each(Object.entries(LINES))("%s: the line stays as it is until the answer, which is put in afresh", async (_name, { draw, button: pressed, place, before, busy }) => {
    await draw();
    for (const words of [before, busy, busy]) {
      const line = message(place())!;
      expect(shownText(place())).toBe(words);
      const look = line.className;
      await press(pressed());
      expect(pressed().textContent).toBe("Loading…");
      expect(message(place())).toBe(line);
      expect(shownText(place())).toBe(words);
      expect(line.className).toBe(look);
      expect(keptText(place())).toBeNull();
      await answer(busyAnswer);
      expect(shownText(place())).toBe(busy);
      expect(line.isConnected).toBe(false);
    }
  });

  it("sign in: the line at the top of the page leaves its space, and the form its smaller gap, until the answer", async () => {
    signingIn("ended");
    const region = screen.getAllByRole("status")[0];
    const form = document.querySelector("form")!;
    expect(shownText(region)).toMatch(/^You were signed out on this device\./);
    expect(form.className).toBe("mt-6");

    await press(button("Send code"));
    expect(shownText(region)).toBe("");
    expect(keptText(region)).toMatch(/^You were signed out on this device\./);
    expect(form.className).toBe("mt-6");
    // The first press, with no answer yet: the field keeps its helper.
    expect(shownText(note("email"))).toBe("We'll email you a 10-digit code. There is no password.");
    // What is typed during the wait doesn't take the space away.
    type("Email", "another@example.com");
    expect(keptText(region)).not.toBeNull();

    await answer(() => ({ step: "email", error: INVALID_EMAIL_MESSAGE }));
    expect(region.textContent).toBe("");
    expect(form.className).toBe("mt-10");
  });

  it("sign in: typing before the press takes the message away at once, and the press then keeps no space", async () => {
    signingIn();
    await press(button("Send code"));
    await answer(SPACES["sign in, Send code"].refused[0]);
    type("Email", "another@example.com");
    expect(note("email").textContent).toBe("We'll email you a 10-digit code. There is no password.");
    await press(button("Send code"));
    expect(note("email").textContent).toBe("We'll email you a 10-digit code. There is no password.");
  });

  it("delete account: the line about a sign-in just now leaves its space too", async () => {
    deleting({ emailSignInAge: 12_000 });
    const emailMe = button("Email me a code");
    await press(emailMe);
    const limited = () => Response.json({ error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 48 seconds." }, { status: 429 });
    await answer(limited);
    expect(shownText(area())).toBe(SIGNED_IN_JUST_NOW_TEXT);
    await settle(60_000);
    await press(emailMe);
    expect(emailMe.textContent).toBe("Sending…");
    expect(shownText(area())).toBe("");
    expect(keptText(area())).toBe(SIGNED_IN_JUST_NOW_TEXT);
  });

  it("delete account: Send a new code leaves the other message in place, and Delete account takes both away", async () => {
    await withCode();
    await press(button("Delete account"));
    await answer(says("failed"));
    const failed = shownText(area());
    await press(button("Send a new code"));
    expect(shownText(area())).toBe(failed);
    await answer(status(503));
    const both = failed + SEND_PROBLEM_TEXT.server_error;
    expect(shownText(area())).toBe(both);

    await press(button("Send a new code"));
    expect(shownText(area())).toBe(failed);
    expect(keptText(area())).toBe(SEND_PROBLEM_TEXT.server_error);
    await answer(status(503));

    await press(button("Delete account"));
    expect(shownText(area())).toBe("");
    expect([...area().querySelectorAll(".invisible")].map((kept) => kept.textContent).join("")).toBe(both);
  });

  it.each([
    ["delete account, Email me a code", "Email me a code", "Sending…"],
    ["delete account, Delete account", "Delete account", "Deleting…"],
    ["delete account, Send a new code", "Send a new code", "Sending…"],
    ["the import page, Import 1 image", "Import 1 image", "Starting…"],
  ])("%s: the button keeps its label's room until the answer, from its first press", async (name, idle, busy) => {
    const { draw, button: pressed, refused } = SPACES[name];
    await draw();
    for (let time = 0; time < 2; time += 1) {
      expect(pressed().innerHTML).toBe(idle);
      await press(pressed());
      expect(pressed().textContent).toBe(busy);
      expect(keptLabel(pressed())).toBe(idle);
      await answer(refused[0]);
    }
    expect(pressed().innerHTML).toBe(idle);
  });

  it("delete account: Send a new code keeps its size next to Delete account, also when its wait ends meanwhile", async () => {
    await withCode();
    await press(button("Send a new code"));
    await answer(() => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    await settle(58_000);
    type("10-digit code", "0123456789");
    const resend = button(/^Send a new code/);
    const label = resend.textContent;
    expect(label).toMatch(/^Send a new code in 0:0\d$/);
    await press(button("Delete account"));
    await settle(5_000);
    expect(resend.textContent).toBe("Send a new code");
    expect(keptLabel(resend)).toBe(label);
    await answer(says("failed"));
    expect(resend.innerHTML).toBe("Send a new code");
  });

  it("a sheet closed after its message, then opened again, keeps no space", async () => {
    const { draw, button: pressed, refused } = SPACES["the delete sheet"];
    await draw();
    await press(pressed());
    await answer(refused[0]);
    await press(button("Cancel", sheet()));
    await press(button("Delete item"));
    expect(sheetArea().childNodes).toHaveLength(0);
    await press(pressed());
    expect(sheetArea().childNodes).toHaveLength(0);
  });
});
