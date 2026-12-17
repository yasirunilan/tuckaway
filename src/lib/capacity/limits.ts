// The free limits that sign-ups close in front of (USE-108, decision 140).
// Read from Supabase's pricing page on 16 December 2026: 500 MB of database,
// 1 GB of file storage and 5 GB of egress a month on the Free plan. A paid
// plan is a pull request the owner decides on; nothing changes them by itself.
//
// Taken as decimal units, 1 GB = 1,000,000,000 bytes: the smaller of the two
// readings, so a share of it is reached a little earlier, never later.

export const FREE_LIMITS = {
  readOn: "2026-12-16",
  databaseBytes: 500_000_000,
  storageBytes: 1_000_000_000,
  egressBytes: 5_000_000_000,
} as const;

/**
 * Egress the app cannot count, as a share of what it can: Data API replies,
 * sign-in, and the browser's own calls to Supabase. The estimate is the
 * counted bytes times (100 + this) / 100. The owner compares the estimate
 * with Supabase's Usage page weekly during the closed test (USE-112), and
 * lowers CAPACITY_SHARE if the dashboard is higher (threat 235).
 */
export const OTHER_EGRESS_PERCENT = 25;

/** The share of each limit at which sign-ups close, when CAPACITY_SHARE is blank. */
export const DEFAULT_CAPACITY_SHARE = 80;
export const MIN_CAPACITY_SHARE = 50;
export const MAX_CAPACITY_SHARE = 95;
