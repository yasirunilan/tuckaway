import type { ComponentProps } from "react";

// The buttons of docs/DESIGN.md. Heights are minimums in rem, so a
// button grows with the person's text size, and a label that wraps makes it
// taller instead of being cut off.
export const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

// The press of look A, moment 3 (USE-309; globals.css). Every button, and
// every link drawn as one, takes one of these: an outlined, text or icon
// button the `sunken` fill, a filled one `accent-hover` and a danger one its
// own darker red, as hover gives them.
export const PRESS = "press";
export const PRESS_FILLED = "press [--press-fill:var(--accent-hover)]";
export const PRESS_DANGER = "press [--press-fill:color-mix(in_srgb,var(--danger)_88%,var(--foreground))]";

const VARIANTS = {
  primary:
    `min-h-[3.25rem] w-full rounded-control bg-accent px-4 text-body font-medium text-on-accent hover:bg-accent-hover disabled:bg-disabled disabled:text-muted ${PRESS_FILLED}`,
  outlined: `min-h-12 w-full rounded-control border border-border-strong px-4 text-body-sm font-medium text-accent disabled:text-muted ${PRESS}`,
  text: `min-h-11 rounded-control text-label font-medium text-accent ${PRESS}`,
  "text-muted": `min-h-11 rounded-control text-label font-medium text-muted ${PRESS}`,
  // The confirming button of an action that cannot be undone. Only ever inside a confirmation.
  danger:
    `min-h-[3.25rem] w-full rounded-control bg-danger px-4 text-body font-medium text-background hover:bg-[color-mix(in_srgb,var(--danger)_88%,var(--foreground))] ${PRESS_DANGER}`,
  // Opens that confirmation: "Delete item" at the end of the item page, and
  // "Delete account" at the end of Settings (USE-105, a link to its page).
  "outlined-danger":
    `inline-flex min-h-12 items-center gap-2 rounded-control border border-border-strong px-4 text-body-sm font-medium text-danger hover:bg-sunken ${PRESS}`,
} as const;

/** For a link that must look like the text button, such as "Sign in again". */
export const TEXT_LINK = `inline-flex items-center ${VARIANTS.text} ${FOCUS}`;

/** For a link that must look like a full-width button, such as "Go to your items". */
export const BUTTON_LINK = {
  primary: `flex items-center justify-center text-center ${VARIANTS.primary} ${FOCUS}`,
  outlined: `flex items-center justify-center text-center ${VARIANTS.outlined} ${FOCUS}`,
  "outlined-danger": `${VARIANTS["outlined-danger"]} ${FOCUS}`,
} as const;

type ButtonProps = ComponentProps<"button"> & { variant: keyof typeof VARIANTS };

export function Button({ variant, type = "button", className, ...props }: ButtonProps) {
  return <button type={type} className={`${VARIANTS[variant]} ${FOCUS} ${className ?? ""}`} {...props} />;
}
