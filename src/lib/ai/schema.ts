import { z } from "zod";

import { cutText } from "@/lib/text";

/** The kinds of thing an item can turn out to be. Used as a search filter. */
export const ITEM_TYPES = [
  "article",
  "video",
  "product",
  "recipe",
  "place",
  "event",
  "receipt",
  "conversation",
  "code",
  "document",
  "social_post",
  "image",
  "note",
  "other",
] as const;

/**
 * The fixed structure every describe reply must match. Field descriptions are
 * sent to the model, so they are written as instructions.
 */
export const describeSchema = z.object({
  title: z.string().min(1).describe("A short, specific title of at most 12 words."),
  summary: z
    .string()
    .describe("Two or three sentences saying what this is and why someone might have saved it."),
  itemType: z.enum(ITEM_TYPES).describe("The single best category for the item."),
  tags: z
    .array(z.string())
    .describe("Three to eight lowercase topic tags a person might search for later."),
  extractedText: z
    .string()
    .describe(
      "For an image: every piece of readable text in it, in reading order. For page text: an empty string.",
    ),
});

export type Description = z.infer<typeof describeSchema>;

/**
 * The same reply without the text read out of the item. Asked for after a
 * reply was cut at the output limit: with no long field, the reply fits.
 */
export const shortDescribeSchema = describeSchema.omit({ extractedText: true });

// These limits mirror the column checks in the database migration.
const LIMITS = { title: 500, summary: 4000, tag: 40, tags: 20, extractedText: 200_000 };

// A reply is untrusted text on its way into the database. Postgres rejects
// U+0000 and half of a surrogate pair, and one such character in the text a
// model read out of an image would otherwise fail the whole job on every try.
const storable = (text: string) => text.toWellFormed().replaceAll("\u0000", "");

/** Trim a validated reply to what the database accepts. */
export function normalizeDescription(raw: Description): Description {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw.tags) {
    const clean = cutText(storable(tag).trim().toLowerCase().replace(/\s+/g, " "), LIMITS.tag).trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      tags.push(clean);
    }
    if (tags.length === LIMITS.tags) break;
  }
  return {
    title: cutText(storable(raw.title).trim(), LIMITS.title),
    summary: cutText(storable(raw.summary).trim(), LIMITS.summary),
    itemType: raw.itemType,
    tags,
    extractedText: cutText(storable(raw.extractedText), LIMITS.extractedText),
  };
}
