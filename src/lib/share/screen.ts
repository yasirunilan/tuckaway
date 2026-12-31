import { MAX_FILE_MB } from "@/lib/capture/file-size";
import { type LimitRefusal, parseLimitRefusal } from "@/lib/limits/limits";
import { parseSlowDown, type SlowDown } from "@/lib/limits/slow-down";
import type { SaveOutcome } from "@/lib/save/client";

import type { Refusal } from "./interpret";

// The words of every "Not saved" state of the share page, word for word from
// docs/DESIGN.md, "Android share and install (USE-22)". Nothing shared is
// ever part of them.

export type FailCause =
  | "offline"
  | "no_answer"
  | "server"
  | "refused"
  | "rejected"
  | "too_large"
  | "too_long"
  | "unsupported_type"
  | "several_files"
  | "empty"
  | "signed_out"
  | "account_changed"
  | "expired"
  | "missed";

export type FailView = {
  /** The padlock for signed out, in `foreground`; every other one is the error icon in `danger`. */
  icon: "error" | "padlock";
  heading: string;
  paragraph: string;
  /** "Try again": only for a failure another try can get past, and only while the share is still held. */
  retry: boolean;
  action: "home" | "sign_in" | "reload";
  /** Whether the "What was shared" block is drawn. */
  showShared: boolean;
};

const RETRYABLE: ReadonlySet<FailCause> = new Set(["offline", "no_answer", "server", "refused"]);

type Copy = { heading: string; sentences: string[]; showShared: boolean; icon?: "padlock"; action?: "sign_in" | "reload" };

const WASNT = "This wasn't saved";
const CANT = "This can't be saved";
const NOTHING = "Nothing to save";

const COPY: Record<FailCause, Copy> = {
  offline: { heading: WASNT, sentences: ["Your phone is offline.", "Connect to the internet, then tap Try again."], showShared: true },
  no_answer: { heading: WASNT, sentences: ["Tuckaway couldn't be reached.", "Check your connection and try again."], showShared: true },
  server: { heading: WASNT, sentences: ["Something went wrong on our side.", "Try again."], showShared: true },
  refused: { heading: WASNT, sentences: ["Tuckaway couldn't save it just now.", "Try again."], showShared: true },
  rejected: { heading: CANT, sentences: ["Tuckaway refused it, and trying again won't help."], showShared: true },
  too_large: {
    heading: "This image is too large",
    sentences: ["Nothing was saved.", `Images can be up to ${MAX_FILE_MB} after they are made smaller, and this one can't be made small enough on this phone.`],
    showShared: true,
  },
  too_long: { heading: "This is too long to save", sentences: ["Nothing was saved.", "A note can be up to 10,000 characters and a link up to 2,048."], showShared: true },
  unsupported_type: {
    heading: CANT,
    sentences: ["Tuckaway saves links, text and images in JPEG, PNG or WebP.", "What was shared is none of these, so nothing was saved."],
    showShared: false,
  },
  several_files: { heading: "One image at a time", sentences: ["Nothing was saved.", "Share each image on its own."], showShared: true },
  empty: { heading: NOTHING, sentences: ["The other app didn't send anything Tuckaway can save.", "Try sharing it again."], showShared: false },
  signed_out: { heading: WASNT, sentences: ["You've been signed out.", "Sign in again, then check it before saving."], showShared: true, icon: "padlock", action: "sign_in" },
  account_changed: { heading: WASNT, sentences: ["You're signed in to a different account now.", "Reload, then check it before saving."], showShared: false, action: "reload" },
  expired: {
    heading: NOTHING,
    sentences: ["This share has expired or was already handled.", "If you still want it, share it again from the other app."],
    showShared: false,
  },
  missed: {
    heading: WASNT,
    sentences: ["Tuckaway wasn't ready to receive it.", "Open Tuckaway once from your home screen, then share it again."],
    showShared: false,
  },
};

const SHARE_AGAIN = "Share it again from the other app.";

export function failView(cause: FailCause, held: boolean): FailView {
  const copy = COPY[cause];
  const retryable = RETRYABLE.has(cause);
  // Once the share is gone from the phone, another try cannot send it.
  const sentences = retryable && !held ? [...copy.sentences.slice(0, -1), SHARE_AGAIN] : copy.sentences;
  return {
    icon: copy.icon ?? "error",
    heading: copy.heading,
    paragraph: sentences.join(" "),
    retry: retryable && held,
    action: copy.action ?? "home",
    showShared: copy.showShared,
  };
}

/** Why a save to the app did not happen, as the page names it. */
export function causeOfOutcome(outcome: Exclude<SaveOutcome, "saved">): FailCause {
  return outcome === "failed" ? "no_answer" : outcome;
}

/** The limit that ended a kept share while its page is open, from the worker's news of it (USE-404): read as the server's own reply is. Null for no limit. */
export function limitIn(refusal: unknown, now: number): LimitRefusal | { outcome: "slow_down"; slowDown: SlowDown } | null {
  const slowDown = parseSlowDown(429, null, refusal, now);
  return slowDown ? { outcome: "slow_down", slowDown } : parseLimitRefusal(refusal, now);
}

export function causeOfRefusal(reason: Refusal): FailCause {
  return reason === "unreadable" ? "empty" : reason;
}
