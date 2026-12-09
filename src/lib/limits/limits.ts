import { z } from "zod";

// The account's item limits (USE-102): how many items it may hold and how
// many new items it may add in a UTC day. The numbers live in the database
// (`private.account_limits()`), which enforces them for every way of saving;
// the app only reads them to say where an account stands. Nothing here
// decides whether a save is allowed. Words are in ./words.ts.

/** What `my_limits()` says, for the signed-in account only. Space is null until USE-101 fills it. */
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
 * A save refused by a limit, as the capture endpoint answers it (429).
 * `limit` is the number that was passed, or null when the reply did not
 * carry one; `resetsAt` is when saving opens again (daily limit only).
 */
export type LimitRefusal = { outcome: "daily_limit"; limit: number | null; resetsAt: string } | { outcome: "item_limit"; limit: number | null };

/**
 * The refusal in a capture reply's body, or null when the body is not one.
 * A daily refusal without a usable time gets the next UTC midnight, which is
 * when it always opens again.
 */
export function parseLimitRefusal(body: unknown, now: number): LimitRefusal | null {
  const { error, limit, resetsAt } = (body ?? {}) as { error?: unknown; limit?: unknown; resetsAt?: unknown };
  const number = typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0 ? limit : null;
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

/** Seconds from `now` until `at`, rounded up, at least 1: the `Retry-After` of a daily refusal. */
export function secondsUntil(at: Date, now: number): number {
  return Math.max(1, Math.ceil((at.getTime() - now) / 1000));
}
