import type { ComponentProps, ReactNode } from "react";

import { BesideLine } from "./beside-line";
import { ClockIcon, ErrorIcon, InfoIcon } from "./icons";
import { KeptSpace, useKept } from "./kept-message";
import { LateAlert } from "./late-alert";

/** A field that can be refused says which answer its error came with, so that the same words are said again after another press (`LateAlert`). */
export type FieldError = { error?: undefined; answer?: undefined } | { error: string | undefined; answer: object | null };

/** What the button below the field was answered with. Only one shows: an error first, then a refusal, a notice and `info`. */
type FieldMessages = {
  error?: string;
  /**
   * A message that is not a verdict on what was typed, such as the sign-in
   * service being busy. Shown where an error goes, but the border stays and
   * the field is not marked invalid.
   */
  notice?: string;
  /**
   * A refusal that is not about what was typed, such as an account the
   * owner stopped (USE-116): the error's icon and colour, but the border stays
   * and the field is not marked invalid, because the code was right.
   */
  refusal?: string;
  /**
   * An answer that is no error, such as Tuckaway taking no new accounts
   * (USE-106): drawn as a notice is, so it reads as the answer to the press,
   * but with the info icon and in the text colour. The border stays and the
   * field is not marked invalid.
   */
  info?: string;
};

/** As `FieldError`, for each of the field's messages. */
type AnsweredMessages = ({ [Kind in keyof FieldMessages]?: undefined } & { answer?: undefined }) | (FieldMessages & { answer: object | null });

type TextFieldProps = Omit<ComponentProps<"input">, "id"> & {
  id: string;
  label: string;
  helper?: string;
  /**
   * The button below waits for an answer. A message that went at the press
   * keeps its space until then, and the helper doesn't come back in it
   * (USE-241).
   */
  waiting?: boolean;
  inputClassName?: string;
} & AnsweredMessages;

// After each "@", and before each "." with a letter or digit on both sides.
const ADDRESS_BREAK = /(?<=@)|(?<=[\p{L}\p{N}])(?=\.[\p{L}\p{N}])/u;

/**
 * A message with each email or web address in it kept whole (docs/DESIGN.md,
 * "Text field", USE-164). An address is a run of characters without a space
 * that has a break point inside it: after its "@", or before a "." with a
 * letter or digit on both sides. It goes in an `inline-block` span with the
 * punctuation that ends it, so when it doesn't fit at the end of a line it
 * starts the next one, and its closing "." never starts a line. Only an
 * address wider than a whole line breaks, at its break points (`<wbr>`), as
 * "name@example.com" does at 320px with 200% text. The span is at most the
 * line's width: an inline-block is otherwise as wide as its longest piece,
 * and would widen the page instead of letting `wrap-break-word` break a
 * piece longer than the line anywhere. A run such as "1.5" is kept whole the
 * same way. Built from the string, never from HTML. Spans and `<wbr>` add no
 * character, so the text content, and the text copied, is the message
 * itself. Chrome's accessible text has a space at each break point
 * ("name@ example .com."), which the design accepts.
 */
export function withAddressBreaks(message: string): ReactNode[] {
  return message.split(/(\s+)/).map((run, index) => {
    const parts = run.split(ADDRESS_BREAK);
    if (parts.length === 1) return run;
    return (
      <span key={index} className="inline-block max-w-full">
        {parts.flatMap((part, at) => (at === 0 ? [part] : [<wbr key={at} />, part]))}
      </span>
    );
  });
}

type FieldMessageProps = { look: "refused" | "notice" | "info"; text: string };

/** The message under a field: its icon and colour say what kind of answer it is. */
function FieldMessage({ look, text }: FieldMessageProps) {
  const Icon = { refused: ErrorIcon, notice: ClockIcon, info: InfoIcon }[look];
  const tone = { refused: "text-danger", notice: "text-pending", info: "text-foreground" }[look];
  return (
    <p data-fade-in className={`flex items-start gap-2 text-label ${tone}`}>
      <BesideLine>
        <Icon />
      </BesideLine>
      <span className="min-w-0 wrap-break-word">{withAddressBreaks(text)}</span>
    </p>
  );
}

/**
 * The text field of docs/DESIGN.md: label above, helper, error or notice
 * below. `error` replaces the helper text and turns the border red.
 */
export function TextField({ id, label, helper, error, answer, notice, refusal, info, waiting = false, inputClassName, ...props }: TextFieldProps) {
  const noteId = `${id}-note`;
  const refused = error || refusal;
  const message: FieldMessageProps | null = refused ? { look: "refused", text: refused } : notice ? { look: "notice", text: notice } : info ? { look: "info", text: info } : null;
  const kept = useKept(waiting, message);
  // The side padding is in px, not rem, so it does not double with the text
  // size: at 200% text on a 320px screen a 6-digit code still fits (USE-75).
  // One pixel less padding with the 2px border, so the text does not move. A
  // field in error keeps its red border when focused, so focus shows as an
  // outline around it instead.
  const border = error
    ? "border-2 border-danger px-[15px] outline-accent focus:outline-2 focus:outline-offset-2"
    : "border border-border-strong px-[16px] outline-none focus:border-2 focus:border-accent focus:px-[15px]";

  return (
    <div className="flex flex-col">
      <label htmlFor={id} className="text-label font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={message || (helper && !kept) ? noteId : undefined}
        aria-invalid={error ? true : undefined}
        // The height is in rem so the field grows with the person's text size.
        className={`mt-2 min-h-[3.25rem] w-full rounded-control bg-surface text-body text-foreground placeholder:text-muted ${border} ${inputClassName ?? ""}`}
        {...props}
      />
      {/* Never an alert itself: focus moves as a message shows, and TalkBack would drop it. The
          region below says it later (USE-362, USE-364), and says the same words again after
          another press, which changes nothing here (USE-230).
          A long word, such as a domain name at 200% text, wraps instead of widening the page. */}
      <div id={noteId} className="mt-2 empty:hidden">
        {/* Its own element, never the one an answer is drawn in. */}
        {kept ? (
          <KeptSpace>
            <FieldMessage {...kept} />
          </KeptSpace>
        ) : null}
        {message ? (
          <FieldMessage {...message} />
        ) : helper && !kept ? (
          <p className="text-meta text-muted">{helper}</p>
        ) : null}
      </div>
      {message ? <LateAlert words={message.text} answer={answer ?? null} /> : null}
    </div>
  );
}

type TextAreaProps = Omit<ComponentProps<"textarea">, "id"> & {
  id: string;
  label: string;
  /** Read out when it changes, because it says what the text will be saved as. */
  helper?: string;
};

/** The multi-line field of docs/DESIGN.md. It starts at 6rem and grows with its text where the browser can. */
export function TextArea({ id, label, helper, className, ...props }: TextAreaProps) {
  const noteId = `${id}-note`;
  return (
    <div className="flex flex-col">
      <label htmlFor={id} className="text-label font-medium">
        {label}
      </label>
      {/* Side padding in px, as in TextField, so the text does not move sideways on focus at large text sizes (USE-75). */}
      <textarea
        id={id}
        aria-describedby={noteId}
        className={`mt-2 field-sizing-content max-h-[40dvh] min-h-24 w-full resize-none rounded-control border border-border-strong bg-surface px-[16px] py-3 text-body text-foreground outline-none placeholder:text-muted focus:border-2 focus:border-accent focus:px-[15px] focus:py-[11px] ${className ?? ""}`}
        {...props}
      />
      <p id={noteId} aria-live="polite" className="mt-2 text-meta text-muted empty:hidden">
        {helper}
      </p>
    </div>
  );
}
