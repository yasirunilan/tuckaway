import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { initialSecondStepScreen, secondStepReducer, turnOffAnswer, type SecondStepAction, type SecondStepScreen, type Setup } from "@/lib/auth/second-step-screen";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import { initialSkipAiSection } from "@/lib/settings/screen";
import { initialTokenScreen } from "@/lib/tokens/screen";
import type { TokenSummary } from "@/lib/tokens/types";

import { SaveProvider } from "../save-provider";
import { SHEET_HEADER } from "../sheet-parts";
import { LostAuthenticatorApp } from "../../sign-in/app-code/lost-app";
import { keyGroups, REVIEW_AUTHENTICATOR_TEXT } from "./second-step";
import { SettingsLoading, SettingsScreen } from "./settings-screen";

// The "Sign-in" section and its sheet (USE-49), as the browser is first sent
// them, in every state of the design. Each state is a value
// (src/lib/auth/second-step-screen.ts), drawn here from that value, and the
// markup is read: the words are the designer's, and the setup key and the
// one-tap address appear only where the design allows.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {} }) }));
// Server functions: never called while drawing.
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
// Made up, and built from parts so that no secret scanner mistakes it for a key.
const KEY = ["JBSW", "Y3DP", "EHPK", "3PXP", "MFRG", "GZDF", "MZTW", "Q2LK"].join("");
const LINK = `otpauth://totp/Tuckaway:owner@example.com?issuer=Tuckaway&secret=${KEY}`;
const SETUP: Setup = { factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key: KEY, qrUrl: "blob:http://localhost:3000/0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", link: LINK, replacedUnfinished: false };
const TOKEN: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Phone", createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null };

type Options = { tokens?: TokenSummary[] | null; importOnDevice?: boolean; phone?: boolean; stale?: boolean; contactEmail?: string | null };

function render(state: SecondStepScreen, options: Options = {}): string {
  const tokens = options.tokens === undefined ? [TOKEN] : options.tokens;
  const props = {
    owner: OWNER,
    email: "owner@example.com",
    initial: tokens,
    skipAiByDefault: false,
    searchSendsQueries: false,
    secondStep: null,
    signedInAt: null,
    serverNow: Date.parse("2026-12-07T12:00:00Z"),
    state: initialTokenScreen(tokens),
    skipAiState: initialSkipAiSection(false),
    importOnDevice: options.importOnDevice ?? false,
    secondStepState: state,
    phone: options.phone ?? false,
    contactEmail: options.contactEmail ?? null,
  };
  const html = renderToStaticMarkup(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, stale: options.stale ?? false } }, createElement(SettingsScreen, props)));
  return html.replace(/<script>addEventListener\("submit",[^<]*<\/script>/g, "");
}

/** The "Sign-in" section, from its label to the end of its sheet. */
function section(html: string): string {
  const start = html.indexOf('<section aria-labelledby="sign-in-heading"');
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</dialog>", start) + "</dialog>".length);
}

/** The sheet's content, or "" when it is closed. */
function sheet(html: string): string {
  return section(html).match(/<dialog[^>]*>([\s\S]*)<\/dialog>/)?.[1] ?? "";
}

/** The visible text, without markup. */
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

/** What a screen reader finds in the elements that read themselves out: live regions and the dialog's description. */
function spoken(html: string): string {
  const regions = [...html.matchAll(/<(p|div)[^>]*role="(status|alert)"[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => match[3]);
  const described = [...html.matchAll(/aria-describedby="([^"]+)"/g)].flatMap((match) => match[1].split(" ").map((id) => html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</(p|div)>`))?.[1] ?? ""));
  return [...regions, ...described].join("\n");
}

/** Every attribute value in the markup. */
const attributes = (html: string) => [...html.matchAll(/\s[a-zA-Z-]+="([^"]*)"/g)].map((match) => match[1]);

const run = (state: SecondStepScreen, ...actions: SecondStepAction[]) => actions.reduce(secondStepReducer, state);
const off = initialSecondStepScreen({ on: false, since: null });
const on = initialSecondStepScreen({ on: true, since: "2026-12-01T10:00:00Z" });
const withKey = (setup: Setup = SETUP) => run(off, { type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_ready", request: 1, setup });
const atCode = () => run(withKey(), { type: "next" });

describe("the section", () => {
  it("sits between capture tokens and the account, with its label", () => {
    const html = render(off);
    const tokens = html.indexOf('id="tokens-heading"');
    const signIn = html.indexOf('id="sign-in-heading"');
    const account = html.indexOf('id="account-heading"');
    expect(tokens).toBeGreaterThan(-1);
    expect(signIn).toBeGreaterThan(tokens);
    expect(account).toBeGreaterThan(signIn);
    expect(section(html)).toMatch(/<h2 id="sign-in-heading" tabindex="-1"[^>]*>Sign-in<\/h2>/);
  });

  it("off: what it does, and Turn on, named with the app", () => {
    const words = text(section(render(off)));
    expect(words).toContain("Authenticator app");
    expect(words).toContain("Off");
    expect(words).toContain("When it's on, signing in also asks for a 6-digit code from an authenticator app on your phone, after the code from your email, so your email alone isn't enough to get in.");
    expect(section(render(off))).toMatch(/>Turn on<span class="sr-only"> authenticator app<\/span><\/button>/);
    expect(words).not.toContain("Lost your authenticator app?");
  });

  it("on: since when, Turn off, the new phone line and the lost-app disclosure, closed", () => {
    const html = section(render(on));
    expect(html).toMatch(/On since <time dateTime="2026-12-01T10:00:00Z">1 Dec 2026<\/time>/);
    expect(html).toMatch(/>Turn off<span class="sr-only"> authenticator app<\/span><\/button>/);
    const words = text(html);
    expect(words).toContain("Signing in needs the code from your email, then the 6-digit code from your authenticator app.");
    expect(words).toContain("Moving to a new phone? Turn this off with a code from your old phone, then turn it on again with the new one.");
    expect(html).toMatch(/<details class="group mt-1"><summary[^>]*>Lost your authenticator app\?<svg/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
  });

  it("on: the lost-app panel is the app-code step's, with this Tuckaway's contact address or, with none, no link (USE-221)", () => {
    // The panel's words are checked in lost-app.test.ts; here, that Settings draws the same panel with the address it was given.
    for (const contactEmail of ["help@example.com", null]) {
      const html = section(render(on, { contactEmail }));
      expect(html.match(/<details class="group mt-1">[\s\S]*?<\/details>/)?.[0]).toBe(renderToStaticMarkup(createElement(LostAuthenticatorApp, { contactEmail, className: "mt-1" })));
      expect(text(html)).not.toContain("README");
    }
    expect(section(render(on, { contactEmail: null }))).not.toMatch(/<a\s/);
    // Off, there is no panel, and so no address.
    expect(section(render(off, { contactEmail: "help@example.com" }))).not.toContain("help@");
  });

  it("could not be read: the error and Try again, named for what it checks, and never drawn as off", () => {
    const html = section(render(initialSecondStepScreen(null)));
    expect(text(html)).toContain("Couldn't check whether the authenticator app is on. Check your connection and try again.");
    expect(html).toMatch(/>Try again<span class="sr-only"> to check the authenticator app<\/span>/);
    expect(text(html)).not.toMatch(/\bOff\b|Turn on|Turn off/);
    const signedOut = section(render(run(initialSecondStepScreen(null), { type: "reload_start" }, { type: "reload_failed", signedOut: true })));
    expect(text(signedOut)).toContain("You've been signed out. Sign in again to continue.");
  });

  it("while the page is read: the label and a 56px stand-in, no paragraph and no button", () => {
    const html = renderToStaticMarkup(createElement(SettingsLoading));
    const part = html.slice(html.indexOf('<section aria-labelledby="sign-in-heading"'), html.indexOf('<section aria-labelledby="account-heading"'));
    expect(part).toContain(">Sign-in</h2>");
    expect(part).toContain('class="mx-4 mt-4 h-14 rounded-control bg-sunken md:mx-0"');
    expect(part).not.toContain("<button");
  });

  it.each([
    ["turned on", run(atCode(), { type: "check_start" }, { type: "turned_on", since: "2026-12-07T12:00:00Z" }), "Turned on.", "Your other devices are signed out. Each one needs both codes to get back in."],
    [
      "turned off",
      run(on, { type: "open_off" }, { type: "check_start" }, { type: "turned_off" }),
      "Turned off.",
      "Your other devices are signed out. Each one needs only a new code from your email to get back in. You can delete the Tuckaway entry from your authenticator app.",
    ],
    ["setup cancelled", run(withKey(), { type: "give_up" }), "Setup cancelled. Nothing changed.", "If you added Tuckaway to your authenticator app, delete that entry. Its codes won't work."],
  ])("after %s: the done line, focusable, and said once", (_name, state, first, second) => {
    const html = section(render(state));
    expect(html).toMatch(/<div id="second-step-done" tabindex="-1"/);
    expect(text(html)).toContain(first);
    expect(text(html)).toContain(second);
    expect(spoken(html)).toContain(first);
  });

  it.each([
    ["turning on", run(atCode(), { type: "check_start" }, { type: "turned_on", since: "2026-12-07T12:00:00Z" })],
    ["turning off", run(on, { type: "open_off" }, { type: "check_start" }, { type: "turned_off" })],
  ])("after %s, the token line and the way to the list", (_name, state) => {
    expect(text(section(render(state)))).toContain("Your 1 active capture token keeps working. Revoke it if you don't recognize it.See your capture tokens");
    expect(text(section(render(state, { tokens: [] })))).toContain("You have no active capture tokens.");
    expect(text(section(render(state, { tokens: [] })))).not.toContain("See your capture tokens");
  });

  it("says turning off once, from the page's region, in the design's words", () => {
    const html = section(render(run(on, { type: "open_off" }, { type: "check_start" }, { type: "turned_off" })));
    expect(html).toContain(
      '<p role="status" class="sr-only">Turned off. Your other devices are signed out. Each one needs only a new code from your email to get back in. You can delete the Tuckaway entry from your authenticator app.</p>',
    );
  });
});

describe("2a, turn on the authenticator app?", () => {
  it("says what happens before any key exists, as an alert dialog described by its paragraph and lines", () => {
    const html = section(render(run(off, { type: "open_on", old: false })));
    expect(html).toMatch(/<dialog role="alertdialog" aria-labelledby="second-step-sheet-heading" aria-describedby="second-step-text second-step-when second-step-tokens"/);
    const words = text(sheet(render(run(off, { type: "open_on", old: false }))));
    expect(words).toContain("Turn on the authenticator app?");
    expect(words).toContain("Once it's on, signing in needs the code from your email and then a 6-digit code from an authenticator app on your phone.");
    expect(words).toContain("When you turn it on, your other devices are signed out the next time they load anything, and each needs both codes to get back in. An import running on one of them stops, and what it already saved stays.");
    expect(words).toContain("Your 1 active capture token keeps working.");
    expect(words).toContain("Continue");
    expect(words).toContain("Cancel");
    expect(words).not.toContain("Sign in again");
  });

  it("with an old sign-in: the sign-in paragraph and Sign in again, a form post back to this section", () => {
    const html = sheet(render(run(off, { type: "open_on", old: true }), { importOnDevice: true }));
    expect(text(html)).toContain("Turning it on needs a recent sign-in. You'll sign in again with a code from your email first, then come back here.");
    expect(text(html)).toContain("The import running on this device stops. Items it already saved stay.");
    expect(html).toMatch(/<form[^>]*><input type="hidden" name="next" value="\/settings#sign-in"\/><button type="submit"[^>]*id="second-step-sign-in-again">Sign in again<\/button><\/form>/);
    expect(text(html)).not.toContain("Continue");
    // The import line only shows with the sign-in paragraph, and only with an import on this device.
    expect(text(sheet(render(run(off, { type: "open_on", old: true }))))).not.toContain("The import running on this device stops.");
    expect(text(sheet(render(run(off, { type: "open_on", old: false }), { importOnDevice: true })))).not.toContain("The import running on this device stops.");
  });
});

describe("2b, add Tuckaway to your authenticator app", () => {
  it("keeps the close button at 48px, and its gap at 12px except at large text below 360px, leaving the heading the room", () => {
    const html = sheet(render(withKey()));
    const row = html.match(/<div class="([^"]*)"><h2 id="second-step-sheet-heading"[^>]*>Add Tuckaway to your authenticator app<\/h2><button[^>]*>/);
    expect(row?.[1].replaceAll("&gt;", ">").replaceAll("&amp;", "&")).toBe(`${SHEET_HEADER} gap-[12px] max-[360px]:gap-[clamp(6px,38px_-_1rem,12px)]`);
    expect(row?.[0]).toMatch(/aria-label="Close"[^>]*class="-mr-\[10px\] flex size-\[48px\] shrink-0 /);
  });

  it("while the key is made: the line and stand-ins, no copy and no Next", () => {
    const html = sheet(render(run(off, { type: "open_on", old: false }, { type: "key_start", request: 1 })));
    expect(text(html)).toContain("Getting your setup key…");
    expect(text(html)).not.toContain("Copy setup key");
    expect(text(html)).not.toContain("Next");
    expect(html).not.toContain("<img");
  });

  it("on a computer: the QR code first, as a blob: image on a white plate, then the key in groups of four", () => {
    const html = sheet(render(withKey()));
    expect(html).toContain(`<img src="${SETUP.qrUrl}" width="192" height="192" alt="QR code for adding Tuckaway to an authenticator app"`);
    expect(html).toContain("bg-[#FFFFFF]");
    expect(text(html)).toContain("Scan this code with the authenticator app on your phone. Any app that makes 6-digit sign-in codes will do.");
    expect(text(html)).toContain("Can't scan? Add the setup key below in your app by hand.");
    expect(html).toContain(`>${keyGroups(KEY)}</div>`);
    expect(keyGroups(KEY)).toBe("JBSW Y3DP EHPK 3PXP MFRG GZDF MZTW Q2LK");
    expect(text(html)).toContain("Keep a backup: add the same key to a second device or a password manager too. Then losing your phone won't lock you out.");
    expect(html).not.toContain(LINK);
    expect(text(html)).not.toContain("Add to authenticator app");
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("Setup key"));
  });

  it("on a phone: the one-tap link first, a plain link with no target, then the key, with the QR code folded away", () => {
    const html = sheet(render(withKey(), { phone: true }));
    expect(html).toContain(`<a href="${LINK.replace(/&/g, "&amp;")}" class="`);
    expect(html).not.toMatch(/<a [^>]*target=/);
    expect(html).not.toMatch(/intent:/);
    expect(text(html)).toContain("Use the authenticator app on your phone. Any app that makes 6-digit sign-in codes will do.");
    expect(text(html)).toContain("If no app opens, copy the setup key below and add it in your app by hand.");
    expect(html.indexOf(LINK)).toBeLessThan(html.indexOf("Setup key"));
    expect(html).toMatch(/<details class="group mt-1 pl-6"><summary[^>]*>Show a QR code for another device<svg/);
    expect(html.indexOf("<details")).toBeLessThan(html.indexOf("<img"));
  });

  it("on a phone without a link from the service: the computer's order, and no link", () => {
    const html = sheet(render(withKey({ ...SETUP, link: null }), { phone: true }));
    expect(html).not.toContain("otpauth:");
    expect(text(html)).toContain("Can't scan? Add the setup key below in your app by hand.");
  });

  it("says when an unfinished setup was replaced", () => {
    expect(text(sheet(render(withKey({ ...SETUP, replacedUnfinished: true }))))).toContain("If your app already has a Tuckaway entry from a setup you didn't finish, delete it. This is a new key, so that entry's codes won't work.");
    expect(text(sheet(render(withKey())))).not.toContain("from a setup you didn't finish");
  });

  it.each([
    ["offline", "Couldn't get a setup key. Nothing changed. Check your connection and try again.", true],
    ["server_error", "Couldn't get a setup key. Nothing changed. Something went wrong on our side. Try again.", true],
    ["signed_out", "You've been signed out, so the authenticator app is still off. Sign in again to continue.", false],
  ] as const)("could not make the key (%s)", (problem, words, tryAgain) => {
    const html = sheet(render(run(off, { type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_failed", request: 1, problem })));
    expect(text(html)).toContain(words);
    expect(text(html).includes("Try again")).toBe(tryAgain);
  });

  // USE-110: the shared review account, for a sheet opened before the line
  // replaced Turn on. Information, not an error, and nothing to try again.
  it("could not make the key (review_account): the reason only, as an alert, with no Try again", () => {
    const html = sheet(render(run(off, { type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_failed", request: 1, problem: "review_account" })));
    expect(REVIEW_AUTHENTICATOR_TEXT).toBe("Couldn't get a setup key: the authenticator app can't be turned on for this shared review account. Nothing changed.");
    expect(html).toMatch(new RegExp(`<div role="alert" class="mt-4"><p data-fade-in="true" class="flex items-start gap-2 text-label text-foreground"><span class="flex min-h-\\[1lh\\] shrink-0 items-center"><svg[^>]*aria-hidden="true"[\\s\\S]*?</svg></span><span class="min-w-0 wrap-break-word">${REVIEW_AUTHENTICATOR_TEXT.replace(/'/g, "&#x27;")}</span></p></div>`));
    expect(html).not.toContain("text-danger");
    expect(text(html)).not.toContain("Try again");
    expect(text(html)).not.toContain("Getting your setup key…");
    expect(text(html)).not.toContain("Next");
    expect(html).not.toContain("<img");
  });

  it("the copy results", () => {
    expect(text(sheet(render(run(withKey(), { type: "copied", ok: true }))))).toContain("Copied. Paste it into your authenticator app.");
    // The line fades in as it appears, as "Saved." does (look A's moment 14).
    expect(sheet(render(run(withKey(), { type: "copied", ok: true })))).toMatch(/<p data-fade-in="true" class="flex items-start gap-2"><span class="flex min-h-\[1lh\] shrink-0 items-center"><svg[\s\S]*?<\/svg><\/span><span>Copied. Paste it into your authenticator app.<\/span><\/p>/);
    expect(text(sheet(render(run(withKey(), { type: "copied", ok: false }))))).toContain("Couldn't copy. Press and hold the key to select it, then copy it yourself.");
    // A second press says it again: the words change by a no-break space nobody sees or hears.
    const twice = sheet(render(run(withKey(), { type: "copied", ok: true }, { type: "copied", ok: true })));
    expect(twice).toContain("Copied. Paste it into your authenticator app. <");
  });

  it("keeps no 'Getting your setup key…' in the sheet once the key is there", () => {
    expect(sheet(render(run(off, { type: "open_on", old: false }, { type: "key_start", request: 1 })))).toContain("Getting your setup key…");
    for (const shown of [withKey(), atCode()]) expect(sheet(render(shown))).not.toContain("Getting your setup key…");
  });
});

describe("2c, enter the code from your app", () => {
  const code = (...actions: SecondStepAction[]) => text(sheet(render(run(atCode(), ...actions))));

  it("asks for the first code, and says turning it on signs out other devices", () => {
    const html = sheet(render(atCode()));
    expect(text(html)).toContain("Enter the 6-digit code your authenticator app now shows for Tuckaway. Turning it on signs out your other devices.");
    expect(html).toMatch(/<input id="second-step-code"[^>]*inputMode="numeric"[^>]*autoComplete="one-time-code"/);
    expect(html).not.toMatch(/<input id="second-step-code"[^>]*maxLength/i);
    expect(text(html)).toContain("Turn on");
    expect(text(html)).toContain("Back");
  });

  it.each([
    [[{ type: "check_failed", field: "format" }], "Enter the 6-digit code from your authenticator app."],
    [[{ type: "check_start" }, { type: "check_failed", field: "wrong" }], "That code is wrong or has expired. Enter the code your app shows now."],
    [[{ type: "check_start" }, { type: "check_failed", field: "wrong" }, { type: "check_start" }, { type: "check_failed", field: "wrong" }], "That code is wrong or has expired too. Check that your phone sets its time automatically, and that the code is from the Tuckaway entry you just added."],
    [[{ type: "check_start" }, { type: "check_failed", field: "busy" }], "Sign-in is busy right now, so your code wasn't checked. Wait a minute, then try the newest code from your app."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "server_error" }], "Couldn't turn on the authenticator app. Nothing changed. Something went wrong on our side. Try again."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "offline" }], "Couldn't turn on the authenticator app. Nothing changed. Check your connection, then try the newest code from your app."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "unknown" }], "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned on. When you're back online, reload this page to see."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "signed_out" }], "You've been signed out, so the authenticator app is still off. Sign in again to continue."],
  ] as [SecondStepAction[], string][])("answers %j with its words", (actions, words) => {
    expect(code(...actions)).toContain(words);
  });

  it("busy is never red and never marks the field", () => {
    const html = sheet(render(run(atCode(), { type: "check_start" }, { type: "check_failed", field: "busy" })));
    expect(html).not.toMatch(/aria-invalid/);
    expect(html).toContain("text-pending");
  });

  it("while checking: Turning on…, with every way out marked disabled", () => {
    const html = sheet(render(run(atCode(), { type: "code", code: "123456" }, { type: "check_start" })));
    expect(text(html)).toContain("Turning on…");
    expect(html).toMatch(/aria-label="Close" aria-disabled="true"/);
    expect(html).toMatch(/aria-disabled="true"[^>]*>Back<\/button>/);
  });
});

describe("2d, the setup cannot be finished", () => {
  it("took too long: Sign in again, a form post, and Close", () => {
    const html = sheet(render(run(atCode(), { type: "setup_over", reason: "too_late" }), { importOnDevice: true }));
    expect(text(html)).toContain("Setup took too long");
    expect(text(html)).toContain("Turning on the authenticator app has to be finished within 15 minutes of signing in, so it is still off.");
    expect(text(html)).toContain("Delete the Tuckaway entry you just added to your app. The next setup gives you a new key.");
    expect(text(html)).toContain("The import running on this device stops. Items it already saved stay.");
    expect(html).toContain('value="/settings#sign-in"');
    expect(html).not.toContain(KEY);
  });

  it("ended elsewhere: Start again and Close", () => {
    const html = sheet(render(run(atCode(), { type: "setup_over", reason: "setup_gone" })));
    expect(text(html)).toContain("Setup ended");
    expect(text(html)).toContain("This setup can't be finished, because it was replaced by a newer one or cancelled. The authenticator app is still off.");
    expect(text(html)).toContain("Delete the Tuckaway entry you added for it. The next setup gives you a new key.");
    expect(text(html)).toContain("Start again");
  });
});

describe("turning it off", () => {
  it("asks for a current code and says first that the other devices are signed out (decision 96)", () => {
    const html = sheet(render(run(on, { type: "open_off" })));
    expect(text(html)).toContain("Turn off the authenticator app?");
    expect(text(html)).toContain("Enter the 6-digit code your authenticator app shows for Tuckaway. Signing in will then need only the code from your email. Turning it off signs out your other devices.");
    expect(text(html)).toContain(
      "When you turn it off, your other devices are signed out the next time they load anything, and each needs a new code from your email to get back in. An import running on one of them stops, and what it already saved stays.",
    );
    expect(text(html)).toContain("Your 1 active capture token keeps working. Revoke it if you don't recognize it.");
    expect(text(html)).not.toContain("Nothing is signed out");
    // The lines come before the field.
    expect(html.indexOf("When you turn it off")).toBeLessThan(html.indexOf('id="second-step-code"'));
    // A primary button, not a danger one: it can be undone.
    expect(html).not.toContain("bg-danger");
  });

  it("is described by its paragraph and both lines, in order, and its token line has no link", () => {
    const html = section(render(run(on, { type: "open_off" })));
    expect(html).toMatch(/<dialog[^>]*aria-describedby="second-step-text second-step-when second-step-tokens"/);
    expect(sheet(html)).not.toContain("See your capture tokens");
    expect(text(sheet(render(run(on, { type: "open_off" }), { tokens: [] })))).toContain("You have no active capture tokens.");
    const two = [TOKEN, { ...TOKEN, id: "00000000-0000-4000-8000-000000000002", label: "Laptop" }];
    expect(text(sheet(render(run(on, { type: "open_off" }), { tokens: two })))).toContain("Your 2 active capture tokens keep working. Revoke any you don't recognize.");
  });

  it.each([
    [[{ type: "check_start" }, { type: "check_failed", field: "wrong" }, { type: "check_start" }, { type: "check_failed", field: "wrong" }], "That code is wrong or has expired too. Check that your phone sets its time automatically. If your app has more than one Tuckaway entry, try the newest."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "server_error" }], "Couldn't turn off the authenticator app. Nothing changed: it's still on. Something went wrong on our side. Try again."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "offline" }], "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Check your connection, then try the newest code from your app."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "failed_after_signout" }], "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Try again with the newest code from your app."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "unknown" }], "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned off. When you're back online, reload this page to see."],
    [[{ type: "check_start" }, { type: "check_failed", problem: "signed_out" }], "You've been signed out, so the authenticator app is still on. Sign in again to continue."],
  ] as [SecondStepAction[], string][])("answers %j with its words", (actions, words) => {
    expect(text(sheet(render(run(on, { type: "open_off" }, ...actions))))).toContain(words);
  });

  it("tells a failure that changed nothing from one after the other devices were signed out (decision 96)", () => {
    const shown = (answer: "failed" | "failed_after_signout") => text(sheet(render(run(on, { type: "open_off" }, { type: "check_start" }, turnOffAnswer(answer)))));
    const nothing = shown("failed");
    const after = shown("failed_after_signout");
    expect(nothing).toContain("Nothing changed: it's still on.");
    // Something did change: it must not say otherwise.
    expect(after).not.toContain("Nothing changed");
    expect(after).toContain("Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out.");
    expect(after).not.toBe(nothing);
    // Both as alerts, with "Turn off" there for another try.
    for (const html of [render(run(on, { type: "open_off" }, { type: "check_start" }, turnOffAnswer("failed"))), render(run(on, { type: "open_off" }, { type: "check_start" }, turnOffAnswer("failed_after_signout")))]) {
      expect(sheet(html)).toMatch(/<div role="alert" class="mb-3 empty:hidden"><p[^>]*>[\s\S]*Couldn&#x27;t turn off the authenticator app[.:]/);
    }
  });
});

describe("the sheet's own status region", () => {
  /** The sheet's live region: the last thing in the sheet, after its content. */
  function region(state: SecondStepScreen): string {
    const content = sheet(render(state));
    const found = content.match(/<p role="status" class="sr-only">([^<]*)<\/p><\/div>$/);
    expect(found, "the region closes the sheet's content").not.toBeNull();
    return found![1];
  }
  const asking = run(off, { type: "open_on", old: false }, { type: "key_start", request: 1 });

  it("says 'Getting your setup key…' only from Continue, Try again or Start again until the key or an error", () => {
    expect(region(asking)).toBe("Getting your setup key…");
    expect(region(withKey())).toBe("");
    expect(region(run(asking, { type: "key_failed", request: 1, problem: "offline" }))).toBe("");
    expect(region(run(asking, { type: "key_failed", request: 1, problem: "offline" }, { type: "key_start", request: 2 }))).toBe("Getting your setup key…");
    expect(region(run(asking, { type: "too_old", request: 1 }))).toBe("");
    const ended = run(atCode(), { type: "setup_over", reason: "setup_gone" });
    expect(region(ended)).toBe("");
    expect(region(run(ended, { type: "key_start", request: 2 }))).toBe("Getting your setup key…");
  });

  it("says 'Copied…' only while the key view shows, and nothing on every other view", () => {
    const copied = run(withKey(), { type: "copied", ok: true });
    expect(region(copied)).toBe("Copied. Paste it into your authenticator app.");
    expect(region(run(copied, { type: "next" }))).toBe("");
    expect(region(run(copied, { type: "next" }, { type: "back" }))).toBe("");
    expect(region(run(copied, { type: "next" }, { type: "setup_over", reason: "too_late" }))).toBe("");
    for (const state of [run(off, { type: "open_on", old: false }), run(on, { type: "open_off" }), atCode()]) expect(region(state)).toBe("");
  });

  it("leaves nothing of the sheet to the page's region once it closes", () => {
    const copied = run(withKey(), { type: "copied", ok: true }, { type: "next" }, { type: "setup_over", reason: "setup_gone" }, { type: "close" });
    expect(section(render(copied))).toMatch(/<p role="status" class="sr-only"><\/p><dialog/);
  });
});

describe("the sheet's headings at 320px with 200% text", () => {
  it("break a word only at a syllable, with a hyphen, and keep the 48px close button", () => {
    const html = sheet(render(withKey()));
    expect(html).toMatch(/<h2 id="second-step-sheet-heading" tabindex="-1" class="min-w-0 font-serif text-heading font-medium hyphens-auto \[hyphenate-limit-chars:8_4_4\] wrap-break-word outline-none">/);
  });
});

describe("what is never on screen, read out or put in an attribute", () => {
  const states: [string, SecondStepScreen, Options?][] = [
    ["off", off],
    ["on", on],
    ["2a", run(off, { type: "open_on", old: true })],
    ["2b computer", withKey()],
    ["2b phone", withKey(), { phone: true }],
    ["2b copied", run(withKey(), { type: "copied", ok: true })],
    ["2c", atCode()],
    ["2d", run(atCode(), { type: "setup_over", reason: "setup_gone" })],
    ["turn off", run(on, { type: "open_off" })],
  ];

  it.each(states)("%s: never the team's words for it", (_name, state, options) => {
    const words = text(section(render(state, options)));
    expect(words).not.toMatch(/2FA|MFA|TOTP|two-factor|factor|one-time password|second step/i);
  });

  it.each(states)("%s: the key and the one-tap address are never read out or described", (_name, state, options) => {
    const said = spoken(section(render(state, options)));
    expect(said).not.toContain(KEY);
    expect(said).not.toContain(keyGroups(KEY));
    expect(said).not.toContain("otpauth:");
    expect(said).not.toContain("blob:");
  });

  it.each(states)("%s: the key is in no attribute but the one-tap link's href, and that address is nowhere else", (_name, state, options) => {
    const html = section(render(state, options));
    const hrefs = [...html.matchAll(/href="(otpauth:[^"]*)"/g)].map((match) => match[1]);
    expect(hrefs.length).toBeLessThanOrEqual(1);
    expect(html.split("otpauth:").length - 1).toBe(hrefs.length);
    for (const value of attributes(html).filter((each) => !each.startsWith("otpauth:"))) expect(value).not.toContain(KEY.slice(0, 8));
  });

  it("the QR code is only ever an image from a blob: address", () => {
    for (const [, state, options] of states) {
      for (const match of section(render(state, options)).matchAll(/<img[^>]*src="([^"]*)"/g)) expect(match[1]).toMatch(/^blob:/);
    }
    expect(section(render(withKey()))).not.toContain("<svg xmlns");
  });

  it("the out-of-date notice replaces everything, the sheet and its key with it", () => {
    const html = render(withKey(), { stale: true });
    expect(html).toContain("This tab is out of date");
    expect(html).not.toContain(KEY);
    expect(html).not.toContain("blob:");
  });
});
