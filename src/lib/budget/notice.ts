import type { BudgetStatus } from "./status";

// The words and rules of the "reading is paused" notice (docs/DESIGN.md, "AI
// spending ceiling (USE-38)"). Pure, so the screens and their tests share
// them. Nothing here comes from an item, and no amount but the user's own
// use and limit reaches the browser to be shown.

const PAUSED = [null, "user", "off", "credit"];

/** The words for an AI account out of credit, given by the owner on 6 December 2026. Line 1 and line 2 of the notice. */
export const CREDIT_OUT = { line1: "Reading is paused: this Tuckaway's AI credit has run out.", line2: "What you save is kept and read once credit is added." } as const;
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000;

/** A `budget` field of a reply, checked field by field, or null when it is not one. */
export function parseBudgetStatus(value: unknown): BudgetStatus | null {
  if (value === null || typeof value !== "object") return null;
  const budget = value as Record<string, unknown>;
  if (!amount(budget.spentUsd) || !amount(budget.ceilingUsd) || !PAUSED.includes(budget.paused as string | null)) return null;
  const resumesAt = typeof budget.resumesAt === "string" && Number.isFinite(Date.parse(budget.resumesAt)) ? budget.resumesAt : null;
  if (budget.resumesAt !== null && resumesAt === null) return null;
  return { spentUsd: budget.spentUsd, ceilingUsd: budget.ceilingUsd, paused: budget.paused as BudgetStatus["paused"], resumesAt };
}

/**
 * Whether reading is held back right now. The user's own pause ends at
 * `resumesAt`, even before the page hears of it; "off" and "credit" last
 * until the server says otherwise.
 */
export function pausedNow(budget: BudgetStatus | null, now: number): BudgetStatus["paused"] {
  if (!budget?.paused) return null;
  if (budget.paused === "off" || budget.paused === "credit") return budget.paused;
  const resumes = budget.resumesAt ? Date.parse(budget.resumesAt) : Number.NaN;
  return Number.isFinite(resumes) && resumes > now ? budget.paused : null;
}

/** Decimals for an amount of money: two, or as many as the ceiling needs, up to four. */
function decimalsFor(ceiling: number): number {
  for (let places = 2; places < 4; places++) {
    const scaled = ceiling * 10 ** places;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return places;
  }
  return 4;
}

/** "$0.30". Rounded half up, never clamped to the ceiling. */
export function formatUsd(amount: number, ceiling: number): string {
  const places = decimalsFor(ceiling);
  const factor = 10 ** places;
  const rounded = Math.floor(amount * factor + 0.5 + 1e-9) / factor;
  return `$${rounded.toFixed(places)}`;
}

/** The calendar day of `instant` in `timeZone` (the browser's own when undefined), as YYYY-MM-DD. */
function dayIn(instant: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/**
 * " until 01:00 tomorrow", in the browser's own time zone and clock style.
 * `timeZone` and `locale` are for tests; the app passes neither. "today"
 * when it falls on the current calendar day, else "tomorrow": it is never
 * further away.
 */
export function untilText(resumesAt: string, now: number, options: { timeZone?: string; locale?: string } = {}): string {
  const instant = Date.parse(resumesAt);
  if (!Number.isFinite(instant)) return "";
  const time = new Intl.DateTimeFormat(options.locale, { hour: "numeric", minute: "2-digit", timeZone: options.timeZone }).format(instant);
  const day = dayIn(instant, options.timeZone) === dayIn(now, options.timeZone) ? "today" : "tomorrow";
  return ` until ${time} ${day}`;
}

export type NoticeText = { icon: "pause" | "off"; line1: string; line2: string };

type Where = { place: "home" } | { place: "import"; waiting: number };

const n = (value: number) => value.toLocaleString("en-GB");

/**
 * The notice for `paused`, or null when reading goes on. `inBrowser` is
 * false for the server's render, which does not know the browser's time
 * zone: line 1 then stops before the time, and the browser adds it.
 */
export function noticeText(
  budget: BudgetStatus,
  paused: NonNullable<BudgetStatus["paused"]>,
  where: Where,
  now: number,
  inBrowser: boolean,
  clock: { timeZone?: string; locale?: string } = {},
): NoticeText {
  const until = inBrowser && budget.resumesAt ? untilText(budget.resumesAt, now, clock) : "";
  const after =
    where.place === "home"
      ? "What you save is kept and read after that, with nothing for you to do."
      : `The ${n(where.waiting)} waiting ${where.waiting === 1 ? "is read after that by itself" : "are read after that by themselves"}. You can close this screen.`;
  if (paused === "off") {
    return {
      icon: "off",
      line1: "Reading is turned off",
      line2:
        where.place === "home"
          ? "This Tuckaway's daily AI limit is $0, so new items aren't described. They're kept, and you can find them by their link and your note."
          : `This Tuckaway's daily AI limit is $0, so the ${n(where.waiting)} waiting won't be described. ${where.waiting === 1 ? "It's" : "They're"} in your list.`,
    };
  }
  if (paused === "credit") {
    // No amount and no time: credit comes back when someone adds it.
    return { icon: "pause", line1: CREDIT_OUT.line1, line2: CREDIT_OUT.line2 };
  }
  return {
    icon: "pause",
    line1: `Reading is paused${until}`,
    line2: `Today's AI use: ${formatUsd(budget.spentUsd, budget.ceilingUsd)} of your ${formatUsd(budget.ceilingUsd, budget.ceilingUsd)} daily limit. ${after}`,
  };
}

/** The import start page's note about earlier imports, while paused. */
export function backlogNote(waiting: number, budget: BudgetStatus, paused: NonNullable<BudgetStatus["paused"]>, now: number, inBrowser: boolean): string {
  const lead = `${n(waiting)} imported ${waiting === 1 ? "image is" : "images are"} waiting.`;
  if (paused === "off") return `${lead} Reading is turned off.`;
  if (paused === "credit") return `${lead} ${CREDIT_OUT.line1}`;
  const until = inBrowser && budget.resumesAt ? untilText(budget.resumesAt, now) : "";
  return `${lead} Reading is paused${until}.`;
}

/** Said once, from the import page's status region, when a check first reports a pause in this visit. */
export function pauseAnnouncement(budget: BudgetStatus, paused: NonNullable<BudgetStatus["paused"]>, now: number): string {
  if (paused === "off") return "Reading is turned off.";
  if (paused === "credit") return CREDIT_OUT.line1;
  const until = budget.resumesAt ? untilText(budget.resumesAt, now) : "";
  return `Reading paused${until}.`;
}
