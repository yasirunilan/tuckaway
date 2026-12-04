import { z } from "zod";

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

// These limits mirror the column checks in the database migration.
const LIMITS = { title: 500, summary: 4000, tag: 40, tags: 20, extractedText: 200_000 };

/** Trim a validated reply to what the database accepts. */
export function normalizeDescription(raw: Description): Description {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw.tags) {
    const clean = tag.trim().toLowerCase().replace(/\s+/g, " ").slice(0, LIMITS.tag);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      tags.push(clean);
    }
    if (tags.length === LIMITS.tags) break;
  }
  return {
    title: raw.title.trim().slice(0, LIMITS.title),
    summary: raw.summary.trim().slice(0, LIMITS.summary),
    itemType: raw.itemType,
    tags,
    extractedText: raw.extractedText.slice(0, LIMITS.extractedText),
  };
}
