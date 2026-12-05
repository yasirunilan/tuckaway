// Labels for the tests of the label rule, used twice: by the unit test of
// `isPlainLabel` and by `tests/db/tokens.test.ts`, which puts each one to the
// database as well. One list, so the app and the table cannot drift apart
// unnoticed. Characters are written by code point so that none of the
// invisible ones sits unseen in this file.
//
// No label here starts or ends with a character that `String.trim` removes:
// the app trims before it checks and the database does not, so such a label
// would be a different label to each.

const c = (...points: number[]) => String.fromCodePoint(...points);
const inside = (point: number) => `a${c(point)}b`;

export const PLAIN_LABELS: [name: string, label: string][] = [
  ["plain words", "My iPhone"],
  ["one letter", "x"],
  ["punctuation and markup, kept as text", "<b>Mum's phone</b> & \"co\" #1 (old)"],
  ["an emoji", `${c(0x1f4f1)} phone`],
  ["an emoji with a variation selector", `${c(0x2764, 0xfe0f)} phone`],
  ["a flag", c(0x1f1f1, 0x1f1f0)],
  ["accented letters", `t${c(0xe9)}l${c(0xe9)}phone`],
  ["a combining accent", `e${c(0x301)}`],
  ["Chinese", c(0x96fb, 0x8a71)],
  ["Arabic", c(0x647, 0x627, 0x62a, 0x641)],
  ["Sinhala", c(0xd9c, 0xdd9, 0xdaf, 0xdbb)],
  ["a character outside the basic plane", c(0x1d11e)],
  ["spaces between words, of several kinds", `a${c(0xa0)}b${c(0x2003)}c${c(0x3000)}d`],
  ["one visible character among blanks", `${c(0x3164)}${c(0xa0)}x${c(0x2800)}`],
  ["100 characters", "x".repeat(100)],
  ["100 emoji", c(0x1f600).repeat(100)],
  // A joiner or non-joiner directly between two visible characters
  ["a Sinhala conjunct written with a joiner (sri)", c(0xdc1, 0xdca, 0x200d, 0xdbb, 0xdd3)],
  ["a Sinhala conjunct inside a label", `${c(0xdc1, 0xdca, 0x200d, 0xdbb, 0xdd3)} ${c(0xdbd, 0xd82, 0xd9a, 0xdcf)} phone`],
  ["a Persian word written with a non-joiner", c(0x645, 0x6cc, 0x200c, 0x62e, 0x648, 0x627, 0x647, 0x645)],
  ["a family emoji, three pictures held by two joiners", c(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)],
  ["a family emoji in a label", `${c(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)} tablet`],
  ["a joiner between two letters", inside(0x200d)],
  ["a non-joiner between two letters", inside(0x200c)],
  ["two joiners, each between visible characters", `a${c(0x200d)}b${c(0x200c)}c`],
];

export const REFUSED_LABELS: [name: string, label: string][] = [
  // C0 controls and delete
  ["a tab", inside(0x09)],
  ["a line feed", inside(0x0a)],
  ["a carriage return", inside(0x0d)],
  ["a terminal escape sequence", `${c(0x1b)}[31mred`],
  ["a backspace", inside(0x08)],
  ["a unit separator", inside(0x1f)],
  ["delete", inside(0x7f)],
  // C1 controls
  ["a C1 control (next line)", inside(0x85)],
  ["the first C1 control", inside(0x80)],
  ["the last C1 control", inside(0x9f)],
  // Zero-width and other invisible format characters
  ["a soft hyphen", inside(0xad)],
  ["a zero-width space", inside(0x200b)],
  // A joiner or non-joiner anywhere but directly between two visible characters
  ["a joiner at the start", `${c(0x200d)}phone`],
  ["a non-joiner at the start", `${c(0x200c)}phone`],
  ["a joiner at the end", `phone${c(0x200d)}`],
  ["a non-joiner at the end", `phone${c(0x200c)}`],
  ["a doubled joiner", `a${c(0x200d, 0x200d)}b`],
  ["a doubled non-joiner", `a${c(0x200c, 0x200c)}b`],
  ["a joiner beside a non-joiner", `a${c(0x200d, 0x200c)}b`],
  ["three joiners in a row", `a${c(0x200d, 0x200d, 0x200d)}b`],
  ["a joiner after a space", `a ${c(0x200d)}b`],
  ["a joiner before a space", `a${c(0x200d)} b`],
  ["a non-joiner after a no-break space", `a${c(0xa0, 0x200c)}b`],
  ["a joiner before a wide space", `a${c(0x200d, 0x3000)}b`],
  ["a joiner after a variation selector", c(0x2764, 0xfe0f, 0x200d, 0x1f525)],
  ["a joiner before a Hangul filler", `a${c(0x200d, 0x3164)}b`],
  ["a joiner beside a zero-width space", `a${c(0x200d, 0x200b)}b`],
  ["one joiner alone", c(0x200d)],
  ["one non-joiner alone", c(0x200c)],
  ["only joiners", c(0x200d, 0x200c, 0x200d)],
  ["only joiners and spaces", `${c(0x200d)} ${c(0x200d)}`],
  ["a family emoji with a joiner left hanging at the end", c(0x1f468, 0x200d, 0x1f469, 0x200d)],
  ["a word joiner", inside(0x2060)],
  ["an invisible times sign", inside(0x2062)],
  ["a byte order mark", inside(0xfeff)],
  ["a Mongolian vowel separator", inside(0x180e)],
  ["a line separator", inside(0x2028)],
  ["a paragraph separator", inside(0x2029)],
  ["an interlinear annotation mark", inside(0xfff9)],
  ["a musical format control", inside(0x1d173)],
  ["a tag character", inside(0xe0041)],
  ["the tag block's first character", inside(0xe0001)],
  // Direction marks, embeddings, overrides and isolates
  ["a left-to-right mark", inside(0x200e)],
  ["a right-to-left mark", inside(0x200f)],
  ["an Arabic letter mark", inside(0x61c)],
  ["a left-to-right embedding", inside(0x202a)],
  ["a right-to-left embedding", inside(0x202b)],
  ["a pop directional formatting", inside(0x202c)],
  ["a left-to-right override", inside(0x202d)],
  ["a right-to-left override", `phone${c(0x202e)}dekover`],
  ["a left-to-right isolate", inside(0x2066)],
  ["a right-to-left isolate", inside(0x2067)],
  ["a first-strong isolate", inside(0x2068)],
  ["a pop directional isolate", inside(0x2069)],
  // Nothing to see
  ["a no-break space alone", c(0xa0)],
  ["wide spaces alone", c(0x2003, 0x3000, 0x205f)],
  ["a Hangul filler alone", c(0x3164)],
  ["a halfwidth Hangul filler alone", c(0xffa0)],
  ["Hangul jamo fillers alone", c(0x115f, 0x1160)],
  ["a blank Braille pattern alone", c(0x2800)],
  ["a variation selector alone", c(0xfe0f)],
  ["a supplementary variation selector alone", c(0xe0100)],
  ["a combining grapheme joiner alone", c(0x34f)],
  ["blanks of several kinds together", c(0xa0, 0x2800, 0x3164, 0xfe0f)],
  // Length
  ["101 characters", "x".repeat(101)],
  ["101 emoji", c(0x1f600).repeat(101)],
];
