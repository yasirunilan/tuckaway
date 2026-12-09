import { localTime, type Binding, type Fit, type LimitRefusal, type MyLimits } from "./limits";

// The words for the account's item limits, word for word from docs/DESIGN.md,
// "Limits" (USE-102). Every number comes from the server: the reply's
// `limit`, or `my_limits()`. None is written here. A number that is not known
// leaves its words out rather than guessing. Times are the browser's own
// (`localTime`), and say "from", because saving opens exactly then.

const n = (value: number) => value.toLocaleString("en-GB");
const items = (count: number) => `${n(count)} ${count === 1 ? "item" : "items"}`;
const images = (count: number) => `${n(count)} ${count === 1 ? "image" : "images"}`;
const MIB = 1_048_576;

/** Which icon a limit state carries. `pause`: a wait with a known end. `info`: the person has to act. Never the error icon. */
export type LimitIcon = "pause" | "info";

export type TimeOptions = { timeZone?: string; locale?: string };

/** The add sheet's error slot. */
export function sheetLimitText(refusal: LimitRefusal, now: number, options: TimeOptions = {}): { icon: LimitIcon; text: string } {
  if (refusal.outcome === "daily_limit") {
    const limit = refusal.limit === null ? "the daily limit of new items" : `the daily limit of ${n(refusal.limit)} new items`;
    return { icon: "pause", text: `Couldn't save: you've reached ${limit}. You can save again from ${localTime(refusal.resetsAt, now, options)}.` };
  }
  const limit = refusal.limit === null ? "its limit of items" : `its limit of ${items(refusal.limit)}`;
  return { icon: "info", text: `Couldn't save: your library has reached ${limit}. Delete items you don't need to make room.` };
}

/** The share page's "Not saved" state for a limit: its heading and paragraph. */
export function shareLimitView(refusal: LimitRefusal, now: number, options: TimeOptions = {}): { icon: LimitIcon; heading: string; paragraph: string } {
  if (refusal.outcome === "daily_limit") {
    const perDay = refusal.limit === null ? "" : ` You can save ${n(refusal.limit)} new items a day.`;
    return {
      icon: "pause",
      heading: "Today's saving limit is reached",
      paragraph: `Nothing was saved.${perDay} Share it again from ${localTime(refusal.resetsAt, now, options)}.`,
    };
  }
  const holds = refusal.limit === null ? "" : ` Tuckaway holds up to ${items(refusal.limit)} for each account.`;
  return { icon: "info", heading: "Your library is full", paragraph: `Nothing was saved.${holds} Delete items you don't need, then share it again.` };
}

/**
 * The note on Chosen and on "Continue your last import" when not every image
 * fits now (docs/DESIGN.md, "Limits", section 4), or null when they all do.
 * `chosen` is the number of usable images the import would take; `fit` is
 * `importFit` of the same number.
 */
export function fitNote(fit: Fit, limits: MyLimits, chosen: number, now: number, options: TimeOptions = {}): { icon: LimitIcon; text: string; blocking: boolean } | null {
  if (fit.binding === null) return null;
  const binding: Binding = fit.binding;
  const these = chosen === 1 ? "this" : "these";
  if (fit.fits === 0) {
    switch (binding) {
      case "daily":
        return {
          icon: "pause",
          blocking: true,
          text: `None of these fit today. Your account takes ${n(limits.itemsPerDay)} new items a day, and they're all saved already. Choose ${these} again from ${localTime(limits.resetsAt, now, options)}.`,
        };
      case "items":
        return { icon: "info", blocking: true, text: `None of these fit. Your library has reached its limit of ${items(limits.itemsMax)}. Delete items you don't need, then choose ${these} again.` };
      case "space":
        return {
          icon: "info",
          blocking: true,
          text: `None of these fit. Your space for images is full: ${n(Math.round((limits.filesBytesMax ?? 0) / MIB))} MB. Delete images you don't need, then choose ${these} again.`,
        };
    }
  }
  const fits = fit.fits;
  const verb = fits === 1 ? "fits" : "fit";
  const first = fits === 1 ? "The first 1 is imported now" : `The first ${n(fits)} are imported now`;
  if (binding === "daily") {
    const already = limits.itemsToday > 0 ? `, and ${n(limits.itemsToday)} ${limits.itemsToday === 1 ? "is" : "are"} saved already` : "";
    return {
      icon: "pause",
      blocking: false,
      text: `Only ${n(fits)} of these ${verb} today. Your account takes ${n(limits.itemsPerDay)} new items a day${already}. ${first}; the rest can be imported from ${localTime(limits.resetsAt, now, options)}.`,
    };
  }
  // The item limit. Space never cuts an import part of the way before it starts: it is full or it is not.
  return {
    icon: "info",
    blocking: false,
    text: `Only ${n(fits)} of these ${verb}. Your library holds up to ${items(limits.itemsMax)} and has ${n(limits.items)}. ${first}. To import the rest, delete items you don't need.`,
  };
}

/** What a limit stopped an import with: the counts as the end state shows them. */
export type StopCounts = { total: number; saved: number; left: number };

export type LimitEnd = {
  /** `daily`: pause-circle, "Done for today", in `pending`. `items`: the stop icon, "Stopped", in `foreground`. */
  kind: "daily" | "items";
  status: string;
  heading: string;
  paragraph: string;
  /** Said once: politely for the daily limit, as an alert for the item limit. */
  announcement: string;
};

/**
 * The end state of an import a limit stopped, whether it was the planned cut
 * or a refusal part of the way (docs/DESIGN.md, "Limits", section 4). "The
 * other N" is the Left count. With nothing saved the words name the images
 * instead (USE-91), and never say that saved ones are skipped. "Choose the
 * same images" stays plural (USE-88).
 */
export function limitEnd(stop: LimitRefusal, counts: StopCounts, now: number, options: TimeOptions = {}): LimitEnd {
  const none = counts.saved === 0;
  const heading = none ? "Nothing was imported" : `${n(counts.saved)} of ${n(counts.total)} imported`;
  const progress = `${n(counts.saved)} of ${n(counts.total)} imported.`;
  const skipped = none ? "" : " The ones already saved are skipped.";
  const one = counts.left === 1;
  if (stop.outcome === "daily_limit") {
    const reached = stop.limit === null ? "Today's limit of new items is reached." : `Today's limit of ${n(stop.limit)} new items is reached.`;
    const rest = none ? `The ${images(counts.left)}` : `The other ${n(counts.left)}`;
    return {
      kind: "daily",
      status: "Done for today",
      heading,
      paragraph: `${reached} ${rest} can be imported from ${localTime(stop.resetsAt, now, options)}: open Import and choose the same images.${skipped}`,
      announcement: `Import done for today. ${progress}`,
    };
  }
  const limit = stop.limit === null ? "its limit of items" : `its limit of ${items(stop.limit)}`;
  const rest = none ? `the ${images(counts.left)}` : `the other ${n(counts.left)}`;
  return {
    kind: "items",
    status: "Stopped",
    heading,
    paragraph: `Your library has reached ${limit}, so ${rest} ${one ? "wasn't" : "weren't"} imported. To import ${one ? "it" : "them"}, delete items you don't need, then open Import and choose the same images.${skipped}`,
    announcement: `Import stopped. ${progress} Your library is full.`,
  };
}

/** Settings' "Limits" rows: a label and its value. At or over a limit the value says so in a word, not a colour. */
export function limitRows(limits: MyLimits): { label: string; value: string }[] {
  const itemsValue = `${n(limits.items)} of ${n(limits.itemsMax)}`;
  const todayValue = `${n(limits.itemsToday)} of ${n(limits.itemsPerDay)}`;
  return [
    { label: "Items", value: limits.items >= limits.itemsMax ? `Full: ${itemsValue}` : itemsValue },
    { label: "New items today", value: limits.itemsToday >= limits.itemsPerDay ? `Reached: ${todayValue}` : todayValue },
  ];
}

/** Settings' line under the rows. The server renders the first sentence; the browser adds the time. */
export const DAILY_COUNT_LINE = "New items today counts everything saved, imported or added with a token, including items deleted since.";

export function dailyCountRestarts(resetsAt: string, now: number, options: TimeOptions = {}): string {
  return ` The count starts again at ${localTime(resetsAt, now, options)}.`;
}

export const LIMITS_INTRO = "Every account on this Tuckaway has the same limits.";
export const LIMITS_UNREADABLE = "Couldn't load your limits. Check your connection and try again.";
