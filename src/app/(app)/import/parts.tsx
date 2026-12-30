"use client";

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { ClockIcon, ErrorIcon, EyeOffIcon, InfoIcon, PauseCircleIcon } from "@/components/icons";
import type { StartNote } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { DataBudget } from "@/lib/limits/data-budget";
import { allowanceTime, importNote, type NoticeLines } from "@/lib/limits/data-budget-words";
import { displayName } from "@/lib/import/names";
import { REASON_TEXT, type FailureRow } from "@/lib/import/state";

import { useLeavingSheet } from "../sheet-leaving";
import { SHEET_BODY, SheetHandle } from "../sheet-parts";

// The pieces of the import screen (docs/DESIGN.md, "Screenshot import"):
// status line, progress bar, counts, notes, failure lists and the
// confirmations. The screen itself is in ./import-screen.tsx.

/** The page's own margins: 16px on a phone; from 768px the 640px column of the main element. */
export function Page({ children }: { children: ReactNode }) {
  return <div className="px-4 pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:px-0">{children}</div>;
}

export const SECTION_LABEL = "text-label font-medium text-muted";

/** Phone: stacked, full width, 12px apart. From 768px: side by side, as wide as their labels. */
export const BUTTONS = "mt-6 flex flex-col gap-3 md:flex-row md:flex-wrap";
export const BUTTON_WIDTH = "md:w-auto! md:px-5";

export function StatusLine({ icon, tone = "foreground", children }: { icon: ReactNode; tone?: "foreground" | "pending" | "danger"; children: ReactNode }) {
  const colour = tone === "danger" ? "text-danger" : tone === "pending" ? "text-pending" : "text-foreground";
  return (
    <p data-fade-in className={`mt-6 flex items-start gap-2 text-label font-medium ${colour}`}>
      <BesideLine>{icon}</BesideLine>
      <span>{children}</span>
    </p>
  );
}

/**
 * The page's h1. Focus comes here on arrival and on each state that replaces
 * the page. `tabIndex` -1 and no visible outline, as on the share page.
 *
 * `describedBy`: the id of the paragraph under it, where an import or an
 * export stopped and nothing else says so (docs/DESIGN.md, "A heading that
 * takes focus is read once", USE-253). Give the heading a key of its own
 * there: focus may be on the heading of the state before, and a screen
 * reader is told only when focus moves to another element.
 */
export function Heading({ headingRef, children, afterStatus, describedBy }: { headingRef: RefObject<HTMLHeadingElement | null>; children: ReactNode; afterStatus: boolean; describedBy?: string }) {
  return (
    <h1 ref={headingRef} tabIndex={-1} aria-describedby={describedBy} className={`${afterStatus ? "mt-2" : "mt-6"} font-serif text-heading font-medium outline-none`}>
      {children}
    </h1>
  );
}

/**
 * Decorative: screen readers would announce every change of a progress bar,
 * and an import changes it hundreds of times. The counts carry the same
 * numbers as text. Never animated.
 */
export function ProgressBar({ done, total, paused }: { done: number; total: number; paused: boolean }) {
  const fill = useRef<HTMLDivElement>(null);
  const share = total > 0 ? Math.min(1, done / total) : 0;
  // Set through the CSSOM: the content security policy refuses style
  // attributes in the markup (src/lib/security/headers.ts).
  useLayoutEffect(() => {
    if (fill.current) fill.current.style.width = `${(share * 100).toFixed(2)}%`;
  }, [share]);
  return (
    <div aria-hidden="true" className="mt-4 h-[8px] w-full overflow-hidden rounded-full bg-sunken">
      <div ref={fill} className={`h-full w-0 rounded-full ${paused ? "bg-border-strong" : "bg-accent"}`} />
    </div>
  );
}

export type Count = { label: string; value: number; danger?: boolean; icon?: ReactNode };

/**
 * Three equal columns; label-and-number rows when a column would be narrower
 * than 88px (320px screens at large text, or 200% text). Plain text, never a
 * live region.
 */
export function Counts({ counts, className = "mt-3", rows = false }: { counts: Count[]; className?: string; rows?: boolean }) {
  // Label-and-number rows at every width, as "Continue your last import" shows them.
  if (rows) {
    return (
      <dl className={`grid divide-y divide-border border-y border-border ${className}`}>
        {counts.map((count) => (
          <div key={count.label} className="flex items-baseline justify-between gap-3 py-3">
            <dt className="text-body-sm text-muted">{count.label}</dt>
            <dd className={`flex items-center gap-1.5 font-sans text-body font-medium tabular-nums ${count.danger ? "text-danger" : "text-foreground"}`}>
              {count.value.toLocaleString("en-GB")}
              {count.icon}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <div className={`@container ${className}`}>
      <dl className="grid divide-y divide-border @min-[18rem]:grid-cols-3 @min-[18rem]:divide-y-0">
        {counts.map((count) => (
          <div key={count.label} className="flex items-baseline justify-between gap-3 py-2 @min-[18rem]:flex-col-reverse @min-[18rem]:items-start @min-[18rem]:justify-end @min-[18rem]:gap-1 @min-[18rem]:py-0">
            <dt className="text-body-sm text-muted @min-[18rem]:text-meta">{count.label}</dt>
            <dd className={`flex items-center gap-1.5 font-sans text-body font-medium tabular-nums @min-[18rem]:text-[1.375rem] @min-[18rem]:leading-tight ${count.danger ? "text-danger" : "text-foreground"}`}>
              {count.value.toLocaleString("en-GB")}
              {count.icon}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function Note({ icon, children, tone = "muted", className = "", id }: { icon: ReactNode; children: ReactNode; tone?: "muted" | "pending"; className?: string; id?: string }) {
  return (
    <p id={id} data-fade-in className={`flex items-start gap-2 text-meta ${tone === "pending" ? "text-pending" : "text-muted"} ${className}`}>
      <BesideLine>{icon}</BesideLine>
      <span>{children}</span>
    </p>
  );
}

/** The id of the note before starting: the Import button's description. */
export const START_NOTE_ID = "import-start-note";

/**
 * The note before an import starts, and while it uploads, word for word
 * (USE-56): reading may take days, or reading is off, or the AI credit has
 * run out. A note and never a step: nothing to press, and not live.
 */
/**
 * The note before starting: USE-56's, or the image allowance's (USE-166),
 * which replaces the estimate while the allowance is reached: when it starts
 * again, and the page's clock to write that time with. That one is the
 * page's Note style: the pause-circle in `pending`, the words `muted`.
 */
export type ImportNote = StartNote | { icon: "allowance"; resetsAt: string; now: number };

export function StartNoteLine({ note, id }: { note: ImportNote; id?: string }) {
  const icon =
    note.icon === "clock" ? <ClockIcon /> : note.icon === "off" ? <EyeOffIcon /> : note.icon === "allowance" ? <PauseCircleIcon className="text-pending" /> : <PauseCircleIcon />;
  return (
    <Note id={id} icon={icon} tone={note.icon === "pause" ? "pending" : "muted"}>
      {note.icon === "allowance" ? importNote(allowanceTime(note.resetsAt, note.now)) : note.text}
    </Note>
  );
}

/** A batch that started analyzed, stopped by "Don't analyze new items" (USE-54). */
export function StoppedNote() {
  return (
    <Note icon={<EyeOffIcon />}>
      Analysis stopped: “Don&apos;t analyze new items” was turned on. Images already read keep their descriptions. The rest won&apos;t be analyzed, and search won&apos;t find them.
    </Note>
  );
}

/**
 * The batch's choice, shown as a note from when it started. Fixed then, except
 * that the owner's setting can stop a batch's analysis (`stopped`, USE-54).
 * `count`: the import's images. The note takes the singular for exactly one
 * (USE-88); the stopped note describes groups and stays as it is.
 */
export function AnalyzeNote({ skipAi, stopped = false, interrupted = false, count }: { skipAi: boolean; stopped?: boolean; interrupted?: boolean; count: number }) {
  if (stopped && !skipAi) return <StoppedNote />;
  const one = count === 1;
  if (skipAi) {
    return (
      <Note icon={<EyeOffIcon />}>
        {one ? "Not analyzed. This image isn't sent to an AI provider, and search won't find it." : "Not analyzed. These images aren't sent to an AI provider, and search won't find them."}
      </Note>
    );
  }
  const text = interrupted
    ? one
      ? "This import is analyzed: its image is sent to an AI provider to describe it for search."
      : "This import is analyzed: its images are sent to an AI provider to describe them for search."
    : one
      ? "This image will be sent to an AI provider to describe it for search."
      : "These images will be sent to an AI provider to describe them for search.";
  return <Note icon={<InfoIcon />}>{text}</Note>;
}

/** An error in `label` size and `danger`, with its icon. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p data-fade-in className="flex items-start gap-2 text-label text-danger">
      <BesideLine>
        <ErrorIcon />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

const SHOWN_AT_FIRST = 50;

/**
 * A list of files that could not be imported. Each name is drawn as a text
 * node inside <bdi>, with control and direction characters shown as U+FFFD,
 * and never in an attribute (docs/DESIGN.md, "File names are untrusted").
 */
export function FailureList({ id, label, rows, showAllName }: { id: string; label: string; rows: FailureRow[]; showAllName: string }) {
  const [all, setAll] = useState(false);
  const firstNew = useRef<HTMLLIElement>(null);
  // "Show all" moves focus to the first row it showed, once it is drawn.
  const focusNew = useRef(false);
  useEffect(() => {
    if (!all || !focusNew.current) return;
    focusNew.current = false;
    firstNew.current?.focus();
  }, [all]);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, SHOWN_AT_FIRST);
  return (
    <section aria-labelledby={`${id}-label`} className="mt-8">
      <h2 id={`${id}-label`} className={SECTION_LABEL}>
        {label} · {rows.length.toLocaleString("en-GB")}
      </h2>
      <ul className="mt-2">
        {shown.map((row, position) => (
          <li
            key={row.index}
            ref={position === SHOWN_AT_FIRST ? firstNew : undefined}
            tabIndex={position === SHOWN_AT_FIRST ? -1 : undefined}
            className="border-b border-border py-3.5 outline-accent focus:outline-2"
          >
            <p className="line-clamp-3 font-sans text-body-sm wrap-anywhere text-foreground">
              <bdi>{displayName(row.name)}</bdi>
            </p>
            <p data-fade-in className="mt-1 flex items-start gap-1.5 text-meta text-danger">
              <BesideLine>
                <ErrorIcon />
              </BesideLine>
              <span>{REASON_TEXT[row.reason]}</span>
            </p>
          </li>
        ))}
      </ul>
      {!all && rows.length > SHOWN_AT_FIRST ? (
        <Button
          variant="outlined"
          onClick={() => {
            focusNew.current = true;
            setAll(true);
          }}
          className="mt-3"
        >
          Show all {rows.length.toLocaleString("en-GB")}
          <span className="sr-only"> {showAllName}</span>
        </Button>
      ) : null}
    </section>
  );
}

export type ConfirmProps = {
  open: boolean;
  heading: string;
  text: string;
  primary: string;
  secondary: string;
  /** Which of the two is the safe one: focus starts there, and pressing it, Escape or the scrim calls `onDismiss`. */
  safe: "primary" | "secondary";
  /** The other button's action. */
  onPrimary(): void;
  onSecondary(): void;
  onDismiss(): void;
};

/**
 * A confirmation, as the Sheet in an alert dialog (docs/DESIGN.md, "Leaving
 * during an import", "Cancel import", "Discard this import"). Focus starts on
 * the safe button, and returns to the control that opened it when it closes
 * without acting.
 */
export function Confirm({ open, heading, text, primary, secondary, safe, onPrimary, onSecondary, onDismiss }: ConfirmProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const primaryButton = useRef<HTMLButtonElement>(null);
  const secondaryButton = useRef<HTMLButtonElement>(null);
  // While it slides out it keeps the words it had, though the screen behind has moved on (USE-332).
  const shown = useLeavingSheet(dialog, open, { heading, text, primary, secondary });
  // Each confirmation's own: one sliding out can still be drawn as the next opens.
  const ids = { heading: useId(), text: useId() };

  // In a layout effect, so it has closed by the time the screen behind moves
  // focus in its own: that page is inert until then (USE-251).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      opener.current = document.activeElement;
      element.showModal();
      (safe === "primary" ? primaryButton : secondaryButton).current?.focus();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open, safe]);

  // Leaving the page (it is kept, hidden, by the router) closes the
  // confirmation as its safe button does, without moving focus (USE-149).
  // A native dialog keeps its own open state: left open, it would stay modal
  // over the page shown next, and open again on coming back.
  const dismissIfOpen = useEffectEvent(() => {
    if (open) onDismiss();
  });
  useLayoutEffect(() => {
    const element = dialog.current;
    return () => {
      element?.close();
      dismissIfOpen();
    };
  }, []);

  const dismiss = () => {
    onDismiss();
    if (opener.current instanceof HTMLElement) opener.current.focus();
  };

  return (
    <dialog
      ref={dialog}
      // While it slides out, nothing in it can be reached (USE-332).
      inert={(!open && shown !== null) || undefined}
      role="alertdialog"
      aria-labelledby={ids.heading}
      aria-describedby={ids.text}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
      className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-3rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
    >
      {shown ? (
        <div className={SHEET_BODY}>
          <SheetHandle />
          <h2 id={ids.heading} className="font-serif text-heading font-medium">
            {shown.heading}
          </h2>
          <p id={ids.text} className="mt-3 text-body-sm">
            {shown.text}
          </p>
          <Button
            ref={primaryButton}
            variant="primary"
            onClick={() => {
              if (safe === "primary") dismiss();
              else onPrimary();
            }}
            className="mt-6"
          >
            {shown.primary}
          </Button>
          <Button
            ref={secondaryButton}
            variant="outlined"
            onClick={() => {
              if (safe === "secondary") dismiss();
              else onSecondary();
            }}
            className="mt-3"
          >
            {shown.secondary}
          </Button>
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * The account's image allowance when it holds imported images back (USE-166),
 * or null. It ranks after "reading is off" and "AI credit has run out", and
 * before every other pause (off, credit, image allowance, app, user,
 * app_imports, imports): those two say more about why nothing is read, and
 * the allowance lasts longer than any daily pause. Reached only when the
 * server says so, and only until the time it starts again.
 */
export function allowanceHold(dataBudget: DataBudget | null | undefined, aiPaused: BudgetStatus["paused"], now: number): DataBudget | null {
  if (!dataBudget?.reached || aiPaused === "off" || aiPaused === "credit") return null;
  return Date.parse(dataBudget.resetsAt) > now ? dataBudget : null;
}

/**
 * The image allowance's notice in the reading block (USE-166): the layout of
 * USE-56's paused notice, two lines with the pause-circle, no box, nothing to
 * press. Not a live region: it is read in page order.
 */
export function AllowanceNotice({ lines, className = "" }: { lines: NoticeLines; className?: string }) {
  return (
    <div data-fade-in className={`flex items-start gap-2 ${className}`}>
      <BesideLine text="label">
        <PauseCircleIcon size={20} className="text-pending" />
      </BesideLine>
      <div className="min-w-0">
        <p className="text-label font-medium text-pending">{lines.line1}</p>
        <p className="mt-1 text-meta text-muted">{lines.line2}</p>
      </div>
    </div>
  );
}
