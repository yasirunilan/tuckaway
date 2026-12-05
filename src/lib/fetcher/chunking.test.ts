import { describe, expect, it } from "vitest";

import { extractPage } from "./extract";
import { FETCH_LIMITS } from "./types";

// Added by QA for USE-13. The page is handed to parse5 in 2048-character
// pieces, through a class parse5 marks as internal. A piece can end anywhere:
// inside a tag, an attribute, an entity, a surrogate pair or a line ending.
// The result must not depend on where. These tests also fail if a parse5
// upgrade changes how pieces are joined.
describe("feeding the parser in pieces", () => {
  const tricky =
    `<p class="a b" data-x='1>2'>caf&eacute; &amp; &notin; &#x1F600; 😀😀\r\nline</p>` +
    "<!-- a > comment --><script>if (a </scr + ipt) x()</script>" +
    '<p hidden>secret</p><div aria-hidden="true">secret</div><ul><li>one</li><li>two</li></ul>';
  const expected = "café & ∉ 😀 😀😀 line\n\none\n\ntwo";

  it("gives the same text wherever the piece boundary falls", async () => {
    const outputs = new Set<string>();
    for (let pad = 2048 - tricky.length - 40; pad <= 2048 + 20; pad += 1) {
      const page = `<title>Caf&eacute; 😀</title><body>${" ".repeat(pad)}${tricky}`;
      const result = await extractPage("html", page, FETCH_LIMITS);
      expect(result.title).toBe("Café 😀");
      expect(result.truncated).toBe(false);
      outputs.add(result.text);
    }
    expect([...outputs]).toEqual([expected]);
  });

  it("loses nothing across many pieces", async () => {
    const paragraph = (i: number) =>
      `<p>Paragraph ${i} &mdash; caf&eacute; 😀 <b>bold</b> <a href="/x?a=1&amp;b=2">link</a>.</p>\r\n`;
    const page = Array.from({ length: 3000 }, (_, i) => paragraph(i)).join("");
    const result = await extractPage("html", page, FETCH_LIMITS);
    const lines = result.text.split("\n").filter((line) => line !== "");
    expect(result.truncated).toBe(false);
    expect(lines).toHaveLength(3000);
    lines.forEach((line, i) => expect(line).toBe(`Paragraph ${i} — café 😀 bold link.`));
  });
});
