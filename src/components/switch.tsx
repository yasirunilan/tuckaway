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
   * The words the note stands in for, such as while "Saving…" shows. Their
   * room is kept but they are never drawn or read, so the row keeps its height.
   */
  noteInPlaceOf?: string;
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
  /**
   * The "Don't analyze" block (USE-322): the row stands on a soft block, which
   * is the touch target and has the focus ring around it.
   */
  block?: boolean;
};

const ROW = "flex min-h-14 justify-between gap-x-4";
// In the settings row the lines wrap in reverse, so a switch that no longer
// fits beside the text goes above it; `items-end` is the top there.
const SETTINGS_ROW = "flex-wrap-reverse items-end gap-y-3";
const SETTINGS_WORDS = "min-w-0 flex-1 basis-40";
// The padding is in px, so at 200% text on a 320px phone the words have the room.
const BLOCK = "rounded-control bg-sunken p-[16px]";
const TRACK = "h-[32px] w-[52px] shrink-0";

/**
 * The switch of docs/DESIGN.md. The whole row is the touch target. It is a
 * real checkbox underneath, so the keyboard and screen readers get it for
 * free; position and a check mark show the state, not colour alone. The
 * track and thumb are sized in px so they keep their shape at any text size.
 */
export function Switch({ id, label, helper, checked, onChange, disabled, note, noteDescribes, noteInPlaceOf, busy, locked, settingsRow, block }: SwitchProps) {
  const describedBy = note && noteDescribes ? `${id}-helper ${id}-note` : `${id}-helper`;
  // One ring: around the block when there is one, or else around the track.
  const place = block ? `relative ${BLOCK} outline-accent has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2` : "py-2";
  // On a block the checkbox covers all of it, undrawn, so a page that scrolls
  // to the checkbox when it takes focus shows the whole ring (USE-320). On a
  // block taller than the screen it stops at the screen's height, less the 8px
  // the page keeps above and below a control: Shift+Tab would otherwise show
  // the block's end, with the switch off the screen above.
  const box = block ? "absolute inset-0 size-full max-h-[calc(100dvh-16px)] cursor-pointer opacity-0" : "peer sr-only";
  const ring = block ? "" : "outline-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2";
  return (
    <label htmlFor={id} aria-busy={busy || undefined} className={`${ROW} cursor-pointer ${place} ${settingsRow ? SETTINGS_ROW : "items-center"}`}>
      <span className={`flex flex-col ${settingsRow ? SETTINGS_WORDS : ""}`}>
        <span className="text-body font-medium">{label}</span>
        <span id={`${id}-helper`} className="text-meta text-muted">
          {helper}
        </span>
        {note ? (
          <span className="mt-1 grid text-meta text-muted">
            <span id={`${id}-note`} className="col-start-1 row-start-1">
              {note}
            </span>
            {noteInPlaceOf ? (
              <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                {noteInPlaceOf}
              </span>
            ) : null}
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
        className={box}
      />
      {/* The thumb slides and the track's colour fades (USE-311). The input has
          changed already, so a screen reader hears the new state at once. The
          thumb moves by a transform, as layout can't be animated; 20px is the
          track's 52px less its 4px padding each side and the 24px thumb. The
          padding is in px as well, so that sum holds at any text size. */}
      <span
        aria-hidden="true"
        className={`flex ${TRACK} items-center rounded-full px-[4px] transition-colors duration-(--motion-base) ease-arrive motion-reduce:transition-none ${ring} ${checked ? "bg-accent" : "bg-border-strong"}`}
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

/**
 * Stands in for a switch in the settings-row layout on its block while its
 * value is read: the block with nothing in it. The words are laid out but
 * never drawn, so it has the switch's own height at every width and text
 * size. No control is drawn: the value isn't known.
 */
export function SwitchBlockLoading({ label, helper, note }: Pick<SwitchProps, "label" | "helper" | "note">) {
  return (
    <div aria-hidden="true" className={`${ROW} ${BLOCK} ${SETTINGS_ROW}`}>
      <span className={`invisible flex flex-col ${SETTINGS_WORDS}`}>
        <span className="text-body font-medium">{label}</span>
        <span className="text-meta">{helper}</span>
        {note ? <span className="mt-1 text-meta">{note}</span> : null}
      </span>
      <span className={TRACK} />
    </div>
  );
}
