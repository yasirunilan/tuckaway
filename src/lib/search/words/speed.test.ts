import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { toLexemes } from "./english";

// The largest page text a link may keep (item_content.extracted_text).
const LONGEST_TEXT = 200_000;

/** The text repeated and cut to exactly the longest allowed length. */
const fill = (text: string): string => text.repeat(Math.ceil(LONGEST_TEXT / text.length)).slice(0, LONGEST_TEXT);

/** The median time of five runs, after one to warm up. */
function medianMs(text: string): number {
  toLexemes(text);
  const times: number[] = [];
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    toLexemes(text);
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[2];
}

describe("cutting the longest page text", () => {
  it("takes under 100 ms for English prose", () => {
    const docs = readdirSync("docs")
      .filter((name) => name.endsWith(".md"))
      .map((name) => readFileSync(`docs/${name}`, "utf8"))
      .join("\n");
    const text = fill(docs);
    expect(text).toHaveLength(LONGEST_TEXT);
    expect(toLexemes(text).size).toBeGreaterThan(1000);
    expect(medianMs(text)).toBeLessThan(100);
  });

  // Text that makes the parser look ahead and back: hosts, numbers,
  // hyphens, tags and links that never finish. Anything slower than linear
  // would show here.
  it.each([
    ["a.a.a.", "a."],
    ["1-1-1-", "1-"],
    ["-a-a-a", "-a"],
    ["<a<a<a", "<a"],
    ["http://http://", "http://"],
    ["a@a@a@", "a@"],
    ["&#x&#x", "&#x"],
    ["/./././", "/."],
    ["1.1.1.1", "1."],
    ["a-1-a-1", "a-1-"],
  ])("takes under 300 ms for %s…", (_name, unit) => {
    expect(medianMs(fill(unit))).toBeLessThan(300);
  });
});
