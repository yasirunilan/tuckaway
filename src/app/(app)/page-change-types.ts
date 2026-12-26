// The kinds of change between pages (USE-310), in a module of its own so
// that server components can read them: a value from a "use client" module
// reaches a server component only as a reference.

/** A link that goes back, such as "Back" when this visit has no step back in history: it looks like a step back, so the page leaving goes at once and the one it returns to fades in where it is, without rising. */
export const BACK_CHANGE = ["page-back"];
