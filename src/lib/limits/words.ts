import { importCapOf, localTime, spaceMayRunOut, type Binding, type Fit, type ImportDay, type ImportStop, type LimitRefusal, type MyLimits } from "./limits";

// The words for the account's limits, word for word from docs/DESIGN.md,
// "Limits" (USE-102 for items, USE-101 for space, USE-189 for the part of the
// day imports may use). Every number comes from the server: the reply's
// `limit` or `limitBytes`, or `my_limits()`. None is written here. A number
// that is not known leaves its words out rather than guessing. Times are the
// browser's own (`localTime`), and say "from", because saving opens exactly
// then.

const n = (value: number) => value.toLocaleString("en-GB");
const items = (count: number) => `${n(count)} ${count === 1 ? "item" : "items"}`;
const images = (count: number) => `${n(count)} ${count === 1 ? "image" : "images"}`;
const MIB = 1_048_576;
// Between a size and its unit, so "25 MB" never breaks across two lines.
const NBSP = " ";

/** A space limit in MB, as a whole number ("25 MB"): 25 MB is 25 x 1024 x 1024 bytes. */
export function limitMb(bytes: number): string {
  return `${n(Math.round(bytes / MIB))}${NBSP}MB`;
}

/**
 * Space used in MB, one decimal place, rounded down, so a full space never
 * shows before it is full ("3.2 MB"). Above 0 but below 0.1 MB: "under
 * 0.1 MB", so space in use never looks like nothing. Exactly 0: "0 MB"
 * (the designer, 9 December 2026). Never clamped to the limit.
 */
export function usedMb(bytes: number): string {
  if (bytes <= 0) return `0${NBSP}MB`;
  const tenths = Math.floor((bytes * 10) / MIB);
  if (tenths === 0) return `under 0.1${NBSP}MB`;
  return `${(tenths / 10).toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${NBSP}MB`;
}

/** Which icon a limit state carries. `pause`: a wait with a known end. `info`: the person has to act. Never the error icon. */
export type LimitIcon = "pause" | "info";

export type TimeOptions = { timeZone?: string; locale?: string };

/**
 * The add sheet's error slot, in a sheet that came back to copy first
 * (USE-172). `hasText`: whether the sheet's field holds text, which an image
 * refused for space could still be saved as a note.
 */
export function sheetLimitText(refusal: LimitRefusal, now: number, options: TimeOptions = {}, hasText = false): { icon: LimitIcon; text: string } {
  if (refusal.outcome === "storage_full") {
    const space = refusal.limitBytes === null ? "" : ` (${limitMb(refusal.limitBytes)})`;
    const way = hasText ? "Delete images you don't need, or remove the image to save just the note." : "Delete images you don't need to make room.";
    return { icon: "info", text: `Couldn't save this image: there isn't enough space left for images${space}. ${way}` };
  }
  if (refusal.outcome === "daily_limit" || refusal.outcome === "import_cap") {
    // The sheet never names an import, so the cap (USE-189) never reaches it. If it did: the day's words without a number.
    const number = refusal.outcome === "daily_limit" ? refusal.limit : null;
    const limit = number === null ? "the daily limit of new items" : `the daily limit of ${n(number)} new items`;
    return { icon: "pause", text: `Couldn't save: you've reached ${limit}. You can save again from ${localTime(refusal.resetsAt, now, options)}.` };
  }
  const limit = refusal.limit === null ? "its limit of items" : `its limit of ${items(refusal.limit)}`;
  return { icon: "info", text: `Couldn't save: your library has reached ${limit}. Delete items you don't need to make room.` };
}

/**
 * Why a row on home is "Not saved" for one of the limits (USE-172): the
 * sheet's words without their opening "Couldn't save:", which the row's
 * status says. Space gives the words the sheet has for an empty field: the
 * row has none.
 */
export function rowLimitText(refusal: LimitRefusal, now: number, options: TimeOptions = {}): { icon: LimitIcon; text: string } {
  if (refusal.outcome === "storage_full") {
    const space = refusal.limitBytes === null ? "" : ` (${limitMb(refusal.limitBytes)})`;
    return { icon: "info", text: `There isn't enough space left for images${space}. Delete images you don't need to make room.` };
  }
  if (refusal.outcome === "daily_limit" || refusal.outcome === "import_cap") {
    // Home never names an import, so the cap (USE-189) never reaches it. If it did: the day's words without a number.
    const number = refusal.outcome === "daily_limit" ? refusal.limit : null;
    const limit = number === null ? "the daily limit of new items" : `the daily limit of ${n(number)} new items`;
    return { icon: "pause", text: `You've reached ${limit}. You can save again from ${localTime(refusal.resetsAt, now, options)}.` };
  }
  const limit = refusal.limit === null ? "its limit of items" : `its limit of ${items(refusal.limit)}`;
  return { icon: "info", text: `Your library has reached ${limit}. Delete items you don't need to make room.` };
}

/** The share page's "Not saved" state for a limit: its heading and paragraph. */
export function shareLimitView(refusal: LimitRefusal, now: number, options: TimeOptions = {}): { icon: LimitIcon; heading: string; paragraph: string } {
  if (refusal.outcome === "storage_full") {
    const room =
      refusal.limitBytes === null
        ? "There isn't enough space left for this image."
        : `Images can use up to ${limitMb(refusal.limitBytes)}, and there isn't enough left for this one.`;
    return {
      icon: "info",
      heading: "No space for this image",
      paragraph: `Nothing was saved. ${room} Delete images you don't need, then share it again. Links and text can still be shared.`,
    };
  }
  if (refusal.outcome === "daily_limit" || refusal.outcome === "import_cap") {
    // The share page never names an import, so the cap (USE-189) never reaches it. If it did: the day's words without a number.
    const number = refusal.outcome === "daily_limit" ? refusal.limit : null;
    const perDay = number === null ? "" : ` You can save ${n(number)} new items a day.`;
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
 * " Imports stop at 40 of them, so the last 10 are kept for everything else
 * you save later today." (USE-189), after an import of `fits` images. With
 * nothing to import today, the clause names what is left of the day: "so the
 * 7 left are kept". The clause is there only while the library can still
 * hold that many after this import's images, so the words never promise
 * room the item limit won't keep. Empty when nothing of the day is kept from
 * imports: the note then reads as it did before.
 */
function capSentence(limits: MyLimits, fits: number): string {
  const cap = importCapOf(limits);
  if (cap === null) return "";
  const kept = fits === 0 ? Math.max(0, limits.itemsPerDay - limits.itemsToday) : limits.itemsPerDay - cap;
  const which = fits === 0 ? `the ${n(kept)} left` : `the last ${n(kept)}`;
  const holds = Math.max(0, limits.itemsMax - limits.items) - fits >= kept;
  return ` Imports stop at ${n(cap)} of them${holds ? `, so ${which} ${kept === 1 ? "is" : "are"} kept for everything else you save later today` : ""}.`;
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
  const already = limits.itemsToday > 0 ? `, and ${n(limits.itemsToday)} ${limits.itemsToday === 1 ? "is" : "are"} saved already` : "";
  if (fit.fits === 0) {
    switch (binding) {
      case "daily":
        return {
          icon: "pause",
          blocking: true,
          text: `None of these fit today. Your account takes ${n(limits.itemsPerDay)} new items a day, and they're all saved already. Choose ${these} again from ${localTime(limits.resetsAt, now, options)}.`,
        };
      case "import_cap":
        // The day has room, but only for other saves (USE-189).
        return {
          icon: "pause",
          blocking: true,
          text: `None of these fit today. Your account takes ${n(limits.itemsPerDay)} new items a day${already}.${capSentence(limits, 0)} Choose ${these} again from ${localTime(limits.resetsAt, now, options)}.`,
        };
      case "items":
        return { icon: "info", blocking: true, text: `None of these fit. Your library has reached its limit of ${items(limits.itemsMax)}. Delete items you don't need, then choose ${these} again.` };
      case "space":
        return {
          icon: "info",
          blocking: true,
          text: `None of these fit. Your space for images is full: ${limitMb(limits.filesBytesMax ?? 0)}. Delete images you don't need, then choose ${these} again.`,
        };
    }
  }
  const fits = fit.fits;
  const verb = fits === 1 ? "fits" : "fit";
  const first = fits === 1 ? "The first 1 is imported now" : `The first ${n(fits)} are imported now`;
  if (binding === "daily" || binding === "import_cap") {
    const cap = binding === "import_cap" ? capSentence(limits, fits) : "";
    return {
      icon: "pause",
      blocking: false,
      text: `Only ${n(fits)} of these ${verb} today. Your account takes ${n(limits.itemsPerDay)} new items a day${already}.${cap} ${first}; the rest can be imported from ${localTime(limits.resetsAt, now, options)}.`,
    };
  }
  // The item limit. Space never cuts an import part of the way before it starts: it is full or it is not.
  return {
    icon: "info",
    blocking: false,
    text: `Only ${n(fits)} of these ${verb}. Your library holds up to ${items(limits.itemsMax)} and has ${n(limits.items)}. ${first}. To import the rest, delete items you don't need.`,
  };
}

/**
 * The note under the fit note when the space left for images may not hold
 * `images` more at a typical size (`spaceMayRunOut`), or null. It does not
 * change what is imported: the import stops and says so if the space fills.
 */
export function spaceNote(limits: MyLimits, images: number): { icon: LimitIcon; text: string } | null {
  if (!spaceMayRunOut(limits, images) || limits.filesBytes === null || limits.filesBytesMax === null) return null;
  return {
    icon: "info",
    text: `Your space for images has ${usedMb(limits.filesBytesMax - limits.filesBytes)} of ${limitMb(limits.filesBytesMax)} left, which may not hold all of these. If it fills, the import stops and says so.`,
  };
}

/** What a limit stopped an import with: the counts as the end state shows them. */
export type StopCounts = { total: number; saved: number; left: number };

export type LimitEnd = {
  /** `daily`: pause-circle, "Done for today", in `pending`. `items`: the stop icon, "Stopped", in `foreground`, for the item limit and the space limit alike. */
  kind: "daily" | "items";
  status: string;
  heading: string;
  paragraph: string;
  /** Said once: politely for the daily limit, as an alert for the item and space limits. */
  announcement: string;
};

/**
 * "40 of the day's 50 new items, so the last 10 are kept for everything else
 * you save later today" (USE-189). The clause only when the library could
 * still hold them after the import, as the import planned it.
 */
function dayPart(day: ImportDay): string {
  const kept = day.perDay - day.cap;
  const clause = day.keptFits ? `, so the last ${n(kept)} ${kept === 1 ? "is" : "are"} kept for everything else you save later today` : "";
  return `${n(day.cap)} of the day's ${n(day.perDay)} new items${clause}`;
}

/**
 * The first sentence of an import's end at the cap (USE-189). Its numbers
 * are the ones the import planned with; without them, or when the refusal
 * names another cap, no number is guessed.
 */
function capStopped(limit: number | null, day: ImportDay | null): string {
  if (day === null || (limit !== null && limit !== day.cap)) return "Imports leave room in the day for everything else you save.";
  return `Imports stop at ${dayPart(day)}.`;
}

/**
 * The end state of an import a limit stopped, whether it was the planned cut
 * or a refusal part of the way (docs/DESIGN.md, "Limits", section 4). "The
 * other N" is the Left count. With nothing saved the words name the images
 * instead (USE-91), and never say that saved ones are skipped. "Choose the
 * same images" stays plural (USE-88). `day`: today's room for imports as the
 * import planned with it, for the cap's words (USE-189).
 */
export function limitEnd(stop: ImportStop, counts: StopCounts, now: number, options: TimeOptions = {}, day: ImportDay | null = null): LimitEnd {
  const none = counts.saved === 0;
  const heading = none ? "Nothing was imported" : `${n(counts.saved)} of ${n(counts.total)} imported`;
  const progress = `${n(counts.saved)} of ${n(counts.total)} imported.`;
  const skipped = none ? "" : " The ones already saved are skipped.";
  const one = counts.left === 1;
  if (stop.outcome === "daily_limit" || stop.outcome === "import_cap") {
    // The cap is a wait, as the day's limit is: imports open again with the day (USE-189).
    const reached =
      stop.outcome === "import_cap"
        ? capStopped(stop.limit, day)
        : stop.limit === null
          ? "Today's limit of new items is reached."
          : `Today's limit of ${n(stop.limit)} new items is reached.`;
    const rest = none ? `The ${images(counts.left)}` : `The other ${n(counts.left)}`;
    return {
      kind: "daily",
      status: "Done for today",
      heading,
      paragraph: `${reached} ${rest} can be imported from ${localTime(stop.resetsAt, now, options)}: open Import and choose the same images.${skipped}`,
      announcement: `Import done for today. ${progress}`,
    };
  }
  const rest = none ? `the ${images(counts.left)}` : `the other ${n(counts.left)}`;
  if (stop.outcome === "slow_down") {
    // Too many requests for the day (USE-116): a wait with a known end, as the daily limit is.
    return {
      kind: "daily",
      status: "Done for today",
      heading,
      paragraph: `Tuckaway has had too many requests from your account today, so ${rest} ${one ? "wasn't" : "weren't"} imported. ${one ? "It" : "They"} can be imported from ${localTime(stop.resetsAt, now, options)}: open Import and choose the same images.${skipped}`,
      announcement: `Import done for today. ${progress}`,
    };
  }
  if (stop.outcome === "storage_full") {
    return {
      kind: "items",
      status: "Stopped",
      heading,
      paragraph: `There isn't enough space left for images, so ${rest} ${one ? "wasn't" : "weren't"} imported. To import ${one ? "it" : "them"}, delete images you don't need, then open Import and choose the same images.${skipped}`,
      announcement: `Import stopped. ${progress} No space left for images.`,
    };
  }
  const limit = stop.limit === null ? "its limit of items" : `its limit of ${items(stop.limit)}`;
  return {
    kind: "items",
    status: "Stopped",
    heading,
    paragraph: `Your library has reached ${limit}, so ${rest} ${one ? "wasn't" : "weren't"} imported. To import ${one ? "it" : "them"}, delete items you don't need, then open Import and choose the same images.${skipped}`,
    announcement: `Import stopped. ${progress} Your library is full.`,
  };
}

/**
 * The paragraph of a finished import that saved exactly what imports had
 * left today (docs/DESIGN.md, "Limits", section 4, USE-189), or null when
 * Finished reads as before: the import was not planned that way, or the day
 * it was planned in is over.
 */
export function importsDoneText(day: ImportDay | null, now: number, options: TimeOptions = {}): string | null {
  if (day === null || !day.fillsCap || !(Date.parse(day.resetsAt) > now)) return null;
  return `Imports are done for today: they stop at ${dayPart(day)}. You can import more from ${localTime(day.resetsAt, now, options)}.`;
}

/**
 * Settings' "Limits" rows: a label and its value. At or over a limit the
 * value says so in a word, not a colour. The space row is left out while
 * the space is not known.
 */
export function limitRows(limits: MyLimits): { label: string; value: string }[] {
  const itemsValue = `${n(limits.items)} of ${n(limits.itemsMax)}`;
  const todayValue = `${n(limits.itemsToday)} of ${n(limits.itemsPerDay)}`;
  const rows = [
    { label: "Items", value: limits.items >= limits.itemsMax ? `Full: ${itemsValue}` : itemsValue },
    { label: "New items today", value: limits.itemsToday >= limits.itemsPerDay ? `Reached: ${todayValue}` : todayValue },
  ];
  if (limits.filesBytes !== null && limits.filesBytesMax !== null) {
    const spaceValue = `${usedMb(limits.filesBytes)} of ${limitMb(limits.filesBytesMax)}`;
    // The value starts the row, so "under 0.1 MB" takes a capital there, as "Under 1 MB of 300 MB" does in the next row.
    const startsRow = spaceValue.charAt(0).toUpperCase() + spaceValue.slice(1);
    rows.push({ label: "Space for images", value: limits.filesBytes >= limits.filesBytesMax ? `Full: ${spaceValue}` : startsRow });
  }
  return rows;
}

/** Settings' second line under the rows, shown with the space row only. */
export const SPACE_LINE = "Space for images counts images still uploading or not yet saved. Links and notes don't use it. Deleting an image frees its space at once.";

/** Settings' line under the rows. The server renders the first sentence; the browser adds the time. */
export const DAILY_COUNT_LINE = "New items today counts everything saved, imported or added with a token, including items deleted since.";

export function dailyCountRestarts(resetsAt: string, now: number, options: TimeOptions = {}): string {
  return ` The count starts again at ${localTime(resetsAt, now, options)}.`;
}

export const LIMITS_INTRO = "Every account on this Tuckaway has the same limits.";
export const LIMITS_UNREADABLE = "Couldn't load your limits. Check your connection and try again.";
