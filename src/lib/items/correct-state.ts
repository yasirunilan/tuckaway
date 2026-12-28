import { normalizeTitle, readTag, tagDifference, titleChanged, titleProblem, TAGS_MAX, type Correction, type TagProblem, type TitleProblem } from "./corrections";
import type { ItemDetail } from "./detail";

// The sheet "Edit title and tags" on the item page (USE-50), as pure state:
// what the owner typed, the list the sheet opened with, the messages and what
// is said. The component draws it and sends what `startSave` hands back. The
// words are docs/DESIGN.md "Correcting an item's title and tags".
//
// The fields are acted on by their text, not only by keys: on Android a comma
// or Enter can arrive as text with no key event (plan 2.7).

/** Adding stops while the list has this many tags or more. */
export { TAGS_MAX };

export type TagMessage = TagProblem | { kind: "full"; count: number };
/** `session_busy`: Tuckaway is busy (USE-226), so nothing was saved. */
export type SaveProblem = "failed" | "server_error" | "refused" | "session_busy" | "signed_out";
export type FocusTarget = "heading" | "title" | "add" | "cross" | "save";

export type EditSheet = {
  /** The list the sheet opened with. It does not change while the sheet is open, whatever the page behind reads. */
  opened: readonly string[];
  /** The text the title field started with. */
  startTitle: string;
  title: string;
  tags: readonly string[];
  /** The add field's text. */
  add: string;
  titleMessage: TitleProblem | null;
  tagMessage: TagMessage | null;
  /** The helper reads "Already a tag." until the add field changes. */
  repeat: boolean;
  busy: boolean;
  problem: SaveProblem | null;
  /** What the sheet's own status region says. `times` counts the same words said in a row, so they can be said again. */
  said: { text: string; times: number } | null;
  /** Where focus goes next. A new object each time, so asking twice still moves it. */
  focus: { to: FocusTarget; index: number } | null;
};

/** The sheet as it opens: from the item as the page shows it. */
export function openSheet(item: Pick<ItemDetail, "title" | "tags"> & { sharedTitle?: string | null }): EditSheet {
  // The title the page shows when it is a title (the owner's or the AI's,
  // or a link's shared title, USE-209); empty when the page shows the host
  // or a kind word. Left as it is, it is not sent: a shared title becomes
  // the owner's only when they change it.
  const shown = [item.title, item.sharedTitle].find((text) => text && text.trim() !== "");
  const title = shown ?? "";
  return {
    opened: [...item.tags],
    startTitle: title,
    title,
    tags: [...item.tags],
    add: "",
    titleMessage: null,
    tagMessage: null,
    repeat: false,
    busy: false,
    problem: null,
    said: null,
    focus: { to: "heading", index: 0 },
  };
}

/** The words to say, counted when they are the same as the last. */
const sayAgain = (sheet: EditSheet, text: string) => ({ text, times: sheet.said?.text === text ? sheet.said.times + 1 : 0 });

const LINE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

/** The title field changed. Line breaks and tabs become single spaces as they arrive. Its message goes. */
export function typeTitle(sheet: EditSheet, text: string): EditSheet {
  if (sheet.busy) return sheet;
  return { ...sheet, title: text.replace(LINE_BREAKS, " "), titleMessage: null, problem: null };
}

/**
 * The add field changed. A comma anywhere adds what is before it and keeps
 * the rest. Its message and "Already a tag." go. `composing`: an input
 * method is still composing, so nothing is added until it ends.
 */
export function typeAdd(sheet: EditSheet, text: string, composing = false): EditSheet {
  if (sheet.busy) return sheet;
  // A line break never stays: it adds, as Enter does.
  const flat = text.replace(LINE_BREAKS, ",");
  const typed = { ...sheet, add: flat, tagMessage: null, repeat: false, problem: null };
  if (composing || !flat.includes(",")) return typed;
  const parts = flat.split(",");
  const rest = parts.pop() ?? "";
  return addParts(typed, parts, rest, false);
}

/** "Add", Enter in the add field: add everything typed. Focus stays in the add field. */
export function addTyped(sheet: EditSheet): EditSheet {
  if (sheet.busy) return sheet;
  return addParts(sheet, sheet.add.split(","), "", true);
}

/**
 * Add the parts in order. At the first that fails a check, it and everything
 * after it stay in the field, joined by ", ", with its message. The checks
 * run in this order: hidden, named, length, repeat, 20 tags.
 */
function addParts(sheet: EditSheet, parts: string[], rest: string, focusAdd: boolean): EditSheet {
  const tags = [...sheet.tags];
  let added = 0;
  let repeat = false;
  let message: TagMessage | null = null;
  let left: string[] = [];
  for (const [at, part] of parts.entries()) {
    const read = readTag(part);
    if (read === null) continue;
    if ("problem" in read) {
      message = read.problem;
    } else if (tags.includes(read.tag)) {
      repeat = true;
      continue;
    } else if (tags.length >= TAGS_MAX) {
      message = { kind: "full", count: tags.length };
    } else {
      tags.push(read.tag);
      added += 1;
      continue;
    }
    left = parts
      .slice(at)
      .map((each) => each.trim())
      .filter((each) => each !== "");
    break;
  }
  const add = left.length > 0 ? [...left, ...(rest.trim() === "" ? [] : [rest.trim()])].join(", ") : rest;
  const said = added === 1 ? "Tag added." : added > 1 ? `${added} tags added.` : repeat && !message ? "Already a tag." : null;
  return {
    ...sheet,
    tags,
    add,
    tagMessage: message,
    repeat: repeat && !message,
    said: said ? sayAgain(sheet, said) : sheet.said,
    focus: focusAdd ? { to: "add", index: 0 } : sheet.focus,
  };
}

/**
 * The cross after the tag at `index`. Nothing is saved until "Save". Focus
 * moves to the cross of the tag that took its place, or of the tag before it
 * when it was the last, or to the add field when no tag is left. Either
 * 20-tag message goes.
 */
export function removeTag(sheet: EditSheet, index: number): EditSheet {
  if (sheet.busy || index < 0 || index >= sheet.tags.length) return sheet;
  const tags = sheet.tags.filter((_, at) => at !== index);
  const focus = tags.length === 0 ? { to: "add" as const, index: 0 } : { to: "cross" as const, index: Math.min(index, tags.length - 1) };
  return {
    ...sheet,
    tags,
    tagMessage: sheet.tagMessage?.kind === "full" ? null : sheet.tagMessage,
    problem: null,
    said: sayAgain(sheet, "Tag removed."),
    focus,
  };
}

/** What "Save" does: send a change, close because nothing changed, or stay with messages. */
export type SaveStep = { step: "send"; sheet: EditSheet; change: Correction; titleSaid: boolean; tagsSaid: boolean } | { step: "close" } | { step: "stay"; sheet: EditSheet };

/**
 * "Save": first add what is in the add field, then check, then work out what
 * changed against what the sheet opened with. Only a changed title is
 * checked and sent. A list of 20 tags or more is never an error in itself.
 */
export function startSave(sheet: EditSheet): SaveStep {
  if (sheet.busy) return { step: "stay", sheet };
  const added = sheet.add.trim() === "" ? { ...sheet, add: "" } : addTyped(sheet);
  const changedTitle = titleChanged(added.startTitle, added.title);
  const titleMessage = changedTitle ? titleProblem(added.title) : null;
  const checked = { ...added, titleMessage, focus: added.focus?.to === "add" ? null : added.focus };
  if (titleMessage || checked.tagMessage) {
    return { step: "stay", sheet: { ...checked, focus: { to: titleMessage ? "title" : "add", index: 0 } } };
  }
  const change: Correction = {};
  if (changedTitle) change.title = normalizeTitle(added.title);
  const difference = tagDifference(added.opened, added.tags);
  if (difference.added.length > 0) change.tagsAdded = difference.added;
  if (difference.removed.length > 0) change.tagsRemoved = difference.removed;
  if (Object.keys(change).length === 0) return { step: "close" };
  return {
    step: "send",
    sheet: { ...checked, busy: true, problem: null, focus: null },
    change,
    titleSaid: change.title !== undefined,
    tagsSaid: change.tagsAdded !== undefined || change.tagsRemoved !== undefined,
  };
}

/** A save that did not end in "saved": the sheet stays, with everything as typed, and "Save" keeps focus. */
export function saveFailed(sheet: EditSheet, problem: SaveProblem): EditSheet {
  return { ...sheet, busy: false, problem, focus: { to: "save", index: 0 } };
}

/** What the page says once the sheet has closed after a save. */
export function savedWords(titleSaid: boolean, tagsSaid: boolean): string {
  if (titleSaid && tagsSaid) return "Title and tags saved.";
  return titleSaid ? "Title saved." : "Tags saved.";
}

const count = (value: number) => value.toLocaleString("en-US");

/** The words under the title field. */
export function titleMessageText(message: TitleProblem): string {
  switch (message.kind) {
    case "empty":
      return "Enter a title.";
    case "too_long":
      return `This title has ${count(message.count)} characters. Use 200 or fewer.`;
    case "hidden":
      return "This title has a hidden character in it, which can't be saved. Clear the field and type the title again.";
  }
}

/**
 * The words under the add field, in parts: the named character is its own
 * part, so the component draws it in a `bdi`. It is what the owner has just
 * typed, never saved text, and never a hidden character.
 */
export function tagMessageParts(message: TagMessage): { before: string; character?: string; after?: string } {
  switch (message.kind) {
    case "hidden":
      return { before: "This tag has a hidden character in it, which can't be saved. Clear the field and type the tag again." };
    case "named":
      return { before: "Tags can't use “", character: message.character, after: "”. Write the tag in English, or put this word in the title instead." };
    case "too_long":
      return { before: `This tag has ${count(message.count)} characters. Use 40 or fewer.` };
    case "full":
      return {
        before:
          message.count <= TAGS_MAX
            ? "You can add tags until an item has 20. Remove one to add another."
            : `You can add tags until an item has 20. This one has ${count(message.count)}, so remove ${count(message.count - (TAGS_MAX - 1))} to add another.`,
      };
  }
}
