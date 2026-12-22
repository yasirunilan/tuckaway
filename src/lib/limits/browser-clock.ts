// The browser's own clock style, for the times when something starts again
// (docs/DESIGN.md, "Limits", and the screens that follow its rules). This is
// the one file that formats a date or a time with Intl's default locale. In a
// browser that default is the browser's language, so a time reads "19:00" in
// en-GB and "7:00 PM" in en-US, as DESIGN asks. On a server it would be the
// server's own locale instead, so these words are drawn in the browser only:
// a screen's server render leaves out the clause that holds the time, and the
// browser adds it (docs/ARCHITECTURE.md, "Dates and times", USE-197). Every
// other date names its locale, which src/lib/date-locales.test.ts checks.

/** A fixed time zone and locale, for tests. The app passes neither, so the browser's own are used. */
export type ClockOptions = { timeZone?: string; locale?: string };

/** The clock time of `instant` in the browser's own style: "19:00" in en-GB, "7:00 PM" in en-US. */
export function clockTime(instant: number, options: ClockOptions = {}): string {
  return new Intl.DateTimeFormat(options.locale, { hour: "numeric", minute: "2-digit", timeZone: options.timeZone }).format(instant);
}

/** The day and month of `instant`, the month spelled out, in the browser's own order: "1 January" in en-GB, "January 1" in en-US. */
export function dayAndMonth(instant: number, options: ClockOptions = {}): string {
  return new Intl.DateTimeFormat(options.locale, { day: "numeric", month: "long", timeZone: options.timeZone }).format(instant);
}
