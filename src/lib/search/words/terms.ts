import type { SearchField } from "@/lib/crypto";

import { toLexemes } from "./english";
import { aboutText, linkWords } from "./fields";
import { pieceLexemes } from "./pieces";

/*
 * The terms search keeps for an item (USE-138): the words that can find it,
 * by field. They are fingerprinted before they are stored
 * (src/lib/search/fingerprints.ts); nothing here holds a key. Any change to
 * what these functions give raises TOKENIZER_VERSION (version.ts).
 */

/** One way to find an item: a word's stem, or the beginning of one, in one field. */
export type Term = { field: SearchField; stem: string };

/**
 * The most terms each column keeps; the database refuses more
 * (20261211110000_search_fingerprints.sql). They bound what a search of a
 * library of hostile text reads, and leave ordinary prose whole. A note made
 * of links can pass its limit: about 130 that share little do.
 */
const OWN_TERMS = 8_192;
const HEAD_TERMS = 8_192;
const TEXT_TERMS = 16_384;

/** The shortest beginning of a word that finds it. */
export const SHORTEST_BEGINNING = 3;
/** The caps of a note and of an address, as `items` holds them to. */
const NOTE_CHARS = 10_000;
const ADDRESS_CHARS = 2_048;

const cutAddress = (url: string | null) => (url === null ? null : Array.from(url).slice(0, ADDRESS_CHARS).join(""));

/** The beginnings of a stem, the shortest first, without the stem itself. */
function* beginnings(stem: string): Generator<string> {
  let characters = 0;
  let end = 0;
  for (const char of stem) {
    if (characters >= SHORTEST_BEGINNING) yield stem.slice(0, end);
    characters++;
    end += char.length;
  }
}

/** Every term of some fields, in the order they are kept: all the whole stems, then their beginnings. */
function* allTerms(fields: { field: SearchField; stems: string[]; wholeOnly?: boolean }[]): Generator<Term> {
  for (const { field, stems } of fields) for (const stem of stems) yield { field, stem };
  for (const { field, stems, wholeOnly } of fields) {
    if (wholeOnly) continue;
    for (const stem of stems) for (const beginning of beginnings(stem)) yield { field, stem: beginning };
  }
}

/** The first `most` terms, each once. So past the limit, beginnings are lost before whole words. */
function firstTerms(terms: Iterable<Term>, most: number): Term[] {
  const kept = new Map<string, Term>();
  for (const term of terms) {
    if (kept.size >= most) break;
    const name = `${term.field}:${term.stem}`;
    if (!kept.has(name)) kept.set(name, term);
  }
  return [...kept.values()];
}

/**
 * `items.own_words`: the words of a link's two addresses, then of the title
 * a sharing app sent with it (USE-209), under the title field, then of the
 * owner's note. The shared title is already at most 200 characters
 * (src/lib/items/shared-title.ts). Its words find the item only while it
 * shows that title: `search_sealed_items` compares them for no other item.
 */
export function ownTerms({
  note,
  sourceUrl,
  finalUrl,
  sharedTitle = null,
}: {
  note: string | null;
  sourceUrl: string | null;
  finalUrl: string | null;
  sharedTitle?: string | null;
}): Term[] {
  const link = [...toLexemes(linkWords(cutAddress(sourceUrl), cutAddress(finalUrl))).keys()];
  const fields = [
    { field: "link" as const, stems: link },
    { field: "title" as const, stems: pieceLexemes(sharedTitle ?? "") },
    { field: "note" as const, stems: pieceLexemes(note ?? "", NOTE_CHARS) },
  ];
  return firstTerms(allTerms(fields), OWN_TERMS);
}

/** `item_content.head_words`: the words of the title, then of the summary and tags. The title and tags are those shown. */
export function headTerms({ title, summary, tags }: { title: string | null; summary: string | null; tags: readonly string[] }): Term[] {
  const fields = [
    { field: "title" as const, stems: pieceLexemes(title ?? "") },
    { field: "about" as const, stems: pieceLexemes(aboutText(summary, tags)) },
  ];
  return firstTerms(allTerms(fields), HEAD_TERMS);
}

/** `item_content.text_words`: the words of the page or image text, whole words only. */
export function textTerms(text: string | null): Term[] {
  return firstTerms(allTerms([{ field: "text", stems: pieceLexemes(text ?? ""), wholeOnly: true }]), TEXT_TERMS);
}
