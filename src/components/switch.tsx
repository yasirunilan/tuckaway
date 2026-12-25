import { CheckIcon } from "./icons";

type SwitchProps = {
  id: string;
  label: string;
  helper: string;
  checked: boolean;
  onChange(checked: boolean): void;
  disabled?: boolean;
  /** A second helper line, 4px below the first. Read as part of the description only when `noteDescribes` is set. */
  note?: string | null;
  noteDescribes?: boolean;
  /**
   * A change is on its way to the server: the row is marked busy and presses
   * are ignored. The switch stays focusable, unlike `disabled`, so focus does
   * not jump away while it waits.
   */
  busy?: boolean;
  /**
   * The screen is waiting on something else, such as a save: presses are
   * ignored and the switch is marked unavailable, but not busy, since no
   * change of its own is on its way. Like `busy`, it keeps focus.
   */
  locked?: boolean;
  /**
   * The settings-row layout: the switch is top-aligned with the label's first
   * line, and moves above the label, left-aligned, when the text would be
   * narrower than 160px (320px screens at 200% text).
   */
  settingsRow?: boolean;
};

/**
 * The switch of docs/DESIGN.md. The whole row is the touch target. It is a
 * real checkbox underneath, so the keyboard and screen readers get it for
 * free; position and a check mark show the state, not colour alone. The
 * track and thumb are sized in px so they keep their shape at any text size.
 */
export function Switch({ id, label, helper, checked, onChange, disabled, note, noteDescribes, busy, locked, settingsRow }: SwitchProps) {
  const describedBy = note && noteDescribes ? `${id}-helper ${id}-note` : `${id}-helper`;
  // In the settings row the lines wrap in reverse, so a switch that no
  // longer fits beside the text goes above it; `items-end` is the top there.
  const row = settingsRow ? "flex-wrap-reverse items-end gap-y-3" : "items-center";
  return (
    <label htmlFor={id} aria-busy={busy || undefined} className={`flex min-h-14 cursor-pointer justify-between gap-x-4 py-2 ${row}`}>
      <span className={`flex flex-col ${settingsRow ? "min-w-0 flex-1 basis-40" : ""}`}>
        <span className="text-body font-medium">{label}</span>
        <span id={`${id}-helper`} className="text-meta text-muted">
          {helper}
        </span>
        {note ? (
          <span id={`${id}-note`} className="mt-1 text-meta text-muted">
            {note}
          </span>
        ) : null}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-describedby={describedBy}
        aria-disabled={busy || locked || undefined}
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          if (!busy && !locked) onChange(event.target.checked);
        }}
        className="peer sr-only"
      />
      {/* The thumb slides and the track's colour fades (USE-311). The input has
          changed already, so a screen reader hears the new state at once. The
          thumb moves by a transform, as layout can't be animated; 20px is the
          track's 52px less its 4px padding each side and the 24px thumb. The
          padding is in px as well, so that sum holds at any text size. */}
      <span
        aria-hidden="true"
        className={`flex h-[32px] w-[52px] shrink-0 items-center rounded-full px-[4px] outline-accent transition-colors duration-(--motion-base) ease-arrive peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 motion-reduce:transition-none ${checked ? "bg-accent" : "bg-border-strong"}`}
      >
        {/* The thumb is white in both themes, so the mark on it has one fixed dark colour. */}
        <span
          className={`flex size-[24px] items-center justify-center rounded-full bg-white text-[#1f1b16] transition-transform duration-(--motion-base) ease-arrive motion-reduce:transition-none ${checked ? "translate-x-[20px]" : "translate-x-0"}`}
        >
          {checked ? <CheckIcon /> : null}
        </span>
      </span>
    </label>
  );
}
