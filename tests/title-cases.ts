// Titles for the tests of the title rule, used twice: by the unit test of
// `isPlainTitle` and by `tests/db/correct.test.ts`, which puts each one to
// `private.is_plain_title`, to the table check and to `correct_item` as well.
// One list, so the app and the database cannot drift apart unnoticed. Built on
// the label cases (threat 59), with the title's own length and ends.
// Characters are written by code point so that none of the invisible ones
// sits unseen in this file.

import { PLAIN_LABELS, REFUSED_LABELS } from "./label-cases";

const c = (...points: number[]) => String.fromCodePoint(...points);

export const PLAIN_TITLES: [name: string, title: string][] = [
  ...PLAIN_LABELS,
  ["markup, kept as text", "<script>alert(1)</script> & <b>bold</b>"],
  ["200 characters", "x".repeat(200)],
  ["200 emoji", c(0x1f600).repeat(200)],
  ["101 characters, longer than a label", "y".repeat(101)],
  ["an accent as a separate mark, in a word (not NFC)", `cafe${c(0x301)} menu`],
  ["the same word with the accent joined (NFC)", `caf${c(0xe9)} menu`],
  ["a right-to-left title", c(0x5e9, 0x5dc, 0x5d5, 0x5dd)],
];

export const REFUSED_TITLES: [name: string, title: string][] = [
  // Every refused label but the two that are refused for their length alone.
  ...REFUSED_LABELS.filter(([name]) => !name.startsWith("101 ")),
  ["201 characters", "x".repeat(201)],
  ["201 emoji", c(0x1f600).repeat(201)],
  ["empty", ""],
  ["a space at the start", " title"],
  ["a space at the end", "title "],
  ["a no-break space at the end", `title${c(0xa0)}`],
  ["an ideographic space at the start", `${c(0x3000)}title`],
  ["an em space at the end", `title${c(0x2003)}`],
  ["a line break inside", "two\nlines"],
];
