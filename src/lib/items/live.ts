import { z } from "zod";

import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { parseBudgetStatus } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";

import { isCursorTime, isUuid } from "./cursor";
import type { Fetcher } from "./detail-client";
import type { SeenRow } from "./opened";
import { MAX_TITLE_LENGTH, UNREADABLE_TITLE, withinTitleLength, type ItemKind } from "./summary";

// Home asks about its waiting rows while it is on screen, so a row turns into
// its finished row by itself (USE-336, decision 237). This holds the pace, as
// pure rules, the ask itself, and the loop that keeps to the pace. Home draws
// what the loop hands back (src/app/(app)/waiting-rows.ts); nothing here
// touches the list itself.
//
// Every ask is timed from the answer before it, never from the one before's
// send: two asks then reach the server at least `fastMs` apart, whatever the
// network does, so no minute holds more than 6 of them (line 5).

/**
 * The pace, in one place (line 1's 12 seconds, line 4's at most 5 asks an
 * hour while paused, and line 5's 6 a minute; po111's rulings of 25 December
 * 2026). To change the pace, change it here and in the docs that name it.
 */
export const LIVE_PACE = {
  /** After an answer, while the newest row asked about was saved less than `youngMs` ago. */
  fastMs: 10_000,
  /** 10 minutes and 12 seconds, server times: a row finished at 9:59 still turns quickly. */
  youngMs: 10 * 60_000 + 12_000,
  /** After an answer otherwise, and while reading is paused: inside line 1's 15 minutes, answers included. */
  slowMs: 14 * 60_000,
  /** While paused, the ask at the pause's known end comes no sooner than this after the answer before: so no hour holds more than 5 asks (line 4). */
  pausedGapMs: 13 * 60_000,
  /**
   * After asks that failed one after another: the first, the second, the
   * third, and every one after. Never sooner than the pace a usable answer
   * would set, so a tab whose answers never work stays inside line 5's 200 a
   * day (po111's ruling of 26 December 2026).
   */
  backOffMs: [16_000, 32_000, 60_000, 14 * 60_000],
  /** The most rows one ask names: the newest. */
  mostIds: 25,
} as const;

/** The pauses that hold home's waiting rows back. An import's pause holds only imported images, which home folds into its import row. */
const READING_PAUSES: readonly BudgetStatus["paused"][] = ["user", "off", "credit", "app"];

/** Whether `budget` holds home's waiting rows back. */
export const holdsRows = (budget: BudgetStatus | null | undefined): boolean => budget != null && READING_PAUSES.includes(budget.paused);

/**
 * A row home draws as waiting, that the server has stored. `createdAt`
 * orders it as the list does, and never ages it: for a row saved in this
 * visit it is the device's clock. `savedHere`: set on a row saved in this
 * visit until the server's copy of it takes its place, the how-manyth save
 * of this document it was, which orders the asks and is never drawn.
 */
export type WaitingRow = { id: string; kind: ItemKind; createdAt: string; savedHere?: number };

/** A waiting row with its save time on the server's clock (`savedAt`, in ms), once a status answer has named it. */
export type PacedRow = WaitingRow & { savedAt?: number };

/**
 * What the pace rests on. Times are the device's, from `Date.now()`, except
 * the rows' `savedAt` and a pause's end, which are the server's.
 */
export type PaceState = {
  /** When the last answer came that counts as an ask: a status answer, a page of the list, or a save. */
  answeredAt: number;
  /** When the last status answer came, of any kind. Two asks are never closer than `fastMs` from it. */
  statusAt: number | null;
  /** The server's clock less the device's, from the last status answer. Null before the first. */
  offset: number | null;
  /** How many asks in a row have failed, a refusal over the limit among them: none gave a usable answer. */
  failures: number;
  /** In this run of failures, the connection's return has already brought an ask forward. */
  onlineAsked: boolean;
  /** Not before this, from a refusal's Retry-After. */
  notBefore: number | null;
  /** Reading is paused, by the last word home had, until `resumesAt` (the server's time) if known. */
  pause: { resumesAt: string | null } | null;
  /** The pause end that was already asked at, so it is asked at once only. */
  resumeAsked: string | null;
};

export const startPace = (now: number): PaceState => ({
  answeredAt: now,
  statusAt: null,
  offset: null,
  failures: 0,
  onlineAsked: false,
  notBefore: null,
  pause: null,
  resumeAsked: null,
});

/** When the pause in `state` ends, on the device's clock, or null when it has no known end. */
function resumesOnDevice(state: PaceState): number | null {
  const resumesAt = state.pause?.resumesAt;
  if (!resumesAt) return null;
  return Date.parse(resumesAt) - (state.offset ?? 0);
}

/**
 * When the next ask is due, on the device's clock, for `rows` waiting, or
 * null for none: nothing waits. Not whether home may ask: the loop asks only
 * while home is shown, on screen, and nothing has stopped it.
 */
export function nextAsk(state: PaceState, rows: readonly PacedRow[]): number | null {
  if (rows.length === 0) return null;
  let due = paceDue(state, rows);
  // After a failure, the longer of its back-off step and the pace.
  if (state.failures > 0) due = Math.max(due, state.answeredAt + LIVE_PACE.backOffMs[Math.min(state.failures, LIVE_PACE.backOffMs.length) - 1]);
  return Math.max(due, floor(state));
}

/** When the pace a usable answer sets would ask next: fast while the newest row is young, slow after, and the paused rules while paused. */
function paceDue(state: PaceState, rows: readonly PacedRow[]): number {
  if (!state.pause) return state.answeredAt + (young(state, rows) ? LIVE_PACE.fastMs : LIVE_PACE.slowMs);
  const due = state.answeredAt + LIVE_PACE.slowMs;
  // Once at the pause's known end, but never sooner than 13 minutes after
  // the answer before, so a reply that is still paused keeps the hour at 5.
  const resumes = resumesOnDevice(state);
  if (resumes !== null && state.pause.resumesAt !== state.resumeAsked) return Math.min(due, Math.max(resumes, state.answeredAt + LIVE_PACE.pausedGapMs));
  return due;
}

/** Whether the pace for `rows` is the fast one: not paused, and the newest row young. */
export function fastPace(state: PaceState, rows: readonly PacedRow[]): boolean {
  return !state.pause && rows.length > 0 && young(state, rows);
}

/** The soonest any ask may go: `fastMs` after the last status answer, and after a refusal's wait. */
export function floor(state: PaceState): number {
  return Math.max(state.statusAt === null ? -Infinity : state.statusAt + LIVE_PACE.fastMs, state.notBefore ?? -Infinity);
}

/**
 * Whether the newest of `rows` was saved less than `youngMs` before the last
 * answer: the answer's time less the row's `savedAt`, both the server's. A
 * row no status answer has named yet counts as young, as every row does
 * before the first: its save's answer has just come, and the device's clock
 * can't say when it was saved. The next ask names it first (`askedRows`), so
 * its answer then dates it.
 */
function young(state: PaceState, rows: readonly PacedRow[]): boolean {
  if (state.offset === null) return true;
  if (rows.some((row) => row.savedAt === undefined)) return true;
  const newest = Math.max(...rows.map((row) => row.savedAt!));
  return state.answeredAt + state.offset - newest < LIVE_PACE.youngMs;
}

/**
 * The rows the next ask names: the newest `mostIds` by the server's save
 * time, then id. The rows no answer has named yet come first, as the newest,
 * and the answer then gives them the server's time: first the rows saved in
 * this visit, newest save first, by the order this document counted them
 * (`savedHere`) and not by the device's clock, which dated them; then the
 * other unnamed rows by the time the server sent for them (`createdAt`).
 * Every row is so named within one ask per 25 rows (`young`).
 */
export function askedRows<Row extends PacedRow>(rows: readonly Row[]): Row[] {
  // 0: unnamed and saved here; 1: unnamed, dated by the server; 2: named.
  const group = (row: Row) => (row.savedAt !== undefined ? 2 : row.savedHere !== undefined ? 0 : 1);
  const newer = (a: Row, b: Row) => {
    const [groupA, groupB] = [group(a), group(b)];
    if (groupA !== groupB) return groupA < groupB;
    if (groupA === 0 && a.savedHere !== b.savedHere) return a.savedHere! > b.savedHere!;
    if (groupA === 2 && a.savedAt !== b.savedAt) return a.savedAt! > b.savedAt!;
    if (groupA !== 0) {
      const [drawnA, drawnB] = [Date.parse(a.createdAt), Date.parse(b.createdAt)];
      if (drawnA !== drawnB) return drawnA > drawnB;
    }
    return a.id > b.id;
  };
  return [...rows]
    .sort((a, b) => (a.id === b.id ? 0 : newer(a, b) ? -1 : 1))
    .slice(0, LIVE_PACE.mostIds);
}

// --- The ask ----------------------------------------------------------------

/** One row of a status answer: a finished one carries what its row on home shows. */
export type RowState = { id: string; status: "pending"; savedAt: string } | { id: string; status: "ready" | "failed"; savedAt: string; row: SeenRow };

/**
 * A status answer, checked field by field.
 * - `signed_out`: 401;
 * - `forbidden`: 403, the request did not look like the app's;
 * - `account_changed`: 409, or an answer for another account than the page's;
 * - `not_ready`: 503, the database has no such kind yet;
 * - `{ slowDown }`: 429 over the status limit;
 * - `failed`: anything else, or no answer.
 */
export type StatusAnswer =
  | { items: RowState[]; now: number; budget?: BudgetStatus | null }
  | "signed_out"
  | "forbidden"
  | "account_changed"
  | "not_ready"
  | { slowDown: SlowDown }
  | "failed";

const TIMEOUT_MS = 15_000;

// A finished row as the list draws it, and nothing more: an entry with any
// other field, or a row with one, is not an answer this page can use.
const seenRowSchema = z
  .strictObject({
    status: z.enum(["ready", "failed"]),
    title: z.string().max(MAX_TITLE_LENGTH * 2),
    titleFrom: z.enum(["title", "link", "note", "kind"]),
    // Any host, as the list's own rows take it (client.ts): an address may have a host longer than a title.
    site: z.string().nullable(),
    notAnalyzed: z.boolean(),
    unreadable: z.boolean(),
    // The item page's heading for its first frame (USE-313): within the row's own bound, or none.
    heading: z
      .string()
      .refine((text) => text.trim() !== "" && withinTitleLength(text))
      .nullable(),
  })
  // As the list's rows are read (client.ts): a row that can't be shown keeps nothing of its content, and its heading is the fixed words.
  .transform((row) => (row.unreadable ? { ...row, title: "", site: null, heading: UNREADABLE_TITLE } : row));
const savedAt = z.string().refine(isCursorTime);
const rowStateSchema = z.union([
  z.strictObject({ id: z.string().refine(isUuid), status: z.literal("pending"), savedAt }),
  z.strictObject({ id: z.string().refine(isUuid), status: z.enum(["ready", "failed"]), savedAt, row: seenRowSchema }),
]);

/**
 * Asks the server about `ids`, for `owner`, the account the page was drawn
 * for. The request names that account, so the server refuses it once the
 * session is someone else's, and the answer is checked for the same account
 * and for the rows asked about only, each once. Never throws.
 */
export async function askStatus(fetcher: Fetcher, ids: readonly string[], owner: string, now: () => number = Date.now): Promise<StatusAnswer> {
  try {
    const query = ids.map((id) => `id=${encodeURIComponent(id)}`).join("&");
    const response = await fetcher(`/api/items/status?${query}`, {
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return "signed_out";
    if (response.status === 403) return "forbidden";
    if (response.status === 409) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return refusal?.error === "account_changed" ? "account_changed" : "failed";
    }
    if (response.status === 503) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return refusal?.error === "not_ready" ? "not_ready" : "failed";
    }
    const slowDown = await readSlowDown(response, now());
    if (slowDown) return { slowDown };
    if (response.status !== 200) return "failed";
    const body = (await response.json()) as { items?: unknown; now?: unknown; budget?: unknown; owner?: unknown } | null;
    if (!body) return "failed";
    // States for anyone but this page's account are not looked at.
    if (body.owner !== owner) return "account_changed";
    const serverNow = typeof body.now === "string" ? Date.parse(body.now) : Number.NaN;
    const items = z.array(rowStateSchema).safeParse(body.items);
    if (!items.success || !Number.isFinite(serverNow)) return "failed";
    const asked = new Set(ids);
    for (const row of items.data) {
      // A row it wasn't asked about, or one twice, or a row whose state isn't its own.
      if (!asked.delete(row.id) || ("row" in row && row.row.status !== row.status)) return "failed";
    }
    if (!("budget" in body)) return { items: items.data, now: serverNow };
    // A ceiling that is there and can't be used is left as not known.
    return { items: items.data, now: serverNow, budget: body.budget === null ? null : parseBudgetStatus(body.budget) };
  } catch {
    return "failed";
  }
}

// --- What a screen reader hears ---------------------------------------------

const ONE = { link: "A page", image: "An image", note: "A note" } as const;

/**
 * The one line said when an answer finishes rows (des207's spec of 25
 * December 2026, section 3; the owner approves the words). Fixed words and
 * counts only, never anything from an item. Ready includes "Not analyzed"
 * and "can't be shown". Null for none.
 */
export function finishedLine(rows: readonly { kind: ItemKind; status: "ready" | "failed" }[]): string | null {
  const ready = rows.filter((row) => row.status === "ready").length;
  const failed = rows.length - ready;
  if (rows.length === 0) return null;
  if (rows.length === 1) return `${ONE[rows[0].kind]} you saved ${ready === 1 ? "is ready" : "couldn't be read"}.`;
  if (failed === 0) return `${ready} items you saved are ready.`;
  if (ready === 0) return `${failed} items you saved couldn't be read.`;
  return `${ready} ${ready === 1 ? "item you saved is" : "items you saved are"} ready, and ${failed} couldn't be read.`;
}

// --- The loop ---------------------------------------------------------------

/** A row an answer finished, with its kind and state, for the line. */
export type FinishedRow = { id: string; kind: ItemKind; status: "ready" | "failed"; row: SeenRow };

// Why the loop stopped for this visit: the request itself was refused (403),
// or the database doesn't know the kind yet (503). Kept for the document, so
// a home made again by the router doesn't start over.
let halted: { owner: string; why: "forbidden" | "not_ready" } | null = null;

/** For tests: forget why the loop stopped. */
export function resetLiveHalt(): void {
  halted = null;
}

export type LiveDeps = {
  fetcher: Fetcher;
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
  /** Whether the document is on screen. */
  visible(): boolean;
};

/** What the loop hands home. Home gives the newest ones as it draws (`handle`). */
export type LiveHandlers = {
  /** The rows an answer finished: home lays each over its row and says one line. */
  onFinished(rows: readonly FinishedRow[]): void;
  /** An answer's ceiling, while a row waits: home's pause notice follows it. */
  onBudget(budget: BudgetStatus): void;
  /** The session is now another account's: home's out-of-date notice. */
  onAccountChanged(): void;
  /** No session: the session check goes now, and the page goes to sign-in. */
  onSignedOut(): void;
};

/**
 * Home's asks about its waiting rows, for `owner`. Home tells it which rows
 * wait (`setRows`), when it is shown and hidden by the router (`show`,
 * `hide`), when its own first-page read runs (`readStarted`, `pageRead`),
 * when the tab is shown or hidden (`visibilityChanged`), when the connection
 * returns (`online`), and of the other answers that carry the rows' states
 * (`answered`). It asks only while shown, on screen, with a row waiting, and
 * not stopped.
 */
export class WaitingRowsWatch {
  private state: PaceState;
  private rows: WaitingRow[] = [];
  /** Each waiting row's save time on the server's clock, from the last status answer that named it. */
  private readonly savedAt = new Map<string, number>();
  /** Ids an answer left out: deleted, or not this account's. Never asked about again. */
  private readonly gone = new Set<string>();
  /** For the one ask after home is shown again: only the rows its first page didn't cover. */
  private only: ReadonlySet<string> | null = null;
  /**
   * The next ask comes sooner than the pace's: `floor` at the soonest any ask
   * may go, when home's first page left rows uncovered or the connection came
   * back after a failure; `tab` when the tab was shown again, also no sooner
   * than 10 s after the last answer of any kind.
   */
  private soon: "floor" | "tab" | null = null;
  /** When the newest row started to wait: its save's answer. No sooner ask comes before 10 s after it, as the worker has only just begun. */
  private arrivedAt = -Infinity;
  private shown = false;
  /** Home's own first-page read is under way: the loop waits for it. */
  private reading = false;
  private asking = false;
  /** Stopped until home or the tab is shown again: another account, or no session. */
  private stopped = false;
  private timer: unknown = null;
  private on: LiveHandlers = { onFinished() {}, onBudget() {}, onAccountChanged() {}, onSignedOut() {} };

  constructor(
    private readonly owner: string,
    private readonly deps: LiveDeps,
  ) {
    this.state = startPace(deps.now());
  }

  /** Where the loop's answers go from now on. */
  handle(handlers: LiveHandlers): void {
    this.on = handlers;
  }

  /** For tests: the pace as it stands. */
  get pace(): PaceState {
    return this.state;
  }

  /** The rows home draws as waiting now. A new one counts its save's answer as an ask (`arrived`). */
  setRows(rows: readonly WaitingRow[]): void {
    const before = this.rows;
    const known = new Set(before.map((row) => row.id));
    const fresh = rows.some((row) => !known.has(row.id) && !this.gone.has(row.id));
    this.rows = rows.filter((row) => !this.gone.has(row.id));
    const waiting = new Set(this.rows.map((row) => row.id));
    for (const id of this.savedAt.keys()) if (!waiting.has(id)) this.savedAt.delete(id);
    if (fresh) {
      this.arrivedAt = this.deps.now();
      this.arrived(before);
    }
    this.plan();
  }

  /** The ceiling as home last heard it, from a page or an answer: while it holds the rows back, the slow pace. */
  setBudget(budget: BudgetStatus | null | undefined): void {
    const pause = holdsRows(budget) ? { resumesAt: budget!.resumesAt } : null;
    if ((pause === null) === (this.state.pause === null) && pause?.resumesAt === this.state.pause?.resumesAt) return;
    this.state = { ...this.state, pause };
    this.plan();
  }

  /** Home is shown, by the router or on first drawing. */
  show(): void {
    this.shown = true;
    this.stopped = false;
    this.plan();
  }

  /** Home is hidden by the router: no timer, and an answer on its way draws nothing. A first-page read cut off by hiding is no longer waited for. */
  hide(): void {
    this.shown = false;
    this.reading = false;
    this.cancel();
  }

  /** Home's own first-page read has started, after it was shown again (USE-154): nothing is asked until it ends (`pageRead`). */
  readStarted(): void {
    this.reading = true;
    this.cancel();
  }

  /**
   * Home's first-page read has ended: `covered` are the ids its page held, or
   * null when none was taken. It then asks at once, at its floor, about the
   * waiting rows that read didn't cover; with none, the pace starts again
   * from that read.
   */
  pageRead(covered: ReadonlySet<string> | null): void {
    this.reading = false;
    const uncovered = covered === null ? this.rows : this.rows.filter((row) => !covered.has(row.id));
    if (uncovered.length > 0) {
      this.only = new Set(uncovered.map((row) => row.id));
      this.soon = "floor";
      this.plan();
    } else this.answered();
  }

  /** Another answer carried the rows' states, such as a "Show more" page: the pace starts again from it. */
  answered(): void {
    this.state = { ...this.state, answeredAt: this.deps.now(), failures: 0, onlineAsked: false };
    this.plan();
  }

  /** The tab was shown or hidden. Shown, it asks at once if 10 s have passed since the last answer, or at that moment if not. */
  visibilityChanged(): void {
    if (this.deps.visible()) {
      this.soon = this.soon ?? "tab";
      this.stopped = false;
    }
    this.plan();
  }

  /**
   * The connection came back: after asks that failed, while the pace is the
   * fast one, the next goes at once, at its floor. Once in a run of
   * failures, so a connection that keeps dropping doesn't set the pace.
   */
  online(): void {
    if (this.state.failures === 0 || this.state.onlineAsked || !fastPace(this.state, this.paced(this.rowsToAsk()))) return;
    this.state = { ...this.state, onlineAsked: true };
    this.soon = "floor";
    this.plan();
  }

  /**
   * A row started to wait: its save's answer counts as an ask, so the pace
   * runs from now, a young row's 10 s, unless that would put off an ask
   * still to come for the rows `before`. One already overdue, held back while
   * home was hidden, is asked with the new row. A pause or a back-off still
   * holds.
   */
  private arrived(before: readonly WaitingRow[]): void {
    const at = this.deps.now();
    const due = nextAsk(this.state, this.paced(before));
    const fromNow = { ...this.state, answeredAt: at };
    const then = nextAsk(fromNow, this.paced(this.rows));
    if (due === null || due <= at || (then !== null && then < due)) this.state = fromNow;
  }

  private cancel(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  /** May the loop ask now, setting aside the time? */
  private active(): boolean {
    return this.shown && !this.reading && !this.stopped && this.deps.visible() && halted?.owner !== this.owner;
  }

  private plan(): void {
    this.cancel();
    if (!this.active() || this.asking) return;
    let due = nextAsk(this.state, this.paced(this.rowsToAsk()));
    if (due === null) {
      this.soon = null;
      this.only = null;
      return;
    }
    if (this.soon) {
      const soonest = Math.max(floor(this.state), this.arrivedAt + LIVE_PACE.fastMs, this.soon === "tab" ? this.state.answeredAt + LIVE_PACE.fastMs : -Infinity);
      due = Math.min(due, soonest);
    }
    this.timer = this.deps.setTimer(() => void this.ask(), Math.max(0, due - this.deps.now()));
  }

  /** `rows` with the save times the status answers gave them. */
  private paced(rows: readonly WaitingRow[]): PacedRow[] {
    return rows.map((row) => {
      const savedAt = this.savedAt.get(row.id);
      return savedAt === undefined ? row : { ...row, savedAt };
    });
  }

  private rowsToAsk(): WaitingRow[] {
    const only = this.only;
    const rows = only ? this.rows.filter((row) => only.has(row.id)) : this.rows;
    return rows.length > 0 ? rows : this.rows;
  }

  private async ask(): Promise<void> {
    this.timer = null;
    if (!this.active() || this.asking) return;
    const rows = askedRows(this.paced(this.rowsToAsk()));
    if (rows.length === 0) return;
    this.soon = null;
    this.only = null;
    this.asking = true;
    // The pause's end is asked at once only, whatever the answer says.
    const resumes = resumesOnDevice(this.state);
    if (resumes !== null && this.deps.now() >= resumes) this.state = { ...this.state, resumeAsked: this.state.pause?.resumesAt ?? null };
    try {
      this.take(await askStatus(this.deps.fetcher, rows.map((row) => row.id), this.owner, this.deps.now), rows);
    } finally {
      this.asking = false;
    }
    this.plan();
  }

  /** What an answer changes: the pace always, and what home draws only while it may still ask. */
  private take(answer: StatusAnswer, asked: readonly WaitingRow[]): void {
    const at = this.deps.now();
    const timed = { ...this.state, answeredAt: at, statusAt: at };
    if (answer === "account_changed") {
      this.stopped = true;
      this.on.onAccountChanged();
      return;
    }
    if (answer === "signed_out") {
      this.state = timed;
      this.stopped = true;
      this.on.onSignedOut();
      return;
    }
    if (answer === "forbidden" || answer === "not_ready") {
      halted = { owner: this.owner, why: answer };
      return;
    }
    if (answer === "failed") {
      this.state = { ...timed, failures: this.state.failures + 1 };
      return;
    }
    if ("slowDown" in answer) {
      // For the minute, or for the day: its wait runs to the next UTC day
      // then. It says nothing of the rows, so the run of failures goes on:
      // refusals between failed asks can't keep the back-off short.
      this.state = { ...timed, failures: this.state.failures + 1, notBefore: at + answer.slowDown.retryAfter * 1000 };
      return;
    }

    const answered = new Map(answer.items.map((row) => [row.id, row]));
    for (const row of asked) if (!answered.has(row.id)) this.gone.add(row.id);
    for (const row of answer.items) this.savedAt.set(row.id, Date.parse(row.savedAt));
    // A ceiling that couldn't be read leaves the pause as it was.
    const pause = answer.budget == null ? this.state.pause : holdsRows(answer.budget) ? { resumesAt: answer.budget.resumesAt } : null;
    this.state = { ...timed, offset: answer.now - at, failures: 0, onlineAsked: false, notBefore: null, pause };
    if (answer.budget) this.on.onBudget(answer.budget);
    // Hidden meanwhile: nothing is drawn or said, and the rows are asked about again once home is seen.
    if (!this.active()) return;
    const finished: FinishedRow[] = [];
    for (const row of asked) {
      const now = answered.get(row.id);
      if (now && "row" in now) finished.push({ id: row.id, kind: row.kind, status: now.status, row: now.row });
    }
    const done = new Set(finished.map((row) => row.id));
    this.rows = this.rows.filter((row) => !this.gone.has(row.id) && !done.has(row.id));
    if (finished.length > 0) this.on.onFinished(finished);
  }
}
