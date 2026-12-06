import { WEEK_DAYS } from "./limits";

// The weekly image allowance (threat 120). The server counts images linked for
// export per UTC day in the caller's own usage row; the allowance is the cap
// less what the last seven UTC days hold. Both the plan reply and a refused
// links batch are worked out here, so the screen and the server agree.

export type DayCount = { day: string; images: number };

export type Allowance = {
  /** Images this account can still have linked in the current seven days. */
  left: number;
  /** The first UTC day (YYYY-MM-DD) on which `need` images fit, or null when they never can. */
  fullExportFrom: string | null;
  /** The cap itself, so the screen writes the number it is held to. 0: no images are exported here. */
  cap: number;
};

const DAY_MS = 86_400_000;

/** A UTC day as YYYY-MM-DD. */
export function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** `day` moved by `days`, both YYYY-MM-DD in UTC. */
export function addDays(day: string, days: number): string {
  return utcDay(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS);
}

/** The first day of the seven-day window that ends on `today`. */
export function windowStart(today: string): string {
  return addDays(today, -(WEEK_DAYS - 1));
}

/** Images counted in the window that ends on `today`. Rows outside it, or not well formed, count nothing. */
export function usedInWindow(rows: readonly DayCount[], today: string): number {
  const from = windowStart(today);
  let used = 0;
  for (const row of rows) {
    if (row.day >= from && row.day <= today && Number.isSafeInteger(row.images) && row.images > 0) used += row.images;
  }
  return used;
}

/**
 * How many images are left this week, and from which day `need` of them fit,
 * if nothing more is counted meanwhile. Each day the oldest day of the window
 * drops out, so within seven days the window is empty and anything up to the
 * cap fits. More than the cap never fits.
 */
export function allowanceFor(rows: readonly DayCount[], cap: number, need: number, today: string): Allowance {
  const left = Math.max(0, cap - usedInWindow(rows, today));
  if (need <= 0) return { left, fullExportFrom: today, cap };
  if (need > cap) return { left, fullExportFrom: null, cap };
  for (let ahead = 0; ahead <= WEEK_DAYS; ahead++) {
    const day = addDays(today, ahead);
    if (cap - usedInWindow(rows, day) >= need) return { left, fullExportFrom: day, cap };
  }
  return { left, fullExportFrom: null, cap };
}
