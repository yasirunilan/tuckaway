"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, FOCUS, PRESS, TEXT_LINK } from "@/components/button";
import { CloseIcon, ErrorIcon, PadlockIcon, PencilIcon } from "@/components/icons";
import { KeptMessage } from "@/components/kept-message";
import { LateAlert } from "@/components/late-alert";
import { BUSY_EDIT_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  addTyped,
  openSheet,
  removeTag,
  saveFailed,
  savedWords,
  startSave,
  tagMessageParts,
  titleMessageText,
  typeAdd,
  typeTitle,
  type EditSheet,
  type SaveProblem,
} from "@/lib/items/correct-state";
import type { ItemDetail } from "@/lib/items/detail";
import { correctItem, type Fetcher } from "@/lib/items/detail-client";

import { BusyLine } from "../../busy-line";
import { WORDS_AFTER_MS, whenSheetMayOpen } from "../../page-shown";
import { useLeavingSheet } from "../../sheet-leaving";
import { SHEET_BODY, SHEET_HEADER, SheetClose, SheetHandle } from "../../sheet-parts";

// "Edit title and tags" under the item page's header, and its sheet (USE-50,
// docs/DESIGN.md "Correcting an item's title and tags"). The rules are in
// `src/lib/items/correct-state.ts`; this draws them.
//
// Saved text is drawn as text nodes only. The title field's value is the one
// place where saved text is a form value. No placeholder, and nothing saved
// in an attribute, a live region or a name: "Remove {tag}" is a visually
// hidden "Remove " and the tag as text inside the button.

const browserFetch: Fetcher = (input, init) => fetch(input, init);

/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
const FIELD = "w-full rounded-control bg-surface text-body text-foreground";
// The Text field's borders. Side padding in px, so the text is 17px from the
// edge in every state and does not move sideways on focus at large text sizes (USE-75).
const FIELD_BORDER = "border border-border-strong px-[16px] outline-none focus:border-2 focus:border-accent focus:px-[15px]";
const FIELD_ERROR = "border-2 border-danger px-[15px] outline-accent focus:outline-2 focus:outline-offset-2";

const PROBLEM_TEXT: Record<Exclude<SaveProblem, "signed_out" | "session_busy">, string> = {
  failed: "Couldn't save your changes. Check your connection and try again.",
  server_error: "Couldn't save your changes. Something went wrong on our side. Try again.",
  refused: "Couldn't save these changes. The item may have changed while you were editing. Cancel, then edit it again.",
};

const HELPER = "Use English words. Tags become lower case when you add them. To add several, separate them with commas.";
const PRIVACY = "Changes you make here are never sent to an AI provider.";

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p data-fade-in className="flex items-start gap-2 text-label text-danger">
      <BesideLine>
        <ErrorIcon />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

/** Why the last press saved nothing. */
function ProblemWords({ problem }: { problem: SaveProblem }) {
  if (problem === "session_busy") return <BusyLine>{BUSY_EDIT_TEXT}</BusyLine>;
  if (problem !== "signed_out") return <ErrorLine>{PROBLEM_TEXT[problem]}</ErrorLine>;
  return (
    <>
      <ErrorLine>You&apos;ve been signed out, so your changes weren&apos;t saved. Sign in again to continue.</ErrorLine>
      {/* A plain link, so the sign-in page loads as a new document. */}
      <a href={SIGN_IN_PATH} className={TEXT_LINK}>
        Sign in again
      </a>
    </>
  );
}

type EditTitleAndTagsProps = {
  item: ItemDetail;
  owner: string;
  /** Saved: the item as stored, and the words the page says once the sheet has closed. */
  onSaved(item: ItemDetail, words: string): void;
  /** The page behind read the item again after a refusal or a lost answer. */
  onItem(item: ItemDetail): void;
  /** The session is another account's now. Nothing was changed. */
  onAccountChanged(): void;
  /** The item is not there any more. */
  onGone(): void;
  /** For tests: the sheet as it is drawn at a given moment. */
  initial?: EditSheet;
};

export function EditTitleAndTags({ item, owner, onSaved, onItem, onAccountChanged, onGone, initial }: EditTitleAndTagsProps) {
  const [sheet, setSheet] = useState<EditSheet | null>(initial ?? null);
  const working = useRef(false);
  // An answer waiting to be shown: a failure that landed while the dialog
  // was closed, its page hidden or not yet open again (USE-201). It is let go
  // on the owner's next action in the sheet, never by an effect: Strict Mode
  // runs the hide's clean-up again as the page is shown.
  const unseen = useRef(false);
  // The sheet was kept through the hide, and opens by itself once its page is shown and it may.
  const reopen = useRef(false);
  // A sheet that opens by itself with a failure puts the failure's words in a moment after it is open, so they are read after its name.
  const [quiet, setQuiet] = useState(false);
  const wordsLater = useRef<ReturnType<typeof setTimeout>>(undefined);
  const composing = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleField = useRef<HTMLTextAreaElement>(null);
  const addField = useRef<HTMLInputElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const crosses = useRef<(HTMLButtonElement | null)[]>([]);
  // Hidden pages stay in the document, so every id is this sheet's own.
  const ids = { heading: useId(), title: useId(), titleNote: useId(), tags: useId(), add: useId(), addNote: useId() };
  const open = sheet !== null;

  // Whether the dialog is open follows the state and nothing else. In the
  // task that draws the change: a sheet that closes is inert from then on, and
  // a page shown again has focus nowhere (USE-399).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      if (!reopen.current) {
        element.showModal();
        return;
      }
      // Shown again with its save out or its failure unseen, it opens by
      // itself once no page change runs and no other sheet is open. Until
      // then focus is on its button, as after it closes (docs/DESIGN.md 2d).
      opener.current?.focus({ preventScroll: true });
      return whenSheetMayOpen(element, () => {
        reopen.current = false;
        element.showModal();
        // Busy, on "Saving…", which says so; after a failure, where opening puts it.
        (working.current ? save : heading).current?.focus();
        wordsLater.current = setTimeout(() => setQuiet(false), WORDS_AFTER_MS);
      });
    }
    if (!open && element.open) element.close();
  }, [open]);

  // Leaving the page (it is kept, hidden, by the router) closes the dialog.
  // It drops the sheet and what was typed, unless its save is out or its
  // failure unseen: then the sheet keeps what was sent, and its answer lands
  // in it as if the owner had never left (USE-201). The dialog's close event
  // comes after the page is hidden, before React draws it again, so its
  // handler still sees the sheet open.
  const hidden = useRef(false);
  useLayoutEffect(() => {
    hidden.current = false;
    const element = dialog.current;
    return () => {
      hidden.current = true;
      clearTimeout(wordsLater.current);
      if (working.current || unseen.current) {
        reopen.current = true;
        // Its words go in again a moment after it opens.
        if (unseen.current) setQuiet(true);
      } else setSheet(null);
      element?.close();
    };
  }, []);

  const focus = sheet?.focus;
  useLayoutEffect(() => {
    if (!focus) return;
    const target = { heading: heading.current, title: titleField.current, add: addField.current, save: save.current, cross: crosses.current[focus.index] ?? null }[focus.to];
    target?.focus();
  }, [focus]);

  // The title field and the add field act on line breaks that arrive as
  // text, with no key event, as some Android keyboards send them.
  useEffect(() => {
    const title = titleField.current;
    const add = addField.current;
    if (!title || !add) return;
    const breaks = (event: InputEvent) => event.inputType === "insertLineBreak" || event.inputType === "insertParagraph";
    const onTitle = (event: InputEvent) => {
      if (!breaks(event)) return;
      event.preventDefault();
      addField.current?.focus();
    };
    const onAdd = (event: InputEvent) => {
      if (!breaks(event)) return;
      event.preventDefault();
      unseen.current = false;
      setSheet((now) => (now ? addTyped(now) : now));
    };
    title.addEventListener("beforeinput", onTitle);
    add.addEventListener("beforeinput", onAdd);
    return () => {
      title.removeEventListener("beforeinput", onTitle);
      add.removeEventListener("beforeinput", onAdd);
    };
  }, [open]);

  function openIt() {
    // Kept, it is on its way open by itself.
    if (sheet !== null) return;
    setQuiet(false);
    setSheet(openSheet(item));
  }

  /** What the owner does in the sheet. A failure waiting to be shown has been seen by then. */
  function edit(change: (now: EditSheet) => EditSheet) {
    unseen.current = false;
    setSheet((now) => (now ? change(now) : now));
  }

  /** Cancel, the close button, Escape and the scrim: every change is dropped, without asking. */
  function close() {
    if (working.current) return;
    unseen.current = false;
    setSheet(null);
    opener.current?.focus();
  }

  async function saveIt() {
    if (working.current || !sheet) return;
    unseen.current = false;
    const step = startSave(sheet);
    if (step.step === "close") {
      close();
      return;
    }
    if (step.step === "stay") {
      setSheet(step.sheet);
      return;
    }
    working.current = true;
    setSheet(step.sheet);
    const answer = await correctItem(browserFetch, item.id, owner, step.change);
    working.current = false;
    // Whether the owner sees the answer land: the dialog is open on a page that is shown (USE-201).
    const seen = dialog.current?.open === true;
    const failed = (problem: SaveProblem) => {
      if (seen) {
        setQuiet(false);
        setSheet((now) => (now ? saveFailed(now, problem) : now));
        return;
      }
      // Shown once the sheet opens by itself; focus goes where opening puts it then.
      unseen.current = true;
      setQuiet(true);
      setSheet((now) => (now ? { ...saveFailed(now, problem), focus: null } : now));
    };
    switch (answer.result) {
      case "saved":
        reopen.current = false;
        setSheet(null);
        // Focus moves only out of the sheet it was in.
        if (seen) opener.current?.focus();
        onSaved(answer.item, savedWords(step.titleSaid, step.tagsSaid));
        return;
      case "account_changed":
        reopen.current = false;
        setSheet(null);
        onAccountChanged();
        return;
      case "not_found":
        reopen.current = false;
        setSheet(null);
        onGone();
        return;
      case "signed_out":
      case "session_busy":
        // Nothing was saved, and the read after it is not made: busy would meet it too (USE-226).
        failed(answer.result);
        return;
      default:
        // The page behind shows what the read found; the sheet keeps the list it opened with.
        if (answer.item) onItem(answer.item);
        failed(answer.result);
    }
  }

  // What is drawn: the sheet as it is, and while it slides out, as it was at its last moment open (USE-332).
  const view = useLeavingSheet(dialog, open, { sheet })?.sheet ?? null;
  const busy = view?.busy ?? false;
  const titleMessage = view?.titleMessage ? titleMessageText(view.titleMessage) : null;
  const tagMessage = view?.tagMessage ? tagMessageParts(view.tagMessage) : null;

  return (
    <>
      <button ref={opener} type="button" onClick={openIt} className={`-mx-2 mt-1 inline-flex min-h-12 items-start gap-1.5 rounded-control px-2 py-[calc((3rem-1lh)/2)] text-left text-label font-medium text-accent hover:text-accent-hover ${PRESS} ${FOCUS}`}>
        <BesideLine>
          <PencilIcon />
        </BesideLine>
        <span>Edit title and tags</span>
      </button>

      <dialog
        ref={dialog}
        // While it slides out, nothing in it can be reached (USE-332).
        inert={(!open && view !== null) || undefined}
        aria-labelledby={ids.heading}
        onKeyDown={(event: KeyboardEvent<HTMLDialogElement>) => {
          if (event.key !== "Escape") return;
          // Handled here, so the browser does not close the dialog on its own.
          event.preventDefault();
          close();
        }}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClose={(event) => {
          // Closed because the page was left: it stays closed. A hidden page
          // runs no effects, so opened again it would stay modal over the
          // page shown next, and nothing there could be used (USE-187).
          if (hidden.current) return;
          // A close event comes at the next frame. One from a close before,
          // arriving once the sheet has been opened again, is about that close:
          // the sheet stays open (USE-332).
          if (event.currentTarget.open) return;
          // The hide's close, come once the page is shown again: the sheet opens by itself when it may (USE-201).
          if (reopen.current) return;
          // The browser closed it while it may not be closed: it comes back.
          if (open && working.current) event.currentTarget.showModal();
          else if (open) close();
        }}
        // A tap on the scrim lands on the dialog itself; anything inside it lands on a child.
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
      >
        {view ? (
          <div className={SHEET_BODY}>
            <SheetHandle closes={!busy} />
            <div className={`${SHEET_HEADER} gap-3`}>
              <h2 ref={heading} id={ids.heading} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
                Edit title and tags
              </h2>
              <SheetClose onClose={close} busy={busy} />
            </div>

            <div className="mt-4 flex flex-col">
              <label htmlFor={ids.title} className="text-label font-medium">
                Title
              </label>
              <textarea
                ref={titleField}
                id={ids.title}
                name="title"
                rows={1}
                dir="auto"
                autoCapitalize="sentences"
                autoComplete="off"
                spellCheck
                enterKeyHint="next"
                value={view.title}
                readOnly={busy}
                aria-invalid={titleMessage ? true : undefined}
                aria-describedby={titleMessage ? ids.titleNote : undefined}
                onChange={(event) => {
                  const text = event.target.value;
                  edit((now) => typeTitle(now, text));
                }}
                onKeyDown={(event) => {
                  // Enter never saves: on Android the action key is often pressed only to close the keyboard.
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  addField.current?.focus();
                }}
                className={`mt-2 field-sizing-content max-h-[calc(5lh+1.5rem)] min-h-[3.25rem] resize-none py-3 ${FIELD} ${titleMessage ? FIELD_ERROR : FIELD_BORDER} focus:py-[11px]`}
              />
              <div id={ids.titleNote} className="mt-2 empty:hidden">
                {titleMessage ? <ErrorLine>{titleMessage}</ErrorLine> : null}
              </div>
              {/* Says the message 2 seconds after it shows, as in TextField (USE-362). Each check makes a new message. */}
              {titleMessage ? <LateAlert words={titleMessage} answer={view.titleMessage} /> : null}
            </div>

            <fieldset className="mt-6">
              <legend id={ids.tags} className="text-label font-medium">
                Tags
              </legend>
              {view.tags.length === 0 ? (
                <p className="mt-2 text-body-sm text-muted">No tags.</p>
              ) : (
                <ul aria-labelledby={ids.tags} className="mt-2 flex flex-wrap text-body-sm">
                  {view.tags.map((tag, index) => (
                    <li key={`${index}:${tag}`} className="flex max-w-full items-start">
                      {/* The cross is 48px at every text size, and level with the tag's first line whichever of the two is taller. */}
                      <bdi className="py-[max(0px,calc((48px-1lh)/2))] wrap-anywhere">{tag}</bdi>
                      <button
                        ref={(element) => {
                          crosses.current[index] = element;
                        }}
                        type="button"
                        onClick={() => edit((now) => removeTag(now, index))}
                        aria-disabled={busy || undefined}
                        className={`mt-[max(0px,calc((1lh-48px)/2))] flex size-[48px] shrink-0 items-center justify-center rounded-control text-muted hover:bg-sunken hover:text-foreground active:text-foreground ${PRESS} ${FOCUS}`}
                      >
                        <span className="sr-only">
                          Remove <bdi>{tag}</bdi>
                        </span>
                        <CloseIcon />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <label htmlFor={ids.add} className="sr-only">
                  Add a tag
                </label>
                <input
                  ref={addField}
                  id={ids.add}
                  name="tag"
                  type="text"
                  enterKeyHint="enter"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck
                  value={view.add}
                  readOnly={busy}
                  aria-invalid={tagMessage ? true : undefined}
                  aria-describedby={ids.addNote}
                  onChange={(event) => {
                    const text = event.target.value;
                    edit((now) => typeAdd(now, text, composing.current));
                  }}
                  onCompositionStart={() => {
                    composing.current = true;
                  }}
                  onCompositionEnd={(event) => {
                    composing.current = false;
                    const text = event.currentTarget.value;
                    edit((now) => typeAdd(now, text));
                  }}
                  onKeyDown={(event) => {
                    // Enter adds, and never saves. Backspace only ever edits the text.
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    edit(addTyped);
                  }}
                  className={`min-h-[3.25rem] min-w-[min(10rem,100%)] flex-1 ${FIELD} ${tagMessage ? FIELD_ERROR : FIELD_BORDER}`}
                />
                <Button
                  variant="outlined"
                  onClick={() => edit(addTyped)}
                  aria-disabled={busy || undefined}
                  className="w-auto! shrink-0 aria-disabled:text-muted"
                >
                  Add<span className="sr-only"> tag</span>
                </Button>
              </div>
              {/* A message replaces the helper, as the Text field's error does. */}
              <div id={ids.addNote} className="mt-2">
                {tagMessage ? (
                  <ErrorLine>
                    {tagMessage.before}
                    {tagMessage.character !== undefined ? <bdi>{tagMessage.character}</bdi> : null}
                    {tagMessage.after ?? null}
                  </ErrorLine>
                ) : (
                  <p className="text-meta text-muted">{view.repeat ? "Already a tag." : HELPER}</p>
                )}
              </div>
              {tagMessage ? <LateAlert words={[tagMessage.before, tagMessage.character, tagMessage.after].join("")} answer={view.tagMessage} /> : null}
            </fieldset>

            <p className="mt-4 flex items-start gap-2 text-meta text-muted">
              <BesideLine>
                <PadlockIcon />
              </BesideLine>
              <span>{PRIVACY}</span>
            </p>

            <div className="mt-6">
              {/* Always present, so a screen reader announces a problem when it appears. */}
              <div role="alert" className="mb-3 empty:hidden">
                <KeptMessage waiting={busy} shown={quiet ? null : view.problem}>
                  {(problem) => <ProblemWords problem={problem} />}
                </KeptMessage>
              </div>
              <Button ref={save} variant="primary" onClick={() => void saveIt()} aria-disabled={busy || undefined} className={BUSY}>
                {busy ? "Saving…" : "Save"}
              </Button>
            </div>
            <Button variant="outlined" onClick={close} aria-disabled={busy || undefined} className="mt-3 aria-disabled:text-muted">
              Cancel
            </Button>
            {/* The sheet's own status region, inside the dialog so it is heard while the dialog is modal. Fixed words only. */}
            <p role="status" className="sr-only">
              {/* Every second time the same words end in a no-break space, so they are read out again. */}
              {view.said ? (view.said.times % 2 === 1 ? `${view.said.text}\u00a0` : view.said.text) : null}
            </p>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
