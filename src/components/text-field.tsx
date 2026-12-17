import type { ComponentProps } from "react";

import { ClockIcon, ErrorIcon, InfoIcon } from "./icons";

type TextFieldProps = Omit<ComponentProps<"input">, "id"> & {
  id: string;
  label: string;
  helper?: string;
  /** Replaces the helper text and turns the border red. */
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
  inputClassName?: string;
};

/** The text field of docs/DESIGN.md: label above, helper, error or notice below. */
export function TextField({ id, label, helper, error, notice, refusal, info, inputClassName, ...props }: TextFieldProps) {
  const noteId = `${id}-note`;
  const message = error || refusal || notice || info;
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
        aria-describedby={message || helper ? noteId : undefined}
        aria-invalid={error ? true : undefined}
        // The height is in rem so the field grows with the person's text size.
        className={`mt-2 min-h-[3.25rem] w-full rounded-control bg-surface text-body text-foreground placeholder:text-muted ${border} ${inputClassName ?? ""}`}
        {...props}
      />
      {/* Always present, so a screen reader announces an error or a notice when it appears.
          A long word, such as challenges.cloudflare.com at 200% text, wraps instead of widening the page. */}
      <div id={noteId} role={message ? "alert" : undefined} className="mt-2 empty:hidden">
        {error || refusal ? (
          <p className="flex items-start gap-2 text-label text-danger">
            <ErrorIcon className="mt-0.5" />
            <span className="min-w-0 wrap-break-word">{error || refusal}</span>
          </p>
        ) : notice ? (
          <p className="flex items-start gap-2 text-label text-pending">
            <ClockIcon className="mt-0.5" />
            <span className="min-w-0 wrap-break-word">{notice}</span>
          </p>
        ) : info ? (
          <p className="flex items-start gap-2 text-label text-foreground">
            <InfoIcon className="mt-0.5" />
            <span className="min-w-0 wrap-break-word">{info}</span>
          </p>
        ) : helper ? (
          <p className="text-meta text-muted">{helper}</p>
        ) : null}
      </div>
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
