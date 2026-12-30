import { act, fireEvent, render } from "@testing-library/react";
import { Activity, createElement, Profiler, useEffect, useLayoutEffect, useReducer, useRef, useState, type ActivityProps, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUSY_DELETE_ITEM_TEXT, BUSY_SIGN_OUT_EVERYWHERE_TEXT } from "@/lib/auth/busy-words";
import { initialSecondStepScreen, secondStepReducer, type SecondStepAction, type Setup } from "@/lib/auth/second-step-screen";
import type { ItemDetail } from "@/lib/items/detail";
import { deleteItem } from "@/lib/items/detail-client";
import type { Sheet as TokenSheetValue } from "@/lib/tokens/screen";
import type { TokenSummary } from "@/lib/tokens/types";

import { hideDocument, inReactState, restoreSheetMovement, slideSheets, slidOut, sliding } from "../../../tests/sheet-movement";
import { Confirm } from "./import/parts";
import { DeleteItem } from "./items/[id]/delete-item";
import { EditTitleAndTags } from "./items/[id]/edit-sheet";
import { SecondStep } from "./settings/second-step";
import { SignOutEverywhere } from "./settings/sign-out-everywhere";
import { TokenSheet } from "./settings/token-sheet";
import { SLIDE_OUT_MS, SLIDE_OUT_SPARE_MS } from "./sheet-leaving";

// USE-332: each of the six sheets that take the add sheet's movement keeps
// what it showed at its last moment open while it slides out, inert, and
// draws nothing once it has gone (docs/DESIGN.md, look A's moment 5). The
// token shown once and the setup key are let go as arch207's ruling on
// USE-332 says (threats 57 and 156). The slide is stood in for
// (tests/sheet-movement.ts); the real one is in Chrome, in
// tests/built/sheets-move.test.ts.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }), unstable_rethrow() {} }));
// Server functions: never answered here.
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: () => new Promise(() => {}), turnOffSecondStep: vi.fn() }));
// The delete confirmation's request, answered by each test that presses Delete.
vi.mock("@/lib/items/detail-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/items/detail-client")>()), deleteItem: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const noop = () => {};

beforeEach(() => {
  // Only the backstop's timer: nothing else these sheets do here waits on one.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  slideSheets();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreSheetMovement();
});

const dialog = () => document.querySelector("dialog")!;
/** What the sheet draws, as text, with each field's value. */
const drawn = () => {
  const element = dialog();
  const values = [...element.querySelectorAll("input, textarea")].map((field) => (field as HTMLInputElement).value);
  return [element.textContent ?? "", ...values].join(" | ");
};
const press = (name: string) => {
  const button = [...dialog().querySelectorAll("button")].find((element) => (element.getAttribute("aria-label") ?? element.textContent) === name);
  if (!button) throw new Error(`No "${name}" in the sheet.`);
  fireEvent.click(button);
};
/** Its slide ends. */
const slid = () => act(async () => slidOut(dialog()));
/** Time passes. */
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/**
 * Closed: what it drew at the close is drawn while it slides, inert, and
 * nothing after. `whileSliding` checks more of the sheet mid-slide.
 */
async function keepsUntilGone(close: () => void | Promise<void>, expected: RegExp, whileSliding = noop) {
  const before = drawn();
  expect(before).toMatch(expected);
  expect(dialog().inert).toBe(false);
  await act(async () => close());
  expect(dialog().open).toBe(false);
  expect(sliding(dialog())).toBe(true);
  expect(drawn()).toBe(before);
  expect(dialog().inert).toBe(true);
  whileSliding();
  await slid();
  expect(dialog().textContent).toBe("");
  expect(dialog().inert).toBe(false);
}

/** Text to match as it is written. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The clock's hands, which the error icon doesn't have (USE-226's busy line).
const CLOCK_HANDS = "M10 6v4l2.5 1.5";
/** The icon of the line in the sheet's alert region. */
const alertIcon = () => dialog().querySelector('[role="alert"] p svg path')?.getAttribute("d");

function item(change: Partial<ItemDetail> = {}): ItemDetail {
  return {
    id: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
    kind: "link",
    status: "ready",
    readFailure: null,
    createdAt: "2026-11-12T14:05:09.000000Z",
    skipAi: false,
    title: "A made-up title",
    titleChanged: false,
    tagsChanged: false,
    url: "https://www.example.com/page",
    finalUrl: null,
    sharedTitle: null,
    note: null,
    summary: null,
    tags: ["recipes"],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: false,
    ...change,
  };
}

describe("each sheet, closed, keeps what it showed until it has slid out (USE-332)", () => {
  it("the import confirmation, though the screen behind has moved on", async () => {
    function Screen() {
      const [open, setOpen] = useState(true);
      // As the import screen's: once the record is dropped its counts read nothing.
      const text = open ? "3 screenshots are saved. 6 are not imported yet." : "";
      return createElement(Confirm, {
        open,
        heading: open ? "Discard this import?" : "",
        text,
        primary: "Discard",
        secondary: "Keep it",
        safe: "secondary",
        onPrimary: () => setOpen(false),
        onSecondary: () => setOpen(false),
        onDismiss: () => setOpen(false),
      });
    }
    render(createElement(Screen));
    await keepsUntilGone(() => press("Discard"), /^Discard this import\?3 screenshots are saved\. 6 are not imported yet\.DiscardKeep it/);
  });

  it("the edit sheet, with what was typed in it", async () => {
    render(createElement(EditTitleAndTags, { item: item(), owner: OWNER, onSaved: noop, onItem: noop, onAccountChanged: noop, onGone: noop }));
    fireEvent.click(document.querySelector("button")!);
    expect(dialog().open).toBe(true);
    fireEvent.change(dialog().querySelector("textarea")!, { target: { value: "A made-up new title" } });
    await keepsUntilGone(() => press("Cancel"), /^Edit title and tags.*recipes.* \| A made-up new title \| $/);
  });

  it("the delete confirmation, with its problem line", async () => {
    render(createElement(DeleteItem, { item: item(), owner: OWNER, onDeleted: noop, onAccountChanged: noop, initial: { open: true, problem: "failed" } }));
    await keepsUntilGone(() => press("Cancel"), /^Delete this item\?A made-up title.*Couldn't delete this item\. It is still saved\. Check your connection and try again\.DeleteCancel$/);
  });

  // USE-349: a sheet closed while Tuckaway is busy leaves as it was, its busy
  // line kept with its clock, never the error line (USE-226).
  it("the delete confirmation, with its busy line and its clock", async () => {
    render(createElement(DeleteItem, { item: item(), owner: OWNER, onDeleted: noop, onAccountChanged: noop, initial: { open: true, problem: "session_busy" } }));
    expect(alertIcon()).toBe(CLOCK_HANDS);
    await keepsUntilGone(() => press("Cancel"), new RegExp(`^Delete this item\\?A made-up title.*${literal(BUSY_DELETE_ITEM_TEXT)}DeleteCancel$`), () => expect(alertIcon()).toBe(CLOCK_HANDS));
  });

  it("the second step, with its setup key, whose QR code's address is let go at the close", async () => {
    const key = ["JBSW", "Y3DP", "EHPK", "3PXP", "MFRG", "GZDF", "MZTW", "Q2LK"].join("");
    const setup: Setup = { factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key, qrUrl: "blob:http://tuckaway.test/0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", link: `otpauth://totp/Tuckaway:you?issuer=Tuckaway&secret=${key}`, replacedUnfinished: false };
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const steps: SecondStepAction[] = [{ type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_ready", request: 1, setup }];
    const start = steps.reduce(secondStepReducer, initialSecondStepScreen({ on: false, since: null }));
    expect(start.sheet.step).toBe("key");
    function Section() {
      const [screen, act] = useReducer(secondStepReducer, start);
      return createElement(SecondStep, { owner: OWNER, screen, act, signedInAt: null, activeTokens: 0, importOnDevice: false, timeZone: "UTC", headingClassName: "", onAccountChanged: noop, onSeeTokens: noop, phone: false, contactEmail: null });
    }
    render(createElement(Section));
    // The close button gives the setup up.
    await keepsUntilGone(async () => {
      press("Close");
      // As today: the QR code's address goes at the close, while the sheet still draws the key it had.
      await Promise.resolve();
      expect(revoked).toHaveBeenCalledWith(setup.qrUrl);
    }, /JBSW Y3DP EHPK 3PXP MFRG GZDF MZTW Q2LK/);
  });

  it("sign out everywhere, with its problem line", async () => {
    render(createElement(SignOutEverywhere, { owner: OWNER, activeTokens: 2, importOnDevice: true, authenticator: "on", onAccountChanged: noop, onSeeTokens: noop, initial: { open: true, problem: "offline" } }));
    await keepsUntilGone(() => press("Cancel"), /^Sign out everywhere\?.*Your 2 active capture tokens keep working\..*Check your connection and try again\./);
  });

  it("sign out everywhere, with its busy line and its clock", async () => {
    render(createElement(SignOutEverywhere, { owner: OWNER, activeTokens: 2, importOnDevice: true, authenticator: "on", onAccountChanged: noop, onSeeTokens: noop, initial: { open: true, problem: "session_busy" } }));
    expect(alertIcon()).toBe(CLOCK_HANDS);
    await keepsUntilGone(() => press("Cancel"), new RegExp(`^Sign out everywhere\\?.*Your 2 active capture tokens keep working\\..*${literal(BUSY_SIGN_OUT_EVERYWHERE_TEXT)}Sign out everywhereCancel$`), () => expect(alertIcon()).toBe(CLOCK_HANDS));
  });

  describe("the capture token sheets", () => {
    const TOKEN = "made-up-token-shown-once";
    const PHONE: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null };

    /** The settings screen's part: it opens and closes the dialog with the step. */
    function Screen({ start, after, tokens }: { start: TokenSheetValue; after: TokenSheetValue; tokens: [TokenSummary[], TokenSummary[]] }) {
      const [sheet, setSheet] = useState(start);
      const ref = useRef<HTMLDialogElement>(null);
      const open = sheet.step !== "closed";
      useEffect(() => {
        const element = ref.current;
        if (open && !element?.open) element?.showModal();
        else if (!open && element?.open) element.close();
      }, [open]);
      return createElement(TokenSheet, { ref, sheet, focus: null, tokens: open ? tokens[0] : tokens[1], act: () => setSheet(after), isHidden: () => false, onCreate: noop, onRevoke: () => setSheet(after) });
    }

    it("the token, shown once, stays until the sheet has slid out, and then goes", async () => {
      render(createElement(Screen, { start: { step: "reveal", id: PHONE.id, token: TOKEN, copy: "copied", copied: true, presses: 1 }, after: { step: "closed" }, tokens: [[PHONE], [PHONE]] }));
      await keepsUntilGone(() => press("Done"), new RegExp(`Copy your token.*${TOKEN}.*Copied\\. Paste it into your device now\\.`));
      expect(document.body.textContent).not.toContain(TOKEN);
    });

    it("revoking, with the label of a token gone from the list", async () => {
      render(createElement(Screen, { start: { step: "revoke", id: PHONE.id, error: "failed", busy: false }, after: { step: "closed" }, tokens: [[PHONE], []] }));
      await keepsUntilGone(() => press("Revoke token"), /^Revoke this token\?Made-up phone.*Couldn't revoke the token\./);
    });
  });
});

describe("what changes as a sheet closes is not drawn while it slides out (USE-332)", () => {
  /**
   * `read()` at every commit of anything in `element`, the sheet's own
   * included: its hook lets go in a commit of the sheet alone, which no
   * effect of a parent sees.
   */
  function recorded(element: ReactElement, read: () => string | null) {
    const seen: (string | null)[] = [];
    return { seen, element: createElement(Profiler, { id: "sheet", onRender: () => void seen.push(read()) }, element) };
  }
  /** The sheet's words, or null once it has gone. */
  const words = () => (dialog().textContent === "" ? null : drawn());

  const COPIED = "Copied. Paste it into your authenticator app.";
  describe.each([
    ["its transitionend", () => slid()],
    ["its backstop", () => wait(SLIDE_OUT_MS + SLIDE_OUT_SPARE_MS)],
  ])('the second step\'s status line still says "Copied…" at every commit until the sheet has gone, at %s, so its live region says nothing new', (_end, end) => {
    it("and then leaves with the sheet", async () => {
      const key = ["JBSW", "Y3DP", "EHPK", "3PXP", "MFRG", "GZDF", "MZTW", "Q2LK"].join("");
      const setup: Setup = { factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key, qrUrl: "blob:http://tuckaway.test/0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", link: `otpauth://totp/Tuckaway:you?issuer=Tuckaway&secret=${key}`, replacedUnfinished: false };
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
      const steps: SecondStepAction[] = [{ type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_ready", request: 1, setup }, { type: "copied", ok: true }];
      const start = steps.reduce(secondStepReducer, initialSecondStepScreen({ on: false, since: null }));
      function Section() {
        const [screen, act] = useReducer(secondStepReducer, start);
        return createElement(SecondStep, { owner: OWNER, screen, act, signedInAt: null, activeTokens: 0, importOnDevice: false, timeZone: "UTC", headingClassName: "", onAccountChanged: noop, onSeeTokens: noop, phone: false, contactEmail: null });
      }
      const status = () => document.querySelector('dialog [role="status"]')?.textContent ?? null;
      const view = recorded(createElement(Section), status);
      render(view.element);
      expect(status()).toBe(COPIED);
      view.seen.length = 0;
      await act(async () => press("Close"));
      expect(sliding(dialog())).toBe(true);
      await end();
      expect(dialog().textContent).toBe("");
      // Some commits while it slid, each with the same words, then one with the sheet gone.
      expect(view.seen.length).toBeGreaterThan(1);
      expect(view.seen.slice(0, -1)).toEqual(view.seen.slice(0, -1).map(() => COPIED));
      expect(view.seen.at(-1)).toBeNull();
    });
  });

  it("sign out everywhere's tokens line keeps its count at every commit until the sheet has gone, though the page's count changes", async () => {
    const sheet = (activeTokens: number) => recorded(createElement(SignOutEverywhere, { owner: OWNER, activeTokens, importOnDevice: false, authenticator: "off", onAccountChanged: noop, onSeeTokens: noop, initial: { open: true } }), words);
    const first = sheet(2);
    const view = render(first.element);
    const before = drawn();
    expect(before).toContain("Your 2 active capture tokens keep working.");
    await act(async () => press("Cancel"));
    const second = sheet(0);
    await act(async () => view.rerender(second.element));
    expect(sliding(dialog())).toBe(true);
    await slid();
    const seen = [...first.seen.slice(1), ...second.seen];
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.slice(0, -1)).toEqual(seen.slice(0, -1).map(() => before));
    expect(seen.at(-1)).toBeNull();
  });

  it.each([
    ["", null],
    // Pressed again after a refusal, whose space it keeps (USE-241).
    [" at a second press, with the space of its problem line,", "failed"],
  ] as const)('the delete confirmation, deleted%s reads "Deleting…" at every commit until the sheet has gone', async (_press, problem) => {
    let answer: (result: Awaited<ReturnType<typeof deleteItem>>) => void = noop;
    vi.mocked(deleteItem).mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const view = recorded(createElement(DeleteItem, { item: item(), owner: OWNER, onDeleted: noop, onAccountChanged: noop, initial: { open: true, problem } }), words);
    render(view.element);
    await act(async () => press("Delete"));
    const before = drawn();
    expect(before.includes("Couldn't delete this item.")).toBe(problem !== null);
    expect(before).toMatch(/Deleting…Cancel$/);
    view.seen.length = 0;
    await act(async () => answer("deleted"));
    expect(dialog().open).toBe(false);
    expect(sliding(dialog())).toBe(true);
    await slid();
    expect(view.seen.length).toBeGreaterThan(1);
    expect(view.seen.slice(0, -1)).toEqual(view.seen.slice(0, -1).map(() => before));
    expect(view.seen.at(-1)).toBeNull();
  });

  it("two import confirmations drawn at once, one sliding out as the next opens, are each named by their own heading and text", async () => {
    function Screen() {
      const [which, setWhich] = useState<"leave" | "discard">("leave");
      const confirm = (name: "leave" | "discard", heading: string, text: string, primary: string) =>
        createElement(Confirm, { key: name, open: which === name, heading, text, primary, secondary: "Keep it", safe: "secondary", onPrimary: () => setWhich(name === "leave" ? "discard" : "leave"), onSecondary: noop, onDismiss: noop });
      return createElement("div", null, confirm("leave", "Leave the import?", "3 screenshots are saved.", "Leave"), confirm("discard", "Discard this import?", "6 are not imported yet.", "Discard"));
    }
    render(createElement(Screen));
    await act(async () => press("Leave"));
    const [leaving, opening] = [...document.querySelectorAll("dialog")];
    expect(sliding(leaving)).toBe(true);
    expect(opening.open).toBe(true);
    const named = (element: HTMLDialogElement) =>
      ["aria-labelledby", "aria-describedby"].map((attribute) => {
        const target = document.getElementById(element.getAttribute(attribute)!);
        return element.contains(target) ? target!.textContent : null;
      });
    expect(named(leaving)).toEqual(["Leave the import?", "3 screenshots are saved."]);
    expect(named(opening)).toEqual(["Discard this import?", "6 are not imported yet."]);
  });
});

/** Where `secret` is in the document: the text nodes that hold it, and any attribute, live region or description that does. */
function placesOf(secret: string) {
  const texts: Text[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data.includes(secret)) texts.push(node as Text);
  const attributes = [...document.querySelectorAll("*")].flatMap((element) =>
    [...element.attributes].filter((attribute) => attribute.value.includes(secret)).map((attribute) => `${element.tagName.toLowerCase()}[${attribute.name}]`),
  );
  const live = texts.filter((node) => node.parentElement?.closest('[role="status"], [role="alert"], [aria-live]')).length;
  const described = [...document.querySelectorAll("[aria-describedby]")]
    .flatMap((element) => element.getAttribute("aria-describedby")!.split(/\s+/))
    .filter((id) => document.getElementById(id)?.textContent?.includes(secret)).length;
  return { texts: texts.map((node) => node.data), attributes, live, described };
}
const NOWHERE = { texts: [], attributes: [], live: 0, described: 0 };

/** What the sheet's dialog held after each commit. */
let commits: string[] = [];

describe("a secret shown once, as its sheet slides out (USE-332; threats 57 and 156)", () => {
  beforeEach(() => {
    commits = [];
  });

  describe("the token", () => {
    const TOKEN = "made-up-token-shown-once";
    const PHONE: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null };
    const REVEAL: TokenSheetValue = { step: "reveal", id: PHONE.id, token: TOKEN, copy: "copied", copied: true, presses: 1 };

    /** The settings page's part: "Create a token" outside the sheet, and the sheet, which "Done" closes. */
    function TokenPage() {
      const [sheet, setSheet] = useState<TokenSheetValue>(REVEAL);
      const ref = useRef<HTMLDialogElement>(null);
      const open = sheet.step !== "closed";
      useEffect(() => {
        const element = ref.current;
        if (open && !element?.open) element?.showModal();
        else if (!open && element?.open) element.close();
      }, [open]);
      useLayoutEffect(() => {
        commits.push(ref.current?.textContent ?? "");
      });
      return createElement(
        "div",
        null,
        createElement("button", { type: "button", id: "token-create", onClick: () => setSheet({ step: "create", label: "", error: null, busy: false }) }, "Create a token"),
        createElement(TokenSheet, { ref, sheet, focus: null, tokens: [PHONE], act: (action) => action.type === "done" && setSheet({ step: "closed" }), isHidden: () => false, onCreate: noop, onRevoke: noop }),
      );
    }
    const page = (mode: "visible" | "hidden" = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(TokenPage));

    it("is one text node while the sheet slides, in no attribute, live region or description, and the sheet is inert", async () => {
      const view = render(page());
      expect(placesOf(TOKEN)).toEqual({ ...NOWHERE, texts: [TOKEN] });
      await act(async () => press("Done"));
      expect(sliding(dialog())).toBe(true);
      // Held for the slide, so the check below that it isn't afterwards can find it.
      expect(inReactState(view.container, TOKEN)).toBe(true);
      expect(placesOf(TOKEN)).toEqual({ ...NOWHERE, texts: [TOKEN] });
      expect(dialog().inert).toBe(true);
      expect(dialog().querySelector('[aria-label="Token"]')!.closest("[inert]")).toBe(dialog());
    });

    it("is gone at the slide's transitionend, from the document and from every component's state", async () => {
      const view = render(page());
      await act(async () => press("Done"));
      await slid();
      expect(placesOf(TOKEN)).toEqual(NOWHERE);
      expect(inReactState(view.container, TOKEN)).toBe(false);
    });

    it("is gone 230ms after the close when no transitionend comes, from the document and from every component's state", async () => {
      const view = render(page());
      await act(async () => press("Done"));
      await wait(229);
      expect(placesOf(TOKEN).texts).toEqual([TOKEN]);
      await wait(1);
      expect(placesOf(TOKEN)).toEqual(NOWHERE);
      expect(inReactState(view.container, TOKEN)).toBe(false);
    });

    it("is gone at once when the document is hidden mid-slide", async () => {
      const view = render(page());
      await act(async () => press("Done"));
      let then: ReturnType<typeof placesOf> | null = null;
      await act(async () => {
        hideDocument();
        then = placesOf(TOKEN);
      });
      expect(then).toEqual(NOWHERE);
      expect(inReactState(view.container, TOKEN)).toBe(false);
    });

    it("is gone at once when the router hides the page mid-slide", async () => {
      const view = render(page());
      await act(async () => press("Done"));
      await act(async () => view.rerender(page("hidden")));
      expect(placesOf(TOKEN)).toEqual(NOWHERE);
      expect(inReactState(view.container, TOKEN)).toBe(false);
      await act(async () => view.rerender(page()));
      expect(placesOf(TOKEN)).toEqual(NOWHERE);
    });

    it("is never drawn again when the sheet opens again mid-slide", async () => {
      const view = render(page());
      await act(async () => press("Done"));
      await wait(100);
      commits = [];
      await act(async () => void fireEvent.click(document.getElementById("token-create")!));
      expect(dialog().open).toBe(true);
      expect(drawn()).toMatch(/^Create a token/);
      expect(commits.length).toBeGreaterThan(0);
      expect(commits.filter((text) => text.includes(TOKEN))).toEqual([]);
      expect(placesOf(TOKEN)).toEqual(NOWHERE);
      expect(inReactState(view.container, TOKEN)).toBe(false);
      // Nor when the old slide's backstop or end comes.
      await wait(200);
      await slid();
      expect(placesOf(TOKEN)).toEqual(NOWHERE);
    });
  });

  describe("the setup key and its QR code", () => {
    const key = ["JBSW", "Y3DP", "EHPK", "3PXP", "MFRG", "GZDF", "MZTW", "Q2LK"].join("");
    const grouped = "JBSW Y3DP EHPK 3PXP MFRG GZDF MZTW Q2LK";
    const setup: Setup = { factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key, qrUrl: "blob:http://tuckaway.test/0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", link: `otpauth://totp/Tuckaway:you?issuer=Tuckaway&secret=${key}`, replacedUnfinished: false };
    const steps: SecondStepAction[] = [{ type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_ready", request: 1, setup }];
    const start = steps.reduce(secondStepReducer, initialSecondStepScreen({ on: false, since: null }));

    /** The "Sign-in" section on a phone, so the key's link is drawn as well as its QR code. */
    function Section() {
      const [screen, act] = useReducer(secondStepReducer, start);
      useLayoutEffect(() => {
        commits.push(document.querySelector("dialog")?.innerHTML ?? "");
      });
      return createElement(SecondStep, { owner: OWNER, screen, act, signedInAt: Date.now(), activeTokens: 0, importOnDevice: false, timeZone: "UTC", headingClassName: "", onAccountChanged: noop, onSeeTokens: noop, phone: true, contactEmail: null });
    }
    const page = (mode: "visible" | "hidden" = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(Section));
    const link = () => dialog().querySelector<HTMLAnchorElement>('a[href^="otpauth:"]');
    const image = () => dialog().querySelector<HTMLImageElement>(`img[src="${setup.qrUrl}"]`);
    /** Where the key, its link and its QR code still are: the document, and any component's state under `container`. */
    const gone = (container: HTMLElement) => ({
      key: placesOf(key),
      grouped: placesOf(grouped).texts,
      link: link(),
      image: image(),
      state: [key, setup.qrUrl].filter((secret) => inReactState(container, secret)),
    });
    const GONE = { key: NOWHERE, grouped: [], link: null, image: null, state: [] };

    beforeEach(() => {
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    });

    it("is drawn as it was while the sheet slides, the link only in its own address, the sheet inert, and the QR code's address revoked at the close", async () => {
      const view = render(page());
      expect(placesOf(grouped).texts).toEqual([grouped]);
      await act(async () => press("Close"));
      expect(sliding(dialog())).toBe(true);
      // Held for the slide, so the checks that they aren't afterwards can find them.
      expect(gone(view.container).state).toEqual([key, setup.qrUrl]);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith(setup.qrUrl);
      expect(placesOf(grouped)).toEqual({ ...NOWHERE, texts: [grouped] });
      expect(placesOf(key)).toEqual({ ...NOWHERE, attributes: ["a[href]"] });
      expect(image()).not.toBeNull();
      expect(dialog().inert).toBe(true);
      expect(link()!.closest("[inert]")).toBe(dialog());
    });

    it("is gone, with the link and the QR code, at the slide's transitionend", async () => {
      const view = render(page());
      await act(async () => press("Close"));
      await slid();
      expect(gone(view.container)).toEqual(GONE);
    });

    it("is gone 230ms after the close when no transitionend comes", async () => {
      const view = render(page());
      await act(async () => press("Close"));
      await wait(229);
      expect(link()).not.toBeNull();
      await wait(1);
      expect(gone(view.container)).toEqual(GONE);
    });

    it("is gone at once when the document is hidden mid-slide", async () => {
      const view = render(page());
      await act(async () => press("Close"));
      let then: ReturnType<typeof gone> | null = null;
      await act(async () => {
        hideDocument();
        then = gone(view.container);
      });
      expect(then).toEqual(GONE);
    });

    it("is gone at once when the router hides the page mid-slide", async () => {
      const view = render(page());
      await act(async () => press("Close"));
      await act(async () => view.rerender(page("hidden")));
      expect(gone(view.container)).toEqual(GONE);
    });

    it('is never drawn again when "Turn on" opens the sheet again mid-slide', async () => {
      const view = render(page());
      await act(async () => press("Close"));
      await wait(100);
      commits = [];
      await act(async () => void fireEvent.click(document.getElementById("second-step-opener")!));
      expect(dialog().open).toBe(true);
      expect(commits.length).toBeGreaterThan(0);
      expect(commits.filter((html) => html.includes(grouped) || html.includes(key) || html.includes(setup.qrUrl))).toEqual([]);
      expect(gone(view.container)).toEqual(GONE);
      await wait(200);
      await slid();
      expect(gone(view.container)).toEqual(GONE);
    });
  });
});

describe("a close event from the close before, arriving once the sheet is open again, leaves it open (USE-332)", () => {
  // Chrome sends a dialog's `close` at the next frame, so the one from a close
  // can arrive after the sheet, still sliding out, has been opened again.
  const outside = (name: RegExp) => {
    const button = [...document.querySelectorAll("button")].find((element) => !dialog().contains(element) && name.test(element.textContent ?? ""));
    if (!button) throw new Error(`No ${name} outside the sheet.`);
    return button;
  };
  async function staysOpen(reopen: () => void, close: () => void) {
    await act(async () => close());
    expect(dialog().open).toBe(false);
    expect(sliding(dialog())).toBe(true);
    await act(async () => reopen());
    expect(dialog().open).toBe(true);
    const shown = drawn();
    await act(async () => void dialog().dispatchEvent(new Event("close")));
    expect(dialog().open).toBe(true);
    expect(dialog().inert).toBe(false);
    expect(drawn()).toBe(shown);
  }

  it("the edit sheet", async () => {
    render(createElement(EditTitleAndTags, { item: item(), owner: OWNER, onSaved: noop, onItem: noop, onAccountChanged: noop, onGone: noop }));
    const opener = outside(/^Edit title and tags$/);
    fireEvent.click(opener);
    await staysOpen(() => fireEvent.click(opener), () => press("Cancel"));
  });

  it("the delete confirmation", async () => {
    render(createElement(DeleteItem, { item: item(), owner: OWNER, onDeleted: noop, onAccountChanged: noop }));
    const opener = outside(/^Delete item$/);
    fireEvent.click(opener);
    await staysOpen(() => fireEvent.click(opener), () => press("Cancel"));
  });

  it("sign out everywhere", async () => {
    render(createElement(SignOutEverywhere, { owner: OWNER, activeTokens: 2, importOnDevice: true, authenticator: "on", onAccountChanged: noop, onSeeTokens: noop }));
    const opener = outside(/^Sign out everywhere$/);
    fireEvent.click(opener);
    await staysOpen(() => fireEvent.click(opener), () => press("Cancel"));
  });

  it("the second step", async () => {
    function Section() {
      const [screen, act] = useReducer(secondStepReducer, initialSecondStepScreen({ on: false, since: null }));
      return createElement(SecondStep, { owner: OWNER, screen, act, signedInAt: null, activeTokens: 0, importOnDevice: false, timeZone: "UTC", headingClassName: "", onAccountChanged: noop, onSeeTokens: noop, phone: false, contactEmail: null });
    }
    render(createElement(Section));
    const opener = outside(/^Turn on/);
    fireEvent.click(opener);
    await staysOpen(() => fireEvent.click(opener), () => press("Cancel"));
  });

  it("a capture token sheet", async () => {
    const PHONE: TokenSummary = { id: "00000000-0000-4000-8000-000000000001", label: "Made-up phone", createdAt: "2026-11-28T09:00:00Z", lastUsedAt: null, revokedAt: null };
    const REVOKE: TokenSheetValue = { step: "revoke", id: PHONE.id, error: null, busy: false };
    /** The settings screen's part: it opens and closes the dialog with the step. Its own button opens the revoke step. */
    function Screen() {
      const [sheet, setSheet] = useState<TokenSheetValue>({ step: "closed" });
      const ref = useRef<HTMLDialogElement>(null);
      const open = sheet.step !== "closed";
      useEffect(() => {
        const element = ref.current;
        if (open && !element?.open) element?.showModal();
        else if (!open && element?.open) element.close();
      }, [open]);
      return createElement(
        "div",
        null,
        createElement("button", { type: "button", onClick: () => setSheet(REVOKE) }, "Revoke Made-up phone"),
        createElement(TokenSheet, { ref, sheet, focus: null, tokens: [PHONE], act: () => setSheet({ step: "closed" }), isHidden: () => false, onCreate: noop, onRevoke: noop }),
      );
    }
    render(createElement(Screen));
    const opener = outside(/^Revoke Made-up phone$/);
    fireEvent.click(opener);
    await staysOpen(() => fireEvent.click(opener), () => press("Cancel"));
  });
});
