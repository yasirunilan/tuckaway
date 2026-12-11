import { BLANK, codePoints, isPlainText, JOINERS, REFUSED, within } from "@/lib/plain-text";

// The rules for the title and tags an owner gives an item (USE-50), for the
// item page and for `PATCH /api/items/[id]`. Since USE-137 the database
// stores both sealed and cannot check them, so these are the only rules. It
// keeps the same ones (`private.is_plain_title`, `private.is_owner_tag`,
// `private.are_owner_tags`, `private.are_removed_tags`) for its readable
// columns until USE-143 drops those, and `tests/title-cases.ts` and
// `tests/tag-cases.ts` run through both. Change them together.
//
// The page normalises what the owner typed; the route and the database only
// check. Every text the page's normalising can produce from the tag list's
// characters is already NFC, so a tag passes the database's check exactly
// when the page's normalised tag passes the page's.

export const TITLE_MAX = 200;
export const TAG_MAX = 40;
/** The owner's own added tags the database keeps, and the most one save may add. */
export const TAGS_MAX = 20;
/** Removed tags one save may send, and the most the database keeps. */
export const REMOVED_MAX = 40;

// ---------------------------------------------------------------------------
// Titles: any language, the token label rule (threat 59), 1 to 200 characters
// ---------------------------------------------------------------------------

/** The spaces `String.prototype.trim` removes that the label rule allows. None may stand at either end of a stored title. */
const TRIMMED_SPACE = /^[ \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]|[ \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]$/u;
const LINE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

/** The title as it would be saved: NFC, each run of tabs and line breaks one space, trimmed. */
export function normalizeTitle(text: string): string {
  return text.normalize("NFC").replace(LINE_BREAKS, " ").trim();
}

/** True for a title that may be stored as it is. The twin of `private.is_plain_title`. */
export function isPlainTitle(title: string): boolean {
  return isPlainText(title, TITLE_MAX) && !TRIMMED_SPACE.test(title);
}

export type TitleProblem = { kind: "empty" } | { kind: "hidden" } | { kind: "too_long"; count: number };

/** What is wrong with a title as typed, after normalising, or null. */
export function titleProblem(typed: string): TitleProblem | null {
  const title = normalizeTitle(typed);
  if (title === "") return { kind: "empty" };
  const count = codePoints(title).length;
  // The rule checked without its length, so a long title with a hidden
  // character is told about the character.
  if (!isPlainText(title, Number.MAX_SAFE_INTEGER) || TRIMMED_SPACE.test(title)) return { kind: "hidden" };
  if (count > TITLE_MAX) return { kind: "too_long", count };
  return null;
}

/** Whether the title field's text would save a different title from the one it started with. */
export function titleChanged(started: string, typed: string): boolean {
  return normalizeTitle(started) !== normalizeTitle(typed);
}

// ---------------------------------------------------------------------------
// Tags the owner adds: English only (the owner's decision 91)
// ---------------------------------------------------------------------------

/** a-z, 0-9, ASCII punctuation but the comma, and ß to ÿ but \u00f7. The space is allowed inside a tag only. */
function isTagPoint(point: number): boolean {
  return (
    (point >= 0x21 && point <= 0x2b) ||
    (point >= 0x2d && point <= 0x40) ||
    (point >= 0x5b && point <= 0x7e) ||
    (point >= 0xdf && point <= 0xf6) ||
    (point >= 0xf8 && point <= 0xff)
  );
}

/** True for a tag the database keeps as one of the owner's. The twin of `private.is_owner_tag`. */
export function isOwnerTag(tag: string): boolean {
  const points = codePoints(tag);
  if (points.length < 1 || points.length > TAG_MAX) return false;
  if (!isTagPoint(points[0]) || !isTagPoint(points[points.length - 1])) return false;
  if (tag.includes("  ")) return false;
  return points.every((point) => point === 0x20 || isTagPoint(point));
}

/** Threat 59's invisible characters: controls, format characters, direction marks, joiners, fillers and variation selectors. */
function isHidden(point: number): boolean {
  return point !== 0x20 && (within(REFUSED, point) || within(BLANK, point) || within(JOINERS, point));
}

export type TagProblem = { kind: "hidden" } | { kind: "named"; character: string } | { kind: "too_long"; count: number };

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * One part of the add field, as it would be added: NFC, runs of white space
 * one space, trimmed and lower case. Checked character by character in
 * typing order: the first one tags cannot use decides the problem, named as
 * the whole character the owner typed (one grapheme), or "hidden" when it is
 * one that cannot be seen. Then the length.
 */
export function readTag(typed: string): { tag: string } | { problem: TagProblem } | null {
  const spaced = typed.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (spaced === "") return null;
  let tag = "";
  for (const { segment } of graphemes.segment(spaced)) {
    const lower = segment.toLowerCase().normalize("NFC");
    const bad = codePoints(lower).find((point) => point !== 0x20 && !isTagPoint(point));
    if (bad !== undefined) {
      return { problem: isHidden(bad) ? { kind: "hidden" } : { kind: "named", character: segment } };
    }
    tag += lower;
  }
  const count = codePoints(tag).length;
  if (count > TAG_MAX) return { problem: { kind: "too_long", count } };
  return { tag };
}

// ---------------------------------------------------------------------------
// What is shown, and what a save sends
// ---------------------------------------------------------------------------

/**
 * The tags as shown: the AI's in their order without the removed ones, then
 * the added ones that are neither already there nor removed. The twin of
 * `private.effective_tags`.
 */
export function effectiveTags(ai: readonly string[] | null, added: readonly string[] | null, removed: readonly string[] | null): string[] {
  const gone = new Set(removed ?? []);
  const kept = (ai ?? []).filter((tag) => !gone.has(tag));
  const there = new Set(ai ?? []);
  return [...kept, ...(added ?? []).filter((tag) => !there.has(tag) && !gone.has(tag))];
}

/**
 * True for a tag that may be sent as removed: text Postgres can store (no
 * U+0000, no half of a surrogate pair), 1 to 40 characters. The twin of
 * `private.are_removed_tags`, which needs only the length: Postgres refuses
 * the other two itself, with an error that would quote the value, so they are
 * stopped here first (threat 164).
 *
 * Nothing else is checked. A removed tag is matched exactly against what the
 * AI wrote, and stored AI tags can hold any other character: another case or
 * script, another normal form, or an invisible or direction character from
 * before descriptions were cleaned of them. The owner must be able to remove
 * every one. A removed tag is never drawn.
 */
export function isRemovableTag(tag: string): boolean {
  if (!tag.isWellFormed() || tag.includes("\u0000")) return false;
  const count = codePoints(tag).length;
  return count >= 1 && count <= TAG_MAX;
}

/** The tags added and removed in the sheet, worked out against the list it opened with. Removed tags exactly as shown. */
export function tagDifference(opened: readonly string[], now: readonly string[]): { added: string[]; removed: string[] } {
  const before = new Set(opened);
  const after = new Set(now);
  return {
    added: [...after].filter((tag) => !before.has(tag)),
    removed: [...before].filter((tag) => !after.has(tag)),
  };
}

/** One save: the new title if it changed, the tags added and removed if any. At least one. */
export type Correction = { title?: string; tagsAdded?: string[]; tagsRemoved?: string[] };

/** True when `item` shows everything `change` asked for: the title as sent, every added tag, and none of the removed ones. */
export function showsCorrection(item: { title: string | null; tags: readonly string[] }, change: Correction): boolean {
  if (change.title !== undefined && item.title !== change.title) return false;
  if ((change.tagsAdded ?? []).some((tag) => !item.tags.includes(tag))) return false;
  return !(change.tagsRemoved ?? []).some((tag) => item.tags.includes(tag));
}

/**
 * The owner's two lists after one save (USE-137): what `correct_item` worked
 * out in the database until the lists were sealed. Added: the stored ones
 * without those removed now, then the new ones not already there. Removed:
 * those removed now, then the stored ones neither added nor removed now, the
 * newest 40. Null when there would be more added than the owner may keep.
 *
 * The AI's tags play no part, so the same save sent twice stores the same
 * lists, and two pages that change different tags both keep their changes.
 * With no tag changed the lists stay as they are, null ("not changed by the
 * owner") included.
 */
export function mergeOwnerTags(
  stored: { added: string[] | null; removed: string[] | null },
  { tagsAdded = [], tagsRemoved = [] }: Pick<Correction, "tagsAdded" | "tagsRemoved">,
): { added: string[] | null; removed: string[] | null } | null {
  if (tagsAdded.length === 0 && tagsRemoved.length === 0) return stored;
  const before = { added: stored.added ?? [], removed: stored.removed ?? [] };
  const added = [...before.added.filter((tag) => !tagsRemoved.includes(tag)), ...tagsAdded.filter((tag) => !before.added.includes(tag))];
  if (added.length > TAGS_MAX) return null;
  const removed = [...tagsRemoved, ...before.removed.filter((tag) => !tagsAdded.includes(tag) && !tagsRemoved.includes(tag))];
  return { added, removed: removed.slice(0, REMOVED_MAX) };
}

// ---------------------------------------------------------------------------
// The route's body
// ---------------------------------------------------------------------------

export type CorrectionCode = "invalid_json" | "unknown_field" | "no_change" | "invalid_title" | "invalid_tags";

const FIELDS = new Set(["title", "tagsAdded", "tagsRemoved"]);

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === "string");

/**
 * The body of `PATCH /api/items/[id]`, checked against the rules above
 * without changing anything in it. Removed tags are passed on exactly as
 * sent, so they match what is stored.
 */
export function parseCorrection(value: unknown): { correction: Correction } | { code: CorrectionCode } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { code: "invalid_json" };
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !FIELDS.has(key))) return { code: "unknown_field" };
  const { title, tagsAdded, tagsRemoved } = body;
  if (title !== undefined && typeof title !== "string") return { code: "invalid_json" };
  if (tagsAdded !== undefined && !isStringList(tagsAdded)) return { code: "invalid_json" };
  if (tagsRemoved !== undefined && !isStringList(tagsRemoved)) return { code: "invalid_json" };

  const added = tagsAdded ?? [];
  const removed = tagsRemoved ?? [];
  if (title === undefined && added.length === 0 && removed.length === 0) return { code: "no_change" };
  if (title !== undefined && !isPlainTitle(title)) return { code: "invalid_title" };
  if (added.length > TAGS_MAX || !added.every(isOwnerTag) || new Set(added).size !== added.length) return { code: "invalid_tags" };
  if (removed.length > REMOVED_MAX || !removed.every(isRemovableTag) || new Set(removed).size !== removed.length) return { code: "invalid_tags" };
  if (added.some((tag) => removed.includes(tag))) return { code: "invalid_tags" };

  const correction: Correction = {};
  if (title !== undefined) correction.title = title;
  if (added.length > 0) correction.tagsAdded = added;
  if (removed.length > 0) correction.tagsRemoved = removed;
  return { correction };
}
