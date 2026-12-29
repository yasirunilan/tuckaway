// How Settings' sections look (USE-314; docs/DESIGN.md, A3's "Settings section
// headings"). Here and not in the screen, because the sections are in files
// that the screen imports.

/** A section's heading, an `h2`: serif, `foreground`, with no hairline under it. What follows starts 16px below. */
export const SECTION_HEADING = "px-4 font-serif text-section font-medium md:px-0";

/**
 * Every section but the first: a hairline 40px below the section before it,
 * and the heading 24px below that. The hairline runs to the screen's edges on
 * a phone.
 */
export const SECTION = "mt-10 border-t border-border pt-6";
