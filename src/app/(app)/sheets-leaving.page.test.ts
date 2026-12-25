import { act, fireEvent, render } from "@testing-library/react";
import { createElement, useEffect, useReducer, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initialSecondStepScreen, secondStepReducer, type SecondStepAction, type Setup } from "@/lib/auth/second-step-screen";
import type { ItemDetail } from "@/lib/items/detail";
import type { Sheet as TokenSheetValue } from "@/lib/tokens/screen";
import type { TokenSummary } from "@/lib/tokens/types";

import { restoreSheetMovement, slideSheets, type Movement } from "../../../tests/sheet-movement";
import { Confirm } from "./import/parts";
import { DeleteItem } from "./items/[id]/delete-item";
import { EditTitleAndTags } from "./items/[id]/edit-sheet";
import { SecondStep } from "./settings/second-step";
import { SignOutEverywhere } from "./settings/sign-out-everywhere";
import { TokenSheet } from "./settings/token-sheet";

// USE-332: each of the six sheets that take the add sheet's movement keeps
// what it showed at its last moment open while it slides out, and draws
// nothing once it has gone (docs/DESIGN.md, look A's moment 5). The slide is
// stood in for (tests/sheet-movement.ts); the real one is in Chrome, in
// tests/built/sheets-move.test.ts.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }), unstable_rethrow() {} }));
// Server functions: never answered here.
vi.mock("@/lib/auth/actions", () => ({ signOut: vi.fn(), signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: () => new Promise(() => {}), turnOffSecondStep: vi.fn() }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const noop = () => {};

let slides: Movement[][];
beforeEach(() => {
  slides = slideSheets();
});
afterEach(() => {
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
const slidOut = () => act(async () => slides.at(-1)!.forEach((moving) => moving.end()));

/** Closed: what it drew at the close is drawn while it slides, and nothing after. */
async function keepsUntilGone(close: () => void | Promise<void>, expected: RegExp) {
  const before = drawn();
  expect(before).toMatch(expected);
  await act(async () => close());
  expect(dialog().open).toBe(false);
  expect(slides).toHaveLength(1);
  expect(drawn()).toBe(before);
  await slidOut();
  expect(dialog().textContent).toBe("");
}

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
      return createElement(TokenSheet, { ref, sheet, tokens: open ? tokens[0] : tokens[1], act: () => setSheet(after), isHidden: () => false, onCreate: noop, onRevoke: () => setSheet(after) });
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
