import type { ComponentProps, ReactNode } from "react";

import { BesideLine } from "./beside-line";
import { CheckIcon, ErrorIcon } from "./icons";
import { LateAlert } from "./late-alert";
import type { FieldError } from "./text-field";

type CheckboxProps = Omit<ComponentProps<"input">, "id" | "type" | "children"> & {
  id: string;
  label: ReactNode;
} & FieldError;

/**
 * The checkbox of docs/DESIGN.md (USE-106, "Create an account", section 3):
 * a real checkbox, drawn with `appearance: none`, inside a label that holds
 * the box and its text, so the whole row is the touch target. The box keeps
 * 24px at every text size, as the switch does, and is top-aligned with the
 * first line of the text, which wraps under itself. Its corners are 6px: the
 * 10px of other controls would make it look like a radio button. It is never
 * ticked for the person: nothing here sets `checked` or `defaultChecked`. The
 * 12px gap is in px too, so the text starts where the links line below it does
 * (`pl-[36px]` on the create-account step) at every text size. `error` draws
 * the box's border in `danger`, marks it invalid, and becomes its description.
 */
export function Checkbox({ id, label, error, answer, className, ...props }: CheckboxProps) {
  const errorId = `${id}-error`;
  const border = error ? "border-danger checked:border-danger" : "border-border-strong checked:border-accent";
  return (
    <div className={`flex flex-col ${className ?? ""}`}>
      <label htmlFor={id} className="flex min-h-12 cursor-pointer items-start gap-[12px] py-[12px]">
        <span className="relative flex size-[24px] shrink-0">
          <input
            id={id}
            type="checkbox"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={`peer size-[24px] shrink-0 cursor-pointer appearance-none rounded-[6px] border-2 bg-surface outline-accent hover:bg-sunken checked:bg-accent hover:checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 ${border}`}
            {...props}
          />
          {/* The existing check mark, with a 2px stroke, shown only while the box is ticked. */}
          <span className="pointer-events-none absolute inset-0 hidden items-center justify-center text-on-accent peer-checked:flex">
            <CheckIcon className="stroke-2" />
          </span>
        </span>
        <span className="text-body-sm text-foreground">{label}</span>
      </label>
      <div id={errorId} className="empty:hidden">
        {error ? (
          <p data-fade-in className="mt-2 flex items-start gap-2 text-label text-danger">
            <BesideLine>
              <ErrorIcon />
            </BesideLine>
            <span>{error}</span>
          </p>
        ) : null}
      </div>
      {/* Says the error 2 seconds after it shows, as in TextField (USE-362). */}
      {error ? <LateAlert words={error} answer={answer} /> : null}
    </div>
  );
}
