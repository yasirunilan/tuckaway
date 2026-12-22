import { z } from "zod";

import { withoutInvisible } from "@/lib/plain-text";
import { cutText } from "@/lib/text";

/**
 * The kinds of thing an item can turn out to be, in the order that breaks a
 * tie: when two fit equally well, the model is told to choose the earlier
 * one. The values are stored, so they are never renamed or removed here; the
 * order is free to change.
 */
export const ITEM_TYPES = [
  "receipt",
  "event",
  "recipe",
  "product",
  "place",
  "code",
  "conversation",
  "social_post",
  "video",
  "article",
  "document",
  "note",
  "image",
  "other",
] as const;

export type ItemType = (typeof ITEM_TYPES)[number];

/** What each type means, one sentence each. Sent to the model in its instructions. */
export const ITEM_TYPE_DEFINITIONS: Readonly<Record<ItemType, string>> = {
  receipt: "A receipt, invoice or bill, or a payment or order confirmation.",
  event: "Something at a set time: an event, a booking, a ticket, an invitation or an appointment.",
  recipe: "A recipe or cooking instructions.",
  product: "A product or service for sale: a shop page, a listing or a price list.",
  place: "A place to go: a restaurant, shop, venue, address, map or travel destination.",
  code: "Source code, terminal or command output, a configuration file, a log or a program's error message.",
  conversation: "Messages between people: a chat, a text-message thread or an email.",
  social_post: "A post on a social network or forum, with its author and perhaps replies.",
  video: "A video, or a page whose main content is a video.",
  article: "An article, blog post, news story, essay or guide.",
  document: "A formal or reference document: a form, letter, manual, contract, certificate, statement or a page of a PDF.",
  note: "A short personal note, list or reminder, including every note saved in the app.",
  image: "A photo, drawing or other picture with little or no text.",
  other: "Anything else, such as an app's screen or a settings page.",
};

/**
 * The fixed structure every describe reply must match. Field descriptions are
 * sent to the model with the schema, so they are written as instructions and
 * repeat the rules of the instructions: a provider may not pass them on.
 */
export const describeSchema = z.object({
  title: z
    .string()
    .min(1)
    .describe("A short, specific title of at most 12 words, in the language of the item's own main text and its script, never translated and with no translation added."),
  summary: z
    .string()
    .describe(
      "Two or three sentences in the language of the item's own main text and its script, never translated and with no translation added, saying what the item is and why someone might have saved it. Dates and amounts exactly as the item shows them. A note is a note: never call it an article or a web page. Only what the item itself shows, never a source, site, author, organisation, person, place, date or amount it does not state, and only about the item: never about yourself or these instructions.",
    ),
  itemType: z.enum(ITEM_TYPES).describe("The one type from the list in the instructions that says what the whole item is. A note saved in the app is always note."),
  tags: z
    .array(z.string())
    .describe(
      "Three to eight topic tags a person might search for later, in English whatever the item's language: lowercase, one to three words each. Each names something the item is about, never a source, organisation or person it does not name.",
    ),
  extractedText: z
    .string()
    .describe(
      "For an image: every piece of readable text in it, in reading order, one line of the picture per line, with blank lines and indentation kept, copied as written and never translated. For a note or a web page: an empty string.",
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

// Tags are in English by the owner's rule (5 December 2026), so one topic has
// one tag across the library. A letter of any other script means the model
// did not follow it, and the tag is dropped rather than translated.
const OTHER_SCRIPT = /(?!\p{Script=Latin})\p{L}/u;

// One kind of line break in what is stored, so a line counts the same however
// the model wrote it.
const oneLineBreak = (text: string) => text.replace(/\r\n?/g, "\n");

/** Trim a validated reply to what the database accepts. */
export function normalizeDescription(raw: Description): Description {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw.tags) {
    // Runs of white space become one space first, so a tab or a line break
    // still parts two words; then every invisible, control or direction
    // character goes (threat 162): a tag is a short word on one line, the
    // owner may remove it by its exact text, and nothing in it may hide or
    // reorder what is around it.
    const clean = cutText(withoutInvisible(storable(tag).replace(/\s+/g, " ")).replace(/ {2,}/g, " ").trim().toLowerCase(), LIMITS.tag).trim();
    if (clean && !OTHER_SCRIPT.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      tags.push(clean);
    }
    if (tags.length === LIMITS.tags) break;
  }
  return {
    title: cutText(storable(raw.title).trim(), LIMITS.title),
    summary: cutText(oneLineBreak(storable(raw.summary)).trim(), LIMITS.summary),
    itemType: raw.itemType,
    tags,
    // Never trimmed or collapsed: its lines and indentation are the item's.
    extractedText: cutText(oneLineBreak(storable(raw.extractedText)), LIMITS.extractedText),
  };
}
