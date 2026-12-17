import { z } from "zod";

// The account's limits: how many items it may hold and how many new items it
// may add in a UTC day (USE-102), and the space its images may use (USE-101).
// The numbers live in the database (`private.account_limits()`), which
// enforces them for every way of saving and every upload; the app only reads
// them to say where an account stands. Nothing here decides whether a save is
// allowed. Words are in ./words.ts.

/**
 * What `my_limits()` says, for the signed-in account only. `filesBytes` is
 * the space its files use now, uploads not yet saved included. The two space
 * fields are null where a database without USE-101 answers.
 */
export type MyLimits = {
  items: number;
  itemsMax: number;
  itemsToday: number;
  itemsPerDay: number;
  filesBytes: number | null;
  filesBytesMax: number | null;
  /** The next UTC midnight, as an ISO time: when today's count starts again. */
  resetsAt: string;
};

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// PostgREST sends a bigint as a number while it fits, and some drivers as text.
const bigCount = z.union([count, z.string().regex(/^\d{1,15}$/).transform(Number)]);

const row = z.object({
  items: bigCount,
  items_max: count,
  items_today: count,
  items_per_day: count,
  files_bytes: bigCount.nullable(),
  files_bytes_max: bigCount.nullable(),
  resets_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
});

/** One row of `my_limits()`, or null when it is not one. */
export function parseMyLimits(value: unknown): MyLimits | null {
  const parsed = row.safeParse(Array.isArray(value) ? value[0] : value);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    items: data.items,
    itemsMax: data.items_max,
    itemsToday: data.items_today,
    itemsPerDay: data.items_per_day,
    filesBytes: data.files_bytes,
    filesBytesMax: data.files_bytes_max,
    resetsAt: new Date(Date.parse(data.resets_at)).toISOString(),
  };
}

/** The next UTC midnight after `now`: when today's count of new items starts again at 0. */
export function nextUtcMidnight(now: number): Date {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1));
}

/**
 * A save refused by a limit, as the capture endpoints answer it (429).
 * `limit` is the number that was passed, or null when the reply did not
 * carry one; `resetsAt` is when saving opens again (daily limit only).
 * `storage_full`: the image would take the account past its space for
 * images (USE-101); `limitBytes` is that space, in bytes.
 */
export type LimitRefusal =
  | { outcome: "daily_limit"; limit: number | null; resetsAt: string }
  | { outcome: "item_limit"; limit: number | null }
  | { outcome: "storage_full"; limitBytes: number | null };

/**
 * What can stop an import part of the way: one of the account's limits, or
 * its requests for the day (USE-116), which say when it works again.
 */
export type ImportStop = LimitRefusal | { outcome: "slow_down"; resetsAt: string };

const LIMIT_OUTCOMES: ReadonlySet<string> = new Set<LimitRefusal["outcome"]>(["daily_limit", "item_limit", "storage_full"]);

/** Whether a save's result is one of the account's limits. None of them is ever retried by itself. */
export function isLimitRefusal<T extends { outcome: string }>(result: T): result is Extract<T, LimitRefusal> {
  return LIMIT_OUTCOMES.has(result.outcome);
}

const wholeNumber = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

/**
 * The refusal in a capture reply's body, or null when the body is not one.
 * A daily refusal without a usable time gets the next UTC midnight, which is
 * when it always opens again.
 */
export function parseLimitRefusal(body: unknown, now: number): LimitRefusal | null {
  const { error, limit, limitBytes, resetsAt } = (body ?? {}) as { error?: unknown; limit?: unknown; limitBytes?: unknown; resetsAt?: unknown };
  const number = wholeNumber(limit);
  if (error === "storage_full") return { outcome: "storage_full", limitBytes: wholeNumber(limitBytes) };
  if (error === "item_limit") return { outcome: "item_limit", limit: number };
  if (error !== "daily_limit") return null;
  const at = typeof resetsAt === "string" ? Date.parse(resetsAt) : NaN;
  return { outcome: "daily_limit", limit: number, resetsAt: (Number.isFinite(at) ? new Date(at) : nextUtcMidnight(now)).toISOString() };
}

/**
 * Which limit holds an import back. `items`: the library's total. `daily`:
 * today's new items. `space`: the space for images (USE-101).
 */
export type Binding = "items" | "daily" | "space";

export type Fit = {
  /** How many of the chosen images can be saved now. */
  fits: number;
  /** The limit that gives `fits`, or null when every chosen image fits. */
  binding: Binding | null;
};

/**
 * How many of `wanted` images fit now (docs/DESIGN.md, "Limits", section 4):
 * the smaller of the items left and the saves left today, each at least 0,
 * and 0 when the space for images is full. When both give the same number
 * the item limit is named, because waiting a day does not help.
 */
export function importFit(limits: MyLimits, wanted: number): Fit {
  const itemsLeft = Math.max(0, limits.itemsMax - limits.items);
  const todayLeft = Math.max(0, limits.itemsPerDay - limits.itemsToday);
  const spaceFull = limits.filesBytes !== null && limits.filesBytesMax !== null && limits.filesBytes >= limits.filesBytesMax;
  const fits = Math.min(wanted, itemsLeft, todayLeft, spaceFull ? 0 : wanted);
  if (fits >= wanted) return { fits: wanted, binding: null };
  if (itemsLeft <= todayLeft && itemsLeft === fits) return { fits, binding: "items" };
  if (todayLeft === fits) return { fits, binding: "daily" };
  return { fits, binding: "space" };
}

/**
 * The limit an import that does not wholly fit stops at, as the end state
 * names it, or null when there is none to name: everything fits, or the
 * space for images is full (USE-101), which leaves no room to start.
 */
export function planStop(limits: MyLimits, binding: Binding | null): LimitRefusal | null {
  if (binding === "daily") return { outcome: "daily_limit", limit: limits.itemsPerDay, resetsAt: limits.resetsAt };
  if (binding === "items") return { outcome: "item_limit", limit: limits.itemsMax };
  return null;
}

/**
 * The size of a typical imported screenshot once the app has made it smaller
 * (`shrinkImage`: WebP at 0.85, the long side at most 2000 px), for the
 * import's note that the space left may not hold every chosen image.
 *
 * Measured on 9 December 2026 (USE-101): five 1080 x 2402 screenshots of
 * typical phone screens (an article, a settings list, a dark photo feed, a
 * shop page with a photo, a map), taken in headless Chromium and put through
 * `shrinkImage` itself. They came out at 901 x 2000 and 57,992 to 179,206
 * bytes, median 147,342. This is the median rounded up to 150 KiB. It only
 * decides whether a note is shown: the database holds the real limit.
 */
export const TYPICAL_IMPORT_BYTES = 150 * 1024;

/**
 * Whether the space left for images may not hold `images` more, at a
 * typical size each, while it is not yet full. False when the space is not
 * known.
 */
export function spaceMayRunOut(limits: MyLimits, images: number): boolean {
  if (limits.filesBytes === null || limits.filesBytesMax === null || images <= 0) return false;
  const left = limits.filesBytesMax - limits.filesBytes;
  return left > 0 && left < images * TYPICAL_IMPORT_BYTES;
}

/**
 * Whether an image of `size` bytes fits in the space left. Used by the upload
 * link's check; the trigger on storage.objects is the guard.
 */
export function fitsInSpace(space: { used: number; max: number }, size: number): boolean {
  return space.used + size <= space.max;
}

/** The calendar day of `instant` in `timeZone` (the browser's own when undefined), as YYYY-MM-DD. */
function dayIn(instant: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/**
 * "01:00 tomorrow" or "19:00 today": when saving opens again, in the
 * browser's own time zone and clock style, never "midnight" and never UTC
 * (docs/DESIGN.md, "Limits", section 0). `timeZone` and `locale` are for
 * tests; the app passes neither. Saving opens exactly then, so the words that
 * use it say "from".
 */
export function localTime(at: string, now: number, options: { timeZone?: string; locale?: string } = {}): string {
  const instant = Date.parse(at);
  if (!Number.isFinite(instant)) return "tomorrow";
  const time = new Intl.DateTimeFormat(options.locale, { hour: "numeric", minute: "2-digit", timeZone: options.timeZone }).format(instant);
  return `${time} ${dayIn(instant, options.timeZone) === dayIn(now, options.timeZone) ? "today" : "tomorrow"}`;
}

/**
 * As `localTime`, for a time that can be up to a month away: "05:30
 * tomorrow" or "19:00 today" when it falls today or tomorrow by the
 * browser's calendar, and otherwise "05:30 on 1 January" ("7:00 PM on
 * December 31" in en-US). The month is always spelled out, so 1/12 cannot be
 * misread; no weekday and no year, because it is at most about 31 days away
 * (docs/DESIGN.md, "Create an account", section 7). The caller checks `at`
 * first: like `localTime`, an unreadable time gives "tomorrow".
 */
export function localDateTime(at: string, now: number, options: { timeZone?: string; locale?: string } = {}): string {
  const instant = Date.parse(at);
  if (!Number.isFinite(instant)) return "tomorrow";
  const day = dayIn(instant, options.timeZone);
  const today = dayIn(now, options.timeZone);
  // Calendar days apart, worked out on the date alone so a change of clocks cannot shift it.
  const apart = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (apart === 0 || apart === 1) return localTime(at, now, options);
  const time = new Intl.DateTimeFormat(options.locale, { hour: "numeric", minute: "2-digit", timeZone: options.timeZone }).format(instant);
  const date = new Intl.DateTimeFormat(options.locale, { day: "numeric", month: "long", timeZone: options.timeZone }).format(instant);
  return `${time} on ${date}`;
}

/** Seconds from `now` until `at`, rounded up, at least 1: the `Retry-After` of a daily refusal. */
export function secondsUntil(at: Date, now: number): number {
  return Math.max(1, Math.ceil((at.getTime() - now) / 1000));
}
