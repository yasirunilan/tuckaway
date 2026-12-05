import { CheckIcon } from "./icons";

type SwitchProps = {
  id: string;
  label: string;
  helper: string;
  checked: boolean;
  onChange(checked: boolean): void;
  disabled?: boolean;
};

/**
 * The switch of docs/DESIGN.md. The whole row is the touch target. It is a
 * real checkbox underneath, so the keyboard and screen readers get it for
 * free; position and a check mark show the state, not colour alone. The
 * track and thumb are sized in px so they keep their shape at any text size.
 */
export function Switch({ id, label, helper, checked, onChange, disabled }: SwitchProps) {
  return (
    <label htmlFor={id} className="flex min-h-14 cursor-pointer items-center justify-between gap-4 py-2">
      <span className="flex flex-col">
        <span className="text-body font-medium">{label}</span>
        <span id={`${id}-helper`} className="text-meta text-muted">
          {helper}
        </span>
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-describedby={`${id}-helper`}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className={`flex h-[32px] w-[52px] shrink-0 items-center rounded-full px-1 outline-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 ${checked ? "justify-end bg-accent" : "justify-start bg-border-strong"}`}
      >
        {/* The thumb is white in both themes, so the mark on it has one fixed dark colour. */}
        <span className="flex size-[24px] items-center justify-center rounded-full bg-white text-[#1f1b16]">
          {checked ? <CheckIcon /> : null}
        </span>
      </span>
    </label>
  );
}
