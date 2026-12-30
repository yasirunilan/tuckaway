"use client";

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, FOCUS, PRESS_FILLED, TEXT_LINK } from "@/components/button";
import { ClockIcon, ErrorIcon, InfoIcon, PauseCircleIcon, PlusIcon } from "@/components/icons";
import { KeptMessage } from "@/components/kept-message";
import { Switch } from "@/components/switch";
import { TextArea } from "@/components/text-field";
import { BUSY_SHEET_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { clearDeletedNotice } from "@/lib/items/opened";
import { toListItem, type ListItem } from "@/lib/items/summary";
import { sheetSlowDownText } from "@/lib/limits/slow-down";
import { sheetLimitText } from "@/lib/limits/words";
import { classifyText, helperFor } from "@/lib/save/draft";
import type { SkipAiValue } from "@/lib/settings/version";
import { shrinkImage } from "@/lib/save/shrink";
import {
  EMPTY_DRAFT,
  isLastSheet,
  nextSaveNumber,
  sheetSaving,
  sheetSkipAi,
  sheetSkipAiNote,
  skipAiSetting,
  wireSkipAi,
  type ChosenImage,
  type Draft,
  type SaveError,
  type Sending,
  type SubmittedDraft,
} from "@/lib/save/state";
import { warmSave } from "@/lib/save/warm";

import { useSaveRegion } from "./answer-region";
import { usePauseClock } from "./budget-notice";
import { useDialogClosed } from "./dialog-closed";
import { saveButton, shownSaveButton } from "./save-buttons";
import { useSave } from "./save-provider";
import { useSheetOverHome } from "./sheet-over-home";
import { SHEET_BODY, SHEET_HEADER, SheetClose, SheetHandle } from "./sheet-parts";
import { focusStaleNotice } from "./stale-notice";

// Why a save did not happen, in words, in a sheet that came back with what
// was added before a step that would lose it (USE-172, "Copy first"): first
// why it came back, then why its own save was refused. Every other failure
// stays on the row, which says why. Only "no usable answer" blames the
// connection, and only a refusal that another try can get past says to try
// again. The wording is in docs/DESIGN.md.
const SAVE_ERRORS: Record<Extract<SaveError, string>, string> = {
  failed: "Couldn't save. Check your connection and try again.",
  server: "Couldn't save. Something went wrong on our side. Try again.",
  refused: "Couldn't save. Try again.",
  rejected: "Couldn't save this.",
  signed_out: "You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first.",
  account_changed: "This tab is signed in to a different account now. Copy your text, then reload.",
};
const UNUSABLE_IMAGE = "That file can't be saved as an image. Choose a different one.";
// The database's limit on a note. The field stops there, so the endpoint
// never has to refuse a note for its length.
const MAX_NOTE_LENGTH = 10_000;

const SAVE_BUTTON = `items-center gap-2 rounded-full bg-accent font-medium text-on-accent hover:bg-accent-hover ${PRESS_FILLED} ${FOCUS}`;
/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
/**
 * Set on the root while the floating Save button is drawn. Below 768px the
 * page then keeps room for the button at the bottom, so a control that takes
 * focus is scrolled clear of it (USE-184; see globals.css). Set by the
 * button's ref: React lets go of it while the router keeps home hidden, and
 * there is no button while the tab is out of date, so no room is kept then.
 */
const FLOATING_SAVE = "data-floating-save";
// Counted, so that one button's clean-up never takes the room from another's.
let floatingSaves = 0;

function floatingSaveButton(element: HTMLElement | null) {
  const forget = saveButton(element);
  if (!element) return forget;
  const root = element.ownerDocument.documentElement;
  floatingSaves += 1;
  root.setAttribute(FLOATING_SAVE, "");
  return () => {
    forget?.();
    floatingSaves -= 1;
    if (floatingSaves === 0) root.removeAttribute(FLOATING_SAVE);
  };
}

/**
 * Whether the page keeps room for the floating Save button now: the button
 * is drawn, and the screen is narrower than 48rem, as in globals.css. From
 * 48rem the button is hidden and there is no room (USE-258).
 */
export function floatingSaveRoomKept(): boolean {
  return document.documentElement.hasAttribute(FLOATING_SAVE) && window.matchMedia("(width < 48rem)").matches;
}

/** The Save button of the top bar. Desktop only: on a phone it floats at the bottom. */
export function TopBarSave() {
  const { dispatch } = useSave();
  return (
    <button type="button" ref={saveButton} onClick={() => dispatch({ type: "open" })} className={`hidden min-h-12 px-4 text-body-sm md:inline-flex ${SAVE_BUTTON}`}>
      <PlusIcon size={20} />
      Save
    </button>
  );
}

/**
 * Tells the add sheet the owner's "Don't analyze new items" setting, as the
 * page that holds it was drawn. Draws nothing. Placed after the list, so the
 * list has claimed the shared state for this account first. Back can show
 * this page again with these props after the setting was changed; the value
 * then arrives older than the one the state holds, and is dropped there.
 */
export function SkipAiSetting({ owner, value }: { owner: string; value: SkipAiValue | null }) {
  const { dispatch } = useSave();
  const skipAiByDefault = value?.skipAiByDefault ?? null;
  const updatedAt = value?.updatedAt ?? null;
  useEffect(() => dispatch({ type: "setting", owner, skipAiByDefault, updatedAt }), [dispatch, owner, skipAiByDefault, updatedAt]);
  return null;
}

/**
 * The floating Save button and the sheet it opens. Saving starts here and
 * not in the form: the sheet closes at the tap, and the row carries the save
 * from then on (USE-172). A sheet that came back to copy first stays open
 * until the answer, which the state brings to it.
 */
export function AddControl() {
  const { state: sheet, dispatch, send } = useSave();
  // What is in the form right now. The form tells us as it changes, so that
  // closing the sheet, by any route, can keep the draft instead of losing it.
  const current = useRef<Draft>(EMPTY_DRAFT);
  const close = () => dispatch({ type: "close", draft: current.current });
  const dialog = useRef<HTMLDialogElement>(null);
  // What had focus when the sheet opened: the Save button that was pressed.
  const opener = useRef<HTMLElement | null>(null);
  const busy = sheetSaving(sheet);
  const last = isLastSheet(sheet);
  // What the sheet showed while it was last open. It slides down after it
  // has closed (USE-311), and leaves as it was: a save's "Saving…", an error
  // line and the last sheet's own button stay until it has gone, so the
  // sheet doesn't change or shrink on its way out. Taken during the render,
  // like `noted` in the form.
  const [leaving, setLeaving] = useState({ error: sheet.error, busy, last });
  if (sheet.open && (leaving.error !== sheet.error || leaving.busy !== busy || leaving.last !== last)) setLeaving({ error: sheet.error, busy, last });
  const shown = sheet.open ? { error: sheet.error, busy, last } : leaving;
  const setting = skipAiSetting(sheet);
  const said = useSaveRegion(sheet, useSheetOverHome());
  // The state knows the dialog is closed: true while it is, false from each
  // showModal(). Kept here and not read from the state, which a second event
  // of the same close can reach before React has drawn the first one's change.
  const toldClosed = useRef(true);

  // The native dialog gives the focus trap. Focus going back to the button
  // that opened it is done here too, by every route that closes the sheet, so
  // it holds wherever the browser leaves focus on the page itself.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (sheet.open && !element.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      toldClosed.current = false;
      element.showModal();
      // The dialog would pick its first control, the close button.
      element.querySelector("textarea")?.focus();
    } else if (!sheet.open) {
      toldClosed.current = true;
      // Closed already when the browser closed it on its own.
      if (element.open) element.close();
      const back = opener.current;
      opener.current = null;
      const now = document.activeElement;
      const lost = now === null || now === document.body || element.contains(now);
      if (!back || !lost) return;
      // Closed over the out-of-date notice: what opened the sheet went with
      // the screen, and the notice is read from its heading (USE-248).
      if (focusStaleNotice()) return;
      if (back.isConnected) back.focus();
      // The control that opened the sheet is gone, as the guide's "Save
      // something" goes once the first item is saved (USE-107): the Save
      // button on screen takes focus.
      else shownSaveButton()?.focus();
    }
  }, [sheet.open, sheet.key]);

  // The next sheet that copy first brings back opens in place of one that
  // closed or saved: the dialog stays open, the form is drawn again, and the
  // control that had focus goes with the old one. Focus moves to the new
  // sheet's field, as when the sheet opens, in the task that drew it (USE-240).
  // The effect above leaves this case alone, and as a passive effect it could
  // let the page be painted first. Focus that is still somewhere stays.
  const drawnKey = useRef(sheet.key);
  useLayoutEffect(() => {
    const before = drawnKey.current;
    drawnKey.current = sheet.key;
    const element = dialog.current;
    if (!element?.open || !sheet.open || before === sheet.key) return;
    const now = document.activeElement;
    if (now !== null && now !== document.body && now !== element) return;
    element.querySelector("textarea")?.focus();
  }, [sheet.open, sheet.key]);

  // A save is likely once the sheet is open: the function that takes it
  // starts while the person types or picks (USE-172). With a picture already
  // chosen, the upload's too.
  const withImage = sheet.open && sheet.draft.image !== null;
  useEffect(() => {
    if (!sheet.open) return;
    warmSave("capture");
    if (withImage) warmSave("upload");
  }, [sheet.open, sheet.key, withImage]);

  // Leaving home (the router keeps it, hidden) closes the sheet as Escape
  // does, and the draft is kept for the next time it opens (USE-149). A
  // native dialog keeps its own open state: left open, it would stay modal
  // over the page shown next. The state is told here, once: a second close
  // would close a failed save that the first brought back.
  const homeShown = useRef(false);
  useLayoutEffect(() => {
    homeShown.current = true;
    const element = dialog.current;
    return () => {
      homeShown.current = false;
      if (!element?.open) return;
      // Home is drawn again without the sheet: focus stays where it is then.
      opener.current = null;
      element.close();
      dispatch({ type: "close", draft: current.current });
    };
  }, [dispatch]);

  /**
   * The browser closed the dialog on its own: the state is told once,
   * whichever of its events comes first, and a failed save waiting its turn
   * then opens in the sheet again. Not while home is hidden, when the
   * clean-up above has told it already.
   */
  function closedByBrowser(element: HTMLDialogElement) {
    if (!homeShown.current || element.open || toldClosed.current) return;
    toldClosed.current = true;
    close();
  }
  useDialogClosed(dialog, closedByBrowser);

  /**
   * The row shows at once, saving, and the sheet closes (USE-172); a sheet
   * that came back stays open instead. `key` names the sheet as it opened,
   * so a save sent from a sheet opened for an account that has since left is
   * dropped.
   */
  function submit(draft: SubmittedDraft, key: number) {
    const { id, image } = draft;
    // The switch as shown: the row says "Not analyzed" by it if the reply doesn't say.
    const quiet = sheetSkipAi(draft.skipAiChoice, setting);
    // Left out unless the owner chose for this item, so the server applies the setting as it is now.
    const skipAi = wireSkipAi(draft.skipAiChoice, setting);
    const row = { id, status: "saving" as const, skipAi: quiet, createdAt: new Date().toISOString(), title: null };
    let item: ListItem;
    let sending: Sending;
    if (image) {
      item = toListItem({ ...row, kind: "image", sourceUrl: null, note: null }, image.previewUrl);
      sending = { kind: "image", input: { id, blob: image.blob, contentType: image.contentType, note: draft.text, skipAi, small: image.small } };
    } else {
      const text = classifyText(draft.text);
      if (text.kind === "empty") return;
      item = toListItem({ ...row, kind: text.kind, sourceUrl: text.kind === "link" ? text.url : null, note: text.kind === "note" ? text.note : null });
      sending = { kind: "text", input: text.kind === "link" ? { kind: "link", id, url: text.url, skipAi } : { kind: "note", id, note: text.note, skipAi } };
    }
    // Its place among this visit's saves, which the device's clock above can't give (USE-336).
    item = { ...item, savedHere: nextSaveNumber() };
    // A save is news of its own: home's "Item deleted." line goes.
    clearDeletedNotice();
    dispatch({ type: "start", key, item, draft, sending, quiet });
    send(id, sending, sheet.owner);
  }

  return (
    <>
      {/* Not offered on a page that is out of date: nothing can be saved from it. */}
      {sheet.stale ? null : (
        <button
          type="button"
          ref={floatingSaveButton}
          onClick={() => dispatch({ type: "open" })}
          // Not shown while a row's Delete is (USE-214), so it never covers it.
          className={`fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-10 inline-flex min-h-14 px-5 text-body md:hidden [body:has([data-row-open])_&]:hidden touch:[body:has([data-row-delete]:focus-visible)_&]:hidden ${SAVE_BUTTON}`}
        >
          <PlusIcon size={20} />
          Save
        </button>
      )}

      <dialog
        ref={dialog}
        aria-labelledby="save-heading"
        // Escape, or Android's back gesture: the state closes the sheet, as the
        // close button does, and the effect above closes the dialog. The
        // browser does not close it first, so a failed save waiting its turn
        // opens in the same sheet. A `cancel` that cannot be prevented, as
        // after a close request with no press on the page since the last one,
        // is followed by the browser's own close, which closedByBrowser tells
        // the state: told here as well, the waiting save would be shown in a
        // dialog the browser then closes (USE-149). No `cancel` comes while
        // home is hidden: the clean-up above closes the dialog first, and the
        // browser sends `cancel` only to an open modal dialog.
        onCancel={(event) => {
          if (!event.cancelable) return;
          event.preventDefault();
          close();
        }}
        // A tap on the scrim lands on the dialog itself; anything inside it lands on a child.
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-3rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
      >
        <AddForm
          key={sheet.key}
          initial={sheet.draft}
          setting={setting}
          error={shown.error}
          busy={shown.busy}
          last={shown.last}
          onSubmit={(draft) => submit(draft, sheet.key)}
          onDraft={(draft) => {
            current.current = draft;
          }}
          onClose={close}
        />
      </dialog>

      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}

/** What stands above "Save": the icon and colour it is drawn with, its words, and the way out offered with them. */
type SheetMessage = { look: "error" | "limit" | "pause"; text: string; way: SaveError | null } | { look: "busy"; way: SaveError | null };

function SheetMessageLines({ message }: { message: SheetMessage }) {
  return (
    <>
      {message.look === "busy" ? (
        <p data-fade-in className="flex items-start gap-2 text-label text-pending">
          <BesideLine>
            <ClockIcon />
          </BesideLine>
          {/* The draft lives only in this page's memory, so the words say so: "screen" on a phone, "tab" from 768px. */}
          <span>
            Couldn&apos;t save. <span className="md:hidden">{BUSY_SHEET_TEXT.screen}</span>
            <span className="max-md:hidden">{BUSY_SHEET_TEXT.tab}</span>
          </span>
        </p>
      ) : message.look === "error" ? (
        <p data-fade-in className="flex items-start gap-2 text-label text-danger">
          <BesideLine>
            <ErrorIcon />
          </BesideLine>
          <span>{message.text}</span>
        </p>
      ) : (
        <p data-fade-in className="flex items-start gap-2 text-label text-foreground">
          <BesideLine>{message.look === "pause" ? <PauseCircleIcon className="text-pending" /> : <InfoIcon />}</BesideLine>
          <span>{message.text}</span>
        </p>
      )}
      {message.way === "signed_out" ? (
        // A plain link, so the sign-in page loads as a new document.
        <a href={SIGN_IN_PATH} className={TEXT_LINK}>
          Sign in again
        </a>
      ) : null}
      {message.way === "account_changed" ? (
        <Button variant="text" onClick={() => window.location.reload()}>
          Reload
        </Button>
      ) : null}
    </>
  );
}

type AddFormProps = {
  initial: Draft;
  /** The owner's "Don't analyze new items", or null when not known. */
  setting: boolean | null;
  /** Why the draft came back unsaved (copy first), or why its save from here was refused, or null. */
  error: SaveError | null;
  /** A sheet that came back waits for its own save: held as it is, and Save marked busy. */
  busy: boolean;
  /** Whether no other draft can come back after this one: only then is the step that would lose them offered. */
  last: boolean;
  onSubmit(draft: SubmittedDraft): void;
  /** Told what the form holds, at the start and after every change. */
  onDraft(draft: Draft): void;
  onClose(): void;
};

function AddForm({ initial, setting, error, busy, last, onSubmit, onDraft, onClose }: AddFormProps) {
  const [text, setText] = useState(initial.text);
  const [image, setImage] = useState<ChosenImage | null>(initial.image);
  // Null until the owner touches the switch: it then follows the setting.
  const [skipAiChoice, setSkipAiChoice] = useState(initial.skipAiChoice);
  // Kept while the draft is unchanged, so trying again repeats the same save
  // instead of making a second item. Any edit makes it a new one.
  const [attemptId, setAttemptId] = useState(initial.id);
  const [imageError, setImageError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  // The image button that takes focus when the other one goes, set only if
  // focus was on the one that goes: focus moved on meanwhile stays where it
  // is (USE-240). Moved in a layout effect, so in the same task as the change
  // that removes the old button, before anything is painted.
  const focusNext = useRef<"remove" | "choose" | null>(null);
  const { previews } = useSave();

  useLayoutEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "remove") removeButton.current?.focus();
    if (next === "choose") chooseButton.current?.focus();
  }, [image]);

  const typed = classifyText(text);
  // A limit (USE-102, USE-101) is not an error in `danger`: it has its own icon and the server's numbers.
  // An image refused for space can still be saved as a note when the field had text. That is
  // taken when the refusal arrives (the field is read-only while saving), so the alert's words
  // do not change, and are not read out again, as the person types.
  const [noted, setNoted] = useState({ error, hasText: text.trim() !== "" });
  if (noted.error !== error) setNoted({ error, hasText: text.trim() !== "" });
  const { now } = usePauseClock(0);
  // Too many requests (USE-116): for a minute it is this slot's error, as any refusal for now; for the day, a wait with its time.
  const slowed = !imageError && error !== null && typeof error !== "string" && error.outcome === "slow_down" ? sheetSlowDownText(error.slowDown) : null;
  // Tuckaway is busy (USE-162): a line of its own in the Notice style, never red. Save stays as it is and sends the same item.
  const busyLine = !imageError && error !== null && typeof error !== "string" && error.outcome === "session_busy";
  const limit =
    !imageError && error !== null && typeof error !== "string" && error.outcome !== "slow_down" && error.outcome !== "session_busy"
      ? sheetLimitText(error, now, {}, noted.hasText)
      : slowed?.icon === "pause"
        ? { icon: "pause" as const, text: slowed.text }
        : null;
  const shownError = imageError ?? (typeof error === "string" ? SAVE_ERRORS[error] : slowed?.icon === "error" ? slowed.text : null);
  // The way out that goes with the message, only in the last sheet that
  // comes back: it loses whatever hasn't been shown yet.
  const way = imageError || !last ? null : error;
  // One value for all that is drawn above "Save", so that its space stays as it was while the save waits (USE-241).
  const message: SheetMessage | null =
    shownError !== null ? { look: "error", text: shownError, way } : busyLine ? { look: "busy", way } : limit ? { look: limit.icon === "pause" ? "pause" : "limit", text: limit.text, way } : null;

  useEffect(() => {
    onDraft({ id: attemptId, text, image, skipAiChoice });
    // `onDraft` is a new function on every render of the parent and does the same each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attemptId, text, image, skipAiChoice]);

  async function choose(file: File | undefined) {
    if (!file) return;
    // The upload's function starts while the picture is made smaller (USE-172).
    warmSave("upload");
    setImageError(null);
    setReading(true);
    const shrunk = await shrinkImage(file);
    setReading(false);
    if (!shrunk) {
      setImageError(UNUSABLE_IMAGE);
      return;
    }
    const previewUrl = URL.createObjectURL(shrunk.blob);
    previews.track(previewUrl);
    if (chooseButton.current !== null && document.activeElement === chooseButton.current) focusNext.current = "remove";
    setImage({ ...shrunk, previewUrl });
    setAttemptId(null);
  }

  function removeImage() {
    if (image) previews.release(image.previewUrl);
    if (removeButton.current !== null && document.activeElement === removeButton.current) focusNext.current = "choose";
    setImage(null);
    setAttemptId(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || reading || (typed.kind === "empty" && !image)) return;
    const id = attemptId ?? crypto.randomUUID();
    setAttemptId(id);
    onSubmit({ id, text, image, skipAiChoice });
  }

  return (
    <form onSubmit={submit} noValidate className={SHEET_BODY}>
      {/* Always: this sheet can be closed while it saves. */}
      <SheetHandle />
      <div className={`${SHEET_HEADER} gap-[12px]`}>
        <h2 id="save-heading" className="font-serif text-heading font-medium">
          Save something
        </h2>
        <SheetClose onClose={onClose} />
      </div>

      <div className="mt-4">
        <TextArea
          id="save-text"
          label={image ? "Note (optional)" : "Link or note"}
          helper={image ? undefined : helperFor(typed)}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setAttemptId(null);
          }}
          maxLength={MAX_NOTE_LENGTH}
          // While the save is on its way, what is in the field is what is being saved.
          readOnly={busy}
          autoCapitalize="none"
        />
      </div>

      <div className="@container mt-4">
        {image ? (
          // "Remove" goes under the two lines when their longest word can't fit
          // beside it (USE-252): the group wraps, and nothing in it gets narrower
          // than that word. The preview then lines up with the first line. That
          // width is the preview, two gaps, "removed" and "Remove": work it out
          // again if one of them changes.
          <div className="flex items-center gap-3 @max-[calc(64px+8.02rem)]:items-start">
            {/* A local preview of the file about to be uploaded; nothing is fetched. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image.previewUrl} alt="" className="size-[64px] shrink-0 rounded-control bg-sunken object-cover" />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <div className="min-w-min flex-1 basis-0">
                <p className="text-body-sm">1 image chosen</p>
                <p className="text-meta text-muted">Made smaller and location removed before upload.</p>
              </div>
              <Button
                ref={removeButton}
                variant="text"
                onClick={() => {
                  if (!busy) removeImage();
                }}
                aria-disabled={busy || undefined}
                className="shrink-0 aria-disabled:text-muted"
              >
                Remove
              </Button>
            </div>
          </div>
        ) : (
          <>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              tabIndex={-1}
              aria-hidden="true"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                // Cleared so that choosing the same file again is noticed.
                event.target.value = "";
                void choose(file);
              }}
            />
            {/* Only marked, never disabled, while the sheet saves or a chosen image is made smaller, so it keeps focus. */}
            <Button
              ref={chooseButton}
              variant="outlined"
              onClick={() => {
                if (!busy && !reading) picker.current?.click();
              }}
              aria-disabled={busy || reading || undefined}
              className="aria-disabled:text-muted"
            >
              Choose an image
            </Button>
          </>
        )}
      </div>

      <div className="mt-4">
        <Switch
          id="save-skip-ai"
          label="Don't analyze"
          helper="Never sent to AI. Search will only match what you typed."
          note={sheetSkipAiNote(skipAiChoice, setting)}
          noteDescribes
          checked={sheetSkipAi(skipAiChoice, setting)}
          onChange={(checked) => {
            // Only this item: the setting is never changed from here.
            setSkipAiChoice(checked);
            setAttemptId(null);
          }}
          locked={busy}
          block
        />
      </div>

      {/* Always present, so a screen reader announces an error when it appears. */}
      <div role="alert" className="mt-2 empty:hidden">
        <KeptMessage waiting={busy} shown={message}>
          {(said) => <SheetMessageLines message={said} />}
        </KeptMessage>
      </div>

      {/* The sheet closes at the press, so Save waits only in a sheet that came back to copy first.
          Saving, it is only marked busy, so it keeps focus; `submit` ignores every press meanwhile. Disabled
          only for a reason that isn't a wait for the save: nothing to save, or a chosen image still being read. */}
      <Button
        type="submit"
        variant="primary"
        disabled={reading || (typed.kind === "empty" && !image)}
        aria-disabled={busy || undefined}
        className={`mt-4 ${BUSY}`}
      >
        {busy ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
