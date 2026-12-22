import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ImportRecord } from "@/lib/import/manifest";
import type { Counts, Match } from "@/lib/import/state";

import { leaveText, Paragraph, stopText } from "./batch-view";
import { discardText, Interrupted, Rechosen } from "./import-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// Lines about saved images when nothing is saved name the images ("The 400
// images…"), never "the other", "the rest" or "the 0 images". With 1 or more
// saved they are unchanged (USE-91, docs/DESIGN.md, "When nothing is saved").

const ALICE = "11111111-1111-4111-8111-111111111111";
const IMPORT = "22222222-2222-4222-8222-222222222222";
const text = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element).replaceAll("&#x27;", "'");
// Midday on 6 Dec in the machine's own zone. The import page writes the day in
// the browser's zone, so this is "6 Dec" in every zone (USE-231).
const DEC_6 = new Date(2026, 11, 6, 12).getTime();

const counts = (over: Partial<Counts>): Counts => ({ total: 0, saved: 0, left: 0, failed: 0, retryable: 0, ...over });
/** A batch of `total` with `saved` saved and `failed` failed; the rest are left. */
const batch = (total: number, saved = 0, failed = 0) => counts({ total, saved, failed, left: total - saved - failed });

const entry = (index: number, state: "waiting" | "saved" | "failed") => ({
  name: `IMG_${index}.png`,
  size: 1000 + index,
  lastModified: 0,
  itemId: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
  state,
  reason: state === "failed" ? ("unsupported_type" as const) : null,
  failedOrder: state === "failed" ? index : null,
});
/** An import of `total` images: the first `saved` saved, the next `failed` failed. */
const recordOf = (total: number, saved = 0, failed = 0): ImportRecord => ({
  version: 1,
  account: ALICE,
  importId: IMPORT,
  skipAi: false,
  createdAt: DEC_6,
  savedAt: DEC_6,
  entries: Array.from({ length: total }, (_, index) => entry(index, index < saved ? "saved" : index < saved + failed ? "failed" : "waiting")),
});

const FORBIDDEN = ["the other", "The other", "the rest", "already saved", "the 0 images", "The 0 images", "0 were saved"];
const expectNone = (line: string) => {
  for (const words of FORBIDDEN) expect(line).not.toContain(words);
};

// --- 1. "Your last import didn't finish" -------------------------------------

describe("'Your last import didn't finish' with nothing saved", () => {
  const draw = (record: ImportRecord) => text(createElement(Interrupted, { record, headingRef: { current: null }, onChoose() {}, onDiscard() {} }));

  for (const total of [2, 400]) {
    it(`${total} images: names them, and leaves out the line under the buttons`, () => {
      const page = draw(recordOf(total));
      expect(page).toContain(`>The ${total} images you chose on 6 Dec weren't saved. To import them, choose the same images again.</p>`);
      expect(page).toContain("Choose the same images</button>");
      expect(page).not.toContain("Discarding keeps");
      expectNone(page);
    });
  }

  it("with failed files and none saved: the same paragraph", () => {
    expect(draw(recordOf(400, 0, 3))).toContain(">The 400 images you chose on 6 Dec weren't saved. To import them, choose the same images again.</p>");
  });

  it("2 images with 1 saved: today's paragraph and line under the buttons", () => {
    const page = draw(recordOf(2, 1));
    expect(page).toContain(">1 of 2 images was saved on 6 Dec. To import the other 1, choose the same images again. The one already saved is skipped.</p>");
    expect(page).toContain(">Discarding keeps the 1 image already saved.</p>");
  });
});

// --- 2. "Discard this import?" -----------------------------------------------

describe("'Discard this import?' with nothing saved", () => {
  it("names the import's images", () => {
    expect(discardText({ total: 2, saved: 0 })).toBe("The 2 images in it won't be imported.");
    expect(discardText({ total: 400, saved: 0 })).toBe("The 400 images in it won't be imported.");
    expect(discardText({ total: 1, saved: 0 })).toBe("The 1 image in it won't be imported.");
  });

  it("2 images with 1 saved: today's line", () => {
    expect(discardText({ total: 2, saved: 1 })).toBe("The 1 image already saved stays in Tuckaway. The other 1 won't be imported.");
  });
});

// --- 3. "Stop this import?" --------------------------------------------------

describe("'Stop this import?' with nothing saved", () => {
  it("names the import's images: 1, 2 and 400", () => {
    expect(stopText(batch(1))).toBe("The 1 image isn't saved yet. It won't be imported.");
    expect(stopText(batch(2))).toBe("The 2 images aren't saved yet. They won't be imported.");
    expect(stopText(batch(400))).toBe("The 400 images aren't saved yet. They won't be imported.");
  });

  it("follows the import's images, not Left: 400 with 3 failed is still 'The 400 images'", () => {
    expect(stopText(batch(400, 0, 3))).toBe("The 400 images aren't saved yet. They won't be imported.");
  });

  it("with 1 saved: today's line, which follows Left", () => {
    expect(stopText(batch(2, 1))).toBe("1 image is saved and stays in Tuckaway. The other 1 won't be imported.");
    expect(stopText(batch(400, 1))).toBe("1 image is saved and stays in Tuckaway. The other 399 won't be imported.");
    expect(stopText(batch(400, 143, 12))).toBe("143 images are saved and stay in Tuckaway. The other 245 won't be imported.");
  });

  it("is what the dialog shows", () => {
    const source = readFileSync(fileURLToPath(new URL("./batch-view.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/heading="Stop this import\?"\n\s+text=\{stopText\(counts\)\}/);
  });
});

// --- 4. "Leave the import?" --------------------------------------------------

describe("'Leave the import?' with nothing saved", () => {
  it("names the import's images", () => {
    expect(leaveText(batch(2))).toBe("The 2 images aren't saved yet. To import them later, open Import and choose the same images again.");
    expect(leaveText(batch(400))).toBe("The 400 images aren't saved yet. To import them later, open Import and choose the same images again.");
    expect(leaveText(batch(1))).toBe("The 1 image isn't saved yet. To import it later, open Import and choose the same image again.");
  });

  it("2 images with 1 saved: today's line", () => {
    expect(leaveText(batch(2, 1))).toBe("1 of 2 is saved and stays in Tuckaway. To import the rest later, open Import and choose the same images again.");
  });
});

// --- 5. Cancelled ------------------------------------------------------------

describe("the Cancelled paragraph with nothing saved", () => {
  const paragraph = (over: Counts) => text(createElement(Paragraph, { phase: "cancelled", counts: over }));

  it("names the import's images: 1, 2 and 400", () => {
    expect(paragraph(batch(1))).toContain(">You stopped the import. The 1 image wasn't imported.</p>");
    expect(paragraph(batch(2))).toContain(">You stopped the import. The 2 images weren't imported.</p>");
    expect(paragraph(batch(400))).toContain(">You stopped the import. The 400 images weren't imported.</p>");
    expectNone(paragraph(batch(400)));
  });

  it("follows the import's images, not Left: 400 with 3 failed is still 'The 400 images'", () => {
    expect(paragraph(batch(400, 0, 3))).toContain(">You stopped the import. The 400 images weren't imported.</p>");
  });

  it("with 1 saved: today's line", () => {
    expect(paragraph(batch(2, 1))).toContain(">You stopped the import. The other 1 wasn't imported.</p>");
  });
});

// --- 6. "Continue your last import" ------------------------------------------

describe("'Continue your last import' with none of the chosen images saved", () => {
  const draw = (record: ImportRecord, chosen: number, match: Match) =>
    text(
      createElement(Rechosen, {
        view: { kind: "rechosen", record, files: Array.from({ length: chosen }, (_, index) => new File([], `IMG_${index}.png`)), match },
        headingRef: { current: null },
        noteFor: () => null,
        withExtras: false,
        onExtras() {},
        onImport() {},
        onChooseAgain() {},
        onStartNew() {},
        onDone() {},
      }),
    );
  const toImport = (indexes: number[]): Match => ({ toImport: new Map(indexes.map((index, file) => [index, file])), alreadySaved: 0, extras: [], matched: indexes.length });

  it("1 chosen: 'It wasn't saved last time.'", () => {
    const page = draw(recordOf(2), 1, toImport([0]));
    expect(page).toContain(">You chose 1 image. It wasn't saved last time.</p>");
    expectNone(page.replace("Already saved, skipped", ""));
  });

  it("2 chosen: 'None of them were saved last time.'", () => {
    expect(draw(recordOf(2), 2, toImport([0, 1]))).toContain(">You chose 2 images. None of them were saved last time.</p>");
  });

  it("follows Already saved, not the record's Saved: the last import saved some, but none chosen were", () => {
    const page = draw(recordOf(3, 1), 2, toImport([1, 2]));
    expect(page).toContain(">You chose 2 images. None of them were saved last time.</p>");
  });

  it("keeps the summary rows, 'Already saved, skipped' with 0 included", () => {
    expect(draw(recordOf(2), 2, toImport([0, 1]))).toContain("Already saved, skipped");
  });

  it("with 1 already saved: today's line", () => {
    const match: Match = { toImport: new Map([[1, 1]]), alreadySaved: 1, extras: [], matched: 2 };
    expect(draw(recordOf(2, 1), 2, match)).toContain(">You chose 2 images. 1 was saved last time and is skipped.</p>");
  });
});
