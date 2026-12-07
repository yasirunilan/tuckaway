// Tags for the tests of the owner's tag rule (the owner's decision 91), used
// twice: by the unit test of `isOwnerTag` and by `tests/db/correct.test.ts`,
// which puts each one to `private.is_owner_tag`, to the table check and to
// `correct_item` as well. One list, so the app and the database cannot drift
// apart unnoticed. Characters are written by code point.

const c = (...points: number[]) => String.fromCodePoint(...points);

export const OWNER_TAGS: [name: string, tag: string][] = [
  ["a word", "recipe"],
  ["two words", "slow cooker"],
  ["digits", "2026"],
  ["ASCII punctuation and markup", "c++/c# & <b>"],
  ["every ASCII punctuation mark but the comma", "!\"#$%&'()*+-./:;<=>?@[\\]^_`{|}~"],
  ["sharp s", c(0xdf)],
  ["accented Latin-1 letters", `${c(0xe0)}${c(0xe9)}${c(0xf6)}${c(0xf8)}${c(0xff)}`],
  ["one character", "x"],
  ["40 characters", "x".repeat(40)],
];

export const REFUSED_TAGS: [name: string, tag: string][] = [
  ["empty", ""],
  ["upper case", "Recipe"],
  ["a comma", "a,b"],
  ["a space at the start", " a"],
  ["a space at the end", "a "],
  ["two spaces in a row", "a  b"],
  ["only a space", " "],
  ["the division sign", c(0xf7)],
  ["the multiplication sign", c(0xd7)],
  ["an upper-case Latin-1 letter", c(0xc9)],
  ["a letter outside Latin-1", c(0x107)],
  ["an accent as a separate mark (not NFC)", `e${c(0x301)}`],
  ["Sinhala", c(0xdc1, 0xdca, 0x200d, 0xdbb, 0xdd3)],
  ["an emoji", c(0x1f355)],
  ["a zero-width space", `a${c(0x200b)}b`],
  ["a right-to-left override", `a${c(0x202e)}b`],
  ["a tab", "a\tb"],
  ["a line break", "a\nb"],
  ["a no-break space", `a${c(0xa0)}b`],
  ["the replacement character", c(0xfffd)],
  ["41 characters", "x".repeat(41)],
];
