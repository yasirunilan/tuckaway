"use client";

import type { FormEvent, KeyboardEvent, RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, FOCUS, PRESS_DANGER } from "@/components/button";
import { CheckIcon, CopyIcon, WarningIcon } from "@/components/icons";
import { KeptMessage } from "@/components/kept-message";
import { TextField } from "@/components/text-field";
import { BUSY_TOKEN_CREATE_TEXT, BUSY_TOKEN_REVOKE_TEXT } from "@/lib/auth/busy-words";
import { isLabelProblem, type CreateError, type Focus, type LabelProblem, type Sheet, type TokenScreenAction } from "@/lib/tokens/screen";
import type { TokenSummary } from "@/lib/tokens/types";

import { BusyLine } from "../busy-line";
import { useLeavingSheet } from "../sheet-leaving";
import { SHEET_BODY, SHEET_BODY_NO_HANDLE, SHEET_HEADER, SheetClose, SheetHandle } from "../sheet-parts";

import { ErrorLine, InfoLine, SignedOut } from "./messages";

// The one sheet of the settings page. Create and the token shown once are two
// steps of it, "Leave without copying?" a third; revoking is the same sheet
// as a confirmation. The wording is in docs/DESIGN.md.
//
// The plain token is drawn on the token step only, as one text node. It is
// never in an attribute, a live region or the dialog's description, so it is
// not read out unasked. When the sheet closes it is drawn on, inert, while
// the sheet slides away, and goes once it has, or at once if the page or the
// document is hidden or the sheet opens again (USE-332, threat 57).

const LABEL_ERRORS: Record<LabelProblem, string> = {
  empty: "Enter a label.",
  too_long: "Use 100 characters or fewer.",
  invalid: "This label has a line break, a tab or a hidden character in it. Type it again instead of pasting it.",
};
const CREATE_ERRORS: Record<Exclude<CreateError, LabelProblem | "signed_out" | "review_account" | "session_busy">, string> = {
  failed: "Couldn't create the token. Check your connection and try again.",
  too_many: "You already have 10 active tokens. Revoke one, then try again.",
};
/**
 * The shared review account's refusal (USE-110), for a sheet opened anyway:
 * Settings draws it a line in place of "Create a token". Another try can't
 * change it, so it is drawn as information. The owner's approved words.
 */
export const REVIEW_TOKENS_TEXT = "Couldn't create the token: capture tokens are turned off for this shared review account.";

const HEADING = "font-serif text-heading font-medium outline-none";
/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
const DANGER = `min-h-[3.25rem] w-full rounded-control bg-danger px-4 text-body font-medium text-background hover:bg-[color-mix(in_srgb,var(--danger)_88%,var(--foreground))] ${PRESS_DANGER} ${BUSY} ${FOCUS}`;

/** A copy that has not finished by then is reported as failed, so the person is told to copy it by hand. */
export const COPY_TIMEOUT_MS = 3_000;

/**
 * Put text on the clipboard. True only when the browser says it worked. A
 * browser can leave the request unanswered (seen in Chrome inside a frame
 * with no user gesture), which would otherwise show no result at all.
 */
export async function copyText(text: string, clipboard: Pick<Clipboard, "writeText"> | undefined = globalThis.navigator?.clipboard, timeoutMs = COPY_TIMEOUT_MS): Promise<boolean> {
  if (!clipboard) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([clipboard.writeText(text).then(() => true), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the close button, Escape and the scrim may close the sheet on this step. */
export function closable(sheet: Sheet): boolean {
  return (sheet.step === "create" || sheet.step === "revoke") && !sheet.busy;
}

type TokenSheetProps = {
  ref: RefObject<HTMLDialogElement | null>;
  sheet: Sheet;
  /** The last move of focus. Each refused label makes a new one, and typing makes none, so it stands for the answer the label's error came with. */
  focus: Focus | null;
  tokens: readonly TokenSummary[] | null;
  act(action: TokenScreenAction): void;
  /** True once the page has been hidden by a navigation. */
  isHidden(): boolean;
  onCreate(label: string): void;
  onRevoke(id: string): void;
};

export function TokenSheet({ ref, sheet, focus, tokens, act, isHidden, onCreate, onRevoke }: TokenSheetProps) {
  // Escape: on the leave step it goes back to the token; on the token step and
  // while at work it does nothing; otherwise it closes.
  function escape() {
    if (sheet.step === "leave") act({ type: "back_to_token" });
    else if (closable(sheet)) act({ type: "close" });
  }

  // What is drawn. While the sheet slides out it keeps the step it had, as it
  // was: the token, a result line, "Revoking…", or the label of a token that
  // has just gone from the list (USE-332).
  const label = sheet.step === "revoke" ? (tokens?.find((token) => token.id === sheet.id)?.label ?? "") : "";
  const drawn = useLeavingSheet(ref, sheet.step !== "closed", { sheet, label });
  const view = drawn?.sheet;

  const alert = sheet.step === "leave" || sheet.step === "revoke";
  const describedBy = sheet.step === "reveal" ? "token-warning" : sheet.step === "leave" ? "token-leave-text" : sheet.step === "revoke" ? "token-revoke-text" : undefined;

  return (
    <dialog
      ref={ref}
      // While it slides out, nothing in it, the token included, can be reached (USE-332).
      inert={(sheet.step === "closed" && drawn !== null) || undefined}
      role={alert ? "alertdialog" : undefined}
      aria-labelledby={sheet.step === "closed" ? undefined : "token-sheet-heading"}
      // Only the warning: the token itself is never part of a description.
      aria-describedby={describedBy}
      onKeyDown={(event: KeyboardEvent<HTMLDialogElement>) => {
        if (event.key !== "Escape") return;
        // Handled here, so the browser does not close the dialog on its own.
        event.preventDefault();
        escape();
      }}
      onCancel={(event) => {
        // A close request that got past the key handler. Whether it closes is the state's to say.
        event.preventDefault();
        escape();
      }}
      onClose={(event) => {
        // Closed because the page was left: it stays closed.
        if (isHidden()) return;
        // A close event comes at the next frame. One from a close before,
        // arriving once the sheet has been opened again, is about that close:
        // the sheet stays open (USE-332).
        if (event.currentTarget.open) return;
        // The browser closed it anyway. A step that may not be closed comes back.
        if (sheet.step !== "closed" && !closable(sheet)) event.currentTarget.showModal();
        else if (sheet.step !== "closed") act({ type: "close" });
      }}
      // A tap on the scrim lands on the dialog itself; anything inside it lands on a child.
      onClick={(event) => {
        if (event.target === event.currentTarget && closable(sheet)) act({ type: "close" });
      }}
      className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-3rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
    >
      {/* A new token, and leaving without it, are never closed by a tap beside the sheet. */}
      <div className={view?.step === "create" || view?.step === "revoke" ? SHEET_BODY : SHEET_BODY_NO_HANDLE}>
        <SheetHandle closes={view ? closable(view) : false} />
        {view?.step === "create" ? <CreateStep sheet={view} focus={focus} act={act} onCreate={onCreate} /> : null}
        {view?.step === "reveal" ? <RevealStep sheet={view} act={act} /> : null}
        {view?.step === "leave" ? <LeaveStep act={act} /> : null}
        {view?.step === "revoke" ? <RevokeStep sheet={view} label={drawn?.label ?? ""} act={act} onRevoke={onRevoke} /> : null}
      </div>
    </dialog>
  );
}

function Header({ title, onClose, busy = false }: { title: string; onClose(): void; busy?: boolean }) {
  return (
    <div className={`${SHEET_HEADER} gap-3`}>
      <h2 id="token-sheet-heading" tabIndex={-1} className={HEADING}>
        {title}
      </h2>
      <SheetClose
        onClose={() => {
          if (!busy) onClose();
        }}
        busy={busy}
      />
    </div>
  );
}

function CreateStep({ sheet, focus, act, onCreate }: { sheet: Extract<Sheet, { step: "create" }>; focus: Focus | null; act(action: TokenScreenAction): void; onCreate(label: string): void }) {
  const labelError = isLabelProblem(sheet.error) ? LABEL_ERRORS[sheet.error] : undefined;
  function submit(event: FormEvent) {
    event.preventDefault();
    // Return in the field does what the button does. Never twice at once.
    if (!sheet.busy) onCreate(sheet.label);
  }
  return (
    <form onSubmit={submit} noValidate>
      <Header title="Create a token" onClose={() => act({ type: "close" })} busy={sheet.busy} />
      <div className="mt-4">
        {/* No placeholder and no length limit: a label cut off without a word is worse than an error. */}
        <TextField
          id="token-label"
          label="Label"
          helper="A name for the device that will use it, so you can tell your tokens apart."
          error={labelError}
          answer={focus}
          waiting={sheet.busy}
          value={sheet.label}
          onChange={(event) => act({ type: "label", label: event.target.value })}
          readOnly={sheet.busy}
          autoComplete="off"
        />
      </div>
      <div className="mt-6">
        {/* Always present, so a screen reader announces an error when it appears. */}
        <div role="alert" className="mb-3 empty:hidden">
          <KeptMessage waiting={sheet.busy} shown={isLabelProblem(sheet.error) ? null : sheet.error}>
            {(error) =>
              error === "signed_out" ? (
                <SignedOut />
              ) : error === "review_account" ? (
                <InfoLine>{REVIEW_TOKENS_TEXT}</InfoLine>
              ) : error === "session_busy" ? (
                <BusyLine>{BUSY_TOKEN_CREATE_TEXT}</BusyLine>
              ) : (
                <ErrorLine>{CREATE_ERRORS[error]}</ErrorLine>
              )
            }
          </KeptMessage>
        </div>
        <Button type="submit" variant="primary" aria-disabled={sheet.busy || undefined} className={BUSY}>
          {sheet.busy ? "Creating…" : "Create token"}
        </Button>
      </div>
    </form>
  );
}

function RevealStep({ sheet, act }: { sheet: Extract<Sheet, { step: "reveal" }>; act(action: TokenScreenAction): void }) {
  // Each press says its result again: every second one ends in a no-break space, which is not seen or heard.
  const again = sheet.presses % 2 === 0 ? " " : "";
  async function copy() {
    act({ type: "copied", ok: await copyText(sheet.token) });
  }
  return (
    <>
      <Header title="Copy your token" onClose={() => act({ type: "done" })} />
      <p id="token-warning" className="mt-4 flex items-start gap-2 text-body-sm font-medium">
        <BesideLine>
          <WarningIcon size={20} />
        </BesideLine>
        <span>This is the only time you will see this token. Copy it now.</span>
      </p>
      {/* A text element, not a field: nothing offers to save it, and it is not translated or spell-checked. A tap selects all of it. */}
      <div role="group" aria-label="Token" translate="no" spellCheck={false} className="mt-3 rounded-control border border-border bg-sunken p-4 font-mono text-body font-normal tracking-normal break-all wrap-anywhere select-all">
        {sheet.token}
      </div>
      <p className="mt-2 text-meta text-muted">Paste it into the device that will save with it. Anyone who has it can add items to your library, but cannot read anything.</p>
      <Button id="token-copy" variant="primary" onClick={() => void copy()} className="mt-6 flex items-center justify-center gap-2">
        <CopyIcon size={20} />
        Copy token
      </Button>
      {/* The result stays until the sheet closes. Fixed words only. */}
      {/* Its height is kept while empty, so "Done" does not move when a result appears. */}
      <div className="mt-2 min-h-5 text-label">
        <p role="status" className="empty:hidden">
          {sheet.copy === "copied" ? (
            <span data-fade-in className="flex items-start gap-2">
              <BesideLine>
                <CheckIcon />
              </BesideLine>
              <span>Copied. Paste it into your device now.{again}</span>
            </span>
          ) : null}
        </p>
        <div role="alert" className="empty:hidden">
          {sheet.copy === "failed" ? <ErrorLine>Couldn&apos;t copy. Press and hold the token to select it, then copy it yourself.{again}</ErrorLine> : null}
        </div>
      </div>
      <Button variant="outlined" onClick={() => act({ type: "done" })} className="mt-3">
        Done
      </Button>
    </>
  );
}

function LeaveStep({ act }: { act(action: TokenScreenAction): void }) {
  return (
    <>
      <h2 id="token-sheet-heading" tabIndex={-1} className={HEADING}>
        Leave without copying?
      </h2>
      <p id="token-leave-text" className="mt-3 text-body-sm">
        This token will not be shown again. If you have not copied it, no device can use it and you will need to create a new one.
      </p>
      <Button variant="primary" onClick={() => act({ type: "back_to_token" })} className="mt-6">
        Back to the token
      </Button>
      <Button variant="outlined" onClick={() => act({ type: "leave" })} className="mt-3">
        Leave without copying
      </Button>
    </>
  );
}

type RevokeStepProps = { sheet: Extract<Sheet, { step: "revoke" }>; label: string; act(action: TokenScreenAction): void; onRevoke(id: string): void };

function RevokeStep({ sheet, label, act, onRevoke }: RevokeStepProps) {
  const busy = sheet.busy;
  return (
    <>
      <Header title="Revoke this token?" onClose={() => act({ type: "close" })} busy={busy} />
      <p className="mt-3 line-clamp-2 text-body font-medium wrap-anywhere">
        <bdi>{label}</bdi>
      </p>
      <p id="token-revoke-text" className="mt-2 text-body-sm text-muted">
        The device using it will stop being able to save, starting now. Items it has already saved stay in your library. A revoked token cannot be turned back on.
      </p>
      <div className="mt-6">
        <div role="alert" className="mb-3 empty:hidden">
          <KeptMessage waiting={busy} shown={sheet.error}>
            {(error) =>
              error === "signed_out" ? (
                <SignedOut />
              ) : error === "session_busy" ? (
                <BusyLine>{BUSY_TOKEN_REVOKE_TEXT}</BusyLine>
              ) : (
                <ErrorLine>Couldn&apos;t revoke the token. It is still active. Check your connection and try again.</ErrorLine>
              )
            }
          </KeptMessage>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!busy) onRevoke(sheet.id);
          }}
          aria-disabled={busy || undefined}
          className={DANGER}
        >
          {busy ? "Revoking…" : "Revoke token"}
        </button>
      </div>
      <Button
        id="token-cancel"
        variant="outlined"
        onClick={() => {
          if (!busy) act({ type: "close" });
        }}
        aria-disabled={busy || undefined}
        className="mt-3 aria-disabled:text-muted"
      >
        Cancel
      </Button>
    </>
  );
}
