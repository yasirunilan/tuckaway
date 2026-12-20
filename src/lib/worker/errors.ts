/** The shape `jobs.last_error` accepts. A database check enforces the same pattern. */
const CODE = /^[a-z_]{1,40}$/;

/**
 * Codes raised by the worker itself. Enrichers may add their own fixed codes:
 * the link enricher passes on the page fetcher's failure reasons. The database
 * sorts the code of an item's final failure into the few fixed values the
 * page shows (`private.read_failure`, USE-207), so a new code here or in the
 * fetcher needs its place there too, or the item shows the general words.
 */
export type WorkerErrorCode =
  | "ai_error"
  | "ai_config"
  | "ai_busy"
  | "ai_refused"
  | "ai_ceiling_user"
  | "ai_ceiling_import"
  | "ai_ceiling_unknown"
  | "account_key"
  // The job ran out of its own time on Tuckaway's side. The fetcher's
  // deadline for a page is its own code, `page_timeout` (USE-207).
  | "timeout"
  | "internal"
  | "item_missing"
  | "unreadable"
  | "empty_note"
  | "missing_url"
  | "missing_file"
  | "file_outside_folder"
  | "file_missing"
  | "file_too_large"
  | "file_unreadable"
  | "not_an_image"
  | "too_many_pixels"
  | "unsupported_kind"
  | "database_error"
  // USE-166: the owner is at their image allowance for the billing cycle.
  | "data_budget";

/**
 * A job that goes back to the queue through `release_job` instead of
 * `fail_job`. `giveBackAttempt`: the attempt its claim counted is returned,
 * because the failure says nothing about the item (a wrong AI setting).
 * `notBeforeSeconds`: the job is not claimed again sooner than this.
 * `nextUtcDay`: the job waits for the next UTC midnight, when a daily AI
 * ceiling lifts; the database picks the time. Only the fallback for a job
 * held at a ceiling whose user the run's list has no room for: any other
 * such job keeps its place, and the run's later claims leave its user out
 * (USE-56, USE-69).
 * `countConfigAnswer`: the run found the wrong-setting answer to be about
 * the item (USE-52), and the database counts it; at the fifth the job and its
 * item fail. Only with the attempt given back and no wait.
 */
export type ReleaseRequest = { giveBackAttempt: boolean; notBeforeSeconds: number; nextUtcDay?: boolean; countConfigAnswer?: true };

/**
 * The only error an enricher may throw on purpose. It carries a fixed code and
 * nothing else: no message from a provider, no URL, no item content. The code
 * is what gets logged and stored.
 */
export class EnrichError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly release?: ReleaseRequest;

  constructor(code: WorkerErrorCode | (string & {}), retryable: boolean, release?: ReleaseRequest) {
    // Anything that is not a plain code is replaced, so free text can never
    // travel through this class into a log line or the database.
    const safe = CODE.test(code) ? code : "internal";
    super(safe);
    this.name = "EnrichError";
    this.code = safe;
    this.retryable = retryable;
    if (release) this.release = release;
  }
}
