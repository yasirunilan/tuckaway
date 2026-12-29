import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ImportRecord } from "@/lib/import/manifest";
import type { Counts, Match } from "@/lib/import/state";

import { allReadText, headingOf, leaveText, Paragraph, Reading } from "./batch-view";
import { Rechosen, savedOf } from "./import-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// Every counted string on the import page and its start screens takes the
// singular for 1 and the plural otherwise (USE-82).

const counts = (over: Partial<Counts>): Counts => ({ total: 0, saved: 0, left: 0, failed: 0, retryable: 0, ...over });
const paragraph = (phase: Parameters<typeof Paragraph>[0]["phase"], over: Partial<Counts>) =>
  renderToStaticMarkup(createElement(Paragraph, { phase, counts: counts(over) }));

describe("the import page heading", () => {
  it("while running: 'Importing 1 screenshot', 'Importing 2 screenshots'", () => {
    expect(headingOf("running", counts({ total: 1, left: 1 }))).toBe("Importing 1 screenshot");
    expect(headingOf("running", counts({ total: 2, left: 2 }))).toBe("Importing 2 screenshots");
    expect(headingOf("running", counts({ total: 1000, left: 1000 }))).toBe("Importing 1,000 screenshots");
  });

  it("when all are saved: '1 screenshot imported', '2 screenshots imported'", () => {
    expect(headingOf("finished", counts({ total: 1, saved: 1 }))).toBe("1 screenshot imported");
    expect(headingOf("finished", counts({ total: 2, saved: 2 }))).toBe("2 screenshots imported");
  });

  it("the other headings carry no noun to agree, and are unchanged", () => {
    expect(headingOf("finished", counts({ total: 2, saved: 1, failed: 1 }))).toBe("1 of 2 imported");
    expect(headingOf("cancelled", counts({ total: 2, saved: 1, left: 1 }))).toBe("1 of 2 imported");
    expect(headingOf("finished", counts({ total: 1, failed: 1 }))).toBe("Nothing was imported");
  });
});

describe("the import page paragraph", () => {
  it("cancelled: 'The other 1 wasn't imported.', 'The other 2 weren't imported.'", () => {
    expect(paragraph("cancelled", { total: 2, saved: 1, left: 1 })).toContain("You stopped the import. The other 1 wasn&#x27;t imported.</p>");
    expect(paragraph("cancelled", { total: 3, saved: 1, left: 2 })).toContain("You stopped the import. The other 2 weren&#x27;t imported.</p>");
  });

  it("none saved: one image is 'The 1 image', two are 'None of the 2 images'", () => {
    expect(paragraph("finished", { total: 1, failed: 1, retryable: 1 })).toContain("The 1 image couldn&#x27;t be saved. It is listed below.</p>");
    expect(paragraph("finished", { total: 2, failed: 2, retryable: 2 })).toContain("None of the 2 images could be saved. They are listed below.</p>");
  });

  it("some failed: 'It is listed below' after 1, 'They are listed below' after 2", () => {
    expect(paragraph("finished", { total: 3, saved: 2, failed: 1, retryable: 1 })).toContain("1 couldn&#x27;t be imported. It is listed below.</p>");
    expect(paragraph("finished", { total: 3, saved: 1, failed: 2, retryable: 1 })).toContain("2 couldn&#x27;t be imported. They are listed below.</p>");
    expect(paragraph("finished", { total: 3, saved: 2, failed: 1 })).toContain("1 can&#x27;t be imported. It is listed below.</p>");
    expect(paragraph("finished", { total: 3, saved: 1, failed: 2 })).toContain("2 can&#x27;t be imported. They are listed below.</p>");
  });
});

describe("the Reading block once none wait", () => {
  const read = (ready: number, failed: number) =>
    renderToStaticMarkup(createElement(Reading, { skipAi: false, saved: ready + failed, reading: { pending: 0, ready, failed }, pause: null }));

  it("says 'The 1 image is read.' for one and 'All 2 are read.' for two, when all were read", () => {
    expect(read(1, 0)).toContain(">The 1 image is read.</p>");
    expect(read(2, 0)).toContain(">All 2 are read.</p>");
    expect(read(1000, 0)).toContain(">All 1,000 are read.</p>");
    expect(read(1, 0)).not.toContain("All 1");
  });

  // USE-207: an image that couldn't be read is saved, never counted as read,
  // and its page says why.
  it("says reading is done, the ones not read are in the list, and where to see why: 'open it', 'open one'", () => {
    expect(read(0, 1)).toContain(">Reading is done. The 1 image not read is saved in your list; open it to see why.</p>");
    expect(read(5, 1)).toContain(">Reading is done. The 1 image not read is saved in your list; open it to see why.</p>");
    expect(read(1, 3)).toContain(">Reading is done. The 3 not read are saved in your list; open one to see why.</p>");
    expect(read(0, 1000)).toContain(">Reading is done. The 1,000 not read are saved in your list; open one to see why.</p>");
    expect(read(1, 1)).not.toContain("are read.");
    expect(allReadText(1, 1)).toBe("Reading is done. The 1 image not read is saved in your list; open it to see why.");
  });

  // The announcement is made inside the page's check loop, which only a
  // browser runs, so the source is read: it must use the same words.
  it("announces with the same words as the line on screen", () => {
    const source = readFileSync(fileURLToPath(new URL("./batch-view.tsx", import.meta.url)), "utf8");
    expect(source).toContain("announce(allReadText(result.counts.ready, result.counts.failed));");
    expect(source).toContain("allReadText(reading?.ready ?? 0, reading?.failed ?? 0)");
    expect(source).not.toContain("announce(`All ");
  });
});

// USE-207: the count of images saved but not read follows the row rule.
describe("the Not read count", () => {
  const counts = (failed: number) =>
    renderToStaticMarkup(createElement(Reading, { skipAi: false, saved: 4 + failed, reading: { pending: 1, ready: 3, failed }, pause: null }));

  it("is labelled Not read, in the foreground, with the info icon after the number above zero, and never red", () => {
    const html = counts(3);
    expect(html).toContain("Not read");
    expect(html).not.toMatch(/Couldn&#x27;t read|Failed|text-danger/);
    // The number, then the info icon in `muted`; the error icon never.
    expect(html).toMatch(/<dd class="[^"]*text-foreground[^"]*">3<svg[^>]*class="shrink-0 text-muted"[^>]*>[\s\S]*?d="M10 9\.5v4"/);
    expect(html).not.toContain('d="M10 6.5v4"');
  });

  it("has no icon at zero", () => {
    const html = counts(0);
    expect(html).toContain("Not read");
    expect(html).not.toContain('d="M10 9.5v4"');
  });

  it("keeps the order Read, Waiting, Not read", () => {
    const html = counts(2);
    expect(html.indexOf(">Read<")).toBeLessThan(html.indexOf(">Waiting<"));
    expect(html.indexOf(">Waiting<")).toBeLessThan(html.indexOf(">Not read<"));
  });
});

describe("the leave confirmation", () => {
  it("'1 of 2 is saved and stays', '2 of 3 are saved and stay'", () => {
    expect(leaveText(counts({ total: 2, saved: 1, left: 1 }))).toBe("1 of 2 is saved and stays in Tuckaway. To import the rest later, open Import and choose the same images again.");
    expect(leaveText(counts({ total: 3, saved: 2, left: 1 }))).toBe("2 of 3 are saved and stay in Tuckaway. To import the rest later, open Import and choose the same images again.");
  });

  it("is what the leave dialog shows", () => {
    const source = readFileSync(fileURLToPath(new URL("./batch-view.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/heading="Leave the import\?"\n\s+text=\{leaveText\(counts\)\}/);
  });
});

describe("the interrupted import's paragraph", () => {
  it("'1 of 3 images was saved', '2 of 3 images were saved'", () => {
    expect(savedOf(1, 3)).toBe("1 of 3 images was saved");
    expect(savedOf(2, 3)).toBe("2 of 3 images were saved");
    expect(savedOf(0, 1)).toBe("0 of 1 image were saved");
  });

  it("is what the interrupted screen shows", () => {
    const source = readFileSync(fileURLToPath(new URL("./import-screen.tsx", import.meta.url)), "utf8");
    expect(source).toContain("{savedOf(counts.saved, counts.total)} on {shortDate(record.createdAt)}. To import the other {n(others)}");
  });
});

describe("continuing the last import with images that weren't in it", () => {
  const ALICE = "11111111-1111-4111-8111-111111111111";
  const IMPORT = "22222222-2222-4222-8222-222222222222";
  const entry = (index: number, state: "waiting" | "saved") => ({
    name: `IMG_${index}.png`,
    size: 1000 + index,
    lastModified: 0,
    itemId: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
    state,
    reason: null,
    failedOrder: null,
  });
  // `full`: the import already holds 1,000 images, so the extras can't join.
  const draw = (extras: number, full: boolean) => {
    const saved = full ? 999 : 0;
    const record: ImportRecord = {
      version: 1,
      account: ALICE,
      importId: IMPORT,
      skipAi: false,
      createdAt: 0,
      savedAt: 0,
      entries: [...Array.from({ length: saved }, (_, index) => entry(index, "saved")), entry(saved, "waiting")],
    };
    const match: Match = { toImport: new Map([[saved, 0]]), alreadySaved: 0, extras: Array.from({ length: extras }, (_, index) => index + 1), matched: 1 };
    return renderToStaticMarkup(
      createElement(Rechosen, {
        view: { kind: "rechosen", record, files: [], match },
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
  };

  it("the switch helper: 'It joins … and follows' for 1, 'They join … and follow' for 2", () => {
    expect(draw(1, false)).toContain("Also import the 1 that wasn&#x27;t in it");
    expect(draw(1, false)).toContain("It joins this import and follows its choice: analyzed.");
    expect(draw(2, false)).toContain("Also import the 2 that weren&#x27;t in it");
    expect(draw(2, false)).toContain("They join this import and follow its choice: analyzed.");
  });

  // It says which images join, not whether AI sees them.
  it("the switch has no block: only a \"Don't analyze\" switch has one (USE-322)", () => {
    expect(draw(2, false)).toMatch(/<label for="import-extras" class="(?![^"]*bg-sunken)[^"]*">/);
  });

  it("the note when they can't join: 'Import it on its own' for 1, 'Import them on their own' for 2", () => {
    expect(draw(1, true)).toContain("The 1 that wasn&#x27;t in it can&#x27;t join: an import holds up to 1,000 images. Import it on its own afterwards.");
    expect(draw(2, true)).toContain("The 2 that weren&#x27;t in it can&#x27;t join: an import holds up to 1,000 images. Import them on their own afterwards.");
  });
});
