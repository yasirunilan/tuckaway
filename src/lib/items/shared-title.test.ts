import { describe, expect, it } from "vitest";

import { PLAIN_TITLES, REFUSED_TITLES } from "../../../tests/title-cases";

import { isPlainTitle } from "./corrections";
import { cleanSharedTitle, SHARED_TITLE_MAX, showsSharedTitle } from "./shared-title";

// Characters are written by code point so that none of the invisible ones
// sits unseen in this file.
const c = (...points: number[]) => String.fromCodePoint(...points);

const LINK = "https://www.example.com/articles/lantern-repair";

describe("cleanSharedTitle (USE-209)", () => {
  it("keeps a plain title as it is", () => {
    expect(cleanSharedTitle("How to repair a storm lantern", LINK)).toBe("How to repair a storm lantern");
    expect(cleanSharedTitle("<script>alert(1)</script> & <b>bold</b>", LINK)).toBe("<script>alert(1)</script> & <b>bold</b>");
  });

  it.each([
    ["empty", ""],
    ["spaces only", "   "],
    ["line breaks and tabs only", "\n\t\r\n"],
    ["no-break and ideographic spaces only", c(0xa0, 0x3000, 0x2003)],
    ["controls only", c(0x1b, 0x7f, 0x85)],
    ["direction marks and overrides only", c(0x200e, 0x202e, 0x2066)],
    ["joiners and spaces only", `${c(0x200d)} ${c(0x200c)}`],
    ["blanks only", c(0x3164, 0x2800, 0xfe0f)],
  ])("gives no title for one with nothing visible: %s", (_name, title) => {
    expect(cleanSharedTitle(title, LINK)).toBeNull();
  });

  it("gives no title for text that isn't well-formed", () => {
    expect(cleanSharedTitle(`lantern ${String.fromCharCode(0xd83d)} repair`, LINK)).toBeNull();
    expect(cleanSharedTitle(`${String.fromCharCode(0xde00)}lantern`, LINK)).toBeNull();
  });

  it.each([
    ["the link as saved", LINK],
    ["the link in capitals", LINK.toUpperCase()],
    ["the link with http", "http://www.example.com/articles/lantern-repair"],
    ["the link without its scheme", "www.example.com/articles/lantern-repair"],
    ["the link without its scheme or www.", "example.com/articles/lantern-repair"],
    ["the link with a trailing slash", "www.example.com/articles/lantern-repair/"],
    ["the host", "www.example.com"],
    ["the host without www.", "example.com"],
    ["the host in capitals, with a slash", "EXAMPLE.COM/"],
    ["another address", "https://elsewhere.example/page"],
    ["another address in capitals", "HTTPS://ELSEWHERE.EXAMPLE"],
    ["an address after spaces and a line break", "  \n http://elsewhere.example/"],
    ["the link after an invisible character", `${c(0x200b)}https://www.example.com/articles/lantern-repair`],
  ])("gives no title for one that is only an address: %s", (_name, title) => {
    expect(cleanSharedTitle(title, LINK)).toBeNull();
  });

  it("gives no title for the link decoded, in either form of decoding", () => {
    const link = "https://example.com/caf%C3%A9/a%2Fb";
    expect(cleanSharedTitle("example.com/café/a%2Fb", link)).toBeNull();
    expect(cleanSharedTitle("example.com/café/a/b", link)).toBeNull();
    // A link whose escapes don't decode is still compared as saved.
    expect(cleanSharedTitle("example.com/%E0%A4%A", "https://example.com/%E0%A4%A")).toBeNull();
  });

  it("keeps a title that only mentions an address or the host", () => {
    expect(cleanSharedTitle("example.com: how to repair a lantern", LINK)).toBe("example.com: how to repair a lantern");
    expect(cleanSharedTitle("Read this at https://example.com", LINK)).toBe("Read this at https://example.com");
    expect(cleanSharedTitle("example", LINK)).toBe("example");
  });

  it("removes controls, direction overrides and other invisible format characters", () => {
    expect(cleanSharedTitle(`${c(0x1b)}[31mred${c(0x1b)}[0m lantern`, LINK)).toBe("[31mred[0m lantern");
    expect(cleanSharedTitle(`Invoice ${c(0x202e)}fdp.exe`, LINK)).toBe("Invoice fdp.exe");
    expect(cleanSharedTitle(`lan${c(0x200b)}tern${c(0xad)} re${c(0x2066)}pair${c(0xfeff)}`, LINK)).toBe("lantern repair");
    expect(cleanSharedTitle(`tag${c(0xe0041)}ged`, LINK)).toBe("tagged");
  });

  it("makes each run of line breaks, tabs and spaces one space, and trims the ends", () => {
    expect(cleanSharedTitle("  How to\n\nrepair\t a   lantern \r\n", LINK)).toBe("How to repair a lantern");
    expect(cleanSharedTitle(`a${c(0xa0, 0x3000)}b${c(0x2028)}c`, LINK)).toBe("a b c");
  });

  it("removes a joiner that isn't directly between two visible characters, and keeps one that is", () => {
    expect(cleanSharedTitle(`${c(0x200d)}lantern${c(0x200c)}`, LINK)).toBe("lantern");
    expect(cleanSharedTitle(`a${c(0x200d, 0x200d)}b`, LINK)).toBe("ab");
    expect(cleanSharedTitle(`a ${c(0x200d)}b`, LINK)).toBe("a b");
    expect(cleanSharedTitle(`a${c(0x200d)} b`, LINK)).toBe("a b");
    // A Sinhala conjunct, a Persian word and a family emoji need theirs.
    const sri = c(0xdc1, 0xdca, 0x200d, 0xdbb, 0xdd3);
    expect(cleanSharedTitle(`${sri} lantern`, LINK)).toBe(`${sri} lantern`);
    const persian = c(0x645, 0x6cc, 0x200c, 0x62e, 0x648, 0x627, 0x647, 0x645);
    expect(cleanSharedTitle(persian, LINK)).toBe(persian);
    const family = c(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
    expect(cleanSharedTitle(`${family} at the lake`, LINK)).toBe(`${family} at the lake`);
  });

  it("writes the title in NFC, also where a removed character stood between a letter and its accent", () => {
    expect(cleanSharedTitle(`cafe${c(0x301)} menu`, LINK)).toBe(`caf${c(0xe9)} menu`);
    expect(cleanSharedTitle(`cafe${c(0x200b, 0x301)} menu`, LINK)).toBe(`caf${c(0xe9)} menu`);
  });

  it("keeps at most 200 characters, counted by code point", () => {
    expect(SHARED_TITLE_MAX).toBe(200);
    expect(cleanSharedTitle("x".repeat(200), LINK)).toBe("x".repeat(200));
    expect(cleanSharedTitle("x".repeat(201), LINK)).toBe("x".repeat(200));
    expect(cleanSharedTitle(c(0x1f600).repeat(201), LINK)).toBe(c(0x1f600).repeat(200));
    expect(cleanSharedTitle("y".repeat(1000), LINK)).toBe("y".repeat(200));
  });

  it("trims the end a cut leaves, and removes a joiner the cut leaves there", () => {
    expect(cleanSharedTitle(`${"x".repeat(199)} lantern`, LINK)).toBe("x".repeat(199));
    // The 200th character is the joiner of a Sinhala conjunct: it would end the title.
    const cut = cleanSharedTitle(`${"x".repeat(197)}${c(0xdc1, 0xdca, 0x200d, 0xdbb, 0xdd3)}`, LINK);
    expect(cut).toBe(`${"x".repeat(197)}${c(0xdc1, 0xdca)}`);
    expect(isPlainTitle(cut!)).toBe(true);
  });

  it("keeps only plain titles, whatever it is sent", () => {
    const sent = [
      ...PLAIN_TITLES.map(([, title]) => title),
      ...REFUSED_TITLES.map(([, title]) => title),
      `${c(0x200d)} ${c(0x1f468, 0x200d)} x ${c(0x200c)}`,
      `${"z".repeat(199)}${c(0x200d)}y`,
      `${" ".repeat(150)}${"w".repeat(150)}`,
      c(0x2800, 0x200d, 0x61),
    ];
    for (const title of sent) {
      const kept = cleanSharedTitle(title, LINK);
      if (kept !== null) expect(isPlainTitle(kept), JSON.stringify(title)).toBe(true);
    }
    // A title the owner could type is never dropped: at most its spaces are made plain.
    for (const [name, title] of PLAIN_TITLES) {
      const kept = cleanSharedTitle(title, LINK);
      expect(kept, name).not.toBeNull();
    }
  });
});

describe("showsSharedTitle (USE-209, USE-261)", () => {
  const failed = { kind: "link" as const, status: "failed" as const, skipAi: false, readFailure: "gone", titleSealed: null, ownerTitleSealed: null };
  const notAnalyzed = { ...failed, status: "ready" as const, skipAi: true, readFailure: null };

  it("is true for a link whose page couldn't be read, with no title of its own", () => {
    expect(showsSharedTitle(failed)).toBe(true);
    for (const readFailure of ["refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"]) {
      expect(showsSharedTitle({ ...failed, readFailure })).toBe(true);
    }
  });

  it("is true for a link marked don't analyze and ready, with no title of its own", () => {
    expect(showsSharedTitle(notAnalyzed)).toBe(true);
    expect(showsSharedTitle({ ...notAnalyzed, readFailure: undefined })).toBe(true);
  });

  it("is false while the link waits to be read, or failed with no stored reason, marked don't analyze or not", () => {
    for (const skipAi of [false, true]) {
      for (const readFailure of [null, undefined]) {
        expect(showsSharedTitle({ ...failed, skipAi, readFailure })).toBe(false);
        expect(showsSharedTitle({ ...failed, status: "pending", skipAi, readFailure })).toBe(false);
      }
    }
  });

  it("is false for a ready link that isn't marked don't analyze: its page was read", () => {
    expect(showsSharedTitle({ ...notAnalyzed, skipAi: false })).toBe(false);
  });

  it.each([
    ["whose page couldn't be read", failed],
    ["marked don't analyze", notAnalyzed],
  ])("is false once a link %s has a title of the reading's or the owner's, sealed or not", (_which, link) => {
    expect(showsSharedTitle({ ...link, titleSealed: "\\x01aa" })).toBe(false);
    expect(showsSharedTitle({ ...link, ownerTitleSealed: "\\x01aa" })).toBe(false);
    expect(showsSharedTitle({ ...link, titleSealed: "" })).toBe(false);
  });

  it("is false for a note or an image", () => {
    for (const kind of ["note", "image"] as const) {
      expect(showsSharedTitle({ ...failed, kind })).toBe(false);
      expect(showsSharedTitle({ ...notAnalyzed, kind })).toBe(false);
    }
  });
});
