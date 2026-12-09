import { IMPORT_SHARE } from "./args";
import { daysLeft, PACE_MAX, type ImportPace } from "./pace";
import type { BudgetStatus } from "./status";

// The words and rules of the "reading is paused" notice (docs/DESIGN.md, "AI
// spending ceiling (USE-38)", and "Big imports leave room for new saves
// (USE-56)"). Pure, so the screens and their tests share them. Nothing here
// comes from an item, and no amount but the user's own use and limit
// reaches the browser to be shown.

const PAUSED = [null, "user", "off", "credit", "app", "app_imports", "imports"];

/** The words for an AI account out of credit, given by the owner on 6 December 2026. Line 1 and line 2 of the notice. */
export const CREDIT_OUT = { line1: "Reading is paused: this Tuckaway's AI credit has run out.", line2: "What you save is kept and read once credit is added." } as const;
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000;
const images = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= PACE_MAX;

/** An `importPace` field: whole numbers of images, at least one a day, and its basis. Undefined when it is not one. */
function parsePace(value: unknown): ImportPace | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const pace = value as Record<string, unknown>;
  if (!images(pace.today) || !images(pace.perDay) || pace.perDay < 1 || (pace.basis !== "own" && pace.basis !== "typical")) return undefined;
  return { today: pace.today, perDay: pace.perDay, basis: pace.basis };
}

/** A `budget` field of a reply, checked field by field, or null when it is not one. */
export function parseBudgetStatus(value: unknown): BudgetStatus | null {
  if (value === null || typeof value !== "object") return null;
  const budget = value as Record<string, unknown>;
  if (!amount(budget.spentUsd) || !amount(budget.ceilingUsd) || !PAUSED.includes(budget.paused as string | null)) return null;
  const resumesAt = typeof budget.resumesAt === "string" && Number.isFinite(Date.parse(budget.resumesAt)) ? budget.resumesAt : null;
  if (budget.resumesAt !== null && resumesAt === null) return null;
  const status: BudgetStatus = { spentUsd: budget.spentUsd, ceilingUsd: budget.ceilingUsd, paused: budget.paused as BudgetStatus["paused"], resumesAt };
  // Left out when the reply did not carry it. One that is there and wrong
  // spoils the whole field, as a wrong time does.
  if (budget.importPace !== undefined) {
    const pace = parsePace(budget.importPace);
    if (pace === undefined) return null;
    status.importPace = pace;
  }
  return status;
}

/**
 * Whether reading is held back right now. The user's own pause, the whole
 * app's (USE-100), and the pauses of imports at 80%, end at `resumesAt` at
 * the latest, even before the page hears of it. They can end sooner
 * (USE-69), which the page learns only from a new reply. "off", "credit"
 * and the app's pause with no time (the gateway's own budget) last until the
 * server says otherwise.
 */
export function pausedNow(budget: BudgetStatus | null, now: number): BudgetStatus["paused"] {
  if (!budget?.paused) return null;
  if (budget.paused === "off" || budget.paused === "credit") return budget.paused;
  if (budget.paused === "app" && budget.resumesAt === null) return budget.paused;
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

/** "$0.30", for the ceiling: rounded half up. Spend is written by `formatSpend`. */
export function formatUsd(amount: number, ceiling: number): string {
  const places = decimalsFor(ceiling);
  const factor = 10 ** places;
  const rounded = Math.floor(amount * factor + 0.5 + 1e-9) / factor;
  return `$${rounded.toFixed(places)}`;
}

/**
 * Today's spend, "$0.29": rounded down and never clamped to the ceiling
 * (USE-80, the owner's decision of 8 December 2026), so it never shows the
 * ceiling's amount, or the 80% line's, before that line is reached. The
 * number is cut as it is written, with no floating point arithmetic: the
 * server sends spend already rounded down to four places, which prints
 * exactly. The ceiling has at most four decimal places (USE-81), so it is
 * shown exactly, and a spend under it, cut to the same places, is shown under
 * it.
 */
export function formatSpend(amount: number, ceiling: number): string {
  const places = decimalsFor(ceiling);
  // Under 10⁻⁶ a number is written with an exponent; it is $0 at four places.
  const [whole, fraction = ""] = amount < 1e-6 ? ["0"] : String(amount).split(".");
  return `$${whole}.${fraction.padEnd(places, "0").slice(0, places)}`;
}

/** The calendar day of `instant` in `timeZone` (the browser's own when undefined), as YYYY-MM-DD. */
function dayIn(instant: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/**
 * " until 01:00 tomorrow at the latest", in the browser's own time zone and
 * clock style. `timeZone` and `locale` are for tests; the app passes neither.
 * "today" when it falls on the current calendar day, else "tomorrow": it is
 * never further away. "At the latest" because the pause can end sooner, at
 * the next worker run after the limit is raised or a price lowered (USE-69),
 * and a screen that is not read again would otherwise promise a wait that no
 * longer holds. Nothing here says when reading starts again.
 */
export function untilText(resumesAt: string, now: number, options: { timeZone?: string; locale?: string } = {}): string {
  const instant = Date.parse(resumesAt);
  if (!Number.isFinite(instant)) return "";
  const time = new Intl.DateTimeFormat(options.locale, { hour: "numeric", minute: "2-digit", timeZone: options.timeZone }).format(instant);
  const day = dayIn(instant, options.timeZone) === dayIn(now, options.timeZone) ? "today" : "tomorrow";
  return ` until ${time} ${day} at the latest`;
}

export type NoticeText = { icon: "pause" | "off"; line1: string; line2: string };

/**
 * Home (and Settings, which uses home's words), a waiting item's own page
 * (USE-100), or the import page's Reading block with this import's
 * `waiting` and the estimate for every imported image still waiting
 * (`days`, from `daysLeft`; null or below 1 for none).
 */
type Where = { place: "home" } | { place: "item" } | { place: "import"; waiting: number; days?: number | null };

const n = (value: number) => value.toLocaleString("en-GB");

/** "about a day", "about 2 days": the number and "days" joined by a no-break space. */
export function aboutDays(days: number): string {
  return days === 1 ? "about a day" : `about ${n(days)} days`;
}

/** The estimate for `waiting` imported images, or null when there is none to give. */
export function estimateDays(waiting: number | null | undefined, pace: ImportPace | null | undefined): number | null {
  if (waiting === null || waiting === undefined || !pace) return null;
  const days = daysLeft(waiting, pace);
  return days >= 1 ? days : null;
}

/**
 * The Reading block's line while reading goes on and the rest won't all be
 * read today. It follows this import's Waiting count, as the line above it
 * does; every imported image still waiting only sets the days (USE-88).
 */
export const readingEstimate = (days: number, waiting: number) =>
  `With your daily AI limit, ${waiting === 1 ? "the waiting image" : "the rest"} may take ${aboutDays(days)}.`;

/** Line 3 of home's import row. No full stop, like the row's other lines. */
export const rowEstimate = (days: number) => `The rest may take ${aboutDays(days)}`;

const SHARE = `${Math.round(IMPORT_SHARE * 100)}%`;

/**
 * Why "at the latest" (USE-69): the user's pause and the imports' pause end
 * at the next worker run after the limit is raised, as well as at midnight
 * UTC. "Can", because a raise that leaves today's use at the line ends
 * nothing. Lower prices end it too; the notice never talks about prices.
 */
const SOONER = "The pause can end sooner if this Tuckaway's limit is raised.";

/** The whole app's limit, shared by everyone (USE-100). No amount, ever: not the app's total, not its limit, not the person's own use. */
const SHARED = "Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised.";
const SHARED_IMPORTS =
  "When this Tuckaway's shared daily AI limit is nearly reached, imported images wait so that what everyone saves is still read. The pause can end sooner if that limit is raised.";
/** The AI Gateway's own daily budget (the owner's decision of 9 December 2026): no time, since the app does not know when it resets. */
const GATEWAY = "This Tuckaway's daily AI limit has been reached.";

/** How many images count as "large" when the status could not be read, so there is no estimate (designer's decision). */
export const LARGE_IMPORT = 150;

export type StartNote = { icon: "clock" | "off" | "pause"; text: string };

/**
 * The note before an import starts (states 1 to 4 of the design). `chosen`:
 * the images this import will upload; `earlier`: imported images still
 * waiting, as read when the page loaded, or null when that read failed.
 * Never blocks: it is a note, and the owner can always start.
 */
export function startNote({ analyzed, budget, chosen, earlier }: { analyzed: boolean; budget: BudgetStatus | null; chosen: number; earlier: number | null }): StartNote | null {
  if (!analyzed) return null;
  // "This image", not "it", for one (USE-88): "it" would read as the reading or the credit.
  // Only the images to import count; the earlier ones keep their own number.
  const one = chosen === 1;
  if (budget?.paused === "off") return { icon: "off", text: one ? "Reading is turned off, so this image won't be described. It'll be in your list." : "Reading is turned off, so these won't be described. They'll be in your list." };
  if (budget?.paused === "credit") return { icon: "pause", text: `${CREDIT_OUT.line1} ${one ? "This image is" : "These are"} read once credit is added.` };
  const waiting = chosen + (earlier ?? 0);
  const days = budget ? estimateDays(waiting, budget.importPace) : null;
  // "Large" only when the status could not be read at all: with a status and
  // no pace, the limit never holds these back, or the note above says why.
  const how = days !== null ? aboutDays(days) : !budget && waiting >= LARGE_IMPORT ? "several days" : null;
  if (how === null) return null;
  const also = earlier ? ` and the ${n(earlier)} imported ${earlier === 1 ? "image" : "images"} still waiting` : "";
  return { icon: "clock", text: `With your daily AI limit${also}, reading ${one ? "this image" : "these"} may take ${how}. It goes on by itself after the upload, and what you save meanwhile is still read.` };
}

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
  // On the import page, the user's pause and the imports' pause say how long
  // the rest may take, when there is an estimate (USE-56).
  const estimate = where.place === "import" && where.days && where.days >= 1 ? `, which may take ${aboutDays(where.days)}` : "";
  const after =
    where.place === "import"
      ? `The ${n(where.waiting)} waiting ${where.waiting === 1 ? "is read after that by itself" : "are read after that by themselves"}${estimate}. You can close this screen.`
      : where.place === "item"
        ? "This item is read after that, with nothing for you to do."
        : paused === "imports" || paused === "app_imports"
          ? "They're read after that, with nothing for you to do."
          : "What you save is kept and read after that, with nothing for you to do.";
  if (paused === "off") {
    return {
      icon: "off",
      line1: "Reading is turned off",
      line2:
        where.place === "import"
          ? `This Tuckaway's daily AI limit is $0, so the ${n(where.waiting)} waiting won't be described. ${where.waiting === 1 ? "It's" : "They're"} in your list.`
          : "This Tuckaway's daily AI limit is $0, so new items aren't described. They're kept, and you can find them by their link and your note.",
    };
  }
  if (paused === "app" && !budget.resumesAt) {
    // The gateway's own daily budget: no time, and the words say it resets.
    const reset =
      where.place === "import"
        ? `The ${n(where.waiting)} waiting ${where.waiting === 1 ? "is read once it resets, by itself" : "are read once it resets, by themselves"}. You can close this screen.`
        : where.place === "item"
          ? "This item is read once it resets, with nothing for you to do."
          : "What you save is kept and read once it resets, with nothing for you to do.";
    return { icon: "pause", line1: "Reading is paused for everyone", line2: `${GATEWAY} ${reset}` };
  }
  if (paused === "app") {
    return { icon: "pause", line1: `Reading is paused for everyone${until}`, line2: `${SHARED} ${after}` };
  }
  if (paused === "app_imports") {
    return { icon: "pause", line1: `Reading imported images is paused for everyone${until}`, line2: `${SHARED_IMPORTS} ${after}` };
  }
  if (paused === "credit") {
    // No amount and no time: credit comes back when someone adds it.
    return { icon: "pause", line1: CREDIT_OUT.line1, line2: CREDIT_OUT.line2 };
  }
  if (paused === "imports") {
    return {
      icon: "pause",
      line1: `Reading imported images is paused${until}`,
      line2: `Imported images are read up to ${SHARE} of your daily AI limit, so what you save is still read. Today's AI use: ${formatSpend(budget.spentUsd, budget.ceilingUsd)} of your ${formatUsd(budget.ceilingUsd, budget.ceilingUsd)}. ${SOONER} ${after}`,
    };
  }
  // Only "user" is left, which the server sends once the ceiling is reached;
  // "imports", above, only while it is not.
  return {
    icon: "pause",
    line1: `Reading is paused${until}`,
    line2: `Today's AI use: ${formatSpend(budget.spentUsd, budget.ceilingUsd)} of your ${formatUsd(budget.ceilingUsd, budget.ceilingUsd)} daily limit. ${SOONER} ${after}`,
  };
}

/** The import start page's note about earlier imports, while paused. */
export function backlogNote(waiting: number, budget: BudgetStatus, paused: NonNullable<BudgetStatus["paused"]>, now: number, inBrowser: boolean): string {
  const lead = `${n(waiting)} imported ${waiting === 1 ? "image is" : "images are"} waiting.`;
  if (paused === "off") return `${lead} Reading is turned off.`;
  if (paused === "credit") return `${lead} ${CREDIT_OUT.line1}`;
  const until = inBrowser && budget.resumesAt ? untilText(budget.resumesAt, now) : "";
  if (paused === "app") return `${lead} Reading is paused for everyone${until}.`;
  if (paused === "app_imports") return `${lead} Reading ${waiting === 1 ? "it" : "them"} is paused for everyone${until}.`;
  if (paused === "imports") return `${lead} Reading ${waiting === 1 ? "it" : "them"} is paused${until}.`;
  return `${lead} Reading is paused${until}.`;
}

/** Said once, from the import page's status region, when a check first reports a pause in this visit. */
export function pauseAnnouncement(budget: BudgetStatus, paused: NonNullable<BudgetStatus["paused"]>, now: number): string {
  if (paused === "off") return "Reading is turned off.";
  if (paused === "credit") return CREDIT_OUT.line1;
  const until = budget.resumesAt ? untilText(budget.resumesAt, now) : "";
  if (paused === "app") return `Reading paused for everyone${until}.`;
  if (paused === "app_imports") return `Reading imported images paused for everyone${until}.`;
  if (paused === "imports") return `Reading imported images paused${until}.`;
  return `Reading paused${until}.`;
}
