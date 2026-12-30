import type { MatchField, SearchItem } from "./types";

// Why a row is in the results, in words, for the line under its metadata
// (docs/DESIGN.md, "Why a row matched"). Fixed strings only: nothing of the
// query or of the saved text is ever part of the line.

type Reason = Exclude<MatchField, "title">;

type Row = Pick<SearchItem, "kind" | "titleFrom" | "match" | "status" | "notAnalyzed">;

/**
 * A row that has no description: waiting to be read, failed, or not
 * analyzed. A match "in the description" there can only be in the owner's own
 * tags (USE-50), and the item page says there is no description.
 */
const undescribed = (row: Row) => row.status === "pending" || row.status === "failed" || row.notAnalyzed;

function wording(reason: Reason, row: Row): string {
  const kind = row.kind;
  switch (reason) {
    case "note":
      return "your note";
    case "description":
      return undescribed(row) ? "your tags" : "the description";
    case "text":
      return kind === "link" ? "the page text" : kind === "image" ? "the text in the image" : "the saved text";
    case "link":
      return "the link";
  }
}

/** The reason line of one result, or null when the row needs none. */
export function reasonLine(item: Row): string | null {
  // The title is on screen and shows the match itself.
  if (item.match.in.includes("title")) return null;
  // `match.in` arrives in the order note, description, text, link. A reason
  // is dropped when the row's title is that same text: a note shown by its
  // opening words, a link shown by its address.
  const reasons = item.match.in.filter((field): field is Reason => field !== "title" && field !== item.titleFrom);
  if (reasons.length > 0) {
    return `Found in ${reasons
      .slice(0, 2)
      .map((reason) => wording(reason, item))
      .join(" and ")}`;
  }
  // Said only when no field matched at all: with a field, the words explain the row.
  // A loose one only might be: it can be the saved item, or only a nearby subject (USE-92).
  if (item.match.in.length === 0 && item.match.meaning) return item.match.loose ? "Might be similar in meaning" : "Similar in meaning";
  return null;
}
