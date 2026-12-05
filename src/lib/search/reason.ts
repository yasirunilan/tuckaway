import type { MatchField, SearchItem } from "./types";

// Why a row is in the results, in words, for the line under its metadata
// (docs/DESIGN.md, "Why a row matched"). Fixed strings only: nothing of the
// query or of the saved text is ever part of the line.

type Reason = Exclude<MatchField, "title">;

function wording(reason: Reason, kind: SearchItem["kind"]): string {
  switch (reason) {
    case "note":
      return "your note";
    case "description":
      return "the description";
    case "text":
      return kind === "link" ? "the page text" : kind === "image" ? "the text in the image" : "the saved text";
    case "link":
      return "the link";
  }
}

/** The reason line of one result, or null when the row needs none. */
export function reasonLine(item: Pick<SearchItem, "kind" | "titleFrom" | "match">): string | null {
  // The title is on screen and shows the match itself.
  if (item.match.in.includes("title")) return null;
  // `match.in` arrives in the order note, description, text, link. A reason
  // is dropped when the row's title is that same text: a note shown by its
  // opening words, a link shown by its address.
  const reasons = item.match.in.filter((field): field is Reason => field !== "title" && field !== item.titleFrom);
  if (reasons.length > 0) {
    return `Found in ${reasons
      .slice(0, 2)
      .map((reason) => wording(reason, item.kind))
      .join(" and ")}`;
  }
  // Said only when no field matched at all: with a field, the words explain the row.
  if (item.match.in.length === 0 && item.match.meaning) return "Similar in meaning";
  return null;
}
