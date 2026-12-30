import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { SecondStepStatus } from "@/lib/auth/second-step-state";
import type { PolicyLinks } from "@/lib/auth/sign-up-settings";
import { REVIEW_ACCOUNT_LINE } from "@/lib/account/delete-state";
import type { MyLimits } from "@/lib/limits/limits";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import { initialSkipAiSection, skipAiReducer, type SkipAiAction, type SkipAiSection } from "@/lib/settings/screen";
import { initialTokenScreen, tokenScreenReducer, type Sheet, type TokenScreenAction, type TokenScreenState } from "@/lib/tokens/screen";
import type { TokenSummary } from "@/lib/tokens/types";

import { SaveProvider } from "../save-provider";
import { SHEET_HEADER } from "../sheet-parts";
import { REVIEW_AUTHENTICATOR_LINE } from "./second-step";
import { REVIEW_TOKENS_LINE, SettingsLoading, SettingsScreen } from "./settings-screen";
import { REVIEW_TOKENS_TEXT } from "./token-sheet";

// The settings page as the browser is first sent it, in every state of the
// design. Each state is a value (src/lib/tokens/screen.ts), so it is drawn
// here from that value, as the server draws the page, and the markup is read.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {} }) }));
// Server functions: never called while drawing.
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-05T12:00:00Z");
// The shape of a token, built from parts so that no secret scanner mistakes it for one.
const TOKEN = `tka_${"Kx7-_".repeat(8)}Q2z`;

function token(n: number, change: Partial<TokenSummary> = {}): TokenSummary {
  return { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, label: `device ${n}`, createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null, ...change };
}

const USED = token(1, { label: "iPhone Shortcut", createdAt: "2026-12-05T08:00:00Z", lastUsedAt: "2026-12-05T10:00:00Z" });
const NEVER = token(2, { label: "iPad", createdAt: "2026-11-28T09:00:00Z" });
const REVOKED = token(3, { label: "Old phone", createdAt: "2026-11-01T09:00:00Z", lastUsedAt: "2026-11-30T09:00:00Z", revokedAt: "2026-12-01T09:00:00Z" });

// What `my_limits()` says for an account part of the way to both limits (USE-102).
const LIMITS: MyLimits = { items: 312, itemsMax: 500, itemsToday: 12, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-06T00:00:00.000Z" };

type Everywhere = { open: boolean; busy?: boolean; problem?: "offline" | "server_error" | "signed_out" };

function render(
  state: TokenScreenState,
  options: {
    email?: string | null;
    stale?: boolean;
    skipAi?: SkipAiSection;
    everywhere?: Everywhere;
    importOnDevice?: boolean;
    searchSendsQueries?: boolean;
    secondStep?: SecondStepStatus | null;
    limits?: MyLimits | null;
    policyLinks?: PolicyLinks;
    reviewAccount?: boolean;
  } = {},
): string {
  const shared = { ...INITIAL_SAVE_STATE, stale: options.stale ?? false };
  const skipAiState = options.skipAi ?? initialSkipAiSection(false);
  const props = {
    owner: OWNER,
    email: options.email === undefined ? "owner@example.com" : options.email,
    initial: state.tokens,
    skipAiByDefault: skipAiState.held,
    searchSendsQueries: options.searchSendsQueries ?? false,
    secondStep: options.secondStep === undefined ? { on: false, since: null } : options.secondStep,
    signedInAt: null,
    serverNow: NOW,
    limits: options.limits === undefined ? LIMITS : options.limits,
    state,
    skipAiState,
    everywhereState: options.everywhere,
    importOnDevice: options.importOnDevice,
    policyLinks: options.policyLinks,
    reviewAccount: options.reviewAccount,
  };
  return withoutFormScript(renderToStaticMarkup(createElement(SaveProvider, { initial: shared }, createElement(SettingsScreen, props))));
}

/**
 * React writes one script of its own beside a form whose action is a
 * function (here the second step's "Sign in again"), to replay a submit made before the page has
 * loaded. It is React's fixed text and holds nothing of the page's; it is
 * taken out so that every other tag can be held to the list below.
 */
function withoutFormScript(html: string): string {
  return html.replace(/<script>addEventListener\("submit",[^<]*<\/script>/, "");
}

/** A row's line 2 as read: its parts joined by " · ", which the screen draws as each part's own separator. */
function lineTwo(row: string): string {
  const line = row.match(/<p class="mt-1 overflow-hidden text-meta text-muted">([\s\S]*?)<\/p>/)?.[1] ?? "";
  const parts = line.split(/<span aria-hidden="true" class="absolute left-0 w-4 text-center text-muted">·<\/span>/).slice(1);
  return parts.map((part) => part.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim()).join(" · ");
}

const withSheet =(tokens: TokenSummary[] | null, sheet: Sheet): TokenScreenState => ({ ...initialTokenScreen(tokens), sheet });
const run = (state: TokenScreenState, ...actions: TokenScreenAction[]) => actions.reduce(tokenScreenReducer, state);
const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

/** What a screen reader finds in the elements that read themselves out: live regions and the dialog's description. */
function spoken(html: string): string {
  const regions = [...html.matchAll(/<(p|div)[^>]*role="(status|alert)"[^>]*>([\s\S]*?)<\/\1>/g)].map((match) => match[3]);
  const described = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((match) => html.match(new RegExp(`id="${match[1]}"[^>]*>([\\s\\S]*?)</p>`))?.[1] ?? "");
  return [...regions, ...described].join("\n");
}

type Tag = { name: string; attributes: Map<string, string> };
function tagsOf(html: string): Tag[] {
  return [...html.matchAll(/<([^\s>/!]+)((?:\s+[^\s="/>]+(?:="[^"]*")?)*)\s*\/?>/g)].map(([, name, rest]) => ({
    name,
    attributes: new Map([...rest.matchAll(/([^\s="/]+)(?:="([^"]*)")?/g)].map(([, attribute, value]) => [attribute, value ?? ""])),
  }));
}

const TAGS = new Set(["h1", "h2", "section", "div", "p", "span", "bdi", "time", "ul", "li", "button", "a", "form", "dialog", "input", "label", "svg", "path", "rect", "circle", "dl", "dt", "dd"]);

/** Every tag is one the page wrote, and `marker` is in no attribute. */
function expectTextOnly(html: string, marker: string) {
  expect(html.replace(/<\/?[^\s>/]+[^>]*>/g, "")).not.toContain("<");
  for (const tag of tagsOf(html)) {
    expect(TAGS.has(tag.name), `tag <${tag.name}>`).toBe(true);
    for (const [attribute, value] of tag.attributes) expect(value.includes(marker), `${attribute} on <${tag.name}>`).toBe(false);
  }
}

describe("the token section", () => {
  it("is empty: the paragraph, the limit line, the button and the empty text", () => {
    const html = render(initialTokenScreen([]));
    expect(html).toContain('<h1 class="px-4 pt-6 font-serif text-heading font-medium md:px-0">Settings</h1>');
    expect(html).toContain(">Capture tokens</h2>");
    expect(html).toContain("A token can add items and nothing else. It cannot read anything.");
    expect(html).toContain("Items saved with a token count towards “New items today”, under Limits.");
    expect(html).toContain("Create a token</button>");
    expect(html).toContain("No tokens yet. Create one for each device, so you can revoke one without affecting the others.");
    expect(html).not.toContain("<ul");
  });

  it("lists live tokens newest first, then revoked ones, each with its dates", () => {
    const html = render(initialTokenScreen([REVOKED, NEVER, USED]));
    expect(html).not.toContain("No tokens yet");
    const labels = [...html.matchAll(/<li[^>]*><div[^>]*><p[^>]*><bdi>([^<]*)<\/bdi>/g)].map((match) => match[1]);
    expect(labels).toEqual(["iPhone Shortcut", "iPad", "Old phone"]);
    const rows = [...html.matchAll(/<li[\s\S]*?<\/li>/g)].map((match) => lineTwo(match[0]));
    expect(rows).toEqual(["Created 5 Dec 2026 · Last used 2 hours ago", "Created 28 Nov 2026 · Never used", "Revoked 1 Dec 2026 · Last used 5 days ago"]);
    expect(html).toContain('Created <time dateTime="2026-12-05T08:00:00Z">5 Dec 2026</time>');
    expect(html).toContain('Last used <time dateTime="2026-12-05T10:00:00Z">2 hours ago</time>');
    expect(html).toContain('Revoked <time dateTime="2026-12-01T09:00:00Z">1 Dec 2026</time>');
  });

  // As the item row's metadata line: each part carries its own separator,
  // hidden from screen readers, so no line can start or end with one.
  it("builds line 2 from parts that each carry their own separator", () => {
    const html = render(initialTokenScreen([USED]));
    const line = html.match(/<p class="mt-1 overflow-hidden text-meta text-muted"><span class="-ml-4 flex flex-wrap items-center">([\s\S]*?)<\/span><\/p>/)?.[1] ?? "";
    expect(line.match(/<span aria-hidden="true" class="absolute left-0 w-4 text-center text-muted">·<\/span>/g)).toHaveLength(2);
    expect(line).not.toMatch(/<\/span> · </);
  });

  it("gives each live row a Revoke named with its label, as text; a revoked row has none, and its label is muted", () => {
    const html = render(initialTokenScreen([REVOKED, USED]));
    expect(html).toContain(`Revoke<span class="sr-only"> <bdi>iPhone Shortcut</bdi></span></button>`);
    expect(html.match(/>Revoke<span/g)).toHaveLength(1);
    expect(html).toContain('<p class="line-clamp-2 text-body font-medium wrap-anywhere text-muted"><bdi>Old phone</bdi></p>');
    // Marked by an icon and the word, not by colour alone.
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg><\/span><span>Revoked /);
  });

  it("shows only revoked tokens as a list, without the empty text", () => {
    const html = render(initialTokenScreen([REVOKED]));
    expect(html).toContain("<bdi>Old phone</bdi>");
    expect(html).not.toContain("No tokens yet");
    expect(html).toContain("Create a token</button>");
  });

  it("replaces the button with the limit line at ten live tokens, and not at nine plus a revoked one", () => {
    const ten = Array.from({ length: 10 }, (_unused, n) => token(n + 1));
    const html = render(initialTokenScreen(ten));
    expect(html).not.toContain("Create a token");
    expect(html).toContain("You have 10 active tokens, which is the most allowed. Revoke one you no longer use to create another.");
    const nine = render(initialTokenScreen([...ten.slice(1), REVOKED]));
    expect(nine).toContain("Create a token</button>");
    expect(nine).not.toContain("You have 10 active tokens");
  });

  it("could not load: the error as an alert and Try again", () => {
    const html = render(initialTokenScreen(null));
    expect(html).toContain('<div role="alert"><p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">');
    expect(html).toContain("Couldn&#x27;t load your tokens. Check your connection and try again.");
    expect(html).toContain(">Try again</button>");
    const trying = render(run(initialTokenScreen(null), { type: "reload_start" }));
    expect(trying).toContain('aria-disabled="true"');
  });

  it("signed out while trying again: the message and Sign in again, no Try again", () => {
    const html = render(run(initialTokenScreen(null), { type: "reload_start" }, { type: "reload_failed", error: "signed_out" }));
    expect(html).toContain("You&#x27;ve been signed out. Sign in again to continue.");
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain(">Try again<");
  });

  it("loading: the fixed text, stand-ins, and a working Sign out", () => {
    const html = withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)));
    expect(html).toContain("A token can add items and nothing else. It cannot read anything.");
    expect(html).toContain("Loading your tokens…");
    expect(html.match(/<li /g)).toHaveLength(2);
    expect(html).toContain('<button type="submit"');
    expect(html).toContain('<form action="/api/sign-out" method="post"><button type="submit"');
    expect(html).toContain("Sign out</button></form>");
  });
});

describe("the account section", () => {
  it("shows the address as text and Sign out as a form post", () => {
    const html = render(initialTokenScreen([]));
    expect(html).toContain(">Account</h2>");
    expect(html).toContain("Signed in as <bdi class=\"wrap-anywhere\">owner@example.com</bdi>");
    // USE-162: a plain post to the route, which works while Tuckaway is busy.
    expect(html).toMatch(/<form action="\/api\/sign-out" method="post"><button type="submit" class="[^"]*min-h-12[^"]*border-border-strong[^"]*">Sign out<\/button><\/form>/);
  });

  it("works without an address", () => {
    expect(render(initialTokenScreen([]), { email: null })).toContain("<p>Signed in</p>");
  });
});

describe("the create sheet", () => {
  const sheet = (change: Partial<Extract<Sheet, { step: "create" }>> = {}): Sheet => ({ step: "create", label: "", error: null, busy: false, ...change });

  it("has the heading, the field with its helper and no placeholder, and Create token", () => {
    const html = render(withSheet([], sheet({ label: "My iPhone" })));
    expect(html).toMatch(/<dialog aria-labelledby="token-sheet-heading" class="[^"]*">/);
    expect(html).toContain('<h2 id="token-sheet-heading" tabindex="-1"');
    expect(html).toContain(">Create a token</h2>");
    expect(html).toContain('<label for="token-label" class="text-label font-medium">Label</label>');
    expect(html).toContain('value="My iPhone"');
    expect(html).not.toContain("placeholder=");
    expect(html).not.toContain("maxLength");
    expect(html).toContain("A name for the device that will use it, so you can tell your tokens apart.");
    expect(html).toContain('aria-label="Close"');
    expect(html).toContain(">Create token</button>");
  });

  it.each([
    ["empty", "", "Enter a label."],
    ["too_long", "x".repeat(101), "Use 100 characters or fewer."],
    ["invalid", "tab\there", "This label has a line break, a tab or a hidden character in it. Type it again instead of pasting it."],
  ] as const)("shows the %s label error under the field, with the label left as typed", (error, label, text) => {
    const html = render(withSheet([], sheet({ label, error })));
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(`<div id="token-label-note" class="mt-2 empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">`);
    expect(html).toContain(escaped(text));
    expect(html).toContain(`value="${escaped(label)}"`);
    expect(html).not.toContain("A name for the device");
  });

  it.each([
    ["failed", "Couldn&#x27;t create the token. Check your connection and try again."],
    ["too_many", "You already have 10 active tokens. Revoke one, then try again."],
  ] as const)("shows %s above the button, as an alert", (error, text) => {
    const html = render(withSheet([], sheet({ label: "phone", error })));
    expect(html).toContain(`<div role="alert" class="mb-3 empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">`);
    expect(html).toContain(text);
    expect(html).not.toContain('aria-invalid="true"');
  });

  // USE-110: for a sheet opened anyway on the shared review account. Drawn as
  // information, with no other try offered, as the add sheet's item limit is.
  it("review_account: the reason above the button, as an alert, and never as an error", () => {
    const html = render(withSheet([], sheet({ label: "phone", error: "review_account" })));
    expect(html).toMatch(new RegExp(`<div role="alert" class="mb-3 empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-foreground"><span class="flex min-h-\\[1lh\\] shrink-0 items-center"><svg[^>]*aria-hidden="true"[\\s\\S]*?</svg></span><span class="min-w-0 wrap-break-word">${escaped(REVIEW_TOKENS_TEXT)}</span></p></div>`));
    const sheetHtml = html.slice(html.indexOf('<dialog aria-labelledby="token-sheet-heading"'));
    expect(sheetHtml).not.toContain("text-danger");
    expect(sheetHtml).not.toMatch(/try again/i);
    expect(sheetHtml).toContain(">Create token</button>");
  });

  it("signed out: the message and Sign in again above the button", () => {
    const html = render(withSheet([], sheet({ label: "phone", error: "signed_out" })));
    expect(html).toContain("You&#x27;ve been signed out. Sign in again to continue.");
    expect(html).toContain('href="/sign-in"');
  });

  it("while working: Creating…, the field read-only and the close button inert", () => {
    const html = render(withSheet([], sheet({ label: "phone", busy: true })));
    expect(html).toContain(">Creating…</button>");
    expect(html).toContain("readOnly");
    expect(html).toMatch(/aria-label="Close" aria-disabled="true"/);
  });
});

describe("the token, shown once", () => {
  const reveal = (change: Partial<Extract<Sheet, { step: "reveal" }>> = {}) =>
    withSheet([token(9, { label: "New phone" })], { step: "reveal", id: token(9).id, token: TOKEN, copy: "none", copied: false, presses: 0, ...change });

  it("draws the token once, whole, as text in the token box, and never in an attribute", () => {
    const html = render(reveal());
    expect(html.split(TOKEN)).toHaveLength(2);
    expect(html).toContain(`<div role="group" aria-label="Token" translate="no" spellCheck="false" class="mt-3 rounded-control border border-border bg-sunken p-4 font-mono text-body font-normal tracking-normal break-all wrap-anywhere select-all">${TOKEN}</div>`);
    expectTextOnly(html, TOKEN);
    expectTextOnly(html, TOKEN.slice(4, 20));
  });

  it("has the heading, the warning as the dialog's description, the note, Copy token and Done", () => {
    const html = render(reveal());
    expect(html).toContain(">Copy your token</h2>");
    expect(html).toContain('aria-describedby="token-warning"');
    expect(html).toContain('<p id="token-warning" class="mt-4 flex items-start gap-2 text-body-sm font-medium">');
    expect(html).toContain("This is the only time you will see this token. Copy it now.");
    expect(html).toContain("Paste it into the device that will save with it. Anyone who has it can add items to your library, but cannot read anything.");
    expect(html).toContain("Copy token</button>");
    expect(html).toContain(">Done</button>");
    expect(html).not.toContain("alertdialog");
  });

  it("never puts the token in a live region or the description, in any copy state", () => {
    for (const change of [{}, { copy: "copied" as const, copied: true, presses: 1 }, { copy: "failed" as const, presses: 1 }]) {
      const html = render(reveal(change));
      expect(spoken(html)).not.toContain(TOKEN);
      expect(spoken(html)).not.toContain(TOKEN.slice(4, 20));
      expect(spoken(html)).toContain("This is the only time you will see this token.");
    }
  });

  it("says a copy worked politely, and a failed copy as an alert", () => {
    const worked = render(reveal({ copy: "copied", copied: true, presses: 1 }));
    // The line fades in as it appears, as "Saved." does (look A's moment 14), inside the region that stays.
    expect(worked).toMatch(/<p role="status" class="empty:hidden"><span data-fade-in="true" class="flex items-start gap-2"><span class="flex min-h-\[1lh\] shrink-0 items-center"><svg[\s\S]*?<\/svg><\/span><span>Copied. Paste it into your device now.<\/span><\/span><\/p>/);
    const failed = render(reveal({ copy: "failed", presses: 1 }));
    expect(failed).toMatch(/<div role="alert" class="empty:hidden"><p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">[\s\S]*Couldn&#x27;t copy. Press and hold the token to select it, then copy it yourself.<\/span>/);
    // A second press says it again: the words change by a no-break space nobody sees or hears.
    expect(render(reveal({ copy: "copied", copied: true, presses: 2 }))).toContain("Copied. Paste it into your device now. ");
  });

  it("leave without copying: an alert dialog described by its paragraph, with no token in it", () => {
    const leaving = run(reveal(), { type: "done" });
    const html = render(leaving);
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('aria-describedby="token-leave-text"');
    expect(html).toContain(">Leave without copying?</h2>");
    expect(html).toContain("This token will not be shown again. If you have not copied it, no device can use it and you will need to create a new one.");
    expect(html).toContain(">Back to the token</button>");
    expect(html).toContain(">Leave without copying</button>");
    expect(html).not.toContain('aria-label="Close"');
    expect(html).not.toContain(TOKEN);
  });

  it("is gone from the markup once the sheet has closed, by every way out, and the new row reads Never used", () => {
    const outs = [run(reveal(), { type: "done" }, { type: "leave" }), run(reveal(), { type: "copied", ok: true }, { type: "done" })];
    for (const state of outs) {
      const html = render(state);
      expect(html).not.toContain(TOKEN);
      expect(html).not.toContain(TOKEN.slice(4, 20));
      expect(html).toContain("<bdi>New phone</bdi>");
      expect(html).toContain("Never used");
    }
  });
});

describe("the revoke confirmation", () => {
  const confirm = (change: Partial<Extract<Sheet, { step: "revoke" }>> = {}) => withSheet([USED], { step: "revoke", id: USED.id, error: null, busy: false, ...change });

  it("is an alert dialog with the label, the paragraph, Revoke token and Cancel", () => {
    const html = render(confirm());
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('aria-describedby="token-revoke-text"');
    expect(html).toContain(">Revoke this token?</h2>");
    expect(html).toContain('<p class="mt-3 line-clamp-2 text-body font-medium wrap-anywhere"><bdi>iPhone Shortcut</bdi></p>');
    expect(html).toContain("The device using it will stop being able to save, starting now. Items it has already saved stay in your library. A revoked token cannot be turned back on.");
    expect(html).toMatch(/<button type="button" class="[^"]*bg-danger[^"]*text-background[^"]*">Revoke token<\/button>/);
    expect(html).toContain('id="token-cancel"');
    expect(html).toContain(">Cancel</button>");
  });

  it("while working: Revoking…, both buttons and the close button inert", () => {
    const html = render(confirm({ busy: true }));
    expect(html).toContain(">Revoking…</button>");
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(3);
  });

  it("could not revoke: says the token is still active", () => {
    const html = render(confirm({ error: "failed" }));
    expect(html).toContain("Couldn&#x27;t revoke the token. It is still active. Check your connection and try again.");
  });

  it("signed out: the message and Sign in again", () => {
    expect(render(confirm({ error: "signed_out" }))).toContain('href="/sign-in"');
  });

  it("after revoking: the row is revoked, with no button, and Token revoked. is announced", () => {
    const html = render(run(confirm(), { type: "revoked", id: USED.id, at: "2026-12-05T11:59:00Z" }));
    expect(html).toContain('<p role="status" class="sr-only">Token revoked.</p>');
    expect(html).toContain('Revoked <time dateTime="2026-12-05T11:59:00Z">5 Dec 2026</time>');
    expect(html).not.toContain(">Revoke<");
    expect(html).toContain("Create a token</button>");
  });
});

describe("the out-of-date notice", () => {
  it("replaces the whole screen, the sheet and any token in it", () => {
    const state = withSheet([USED], { step: "reveal", id: USED.id, token: TOKEN, copy: "none", copied: false, presses: 0 });
    const html = render(state, { stale: true });
    expect(html).toContain("This tab is out of date");
    expect(html).toContain(">Reload</button>");
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain("iPhone Shortcut");
    expect(html).not.toContain("owner@example.com");
    expect(html).not.toContain("Capture tokens");
  });
});

describe("a hostile label", () => {
  const HOSTILE = [
    '<script>alert("x")</script>',
    '<img src=x onerror="alert(1)">',
    '"><svg onload=alert(1)>',
    '" class="fixed inset-0" onclick="alert(1)" x="',
    "' onmouseover='alert(1)",
    '<a href="javascript:alert(1)">click</a>',
    "</bdi></p></li></ul><form action=//evil.example><input name=x></form>",
    "{{constructor.constructor('alert(1)')()}}",
    "Revoke iPhone Shortcut",
  ];

  it.each(HOSTILE)("is drawn as text in bdi, in the list and in the confirmation, and in no attribute: %s", (label) => {
    const hostile = token(7, { label });
    for (const state of [initialTokenScreen([hostile, REVOKED]), withSheet([hostile], { step: "revoke", id: hostile.id, error: null, busy: false })]) {
      const html = render(state);
      expect(html).toContain(`<bdi>${escaped(label)}</bdi>`);
      expectTextOnly(html, escaped(label));
      expectTextOnly(html, label);
      // Never read out by a live region either.
      expect(spoken(html)).not.toContain(escaped(label));
    }
  });
});

describe("the What's sent to an AI provider section", () => {
  // Its heading as the page's markup has it (USE-322; "New items" until then).
  const HEADING = ">What&#x27;s sent to an AI provider</h2>";
  // Line 2 under the switch (USE-54, pointing to "Analyze this" since USE-61), as the page's markup has it.
  const NOTE_LINE =
    "Turning this on also stops items that are still waiting, including the rest of an import in progress. Turning it off later doesn&#x27;t analyze them: use “Analyze this” on an item&#x27;s page for that. While it&#x27;s on, “Try again” and “Analyze this” are paused.";
  const skipAi = (held: boolean | null, ...actions: SkipAiAction[]) => actions.reduce(skipAiReducer, initialSkipAiSection(held));
  const section = (html: string) => html.match(/<section aria-labelledby="new-items-heading"[\s\S]*?<\/section>/)?.[0] ?? "";
  const toggle = (html: string) => html.match(/<input id="setting-skip-ai"[^>]*>/)?.[0] ?? "";
  // The words hold the block's height, hidden from sight and from a screen reader. How high that is, is measured in tests/built/dont-analyze-block.test.ts.
  const EMPTY_BLOCK = '<div aria-hidden="true" class="flex min-h-14 justify-between gap-x-4 rounded-control bg-sunken p-[16px] flex-wrap-reverse items-end gap-y-3"><span class="invisible ';

  it("comes first, under the page heading, then Save from other apps, Capture tokens and Account, each under a hairline 40px below the last", () => {
    for (const html of [render(initialTokenScreen([])), withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)))]) {
      const order = ["<h1", HEADING, ">Save from other apps</h2>", ">Capture tokens</h2>", ">Account</h2>"].map((text) => html.indexOf(text));
      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((x, y) => x - y)).toEqual(order);
      expect(section(html)).toMatch(/^<section aria-labelledby="new-items-heading"[^>]* class="mt-6">/);
      expect(html).toMatch(/<section id="save-from-other-apps" aria-labelledby="install-heading" class="scroll-mt-4 mt-10 border-t border-border pt-6">/);
      // tabindex -1: "See your capture tokens" in the sign-out-everywhere sheet moves focus here.
      expect(html).toContain('<h2 id="tokens-heading" tabindex="-1" class="outline-none ');
      // Every section heading is one style (USE-314), and every section but this one has the hairline above it.
      const headings = [...html.matchAll(/<section([^>]*)><h2[^>]*class="([^"]*)"/g)];
      expect(headings.length).toBeGreaterThanOrEqual(7);
      for (const [n, [, section, heading]] of headings.entries()) {
        expect(heading.replace("outline-none ", "")).toBe("px-4 font-serif text-section font-medium md:px-0");
        expect(section.includes("mt-10 border-t border-border pt-6")).toBe(n > 0);
      }
      // tabindex -1: the guide's "Don't analyze new items" moves focus here (USE-107).
      expect(html).toContain('<h2 id="new-items-heading" tabindex="-1" class="outline-none ');
    }
  });

  it("ends Save from other apps with the link to the guide, drawn by the server before the device is known (USE-107)", () => {
    for (const html of [render(initialTokenScreen([])), withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)))]) {
      const install = html.match(/<section id="save-from-other-apps"[\s\S]*?<\/section>/)?.[0] ?? "";
      expect(install).toMatch(/<a class="mt-3 inline-flex items-center [^"]*text-accent[^"]*" href="\/guide">All the ways to save<\/a><\/div><\/section>$/);
      expect(install).not.toContain("underline");
    }
  });

  it("is off by default: the label, both helper lines, and helper 1 as the description", () => {
    const html = section(render(initialTokenScreen([])));
    expect(html).toContain("Don&#x27;t analyze new items");
    expect(html).toContain('<span id="setting-skip-ai-helper" class="text-meta text-muted">New items are never sent to an AI provider, and search finds them only by their link, your note and any title the sharing app sent.</span>');
    expect(html).toContain(NOTE_LINE);
    expect(toggle(html)).toContain('aria-describedby="setting-skip-ai-helper"');
    expect(toggle(html)).toContain('role="switch"');
    expect(toggle(html)).not.toContain("checked");
    expect(html).not.toContain("aria-busy");
  });

  it("never says or suggests that searches are private", () => {
    const html = section(render(initialTokenScreen([]), { skipAi: initialSkipAiSection(true) }));
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/search(es|ing)? (is|are) (private|never sent)/i);
  });

  describe("the line about searching", () => {
    const LINE = "This doesn&#x27;t cover searching: what you type in the search box is sent to the AI provider to find items by meaning.";
    const PARAGRAPH = `<p class="mt-2 px-4 text-meta text-muted md:px-0">${LINE}</p>`;

    it.each([
      ["off", skipAi(false)],
      ["on", skipAi(true)],
      ["saving", skipAi(false, { type: "change_start", value: true })],
      ["could not be saved", skipAi(false, { type: "change_start", value: true }, { type: "change_failed", error: "failed" })],
      ["could not be read", skipAi(null)],
      ["being read again", skipAi(null, { type: "load_start" })],
    ])("is shown word for word, in the section below the row, when an embedding model is set and the setting is %s", (_, state) => {
      const html = section(render(initialTokenScreen([]), { skipAi: state, searchSendsQueries: true }));
      expect(html).toContain(PARAGRAPH);
      // Part of the section, read in order after the row: never a live region, never hidden from a screen reader.
      expect(html).toContain(HEADING);
      expect(html.indexOf(PARAGRAPH)).toBeGreaterThan(html.indexOf(HEADING));
      expect(html.indexOf(PARAGRAPH)).toBeLessThan(html.indexOf('<p role="status" class="sr-only">'));
      if (state.held !== null) expect(html.indexOf(PARAGRAPH)).toBeGreaterThan(html.indexOf('<div role="alert" class="mt-2 empty:hidden">'));
      // Read where it stands, not added to the switch's description: the exact paragraph above has no role and no id.
      if (toggle(html)) expect(toggle(html)).toContain('aria-describedby="setting-skip-ai-helper"');
      expect(html.match(/cover searching/g)).toHaveLength(1);
    });

    it.each([
      ["off", skipAi(false)],
      ["on", skipAi(true)],
      ["could not be read", skipAi(null)],
    ])("is not shown when no embedding model is set and the setting is %s", (_, state) => {
      const html = render(initialTokenScreen([]), { skipAi: state, searchSendsQueries: false });
      expect(html).not.toContain("cover searching");
      expect(html).not.toContain("search box");
    });

    it("is not drawn while the page is still being read", () => {
      expect(renderToStaticMarkup(createElement(SettingsLoading))).not.toContain("cover searching");
    });
  });

  it("puts the switch on its block, with the could-not-save error and the line about searching outside it (USE-322)", () => {
    const failed = skipAi(false, { type: "change_start", value: true }, { type: "change_failed", error: "failed" });
    const html = section(render(initialTokenScreen([]), { skipAi: failed, searchSendsQueries: true }));
    const blocks = html.match(/<label for="setting-skip-ai"[\s\S]*?<\/label>/g) ?? [];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatch(/^<label for="setting-skip-ai" class="[^"]*\brounded-control bg-sunken p-\[16px\]/);
    expect(blocks[0]).toContain(NOTE_LINE);
    for (const outside of ["change this setting", "cover searching"]) {
      expect(blocks[0]).not.toContain(outside);
      expect(html.indexOf(outside)).toBeGreaterThan(html.indexOf("</label>"));
    }
    // Could not be read: no block at all.
    expect(section(render(initialTokenScreen([]), { skipAi: skipAi(null) }))).not.toContain("bg-sunken p-");
  });

  it("is on when the server holds on", () => {
    expect(toggle(section(render(initialTokenScreen([]), { skipAi: initialSkipAiSection(true) })))).toContain('checked=""');
  });

  it("while saving: the switch where it was moved, the row busy, line 2 Saving…, nothing announced yet", () => {
    const html = section(render(initialTokenScreen([]), { skipAi: skipAi(false, { type: "change_start", value: true }) }));
    expect(toggle(html)).toContain('checked=""');
    expect(toggle(html)).toContain('aria-disabled="true"');
    // Still focusable: not `disabled`.
    expect(toggle(html)).not.toMatch(/ disabled=/);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Saving…");
    // Line 2 is there only to hold its room: not drawn, and not read out (USE-322).
    expect(html.split(NOTE_LINE)).toHaveLength(2);
    expect(html).toContain(`<span aria-hidden="true" class="invisible col-start-1 row-start-1">${NOTE_LINE}</span>`);
    expect(html).not.toContain("Setting saved.");
  });

  it("ignores another press while saving", () => {
    const saving = skipAi(false, { type: "change_start", value: true });
    expect(skipAiReducer(saving, { type: "change_start", value: false })).toBe(saving);
  });

  it("saved: line 2 returns, the switch shows the server's value, and Setting saved. is announced politely", () => {
    const html = section(render(initialTokenScreen([]), { skipAi: skipAi(false, { type: "change_start", value: true }, { type: "changed", value: true }) }));
    expect(toggle(html)).toContain('checked=""');
    expect(html).toContain(NOTE_LINE);
    expect(html).toContain('<p role="status" class="sr-only">Setting saved.</p>');
    expect(html).not.toContain("aria-busy");
  });

  it.each([
    [false, true, "It is still off."],
    [true, false, "It is still on."],
  ])("could not save from %s to %s: the switch moves back, and the alert says which way it still is", (from, to, still) => {
    const html = section(render(initialTokenScreen([]), { skipAi: skipAi(from, { type: "change_start", value: to }, { type: "change_failed", error: "failed" }) }));
    expect(toggle(html).includes('checked=""')).toBe(from);
    expect(html).toMatch(new RegExp(`<div role="alert" class="mt-2 empty:hidden">[\\s\\S]*Couldn&#x27;t change this setting. ${still} Check your connection and try again.`));
    expect(html).toContain(NOTE_LINE);
  });

  it("signed out while changing: the message and Sign in again, and the switch back where it was", () => {
    const html = section(render(initialTokenScreen([]), { skipAi: skipAi(false, { type: "change_start", value: true }, { type: "change_failed", error: "signed_out" }) }));
    expect(toggle(html)).not.toContain("checked");
    expect(html).toContain("You&#x27;ve been signed out. Sign in again to continue.");
    expect(html).toContain('href="/sign-in"');
  });

  it("could not load: no switch at all, never one drawn as off, and Try again with its own name", () => {
    const html = section(render(initialTokenScreen([]), { skipAi: initialSkipAiSection(null) }));
    expect(toggle(html)).toBe("");
    // Not an alert: what the page came with isn't said, and an answer to "Try again" is said later (USE-392).
    expect(html).toMatch(/<div class="mt-4 px-4 md:px-0"><p data-fade-in="true" class="flex items-start gap-2 text-label text-danger">[\s\S]*Couldn&#x27;t load this setting. Check your connection and try again./);
    expect(html).toContain('Try again<span class="sr-only"> loading this setting</span></button>');
  });

  it("loading again: the block with nothing drawn in it, still no switch", () => {
    const html = section(render(initialTokenScreen([]), { skipAi: skipAi(null, { type: "load_start" }) }));
    expect(toggle(html)).toBe("");
    expect(html).toContain(EMPTY_BLOCK);
    // The button is gone; the hidden words name another "Try again".
    expect(html).not.toContain("<button");
  });

  it("cannot be changed while it is not known", () => {
    const unknown = initialSkipAiSection(null);
    expect(skipAiReducer(unknown, { type: "change_start", value: true })).toBe(unknown);
  });

  it("loading the page: the section heading and the block with nothing drawn in it", () => {
    const html = withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)));
    expect(section(html)).toContain(HEADING);
    expect(section(html)).toContain(EMPTY_BLOCK);
    expect(html).not.toContain('id="setting-skip-ai"');
  });

  it("is gone with the rest when the tab is out of date", () => {
    const drawn = (stale: boolean) => render(initialTokenScreen([]), { stale, skipAi: initialSkipAiSection(true) });
    expect(drawn(false)).toContain(HEADING);
    expect(drawn(true)).not.toContain(HEADING);
    expect(drawn(true)).not.toContain("new-items-heading");
  });
});

// USE-105, docs/DESIGN.md "Delete your account", section 1.
describe("delete account", () => {
  const account = (html: string) => html.match(/<section aria-labelledby="account-heading"[\s\S]*?<\/section>/)?.[0] ?? "";
  const PARAGRAPH = "Delete your account and everything in it. You can download a copy first.";

  it.each([
    ["loaded", () => render(initialTokenScreen([USED]))],
    ["loading", () => withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)))],
    ["with the tokens and the authenticator app unread", () => render(initialTokenScreen(null), { secondStep: null })],
  ])("is last on the page when %s: the paragraph, then an outlined danger link to its page, with a hidden trash icon", (_state, draw) => {
    const html = draw();
    const section = account(html);
    const everywhere = section.indexOf("Sign out everywhere");
    const paragraph = section.indexOf(`<p class="mt-8 px-4 text-body-sm text-muted md:px-0">${PARAGRAPH}</p>`);
    expect(everywhere).toBeGreaterThan(0);
    expect(paragraph).toBeGreaterThan(everywhere);
    const link = section.match(/<a [^>]*href="\/delete-account"[^>]*>([\s\S]*?)<\/a>/);
    expect(link).not.toBeNull();
    expect(section.indexOf(link![0])).toBeGreaterThan(paragraph);
    expect(link![0]).toContain("text-danger");
    expect(link![0]).toContain("border-border-strong");
    expect(link![0]).toContain("w-fit");
    expect(link![1]).toMatch(/^<svg[^>]*aria-hidden="true"[\s\S]*<\/svg>Delete account$/);
    // The last control in the section, and its name is unique on the page.
    expect(section.slice(section.indexOf(link![0]) + link![0].length)).not.toMatch(/<(a|button|input)\b/);
    expect(html.match(/>Delete account</g)).toHaveLength(1);
  });

  it("is gone with everything else when the tab is out of date", () => {
    expect(render(initialTokenScreen([USED]), { stale: true })).not.toContain("/delete-account");
  });
});

// USE-110: the shared review account sees a line, drawn as the token limit
// line is, in place of each control the database refuses it (docs/DESIGN.md
// "Review account", section 2): no id, no focus and not a live region.
describe("the shared review account", () => {
  const review = (state = initialTokenScreen([])) => render(state, { reviewAccount: true });
  const literal = (text: string) => escaped(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const line = (text: string, classes = '[^"]*') => new RegExp(`<p class="flex items-start gap-2 text-body-sm ${classes}"><span class="flex min-h-\\[1lh\\] shrink-0 items-center"><svg[^>]*aria-hidden="true"[\\s\\S]*?</svg></span><span>${literal(text)}</span></p>`);
  const at = (html: string, text: string) => html.indexOf(escaped(text));

  it("has the tokens line 16px below the intro, in place of Create a token, and no empty text asking it to create one", () => {
    const html = review();
    expect(html).toMatch(line(REVIEW_TOKENS_LINE, "mt-4"));
    expect(at(html, REVIEW_TOKENS_LINE)).toBeGreaterThan(html.indexOf("Items saved with a token count"));
    expect(html).not.toContain("Create a token");
    expect(html).not.toContain("No tokens yet.");
    expect(html).not.toContain('id="token-limit"');
  });

  it("has the line in place of the limit line too, and still lists the tokens it has below it", () => {
    const ten = Array.from({ length: 10 }, (_, n) => token(n + 10));
    const html = review(initialTokenScreen([...ten, REVOKED]));
    expect(html).toMatch(line(REVIEW_TOKENS_LINE, "mt-4"));
    expect(html).not.toContain('id="token-limit"');
    expect(html.indexOf("device 10")).toBeGreaterThan(at(html, REVIEW_TOKENS_LINE));
    expect(html).toContain("Old phone");
  });

  it("keeps the line in place of the button when the tokens couldn't be read, with the error and Try again below it", () => {
    const html = review(initialTokenScreen(null));
    expect(html).toMatch(line(REVIEW_TOKENS_LINE, "mt-4"));
    expect(html.indexOf("Couldn&#x27;t load your tokens.")).toBeGreaterThan(at(html, REVIEW_TOKENS_LINE));
    expect(html).not.toContain("Create a token");
  });

  it("has the authenticator line 16px below the off paragraph, in place of Turn on", () => {
    const html = review();
    expect(html).toMatch(line(REVIEW_AUTHENTICATOR_LINE, "mt-4"));
    expect(at(html, REVIEW_AUTHENTICATOR_LINE)).toBeGreaterThan(html.indexOf("When it&#x27;s on, signing in also asks"));
    expect(html).not.toContain("Turn on<span");
    expect(html).not.toContain('id="second-step-opener"');
  });

  it("has the delete line 32px below Sign out everywhere, last on the page, in place of the paragraph and the link", () => {
    const html = review();
    expect(html).toMatch(line(REVIEW_ACCOUNT_LINE, "mt-8 px-4 md:px-0"));
    expect(at(html, REVIEW_ACCOUNT_LINE)).toBeGreaterThan(html.lastIndexOf("Sign out everywhere"));
    expect(html).not.toContain("/delete-account");
    expect(html).not.toContain("Delete your account and everything in it.");
  });

  it("uses the owner's approved words, never names Google or Play, and never says them aloud", () => {
    expect(REVIEW_TOKENS_LINE).toBe("Capture tokens are turned off for this shared review account. With any other account, you can create them here.");
    expect(REVIEW_AUTHENTICATOR_LINE).toBe("The authenticator app can't be turned on for this shared review account. With any other account, you can turn it on here.");
    expect(REVIEW_ACCOUNT_LINE).toBe("This shared review account can't be deleted. With any other account, you can delete it here.");
    expect(REVIEW_TOKENS_TEXT).toBe("Couldn't create the token: capture tokens are turned off for this shared review account.");
    for (const text of [REVIEW_TOKENS_LINE, REVIEW_AUTHENTICATOR_LINE, REVIEW_ACCOUNT_LINE, REVIEW_TOKENS_TEXT]) expect(text).not.toMatch(/google|play/i);
    const html = review();
    expect(spoken(html)).not.toContain("review account");
    // Nothing takes focus or is announced.
    expect(html).not.toMatch(/<p[^>]*(tabindex|role|aria-live)[^>]*>(?:<svg[\s\S]*?<\/svg>)?<span>[^<]*shared review account/);
  });

  it("keeps sign-in's other controls: Sign out and Sign out everywhere", () => {
    const html = review();
    expect(html).toContain("Sign out everywhere");
    expect(html).toMatch(/>Sign out<\/button>/);
  });

  it("is not drawn for any other account: every control is there", () => {
    const html = render(initialTokenScreen([]));
    for (const text of [REVIEW_TOKENS_LINE, REVIEW_AUTHENTICATOR_LINE, REVIEW_ACCOUNT_LINE]) expect(html).not.toContain(escaped(text));
    expect(html).toContain("Create a token</button>");
    expect(html).toContain('id="second-step-opener"');
    expect(html).toContain('href="/delete-account"');
  });
});

describe("the policy links footer (USE-169)", () => {
  const PRIVACY = "https://example.com/privacy";
  const TERMS = "https://example.com/terms";
  const HAIRLINE = '<div class="mt-10 border-t border-border"><p class="flex flex-wrap gap-x-4 mt-2 px-4 md:px-0">';
  const loading = (policyLinks?: PolicyLinks) => withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading, { policyLinks })));
  const STATES = [
    ["loaded", (policyLinks?: PolicyLinks) => render(initialTokenScreen([USED]), { policyLinks })],
    ["loading", loading],
    ["with the tokens and the authenticator app unread", (policyLinks?: PolicyLinks) => render(initialTokenScreen(null), { secondStep: null, policyLinks })],
  ] as const;
  /** What follows the account section. */
  const after = (html: string) => html.slice(html.indexOf("</section>", html.indexOf('aria-labelledby="account-heading"')) + "</section>".length);
  const names = (html: string) => [...html.matchAll(/<a [^>]*>([\s\S]*?)<\/a>/g)].map((match) => match[1].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, ""));

  it.each(STATES)("follows Delete account, after a hairline, when %s: the privacy policy, then the terms, last on the page", (_state, draw) => {
    const html = draw({ privacyUrl: PRIVACY, termsUrl: TERMS });
    const footer = after(html);
    expect(footer.startsWith(HAIRLINE)).toBe(true);
    expect(names(footer)).toEqual(["Privacy policy (opens in a new tab)", "Terms of use (opens in a new tab)"]);
    expect(footer).toContain(`href="${PRIVACY}" target="_blank" rel="noopener noreferrer"`);
    expect(footer).toContain(`href="${TERMS}" target="_blank" rel="noopener noreferrer"`);
    expect(footer).toContain("text-muted");
    expect(footer).not.toContain("text-accent");
    // No heading or landmark label, and the two links are the last controls on the page.
    expect(footer).not.toMatch(/<h[1-6]|aria-label|<footer|<nav/);
    expect(html.indexOf(">Delete account<")).toBeLessThan(html.indexOf(HAIRLINE));
    expect(footer.slice(footer.lastIndexOf("</a>"))).not.toMatch(/<(a|button|input)\b/);
    // Never the public deletion page.
    expect(html).not.toContain("usetuckaway.com/delete-account");
  });

  it.each(STATES)("shows only the privacy policy, after its hairline, when only its address is set, when %s", (_state, draw) => {
    const footer = after(draw({ privacyUrl: PRIVACY, termsUrl: null }));
    expect(footer.startsWith(HAIRLINE)).toBe(true);
    expect(names(footer)).toEqual(["Privacy policy (opens in a new tab)"]);
  });

  it.each(STATES)("shows only the terms, after their hairline, when only their address is set, when %s", (_state, draw) => {
    const footer = after(draw({ privacyUrl: null, termsUrl: TERMS }));
    expect(footer.startsWith(HAIRLINE)).toBe(true);
    expect(names(footer)).toEqual(["Terms of use (opens in a new tab)"]);
  });

  it.each(STATES)("has no hairline, no line and no link when neither is set, when %s: Delete account stays last", (_state, draw) => {
    for (const html of [draw({ privacyUrl: null, termsUrl: null }), draw()]) {
      expect(html).not.toContain('<div class="mt-10 border-t border-border">');
      expect(html).not.toContain("gap-x-4 mt-2");
      expect(html).not.toContain("Privacy policy");
      expect(html).not.toContain("Terms of use");
      expect(after(html)).not.toMatch(/<(a|button|input)\b/);
    }
  });

  it("is gone with everything else when the tab is out of date", () => {
    const html = render(initialTokenScreen([USED]), { stale: true, policyLinks: { privacyUrl: PRIVACY, termsUrl: TERMS } });
    expect(html).not.toContain(PRIVACY);
    expect(html).not.toContain(TERMS);
  });
});

describe("sign out everywhere", () => {
  const PARAGRAPH = "Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need a new code from your email.";
  const NOTHING_CHANGED = "Nothing changed: you&#x27;re still signed in on every device.";
  const account = (html: string) => html.match(/<section aria-labelledby="account-heading"[\s\S]*?<\/section>/)?.[0] ?? "";
  /** The sheet's own content, between its dialog tags. */
  const sheet = (html: string) => html.match(/<dialog role="alertdialog"[\s\S]*?<\/dialog>/)?.[0] ?? "";
  const open = (options: { tokens?: TokenSummary[] | null; busy?: boolean; problem?: Everywhere["problem"]; importOnDevice?: boolean } = {}) =>
    sheet(render(initialTokenScreen(options.tokens === undefined ? [USED, NEVER, REVOKED] : options.tokens), { everywhere: { open: true, busy: options.busy, problem: options.problem }, importOnDevice: options.importOnDevice }));

  it("sits under the unchanged account row: the paragraph, then an outlined button as wide as its label, not red", () => {
    const html = account(render(initialTokenScreen([USED])));
    const signOut = html.indexOf(">Sign out</button>");
    const paragraph = html.indexOf(PARAGRAPH);
    const button = html.indexOf(">Sign out everywhere</button>");
    expect(signOut).toBeGreaterThan(0);
    expect(paragraph).toBeGreaterThan(signOut);
    expect(button).toBeGreaterThan(paragraph);
    expect(html).toContain(`<p class="mt-6 px-4 text-body-sm text-muted md:px-0">${PARAGRAPH}</p>`);
    const tag = html.match(/<button[^>]*>Sign out everywhere<\/button>/)?.[0] ?? "";
    expect(tag).toContain("border-border-strong");
    expect(tag).toContain("text-accent");
    expect(tag).toContain("w-auto!");
    expect(tag).not.toContain("danger");
    // Closed: the dialog is drawn empty, with no role and no name.
    expect(html).toMatch(/<dialog class="[^"]*"><\/dialog>/);
  });

  it("confirms once: heading, paragraph, the three lines with the live token count, the token link, danger button and Cancel", () => {
    const html = open({ importOnDevice: true });
    expect(html).toContain(">Sign out everywhere?</h2>");
    // At 200% text the heading wraps, breaking its long word if need be, so the close button stays inside the sheet.
    const row = html.match(/<div class="([^"]*)"><h2 id="[^"]+" class="min-w-0 font-serif text-heading font-medium hyphens-auto \[hyphenate-limit-chars:8_4_4\] wrap-break-word">Sign out everywhere\?<\/h2>/);
    expect(row?.[1].replaceAll("&gt;", ">").replaceAll("&amp;", "&")).toBe(`${SHEET_HEADER} gap-3`);
    // Indented with the token line's text when it wraps, not centred.
    expect(html).toMatch(/<button type="button" class="[^"]* text-left underline underline-offset-2">See your capture tokens<\/button>/);
    expect(html).toContain("Every browser and the installed app, this one included, will need a new code from your email to get back in.");
    expect(html).toContain("Other devices are signed out the next time they load anything. What is already on their screen stays until then.");
    // Two live tokens; the revoked one is not counted.
    expect(html).toContain("Your 2 active capture tokens keep working. Revoke any you don&#x27;t recognize.");
    expect(html).toContain("See your capture tokens</button>");
    expect(html).toContain("The import running on this device stops. Items it already saved stay.");
    expect(html).toMatch(/<button type="button" class="min-h-\[3\.25rem\][^"]*bg-danger[^"]*">Sign out everywhere<\/button>/);
    expect(html).toContain(">Cancel</button>");
    expect(html).toContain('aria-label="Close"');
    // No token label anywhere in the sheet.
    for (const label of ["iPhone Shortcut", "iPad", "Old phone"]) expect(html).not.toContain(label);
  });

  it("is described by the paragraph and the lines that show, not by the token link", () => {
    const html = open({ importOnDevice: true });
    const ids = html.match(/aria-describedby="([^"]+)"/)?.[1].split(" ") ?? [];
    expect(ids).toHaveLength(4);
    const described = ids.map((id) => html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</p>`))?.[1] ?? "").join(" ");
    expect(described).toContain("this one included");
    expect(described).toContain("the next time they load anything");
    expect(described).toContain("active capture tokens keep working");
    expect(described).toContain("The import running on this device stops");
    expect(described).not.toContain("See your capture tokens");
    expect(open().match(/aria-describedby="([^"]+)"/)?.[1].split(" ")).toHaveLength(3);
  });

  it("words the token line for one token, none, and a list that could not be read", () => {
    expect(open({ tokens: [USED] })).toContain("Your 1 active capture token keeps working. Revoke it if you don&#x27;t recognize it.");
    const none = open({ tokens: [REVOKED] });
    expect(none).toContain("You have no active capture tokens.");
    expect(none).not.toContain("See your capture tokens");
    const unread = open({ tokens: null });
    expect(unread).toContain("Capture tokens keep working. Revoke any you don&#x27;t recognize.");
    expect(unread).toContain("See your capture tokens</button>");
  });

  it("leaves out the import line when no import is on this device", () => {
    expect(open({ importOnDevice: false })).not.toContain("The import running on this device stops");
  });

  it("while working: Signing out…, and nothing in the sheet can be pressed", () => {
    const html = open({ busy: true });
    expect(html).toContain(">Signing out…</button>");
    expect(html).not.toContain(">Sign out everywhere</button>");
    const disabled = [...html.matchAll(/<button[^>]*aria-disabled="true"[^>]*>/g)];
    // Close, the token link, the danger button and Cancel.
    expect(disabled).toHaveLength(4);
    expect(html).not.toMatch(/<button[^>]* disabled=""/);
  });

  it.each([
    ["offline", "Check your connection and try again."],
    ["server_error", "Something went wrong on our side. Try again."],
  ] as const)("on a failure (%s) says nothing changed, in the alert, and the button is the retry", (problem, ending) => {
    const html = open({ problem });
    const alert = html.match(/<div role="alert"[^>]*>([\s\S]*?)<\/div><button/)?.[1] ?? "";
    expect(alert).toContain(`Couldn&#x27;t sign out everywhere. ${NOTHING_CHANGED} ${ending}`);
    expect(alert).toMatch(/<svg/);
    expect(html).toContain(">Sign out everywhere</button>");
  });

  it("when this browser was already signed out: says no other device was, with Sign in again, and the sheet stays", () => {
    const html = open({ problem: "signed_out" });
    expect(html).toContain("You&#x27;ve been signed out here, so no other device was signed out. Sign in again, then sign out everywhere.");
    expect(html).toContain('<a href="/sign-in"');
    expect(html).toContain(">Sign in again</a>");
    expect(html).not.toContain("Signed out on every device");
  });

  it("is gone with the rest when the tab is out of date", () => {
    expect(render(initialTokenScreen([USED]), { stale: true, everywhere: { open: true } })).not.toContain("Sign out everywhere");
  });

  it("loading the page: the paragraph, and a sunken 52 by 192px stand-in instead of a button that cannot work yet", () => {
    const html = account(withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading))));
    // USE-49: whether the authenticator app is on is not known yet, so the paragraph promises neither.
    expect(html).toContain("Lost a phone or laptop? Sign out everywhere ends every session, this one included. Each device will need to sign in again.");
    expect(html).not.toContain(PARAGRAPH);
    expect(html).toContain('<div aria-hidden="true" class="mx-4 mt-3 h-[3.25rem] w-48 max-w-[calc(100%-2rem)] rounded-control bg-sunken md:mx-0 md:max-w-full"></div>');
    expect(html).not.toContain(">Sign out everywhere</button>");
    expect(html).toContain(">Sign out</button>");
  });
});

describe("the limits section (USE-102)", () => {
  it("comes after Export and before the capture tokens, with the intro and both rows", () => {
    const html = render(initialTokenScreen([]));
    const at = (text: string) => html.indexOf(text);
    expect(at(">Export</h2>")).toBeLessThan(at(">Limits</h2>"));
    expect(at(">Limits</h2>")).toBeLessThan(at(">Capture tokens</h2>"));
    expect(html).toContain("Every account on this Tuckaway has the same limits.");
    expect(html).toContain('<dt class="text-body-sm text-muted">Items</dt><dd class="font-sans text-body font-medium text-foreground tabular-nums">312 of 500</dd>');
    expect(html).toContain('<dt class="text-body-sm text-muted">New items today</dt><dd class="font-sans text-body font-medium text-foreground tabular-nums">12 of 50</dd>');
  });

  it("renders the count line up to 'since.' on the server, leaving the time to the browser", () => {
    const html = render(initialTokenScreen([]));
    expect(html).toContain(">New items today counts everything saved, imported or added with a token, including items deleted since.</p>");
    expect(html).not.toContain("The count starts again");
  });

  it("says Full and Reached in words at or over a limit, and shows the real number when over", () => {
    const html = render(initialTokenScreen([]), { limits: { ...LIMITS, items: 612, itemsToday: 50 } });
    expect(html).toContain(">Full: 612 of 500</dd>");
    expect(html).toContain(">Reached: 50 of 50</dd>");
  });

  it("leaves out the space row and its line while the space is not known", () => {
    expect(render(initialTokenScreen([]))).not.toContain("Space for images");
  });

  it("shows the space for images third, its line under the count line, and Full in a word at the limit (USE-101)", () => {
    const max = 25 * 1024 * 1024;
    const html = render(initialTokenScreen([]), { limits: { ...LIMITS, filesBytes: Math.floor(3.29 * 1024 * 1024), filesBytesMax: max } });
    expect(html).toMatch(/>New items today<\/dt>.*>Space for images<\/dt><dd[^>]*>3\.2 MB of 25 MB<\/dd>/s);
    const line = ">Space for images counts images still uploading or not yet saved. Links and notes don&#x27;t use it. Deleting an image frees its space at once.</p>";
    expect(html).toContain(line);
    expect(html.indexOf("including items deleted since.")).toBeLessThan(html.indexOf(line));
    expect(render(initialTokenScreen([]), { limits: { ...LIMITS, filesBytes: max, filesBytesMax: max } })).toContain(">Full: 25.0 MB of 25 MB</dd>");
    // When the label and the value don't fit on one line, the value drops
    // below the label, left aligned, for every row (USE-166, which replaced
    // the one-line value of the design review of PR #119).
    expect(html).not.toMatch(/<dd class="[^"]*\b(whitespace-nowrap|text-right)\b/);
    expect(html).toMatch(/<div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1[^"]*"><dt[^>]*>Space for images<\/dt><dd class="[^"]*">3\.2 MB of 25 MB<\/dd>/);
  });

  it("couldn't load: the message and Try again, never made-up numbers", () => {
    const html = render(initialTokenScreen([]), { limits: null });
    expect(html).toContain("Couldn&#x27;t load your limits. Check your connection and try again.");
    expect(html).not.toContain(" of 500");
    const section = html.slice(html.indexOf(">Limits</h2>"), html.indexOf(">Capture tokens</h2>"));
    expect(section).toContain(">Try again</button>");
  });

  it("is drawn in the loading page as stand-ins", () => {
    const html = withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)));
    expect(html).toContain(">Limits</h2>");
    expect(html).toContain("Every account on this Tuckaway has the same limits.");
    expect(html).not.toContain(" of 50");
  });
});

// USE-166: the image allowance in Settings (docs/DESIGN.md, "Image
// allowance (USE-166)", section 11): a fourth row, a line of its own, and
// home's notice when it is reached, before the reading notice.
describe("the image allowance in the limits section", () => {
  const SPACE: MyLimits = { ...LIMITS, filesBytes: 3 * 1024 * 1024, filesBytesMax: 25 * 1024 * 1024 };
  const allowance = { usedBytes: 120_400_000, budgetBytes: 300_000_000, resetsAt: "2026-12-24T05:30:00.000Z", reached: false };
  const drawn = (dataBudget: unknown, limits: MyLimits | null = SPACE, budget: unknown = null) =>
    withoutFormScript(
      renderToStaticMarkup(
        createElement(
          SaveProvider,
          { initial: INITIAL_SAVE_STATE },
          createElement(SettingsScreen, {
            owner: OWNER,
            email: "owner@example.com",
            initial: [],
            skipAiByDefault: false,
            searchSendsQueries: false,
            secondStep: { on: false, since: null },
            signedInAt: null,
            serverNow: NOW,
            limits,
            budget: budget as Parameters<typeof SettingsScreen>[0]["budget"],
            dataBudget: dataBudget as Parameters<typeof SettingsScreen>[0]["dataBudget"],
          }),
        ),
      ),
    );
  const LINE =
    "Image allowance counts each time Tuckaway loads one of your images for you to see or export, or reads one to describe it, including images deleted since. Images already on this device don&#x27;t count again.";
  const NOTICE = "Images are paused</p>";
  const VALUE = '<dd class="font-sans text-body font-medium text-foreground tabular-nums">';

  it("is the fourth row, after Space for images, about and in decimal MB, in the same list", () => {
    const html = drawn(allowance);
    expect(html).toMatch(/>Space for images<\/dt><dd[^>]*>[^<]*<\/dd><\/div><div[^>]*><dt class="text-body-sm text-muted">Image allowance<\/dt><dd[^>]*>About 120 MB of 300 MB<\/dd>/);
    expect(html.split("<dl").length - 1).toBe(1);
  });

  it.each([
    [0, false, "0 MB of 300 MB"],
    [400_000, false, "Under 1 MB of 300 MB"],
    [302_900_000, true, "Reached: about 302 MB of 300 MB"],
  ])("says %s bytes as the designer wrote it", (usedBytes, reached, value) => {
    expect(drawn({ ...allowance, usedBytes, reached })).toContain(`>Image allowance</dt>${VALUE}${value}</dd>`);
  });

  it("says Reached only on the server's word, never from the two numbers", () => {
    const html = drawn({ ...allowance, usedBytes: 400_000_000, reached: false });
    expect(html).toContain(">About 400 MB of 300 MB</dd>");
    expect(html).not.toContain(NOTICE);
  });

  it("has line 3 after the space line, up to 'don't count again.' on the server, the time left to the browser", () => {
    const html = drawn(allowance);
    expect(html).toContain(`<p class="mt-2 px-4 text-meta text-muted md:px-0">${LINE}</p>`);
    expect(html.indexOf("Deleting an image frees its space at once.")).toBeLessThan(html.indexOf(LINE));
    expect(html).not.toContain("It starts again");
  });

  it("shows home's notice when reached, 16px below line 3 and before the reading notice", () => {
    const app = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app" as const, resumesAt: "2026-12-07T00:00:00.000Z" };
    const html = drawn({ ...allowance, usedBytes: 302_000_000, reached: true }, SPACE, app);
    expect(html).toContain(NOTICE);
    expect(html).toContain(
      "Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached. Your images are kept and load again then. Saving, notes, links and search work as usual, and new images are read after that, with nothing for you to do.",
    );
    expect(html.indexOf(LINE)).toBeLessThan(html.indexOf(NOTICE));
    expect(html.indexOf(NOTICE)).toBeLessThan(html.indexOf("Reading is paused for everyone"));
    expect(html.indexOf("Reading is paused for everyone")).toBeLessThan(html.indexOf('id="tokens-heading"'));
    expect(html.slice(html.lastIndexOf('<div data-fade-in="true" class="flex items-start gap-2', html.indexOf(NOTICE)), html.indexOf(NOTICE))).toContain("gap-2 mt-4 px-4 md:px-0");
  });

  it("is left out, row, line and notice, when it could not be read, and nothing else changes", () => {
    const html = drawn(null);
    expect(html).not.toContain("Image allowance");
    expect(html).not.toContain(NOTICE);
    expect(html).toContain(">Space for images</dt>");
  });

  it("never uses the words the designer ruled out, nor the colour of an error", () => {
    const section = (html: string) => html.slice(html.indexOf('id="limits-heading"'), html.indexOf('id="tokens-heading"'));
    for (const value of [allowance, { ...allowance, usedBytes: 302_000_000, reached: true }]) {
      expect(section(drawn(value))).not.toMatch(/egress|bandwidth|billing|quota|used up|exceeded|you used|data transfer|text-danger/i);
    }
  });
});

// USE-100: the reading notice in Settings (docs/DESIGN.md, "Limits", section
// 6): home's words for off, credit, app and user, as the Limits section's
// last part, whether or not the limits could be read, and not while the
// section loads.
describe("the reading notice", () => {
  const RESUMES = "2026-12-07T00:00:00.000Z";
  const app = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app" as const, resumesAt: RESUMES };
  const drawn = (budget: unknown, limits: MyLimits | null = LIMITS) =>
    withoutFormScript(
      renderToStaticMarkup(
        createElement(
          SaveProvider,
          { initial: INITIAL_SAVE_STATE },
          createElement(SettingsScreen, {
            owner: OWNER,
            email: "owner@example.com",
            initial: [],
            skipAiByDefault: false,
            searchSendsQueries: false,
            secondStep: { on: false, since: null },
            signedInAt: null,
            serverNow: NOW,
            limits,
            budget: budget as Parameters<typeof SettingsScreen>[0]["budget"],
          }),
        ),
      ),
    );

  it("says reading is paused for everyone, with no amount, at the end of the Limits section", () => {
    const html = drawn(app);
    expect(html).toContain("Reading is paused for everyone</p>");
    expect(html).toContain(
      "Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised. What you save is kept and read after that, with nothing for you to do.",
    );
    expect(html.indexOf("Reading is paused for everyone")).toBeGreaterThan(html.indexOf('id="limits-heading"'));
    expect(html.indexOf("Reading is paused for everyone")).toBeGreaterThan(html.indexOf("New items today counts everything saved"));
    expect(html.indexOf("Reading is paused for everyone")).toBeLessThan(html.indexOf('id="tokens-heading"'));
    // Once, in the section, 16px below what comes before it.
    expect(html.split("Reading is paused for everyone").length - 1).toBe(1);
    expect(html).toMatch(/<div data-fade-in="true" class="flex items-start gap-2 mt-4 px-4 md:px-0">/);
  });

  it("still shows when the limits could not be read, after their message and Try again", () => {
    const html = drawn(app, null);
    expect(html.indexOf("Couldn&#x27;t load your limits")).toBeGreaterThan(0);
    expect(html.indexOf("Reading is paused for everyone")).toBeGreaterThan(html.indexOf(">Try again</button>", html.indexOf('id="limits-heading"')));
    expect(html.indexOf("Reading is paused for everyone")).toBeLessThan(html.indexOf('id="tokens-heading"'));
  });

  it("is not shown while the section loads", () => {
    expect(withoutFormScript(renderToStaticMarkup(createElement(SettingsLoading)))).not.toContain("Reading is");
  });

  it("shows the user's own pause, credit and off, and not the pauses of imports", () => {
    expect(drawn({ ...app, spentUsd: 0.1, paused: "user" })).toContain("Reading is paused</p>");
    expect(drawn({ ...app, paused: "credit", resumesAt: null })).toContain("this Tuckaway&#x27;s AI credit has run out.");
    expect(drawn({ ...app, paused: "off", resumesAt: null })).toContain("Reading is turned off");
    for (const paused of ["imports", "app_imports"]) expect(drawn({ ...app, paused })).not.toContain("Reading imported images");
    expect(drawn(null)).not.toContain("Reading is");
  });
});
