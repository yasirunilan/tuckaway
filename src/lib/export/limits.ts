// The export's fixed numbers (USE-46). The screen writes its copy from these,
// never from numbers typed into the words. The part size and the weekly cap
// are the owner's decisions (6 and 9 December 2026).

/** The most image bytes one part holds. Decimal, as phones and computers show file sizes: "250 MB". */
export const EXPORT_PART_BYTES = 250_000_000;

/** Above this many items the plan answers 413: far beyond the free plan's size, and the plan must not page for ever. */
export const MAX_EXPORT_ITEMS = 20_000;
/** Above this many files in the owner's storage folder the plan answers 413. */
export const MAX_EXPORT_FILES = 10_000;

/** Images linked in one request to the links endpoint. */
export const LINK_BATCH = 20;
/** How long a signed image link for the export works. Made per batch, used at once. */
export const LINK_SECONDS = 60;

/** Rows one items page reads at most. */
export const ITEMS_PAGE_ROWS = 50;
/** An items page stops taking rows once its reply passes this, so it stays under the host's 4.5 MB reply limit. */
export const ITEMS_PAGE_BYTES = 3_000_000;

/**
 * Images a week, when EXPORT_WEEKLY_IMAGE_CAP is blank: 100 at about 0.3 MB
 * an image is about 30 MB a week per account, against 5 GB a month of egress
 * for the whole app (the owner's decision of 9 December 2026, USE-98 question
 * 23). It was 4,000 for one owner.
 */
export const DEFAULT_WEEKLY_IMAGE_CAP = 100;
/** The cap counts images linked over this many UTC days, today included. */
export const WEEK_DAYS = 7;
