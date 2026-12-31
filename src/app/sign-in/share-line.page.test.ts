import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, Fragment, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCOUNT_DELETED_COOKIE, SESSION_ENDED_COOKIE } from "@/lib/auth/marker-cookies";
import { CODE_SENT_MESSAGE, INVALID_EMAIL_MESSAGE } from "@/lib/auth/sign-in-state";
import { FakeIndexedDb } from "@/lib/import/fake-indexed-db";
import { signedOutSince } from "@/lib/import/writer";
import { type FakeCache, FakeCacheStorage } from "@/lib/share/fake-caches";
import { FIRST, holdFor, keepFor, leaveNote, NOTE, pathsOf, remember, SECOND, shareOf } from "@/lib/share/fake-kept";
import { metaKey, SHARE_CACHE } from "@/lib/share/store";

import { wholeText } from "../../../tests/whole-text";

// What the three sign-in pages say of the shares this phone keeps to be saved
// later (USE-403; docs/DESIGN.md, "Shares kept on the phone, at sign-in").
// Each page is drawn as its layout draws it, after SessionSignal, with the
// real store and made-up shares. Each opening is a document of its own. That
// nothing moves is checked in a browser, in tests/built/sign-in-shares.test.ts.
//
// No page test may send a request (tests/page-setup.ts), so every case here
// also shows that a page asks no server about a share.

const auth = vi.hoisted(() => ({ requestCode: vi.fn() }));
vi.mock("@/lib/auth/request-code", () => ({ requestCode: auth.requestCode }));
vi.mock("@/lib/auth/actions", () => ({ verifyCode: vi.fn(), verifyAppCode: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/auth/sign-up-actions", () => ({ startSignUp: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, className, children }: { href: string; className?: string; children?: ReactNode }) => createElement("a", { href, className }, children),
}));
// The Google button's font is made by Next.js's compiler, which tests do not run.
vi.mock("next/font/google", () => ({ Google_Sans: () => ({ variable: "google-sans-variable", className: "google-sans" }) }));

const NOW = Date.now();
const HELD = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
const MISSING = "5fab4d3f-7e91-4ba2-9fb0-2e3f4a5b6c7d";
const EMAIL = "someone@example.com";

// The words the owner approved on 30 December 2026.
const ONE_REMOVED = "1 share kept on this phone wasn't saved, and was removed when you were signed out.";
const ONE_AGAIN = "If you still want it, share it again after you sign in.";
const THREE_REMOVED = "3 shares kept on this phone weren't saved, and were removed when you were signed out.";
const THREE_AGAIN = "If you still want them, share them again after you sign in.";
const ENDED = "You were signed out on this device.Sign in again to continue. If you didn't expect this, sign in and check your capture tokens in Settings.";
const STOPPED = "This account can't sign in.If you think this is a mistake, ask whoever runs this Tuckaway.";

const FIRST_SENTENCE = "Sign in to see what was shared.";
const SECOND_SENTENCE = "Nothing is saved until you choose Save.";
const LINE = `${FIRST_SENTENCE} ${SECOND_SENTENCE}`;
const CREATE_LINE = `Create an account to see what was shared. ${SECOND_SENTENCE}`;

let storage: FakeCacheStorage;
let cache: FakeCache;

beforeEach(async () => {
  auth.requestCode.mockReset();
  storage = new FakeCacheStorage();
  cache = await storage.open(SHARE_CACHE);
  vi.stubGlobal("caches", storage);
});

afterEach(() => {
  for (const name of [SESSION_ENDED_COOKIE, ACCOUNT_DELETED_COOKIE]) document.cookie = `${name}=; Path=/; Max-Age=0`;
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
});

type Page = "sign-in" | "app-code" | "create";
const to = (id: string) => `/share?id=${id}`;

/** Opens one of the pages in a new document, as a load or a reload does. */
async function open(page: Page, { next = "", search = "" }: { next?: string; search?: string } = {}) {
  cleanup();
  vi.resetModules();
  const query = new URLSearchParams(search);
  if (next) query.set("next", next);
  const address = `${page === "sign-in" ? "/sign-in" : `/sign-in/${page}`}${query.size > 0 ? `?${query}` : ""}`;
  window.history.replaceState(null, "", address);
  const { SessionSignal } = await import("../session-signal");
  const { SignInForm } = await import("./sign-in-form");
  const { AppCodeForm } = await import("./app-code/app-code-form");
  const { CreateAccountForm } = await import("./create/create-account-form");
  const form = {
    "sign-in": () => createElement(SignInForm, { next, google: true }),
    "app-code": () => createElement(AppCodeForm, { next, email: EMAIL, timedOut: false, contactEmail: null }),
    create: () => createElement(CreateAccountForm, { next, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy", termsVersion: "2026-12-01" }),
  }[page]();
  // Every state the page is painted in: React draws in one go, and an observer is told after each.
  const painted: { notice: string; removed: string; line: string | null }[] = [];
  const watch = new MutationObserver(() => painted.push(seen()));
  watch.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  render(createElement(Fragment, null, createElement(SessionSignal), form));
  return { address, painted };
}

/** The email step's two regions and its line about a share. */
function seen() {
  const [notice, removed] = [...document.querySelectorAll('[role="status"]')];
  return { notice: notice?.textContent ?? "", removed: removed?.textContent ?? "", line: line()?.textContent ?? null };
}

const line = () => [...document.querySelectorAll("p")].find((p) => p.textContent?.includes("to see what was shared")) ?? null;

/** Lets everything the page has begun come to its end. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Waits until this holds, however long that takes, and checks that it still does once everything has come to its end. */
async function endsWith(check: () => void) {
  await waitFor(check);
  await settled();
  check();
}

const signedOut = (value: string) => (document.cookie = `${SESSION_ENDED_COOKIE}=${value}; Path=/`);
const deletedAs = (value: string) => (document.cookie = `${ACCOUNT_DELETED_COOKIE}=${value}; Path=/`);

/** A share worker that takes a while: it does what a page asks, leaves what `then` leaves, and answers once `finish` is called. */
function slowWorker(then: () => Promise<void>) {
  let finish = () => {};
  const held = new Promise<void>((resolve) => (finish = resolve));
  const active = {
    postMessage: (_request: unknown, [port]: MessagePort[]) => {
      void held.then(then).then(() => port.postMessage(true));
    },
  };
  vi.stubGlobal("navigator", Object.assign(Object.create(window.navigator), { serviceWorker: { getRegistration: async () => ({ active }) } }));
  return { finish: () => finish() };
}

describe("the shares a sign-out removed", () => {
  it.each([
    [{ count: 1, why: "signed_out" }, "", `${ONE_REMOVED} ${ONE_AGAIN}`],
    [{ count: 3, why: "signed_out" }, "", `${THREE_REMOVED} ${THREE_AGAIN}`],
    [{ count: 1, why: "ended" }, ENDED, `${ONE_REMOVED} ${ONE_AGAIN}`],
    [{ count: 3, why: "ended" }, ENDED, `${THREE_REMOVED} ${THREE_AGAIN}`],
    [{ count: 0, why: "ended" }, ENDED, ""],
    [{ count: 1, why: "stopped" }, STOPPED, ONE_REMOVED],
    [{ count: 3, why: "stopped" }, STOPPED, THREE_REMOVED],
    [{ count: 0, why: "signed_out" }, "", ""],
  ])("are said once, with the notice in the same frame, and not after a reload: %j", async (note, notice, removed) => {
    await leaveNote(cache, note);
    const { painted } = await open("sign-in");
    await endsWith(() => {
      expect(seen()).toEqual({ notice, removed, line: null });
      expect(cache.paths()).toEqual([]);
    });
    // Never one without the other.
    for (const state of painted) expect([`${notice}|${removed}`, "|"]).toContain(`${state.notice}|${state.removed}`);

    await open("sign-in");
    await settled();
    expect(seen()).toEqual({ notice: "", removed: "", line: null });
  });

  it("go under the heading, or under the line about the share, and move no focus", async () => {
    await leaveNote(cache, { count: 1, why: "signed_out" });
    await holdFor(cache, HELD, NOW);
    await open("sign-in", { next: to(HELD) });
    const text = await screen.findByText(`${ONE_REMOVED} ${ONE_AGAIN}`);
    expect(text.className).toBe("mt-2 text-body-sm text-muted");
    expect(text.parentElement?.getAttribute("role")).toBe("status");
    expect(text.parentElement?.previousElementSibling).toBe(screen.getByText(LINE));
    expect(document.activeElement).toBe(document.body);
    // After the notice's region, so it is said after the notice.
    const [first, second] = screen.getAllByRole("status");
    expect(second).toBe(text.parentElement);
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ["deleted", "1", "Your account is deleted."],
    ["perhaps deleted", "unconfirmed", "You're signed out."],
  ])("aren't said after the account was %s, then or later", async (_what, value, words) => {
    await leaveNote(cache, { count: 2, why: "signed_out" });
    deletedAs(value);
    await open("sign-in");
    await endsWith(() => expect(seen().notice).toContain(words));
    expect(seen().removed).toBe("");
    await open("sign-in");
    await settled();
    expect(seen()).toEqual({ notice: "", removed: "", line: null });
  });

  it.each([
    ["Sign out everywhere", "signed_out=everywhere", "signed_out", "Signed out on every device.", `${ONE_REMOVED} ${ONE_AGAIN}`],
    ["a Google sign-in that was cancelled", "google=cancelled", "ended", "Google sign-in was cancelled.", `${ONE_REMOVED} ${ONE_AGAIN}`],
    ["a Google sign-in with an account that is stopped", "google=stopped", "signed_out", "This account can't sign in.", ONE_REMOVED],
    ["a Google sign-in that was cancelled, on a phone that had found its account stopped", "google=cancelled", "stopped", "Google sign-in was cancelled.", ONE_REMOVED],
  ])("are said under the notice of what the person has just done: %s", async (_what, search, why, notice, removed) => {
    await leaveNote(cache, { count: 1, why });
    await open("sign-in", { search });
    await endsWith(() => {
      expect(seen().notice.startsWith(notice)).toBe(true);
      expect(seen().removed).toBe(removed);
    });
  });

  it.each([["not JSON"], ["null"], ['{"count":2}'], ['{"count":-1,"why":"ended"}'], ['{"count":1.5,"why":"ended"}'], ['{"count":"2","why":"ended"}'], ['{"count":2,"why":"made up"}']])(
    "say nothing for a note that can't be read, and it goes: %s",
    async (stored) => {
      await leaveNote(cache, stored);
      await open("sign-in");
      await endsWith(() => expect(cache.paths()).toEqual([]));
      expect(seen()).toEqual({ notice: "", removed: "", line: null });
      // The page is still there: a blank one says nothing either.
      expect(screen.getByRole("textbox", { name: "Email" })).toBeTruthy();
    },
  );

  it.each(["sign-in", "app-code", "create"] as const)("are looked for on the %s page without making a store on a phone that has none", async (page) => {
    storage.caches.clear();
    await open(page, { next: to(HELD) });
    await settled();
    expect(await storage.keys()).toEqual([]);
  });

  it("wait in a tab that nobody looks at, and are said once it is in view", async () => {
    const inView = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await leaveNote(cache, { count: 1, why: "ended" });
    await open("sign-in");
    await settled();
    expect(pathsOf(cache)).toEqual([NOTE]);
    expect(seen()).toEqual({ notice: "", removed: "", line: null });
    // Another change that doesn't bring it into view.
    document.dispatchEvent(new Event("visibilitychange"));
    await settled();
    expect(pathsOf(cache)).toEqual([NOTE]);
    inView.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(seen()).toEqual({ notice: ENDED, removed: `${ONE_REMOVED} ${ONE_AGAIN}`, line: null }));
  });

  it.each(["app-code", "create"] as const)("aren't read by the %s page, which doesn't say them", async (page) => {
    await leaveNote(cache, { count: 1, why: "ended" });
    await open(page, { next: to(HELD) });
    await settled();
    expect(pathsOf(cache)).toEqual([NOTE]);
    expect(document.body.textContent).not.toContain("removed when you were signed out");
  });

  it("stay while the email step shows, and are gone when Change brings it back", async () => {
    await leaveNote(cache, { count: 1, why: "ended" });
    await open("sign-in");
    const user = userEvent.setup();
    await screen.findByText(`${ONE_REMOVED} ${ONE_AGAIN}`);
    auth.requestCode.mockResolvedValueOnce({ step: "email", error: INVALID_EMAIL_MESSAGE });
    await user.type(screen.getByRole("textbox", { name: "Email" }), "not an address");
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByText(wholeText(INVALID_EMAIL_MESSAGE));
    // The notice goes at the press, as before. Taking this away too would move the field it is about.
    expect(seen()).toEqual({ notice: "", removed: `${ONE_REMOVED} ${ONE_AGAIN}`, line: null });

    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByRole("textbox", { name: "10-digit code" });
    expect(document.body.textContent).not.toContain(ONE_REMOVED);
    await user.click(screen.getByRole("button", { name: "Change" }));
    await screen.findByRole("textbox", { name: "Email" });
    expect(seen()).toEqual({ notice: "", removed: "", line: null });
  });
});

// The worker that found the session over cleared this device's import records,
// but a tab that was importing can have written one since, and only a page can
// mark the time for it (USE-404; threat 106).
describe("this device's import records, once a sign-out's note is read", () => {
  let device: FakeIndexedDb;
  beforeEach(() => {
    device = new FakeIndexedDb();
    device.imports.set("made-up", { importId: "made-up" });
    vi.stubGlobal("indexedDB", device);
  });

  it.each(["signed_out", "ended", "stopped"])("are gone, and no import writes one back after: %s", async (why) => {
    const before = Date.now();
    const clear = vi.spyOn(device.imports, "clear").mockImplementation(function clear(this: Map<string, unknown>) {
      // The time comes first: a tab reads it before it writes.
      expect(signedOutSince(before)).toBe(true);
      Map.prototype.clear.call(this);
    });
    await leaveNote(cache, { count: 0, why });
    await open("sign-in");
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(device.imports.size).toBe(0);
    expect(signedOutSince(before)).toBe(true);
  });

  it.each<[string, Page, (() => Promise<unknown>) | null]>([
    ["with no note", "sign-in", null],
    ["with one that can't be read", "sign-in", () => leaveNote(cache, { count: 1, why: "made up" })],
    ["on a page that doesn't read it", "app-code", () => leaveNote(cache, { count: 1, why: "ended" })],
  ])("stay %s", async (_what, page, leave) => {
    await leave?.();
    await open(page);
    await settled();
    expect(device.imports.size).toBe(1);
    expect(signedOutSince(1)).toBe(false);
  });
});

describe("the notice above the heading", () => {
  it("shows at once with nothing kept, before the share worker has answered", async () => {
    await holdFor(cache, HELD, NOW);
    await remember(cache, FIRST);
    const worker = slowWorker(async () => {});
    signedOut("1");
    await open("sign-in", { next: to(HELD) });
    await waitFor(() => expect(seen()).toEqual({ notice: ENDED, removed: "", line: LINE }));
    expect(document.cookie).toContain(SESSION_ENDED_COOKIE);
    worker.finish();
    await waitFor(() => expect(document.cookie).not.toContain(SESSION_ENDED_COOKIE));
    await settled();
    expect(seen()).toEqual({ notice: ENDED, removed: "", line: LINE });
  });

  it("waits for the text about removed shares, and the two show in one frame", async () => {
    const kept = await keepFor(cache, FIRST, NOW);
    // As the worker does (USE-404): it empties the phone, and leaves its note.
    const worker = slowWorker(async () => {
      for (const key of [...kept.share, kept.record, kept.home]) await cache.delete(key);
      await leaveNote(cache, { count: 1, why: "ended" });
    });
    signedOut("1");
    const { painted } = await open("sign-in", { next: to(shareOf(FIRST)) });
    await settled();
    expect(seen()).toEqual({ notice: "", removed: "", line: LINE });
    worker.finish();
    const last = { notice: ENDED, removed: `${ONE_REMOVED} ${ONE_AGAIN}`, line: null };
    await waitFor(() => expect(seen()).toEqual(last));
    // The line about the share goes in the same frame, and never says that it is kept.
    const states = new Set(painted.map((state) => JSON.stringify(state)));
    expect([...states].filter((state) => state !== JSON.stringify(last))).toEqual([JSON.stringify({ notice: "", removed: "", line: LINE })]);
  });
});

describe("the line about the share a sign-in leads to", () => {
  const ways: [string, string, () => Promise<unknown>][] = [
    ["held for the share page", HELD, () => holdFor(cache, HELD, NOW)],
    ["not there", MISSING, async () => {}],
    ["one whose description can't be read", HELD, () => cache.put(metaKey(HELD), new Response("not JSON"))],
    ["kept, in a store the browser refuses", shareOf(FIRST), async () => {
      await keepFor(cache, FIRST, NOW);
      vi.stubGlobal("caches", { has: async () => Promise.reject(new DOMException("made up", "SecurityError")) });
    }],
    ["in a browser with no store", HELD, async () => vi.stubGlobal("caches", undefined)],
  ];

  describe.each([["sign-in", LINE], ["app-code", LINE], ["create", CREATE_LINE]] as const)("on the %s page", (page, words) => {
    it.each(ways)("is today's for a share that is %s", async (_what, id, put) => {
      await put();
      await open(page, { next: to(id) });
      await settled();
      // One piece of text, with nothing hidden in it, as the server draws it.
      expect(screen.getByText(words).outerHTML).toBe(`<p class="mt-2 text-body-sm text-muted">${words}</p>`);
    });

    it("isn't there on the way to anywhere else", async () => {
      await keepFor(cache, FIRST, NOW);
      await open(page, { next: `/settings?id=${shareOf(FIRST)}` });
      await settled();
      expect(line()).toBeNull();
    });
  });

  it.each([["sign-in", FIRST], ["app-code", FIRST], ["app-code", SECOND]] as const)("on the %s page says only the first sentence for a kept share, and the second leaves its space", async (page, account) => {
    await keepFor(cache, FIRST, NOW);
    await keepFor(cache, SECOND, NOW);
    const before = cache.paths();
    const { address } = await open(page, { next: to(shareOf(account)) });
    await waitFor(() => expect(line()?.querySelector("span")).not.toBeNull());
    // `invisible` keeps the space, and a screen reader doesn't find what it hides.
    expect(line()?.outerHTML).toBe(`<p class="mt-2 text-body-sm text-muted">${FIRST_SENTENCE} <span class="invisible">${SECOND_SENTENCE}</span></p>`);
    await settled();
    // The share waits as before, its address is the same, and nothing of it is on the page.
    expect(cache.paths()).toEqual(before);
    expect(`${window.location.pathname}${window.location.search}`).toBe(address);
    expect(document.body.textContent).not.toContain("a made-up note");
  });

  it("on the create-account page goes whole for a kept share, which a new account's first page removes, and leaves its space", async () => {
    await keepFor(cache, FIRST, NOW);
    await open("create", { next: to(shareOf(FIRST)) });
    await waitFor(() => expect(line()?.className).toBe("mt-2 text-body-sm text-muted invisible"));
    expect(line()?.textContent).toBe(CREATE_LINE);
    expect(document.body.textContent).not.toContain("a made-up note");
  });

  it("stays when a sign-out removed other shares, and this one is still there", async () => {
    await leaveNote(cache, { count: 1, why: "signed_out" });
    await keepFor(cache, SECOND, NOW);
    await open("sign-in", { next: to(shareOf(SECOND)) });
    await waitFor(() => expect(seen().removed).toBe(`${ONE_REMOVED} ${ONE_AGAIN}`));
    expect(line()?.querySelector(".invisible")?.textContent).toBe(SECOND_SENTENCE);
  });

  it("stays when this phone can't say whether this one is gone, although it could say that others were removed", async () => {
    await leaveNote(cache, { count: 1, why: "signed_out" });
    const { match } = cache;
    vi.spyOn(cache, "match").mockImplementation(async (key) => (String(key).includes(MISSING) ? Promise.reject(new DOMException("made up", "UnknownError")) : match.call(cache, key)));
    await open("sign-in", { next: to(MISSING) });
    await waitFor(() => expect(seen()).toEqual({ notice: "", removed: `${ONE_REMOVED} ${ONE_AGAIN}`, line: LINE }));
  });

  it("goes when the text about removed shares shows and this one is gone, and doesn't come back with Change", async () => {
    await leaveNote(cache, { count: 1, why: "signed_out" });
    await open("sign-in", { next: to(MISSING) });
    await waitFor(() => expect(seen()).toEqual({ notice: "", removed: `${ONE_REMOVED} ${ONE_AGAIN}`, line: null }));
    const user = userEvent.setup();
    auth.requestCode.mockResolvedValueOnce({ step: "code", email: EMAIL, message: CODE_SENT_MESSAGE });
    await user.type(screen.getByRole("textbox", { name: "Email" }), EMAIL);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await user.click(await screen.findByRole("button", { name: "Change" }));
    await screen.findByRole("textbox", { name: "Email" });
    expect(seen()).toEqual({ notice: "", removed: "", line: null });
  });

  // With the share worker silent, the page empties the phone itself, by the same rule.
  it.each(["sign-in", "app-code", "create"] as const)("never ends as kept on the %s page for a share that is being removed", async (page) => {
    await keepFor(cache, FIRST, NOW);
    await remember(cache, FIRST);
    signedOut("out");
    await open(page, { next: to(shareOf(FIRST)) });
    await endsWith(() => {
      // Only the sign-in page takes the note, and says there that the share is removed (USE-404).
      expect(pathsOf(cache)).toEqual(page === "sign-in" ? [] : [NOTE]);
      if (page === "sign-in") expect(seen()).toEqual({ notice: "", removed: `${ONE_REMOVED} ${ONE_AGAIN}`, line: null });
      else expect(line()?.textContent).toBe(page === "create" ? CREATE_LINE : LINE);
      expect(document.querySelector(".invisible")).toBeNull();
    });
  });
});
