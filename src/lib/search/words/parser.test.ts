import { describe, expect, it } from "vitest";

import { EDGE_TEXTS, randomSnippets } from "../../../../tests/fixtures/word-cases";
import { parseTokens, TOKEN_ALIAS } from "./parser";

/** Tokens as `alias:text`, the way ts_debug lists them. */
const tokens = (text: string): string[] => parseTokens(text).map((t) => `${TOKEN_ALIAS[t.type]}:${t.text}`);
const words = (text: string): string[] => tokens(text).filter((t) => !t.startsWith("blank:"));

// Each of these is what ts_parse('default', …) gives in Postgres 17.
describe("parseTokens", () => {
  it("cuts a hyphenated word whole and into its parts", () => {
    expect(words("e-mail")).toEqual(["asciihword:e-mail", "hword_asciipart:e", "hword_asciipart:mail"]);
    expect(words("foo-bar-42")).toEqual(["asciihword:foo-bar", "hword_asciipart:foo", "hword_asciipart:bar", "uint:42"]);
    expect(words("2-ply")).toEqual(["uint:2", "asciiword:ply"]);
    expect(words("x-1")).toEqual(["asciiword:x", "int:-1"]);
  });

  it("knows versions, files, links, hosts and paths", () => {
    expect(words("v1.2.3")).toEqual(["file:v1.2.3"]);
    expect(words("https://example.com/blog/pricing-guide?x=1")).toEqual([
      "protocol:https://",
      "url:example.com/blog/pricing-guide?x=1",
      "host:example.com",
      "url_path:/blog/pricing-guide?x=1",
    ]);
  });

  it("drops nothing itself: tags, entities and apostrophes are tokens the configuration drops", () => {
    expect(words("<b>x</b> &amp; don't")).toEqual(["tag:<b>", "asciiword:x", "tag:</b>", "entity:&amp;", "asciiword:don", "asciiword:t"]);
  });

  it("keeps a Sinhala word whole, with its signs", () => {
    expect(words("කිරිබත් හදන")).toEqual(["word:කිරිබත්", "word:හදන"]);
  });

  it("takes text that is not well formed, as U+FFFD, without throwing", () => {
    expect(words("a\ud800b \udc00")).toEqual(["asciiword:a", "asciiword:b"]);
  });

  it("finds the same tokens with its memo off, including on text that makes it guess", () => {
    const hostile = ["/.", "a-1-", "a.", "1-", "-a", "<a", "a@", "&#x", "1.", "~/", "a_1_", "x.y-z/"].map((unit) => unit.repeat(1500));
    for (const text of [...EDGE_TEXTS, ...hostile, ...randomSnippets(2000, 200, 7)]) {
      expect(parseTokens(text)).toEqual(parseTokens(text, { memo: false }));
    }
  });
});
