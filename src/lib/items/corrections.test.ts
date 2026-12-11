import { describe, expect, it } from "vitest";

import { OWNER_TAGS, REFUSED_TAGS } from "../../../tests/tag-cases";
import { PLAIN_TITLES, REFUSED_TITLES } from "../../../tests/title-cases";
import {
  effectiveTags,
  isOwnerTag,
  isPlainTitle,
  isRemovableTag,
  mergeOwnerTags,
  normalizeTitle,
  parseCorrection,
  readTag,
  showsCorrection,
  tagDifference,
  titleChanged,
  titleProblem,
} from "./corrections";

const c = (...points: number[]) => String.fromCodePoint(...points);

// The same lists go to the database in `tests/db/correct.test.ts`.
describe("isPlainTitle", () => {
  it.each(PLAIN_TITLES)("accepts %s", (_name, title) => {
    expect(isPlainTitle(title)).toBe(true);
  });
  it.each(REFUSED_TITLES)("refuses %s", (_name, title) => {
    expect(isPlainTitle(title)).toBe(false);
  });
  it("refuses half of a surrogate pair", () => {
    expect(isPlainTitle(`a${String.fromCharCode(0xd83d)}`)).toBe(false);
  });
});

describe("isOwnerTag", () => {
  it.each(OWNER_TAGS)("accepts %s", (_name, tag) => {
    expect(isOwnerTag(tag)).toBe(true);
  });
  it.each(REFUSED_TAGS)("refuses %s", (_name, tag) => {
    expect(isOwnerTag(tag)).toBe(false);
  });
  it("allows exactly the listed characters, by code point", () => {
    const allowed: number[] = [];
    for (let point = 0; point <= 0x2ff; point += 1) if (isOwnerTag(String.fromCodePoint(point))) allowed.push(point);
    const expected = [
      ...range(0x21, 0x2b),
      ...range(0x2d, 0x40),
      ...range(0x5b, 0x7e),
      ...range(0xdf, 0xf6),
      ...range(0xf8, 0xff),
    ];
    expect(allowed).toEqual(expected);
  });
});

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, at) => first + at);
}

describe("normalizeTitle and titleChanged", () => {
  it("joins an accent typed as a separate mark, turns line breaks and tabs into one space, and trims", () => {
    // The run of breaks becomes one space; the space typed after it stays.
    expect(normalizeTitle(`  cafe${c(0x301)}\r\n\t menu \n`)).toBe(`caf${c(0xe9)}  menu`);
    expect(normalizeTitle("a\n\nb")).toBe("a b");
    expect(normalizeTitle(`a${c(0x2028)}b`)).toBe("a b");
  });
  it("treats two titles that differ only in normal form as the same", () => {
    expect(titleChanged(`caf${c(0xe9)}`, `cafe${c(0x301)}`)).toBe(false);
    expect(titleChanged("", "   ")).toBe(false);
    expect(titleChanged("A title", "A title ")).toBe(false);
    expect(titleChanged("A title", "Another")).toBe(true);
  });
});

describe("titleProblem", () => {
  it("names each problem", () => {
    expect(titleProblem("   ")).toEqual({ kind: "empty" });
    expect(titleProblem("x".repeat(201))).toEqual({ kind: "too_long", count: 201 });
    expect(titleProblem(c(0x1f600).repeat(201))).toEqual({ kind: "too_long", count: 201 });
    expect(titleProblem(`a${c(0x202e)}b`)).toEqual({ kind: "hidden" });
    expect(titleProblem(`${"x".repeat(250)}${c(0x200b)}`)).toEqual({ kind: "hidden" });
    expect(titleProblem("x".repeat(200))).toBeNull();
    expect(titleProblem("<b>markup</b>")).toBeNull();
  });
  it("accepts a pasted title with line breaks, as it will be saved", () => {
    expect(titleProblem("one\ntwo")).toBeNull();
  });
});

describe("readTag", () => {
  it("makes a tag NFC, lower case, with single spaces, trimmed", () => {
    expect(readTag("  Slow   Cooker ")).toEqual({ tag: "slow cooker" });
    expect(readTag(`Cafe${c(0x301)}`)).toEqual({ tag: `caf${c(0xe9)}` });
    expect(readTag(`${c(0xc9)}T${c(0xc9)}`)).toEqual({ tag: `${c(0xe9)}t${c(0xe9)}` });
    expect(readTag("   ")).toBeNull();
  });
  it("names the first character tags cannot use, whole, as typed", () => {
    expect(readTag("bread and Łódź")).toEqual({ problem: { kind: "named", character: "Ł" } });
    expect(readTag(`pizza ${c(0x1f355)}`)).toEqual({ problem: { kind: "named", character: c(0x1f355) } });
    expect(readTag(`love ${c(0x2764, 0xfe0f)}`)).toEqual({ problem: { kind: "named", character: c(0x2764, 0xfe0f) } });
    expect(readTag("price €5")).toEqual({ problem: { kind: "named", character: "€" } });
  });
  it("says a hidden character is hidden and never names it", () => {
    for (const point of [0x200b, 0x202e, 0x200d, 0x2066, 0x3164, 0xfe0f, 0xad]) {
      expect(readTag(`a${c(point)}b`), `U+${point.toString(16)}`).toEqual({ problem: { kind: "hidden" } });
    }
  });
  it("checks the length after the characters", () => {
    expect(readTag("x".repeat(41))).toEqual({ problem: { kind: "too_long", count: 41 } });
    expect(readTag(`${"x".repeat(41)}${c(0x107)}`)).toEqual({ problem: { kind: "named", character: c(0x107) } });
    expect(readTag("x".repeat(40))).toEqual({ tag: "x".repeat(40) });
  });
  it("gives only tags the database accepts", () => {
    for (const [, tag] of [...OWNER_TAGS, ...REFUSED_TAGS]) {
      const read = readTag(tag);
      if (read && "tag" in read) expect(isOwnerTag(read.tag), tag).toBe(true);
    }
  });
});

describe("effectiveTags", () => {
  it("is the AI's tags without the removed ones, then the added ones not already there", () => {
    expect(effectiveTags(["a", "b", "c"], ["d", "b"], ["a"])).toEqual(["b", "c", "d"]);
    expect(effectiveTags(null, null, null)).toEqual([]);
    expect(effectiveTags(["a"], null, ["a"])).toEqual([]);
    expect(effectiveTags([], ["x"], [])).toEqual(["x"]);
  });
});

describe("tagDifference", () => {
  it("is worked out against the list the sheet opened with", () => {
    expect(tagDifference(["Recipe", "food"], ["food", "dinner"])).toEqual({ added: ["dinner"], removed: ["Recipe"] });
    // Removed and typed back in the same sitting: neither.
    expect(tagDifference(["a", "b"], ["b", "a"])).toEqual({ added: [], removed: [] });
  });
});

describe("showsCorrection", () => {
  it("needs the title as sent, every added tag and none of the removed ones", () => {
    const item = { title: "New", tags: ["a", "b"] };
    expect(showsCorrection(item, { title: "New", tagsAdded: ["a"], tagsRemoved: ["c"] })).toBe(true);
    expect(showsCorrection(item, { title: "Old" })).toBe(false);
    expect(showsCorrection(item, { tagsAdded: ["z"] })).toBe(false);
    expect(showsCorrection(item, { tagsRemoved: ["b"] })).toBe(false);
  });
});

describe("parseCorrection", () => {
  it("accepts a title, added tags and removed tags, and passes removed tags on exactly as sent", () => {
    expect(parseCorrection({ title: "New", tagsAdded: ["a"], tagsRemoved: ["Ćevapi"] })).toEqual({ correction: { title: "New", tagsAdded: ["a"], tagsRemoved: ["Ćevapi"] } });
    expect(parseCorrection({ tagsRemoved: ["x"] })).toEqual({ correction: { tagsRemoved: ["x"] } });
  });
  it("refuses everything else with a fixed code", () => {
    expect(parseCorrection(null)).toEqual({ code: "invalid_json" });
    expect(parseCorrection([])).toEqual({ code: "invalid_json" });
    expect(parseCorrection({ title: 1 })).toEqual({ code: "invalid_json" });
    expect(parseCorrection({ tagsAdded: "a" })).toEqual({ code: "invalid_json" });
    expect(parseCorrection({ tagsAdded: [1] })).toEqual({ code: "invalid_json" });
    expect(parseCorrection({ user_id: "x", title: "t" })).toEqual({ code: "unknown_field" });
    expect(parseCorrection({ summary: "x" })).toEqual({ code: "unknown_field" });
    expect(parseCorrection({})).toEqual({ code: "no_change" });
    expect(parseCorrection({ tagsAdded: [], tagsRemoved: [] })).toEqual({ code: "no_change" });
    expect(parseCorrection({ title: "" })).toEqual({ code: "invalid_title" });
    expect(parseCorrection({ title: " padded" })).toEqual({ code: "invalid_title" });
    expect(parseCorrection({ title: "x".repeat(201) })).toEqual({ code: "invalid_title" });
    expect(parseCorrection({ tagsAdded: ["Upper"] })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsAdded: [`e${c(0x301)}`] })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsAdded: ["a", "a"] })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsAdded: Array.from({ length: 21 }, (_, at) => `t${at}`) })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsRemoved: ["x".repeat(41)] })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsRemoved: [""] })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsRemoved: Array.from({ length: 41 }, (_, at) => `t${at}`) })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsAdded: ["a"], tagsRemoved: ["a"] })).toEqual({ code: "invalid_tags" });
    expect(parseCorrection({ tagsRemoved: [`a${String.fromCharCode(0xd800)}`] })).toEqual({ code: "invalid_tags" });
  });
});

// What `correct_item` worked out in the database until USE-137 (its SQL is in
// 20261207070000_owner_corrections.sql), by hand for each case.
describe("mergeOwnerTags", () => {
  const unchanged = { added: null, removed: null };
  const tags = (count: number, letter = "t") => Array.from({ length: count }, (_, at) => `${letter}${at}`);

  it.each<[string, Parameters<typeof mergeOwnerTags>[0], Parameters<typeof mergeOwnerTags>[1], ReturnType<typeof mergeOwnerTags>]>([
    ["a first added tag", unchanged, { tagsAdded: ["a"] }, { added: ["a"], removed: [] }],
    ["a first removed tag", unchanged, { tagsRemoved: ["x"] }, { added: [], removed: ["x"] }],
    ["added tags after the stored ones, oldest first, each once", { added: ["a", "b"], removed: [] }, { tagsAdded: ["c", "a"] }, { added: ["a", "b", "c"], removed: [] }],
    ["removed tags before the stored ones, newest first, each once", { added: [], removed: ["x", "y"] }, { tagsRemoved: ["z", "y"] }, { added: [], removed: ["z", "y", "x"] }],
    ["an added tag, taken away again", { added: ["a", "b"], removed: [] }, { tagsRemoved: ["a"] }, { added: ["b"], removed: ["a"] }],
    ["a removed tag, added back", { added: [], removed: ["x", "y"] }, { tagsAdded: ["x"] }, { added: ["x"], removed: ["y"] }],
    ["both at once", { added: ["a", "b"], removed: ["x", "y"] }, { tagsAdded: ["y", "c"], tagsRemoved: ["b", "z"] }, { added: ["a", "y", "c"], removed: ["b", "z", "x"] }],
    ["tags that differ only in case or normal form", { added: ["cafe"], removed: ["Cafe"] }, { tagsAdded: ["caf\u00e9"], tagsRemoved: ["CAFE"] }, { added: ["cafe", "caf\u00e9"], removed: ["CAFE", "Cafe"] }],
    ["nothing about the tags", { added: ["a"], removed: ["x"] }, {}, { added: ["a"], removed: ["x"] }],
    ["nothing about tags that the owner never changed", unchanged, { tagsAdded: [], tagsRemoved: [] }, unchanged],
    ["20 added", { added: tags(19), removed: [] }, { tagsAdded: ["last"] }, { added: [...tags(19), "last"], removed: [] }],
    ["20 added again, with one gone first", { added: tags(20), removed: [] }, { tagsAdded: ["last"], tagsRemoved: ["t0"] }, { added: [...tags(20).slice(1), "last"], removed: ["t0"] }],
    ["more than 20 added", { added: tags(20), removed: [] }, { tagsAdded: ["last"] }, null],
    ["the newest 40 removed", { added: [], removed: tags(40) }, { tagsRemoved: ["new"] }, { added: [], removed: ["new", ...tags(39)] }],
  ])("keeps %s", (_what, stored, change, wanted) => {
    expect(mergeOwnerTags(stored, change)).toEqual(wanted);
  });

  it("stores the same lists when the same save is sent twice", () => {
    const change = { tagsAdded: ["c", "x"], tagsRemoved: ["a", "z"] };
    const once = mergeOwnerTags({ added: ["a", "b"], removed: ["x", "y"] }, change)!;
    expect(once).toEqual({ added: ["b", "c", "x"], removed: ["a", "z", "y"] });
    expect(mergeOwnerTags(once, change)).toEqual(once);
  });
});

describe("isRemovableTag", () => {
  it("accepts any tag the AI may have stored: any case, script or normal form, and invisible, control or direction characters", () => {
    for (const tag of ["recipe", "Recipe", "Ćevapi", "cafe\u0301", "x".repeat(40), "c++ / ok!", "a\u200bb", "a\u202eb", "\u2066x", "so\u00adft", "bell\u0007", "\u200bedge\u200b", " a", "\u3164"]) {
      expect(isRemovableTag(tag), JSON.stringify(tag)).toBe(true);
    }
  });
  it("refuses only what Postgres cannot store, an empty tag and one over 40 characters", () => {
    for (const tag of ["", "ab\u0000cd", "\u0000", "a\ud800", "\udc00b", "x".repeat(41)]) expect(isRemovableTag(tag), JSON.stringify(tag)).toBe(false);
  });
});
