import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { estimateDays, startNote } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { createUploadGate } from "@/lib/import/gate";
import type { ImportRecord } from "@/lib/import/manifest";
import { classifyChoice, newBatch, type Batch, type Choice, type Match } from "@/lib/import/state";

import { ImportRow } from "../import-row";
import { SaveProvider } from "../save-provider";
import { BatchView, leaveText, Reading } from "./batch-view";
import { AnalyzeChoice, ChosenBlock, discardText, ImportScreen, importCount, Interrupted, Rechosen } from "./import-screen";
import { AnalyzeNote, START_NOTE_ID } from "./parts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// Lines on the import page that speak of the images without a number take
// the singular when the count each follows is exactly 1, and are unchanged
// for 2 or more (USE-83 and USE-88, docs/DESIGN.md, "Lines without a number,
// for one image"). Rendered as the server renders them; apostrophes put back.

const ALICE = "11111111-1111-4111-8111-111111111111";
const IMPORT = "22222222-2222-4222-8222-222222222222";
const text = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element).replaceAll("&#x27;", "'");

const png = (index: number) => ({ name: `IMG_${index}.png`, type: "image/png" });
const heic = (index: number) => ({ name: `IMG_${index}.heic`, type: "image/heic" });

// --- Start and Chosen: the switch and the note under it (lines 4 to 4d) ----

const SINGULAR = {
  helper: "Never sent to AI. Search won't find this image; it will only be in your list.",
  analyzed: "This image will be analyzed. Your setting stays on.",
  off: "If you import it, it will be sent to an AI provider to describe it for search.",
  on: "It won't be sent to an AI provider.",
};
const PLURAL = {
  helper: "Never sent to AI. Search won't find these images; they will only be in your list.",
  analyzed: "These images will be analyzed. Your setting stays on.",
  off: "If you import them, they will be sent to an AI provider to describe them for search.",
  on: "They won't be sent to an AI provider.",
};

/** Every one of the four lines, as each state of the switch shows them. */
function switchLines(count: number | null) {
  const draw = (setting: boolean, skipAi: boolean) => text(createElement(AnalyzeChoice, { setting, skipAi, count, onChange() {} }));
  // Setting on, switch turned off: helper, line 2, and the note with the switch off.
  const turnedOff = draw(true, false);
  // Setting off, switch on: the note with the switch on.
  const on = draw(false, true);
  return { turnedOff, on };
}

function expectSwitchLines(count: number | null, words: typeof SINGULAR, other: typeof SINGULAR) {
  const { turnedOff, on } = switchLines(count);
  expect(turnedOff).toContain(`>${words.helper}</span>`);
  expect(turnedOff).toContain(`>${words.analyzed}</span>`);
  expect(turnedOff).toContain(`>${words.off}</span>`);
  expect(on).toContain(`>${words.helper}</span>`);
  expect(on).toContain(`>${words.on}</span>`);
  for (const line of Object.values(other)) {
    expect(turnedOff).not.toContain(line);
    expect(on).not.toContain(line);
  }
}

describe("the switch and its note on Start and Chosen (lines 4 to 4d)", () => {
  it("stands on its block, with the note outside it (USE-322)", () => {
    const { turnedOff } = switchLines(2);
    const block = turnedOff.match(/<label [\s\S]*?<\/label>/)?.[0] ?? "";
    expect(block).toMatch(/^<label [^>]*\brounded-control bg-sunken p-\[16px\]/);
    expect(block).toContain(PLURAL.analyzed);
    expect(block).not.toContain(PLURAL.off);
  });

  it("with 'Import 1 image': the singular, word for word", () => {
    expectSwitchLines(1, SINGULAR, PLURAL);
  });

  it("with 'Import 2 images': today's lines, word for word", () => {
    expectSwitchLines(2, PLURAL, SINGULAR);
  });

  it("follow the Import button's count: 2 chosen with 1 usable is singular", () => {
    const choice = classifyChoice([png(0), heic(1)]);
    expect(importCount(choice)).toBe(1);
    expectSwitchLines(importCount(choice), SINGULAR, PLURAL);
    // The same count is the button's.
    const chosen = text(createElement(ChosenBlock, { chosen: { files: [], choice }, note: null, summaryRef: createRef<HTMLParagraphElement>(), starting: false, error: null, onImport() {}, onChooseAgain() {} }));
    expect(chosen).toContain(">Import 1 image</button>");
  });

  it("stay plural with no Import button: 1 chosen and none usable, or more than 1,000", () => {
    const none: Choice = classifyChoice([heic(0)]);
    expect(none.kind).toBe("none_usable");
    expect(importCount(none)).toBeNull();
    expectSwitchLines(importCount(none), PLURAL, SINGULAR);
    expect(importCount({ kind: "too_many", chosen: 1001 })).toBeNull();
  });

  it("stay plural on Start, before any images are chosen", () => {
    expectSwitchLines(null, PLURAL, SINGULAR);
    const start = (skipAiByDefault: boolean) => text(createElement(SaveProvider, null, createElement(ImportScreen, { owner: ALICE, skipAiByDefault, backlogWaiting: 0 })));
    expect(start(false)).toContain(`>${PLURAL.helper}</span>`);
    expect(start(false)).toContain(`>${PLURAL.off}</span>`);
    expect(start(true)).toContain(`>${PLURAL.on}</span>`);
  });

  it("are what the page passes: the Import button's count, or none before images are chosen", () => {
    const source = readFileSync(fileURLToPath(new URL("./import-screen.tsx", import.meta.url)), "utf8");
    // With a limit in the way (USE-102), the count is what fits now, and none when nothing does.
    expect(source).toContain("<AnalyzeChoice setting={setting} skipAi={skipAi} onChange={setSkipAi} count={chosen ? (chosenFit ? chosenFit.fit.fits || null : importCount(chosen.choice)) : null}>");
  });

  it("keep the switch's description: helper and line 2 stay its aria-describedby targets", () => {
    for (const count of [1, 2]) {
      const { turnedOff } = switchLines(count);
      expect(turnedOff).toContain('aria-describedby="import-skip-ai-helper import-skip-ai-note"');
      expect(turnedOff).toMatch(/<span id="import-skip-ai-helper"[^>]*>Never sent to AI\./);
      expect(turnedOff).toMatch(/<span id="import-skip-ai-note"[^>]*>Th(is image|ese images) will be analyzed\./);
    }
  });
});

// --- Chosen, none usable (line 1) -------------------------------------------

describe("Chosen when none can be imported (line 1)", () => {
  const draw = (files: { name: string; type: string }[]) =>
    text(createElement(ChosenBlock, { chosen: { files: [], choice: classifyChoice(files) }, note: null, summaryRef: createRef<HTMLParagraphElement>(), starting: false, error: null, onImport() {}, onChooseAgain() {} }));

  it("1 chosen: 'This image can't be imported.' and the next choice stays plural", () => {
    expect(draw([heic(0)])).toContain("This image can't be imported. Choose JPEG, PNG or WebP images.</span>");
    expect(draw([heic(0)])).not.toContain("None of these");
  });

  it("2 chosen: today's line", () => {
    expect(draw([heic(0), heic(1)])).toContain("None of these can be imported. Choose JPEG, PNG or WebP images.</span>");
    expect(draw([heic(0), heic(1)])).not.toContain("This image");
  });
});

// --- Continue your last import (lines 2, 2b and 3) ------------------------

describe("choosing again for the last import (lines 2, 2b and 3)", () => {
  const entry = (index: number, state: "waiting" | "saved") => ({
    name: `IMG_${index}.png`,
    size: 1000 + index,
    lastModified: 0,
    itemId: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
    state,
    reason: null,
    failedOrder: null,
  });
  const record: ImportRecord = { version: 1, account: ALICE, importId: IMPORT, skipAi: false, createdAt: 0, savedAt: 0, entries: [entry(0, "saved"), entry(1, "saved"), entry(2, "waiting")] };
  const draw = (chosen: number, match: Match) =>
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
  // None of the chosen images were in the last import (and none are usable to join).
  const noneIn = (chosen: number) => draw(chosen, { toImport: new Map(), alreadySaved: 0, extras: [], matched: 0 });
  // Every chosen image was saved last time.
  const allSaved = (chosen: number) => draw(chosen, { toImport: new Map(), alreadySaved: chosen, extras: [], matched: chosen });

  it("none were in it, 1 chosen: 'This image wasn't in your last import', '…with this one.'", () => {
    expect(noneIn(1)).toContain(">This image wasn't in your last import</h1>");
    expect(noneIn(1)).toContain(">Choose the same images to carry on, or start a new import with this one.</p>");
  });

  it("none were in it, 2 chosen: today's heading and paragraph", () => {
    expect(noneIn(2)).toContain(">None of these were in your last import</h1>");
    expect(noneIn(2)).toContain(">Choose the same images to carry on, or start a new import with these.</p>");
  });

  it("all saved already: 'This image is imported already' for 1, today's heading for 2", () => {
    expect(allSaved(1)).toContain(">This image is imported already</h1>");
    expect(allSaved(2)).toContain(">These are all imported already</h1>");
    expect(allSaved(2)).not.toContain("This image");
  });
});

// --- The Reading block (lines 5 and 6) --------------------------------------

describe("the Reading block (lines 5 and 6)", () => {
  const notAnalyzed = (saved: number) => text(createElement(Reading, { skipAi: true, saved, reading: null, pause: null }));
  const reading = (saved: number, waiting: number) => text(createElement(Reading, { skipAi: false, saved, reading: { pending: waiting, ready: saved - waiting, failed: 0 }, pause: null }));

  it("batch not analyzed: follows Saved, 'It's in your list now' for 1, today's line for 2", () => {
    expect(notAnalyzed(1)).toContain(">Not analyzed. It's in your list now; search won't find it.</span>");
    expect(notAnalyzed(2)).toContain(">Not analyzed. They're in your list now; search won't find them.</span>");
  });

  it("while any wait: 'the waiting image' for 1 waiting, today's line for 2", () => {
    expect(reading(1, 1)).toContain(">Leave this screen open to read the waiting image faster. If you close it, the image is read in the background, more slowly.</p>");
    expect(reading(2, 2)).toContain(">Leave this screen open to read them faster. If you close it, the rest are read in the background, more slowly.</p>");
  });

  it("follow different counts: with Saved 2 and Waiting 1, line 6 is singular and line 5 is plural", () => {
    expect(reading(2, 1)).toContain("read the waiting image faster");
    expect(reading(2, 1)).not.toContain("read them faster");
    expect(notAnalyzed(2)).toContain("They're in your list now");
  });
});

// =============================================================================
// USE-88: the running notes, the notes before starting, the estimate line,
// and an interrupted import of one image.
// =============================================================================

const NBSP = " ";
// 6 Dec at midday UTC, for what is drawn with a zone named.
const DEC_6 = Date.parse("2026-12-06T12:00:00Z");
// Midday on 6 Dec in the machine's own zone, for the record the import page
// draws in the browser's zone: "6 Dec" in every zone (USE-231).
const DEC_6_HERE = new Date(2026, 11, 6, 12).getTime();
const itemId = (index: number) => `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`;
const entry = (index: number, state: "waiting" | "saved" = "waiting") => ({
  name: `IMG_${index}.png`,
  size: 1000 + index,
  lastModified: 0,
  itemId: itemId(index),
  state,
  reason: null,
  failedOrder: null,
});
/** An import of `total` images, the first `saved` of them saved. */
const entries = (total: number, saved = 0) => Array.from({ length: total }, (_, index) => entry(index, index < saved ? "saved" : "waiting"));
const recordOf = (total: number, saved = 0, over: Partial<ImportRecord> = {}): ImportRecord => ({
  version: 1,
  account: ALICE,
  importId: IMPORT,
  skipAi: false,
  createdAt: DEC_6_HERE,
  savedAt: DEC_6_HERE,
  entries: entries(total, saved),
  ...over,
});

// --- 1. Running, Paused, Connection lost and Signed out: the analyze note ----

describe("the analyze note while importing (USE-88, 1)", () => {
  const ANALYZED = { one: "This image will be sent to an AI provider to describe it for search.", many: "These images will be sent to an AI provider to describe them for search." };
  const NOT = { one: "Not analyzed. This image isn't sent to an AI provider, and search won't find it.", many: "Not analyzed. These images aren't sent to an AI provider, and search won't find them." };
  const page = (batch: Batch) => text(createElement(SaveProvider, null, createElement(BatchView, { owner: ALICE, started: { batch, files: batch.entries.map(() => null), note: null }, gate: createUploadGate(), onImportMore() {}, onOver() {}, onGone() {} })));
  const batchOf = (total: number, phase: Batch["phase"], skipAi = false, saved = 0): Batch => ({ ...newBatch(IMPORT, skipAi, DEC_6, entries(total, saved)), phase });

  for (const phase of ["running", "paused", "offline", "signed_out"] as const) {
    it(`${phase}, 1 image: the singular, analyzed and not`, () => {
      const analyzed = page(batchOf(1, phase));
      expect(analyzed).toContain(`>${ANALYZED.one}</span>`);
      expect(analyzed).not.toContain(ANALYZED.many);
      const not = page(batchOf(1, phase, true));
      expect(not).toContain(`>${NOT.one}</span>`);
      expect(not).not.toContain(NOT.many);
    });

    it(`${phase}, 2 images: today's lines`, () => {
      expect(page(batchOf(2, phase))).toContain(`>${ANALYZED.many}</span>`);
      expect(page(batchOf(2, phase, true))).toContain(`>${NOT.many}</span>`);
    });
  }

  it("follows the batch's total, as the heading does, not what is left", () => {
    const one = page(batchOf(1, "running"));
    expect(one).toContain("Importing 1 screenshot<");
    // 2 images, 1 saved and 1 left: still plural.
    const twoOneLeft = page(batchOf(2, "running", false, 1));
    expect(twoOneLeft).toContain("Importing 2 screenshots<");
    expect(twoOneLeft).toContain(`>${ANALYZED.many}</span>`);
  });

  it("the stopped note is unchanged with one image", () => {
    const stopped = text(createElement(AnalyzeNote, { skipAi: false, stopped: true, count: 1 }));
    expect(stopped).toContain("Images already read keep their descriptions. The rest won't be analyzed, and search won't find them.");
    expect(stopped).not.toContain("This image");
  });
});

// --- 2. Notes before starting (USE-56) ----------------------------------------

describe("the notes before starting (USE-88, 2)", () => {
  // Today's room is used, so even one image waits until tomorrow.
  const full: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: "2026-12-07T00:00:00.000Z", importPace: { today: 0, perDay: 150, basis: "typical" } };
  const TAIL = "It goes on by itself after the upload, and what you save meanwhile is still read.";
  const note = (chosen: number, earlier: number | null, budget: BudgetStatus | null = full) => startNote({ analyzed: true, budget, chosen, earlier })?.text;

  it("estimate: 'reading this image' for 1 to import, today's line for 2", () => {
    expect(note(1, 0)).toBe(`With your daily AI limit, reading this image may take about a day. ${TAIL}`);
    expect(note(2, 0)).toBe(`With your daily AI limit, reading these may take about a day. ${TAIL}`);
  });

  it("estimate with earlier imports waiting: follows the images to import only", () => {
    expect(note(1, 5)).toBe(`With your daily AI limit and the 5 imported images still waiting, reading this image may take about a day. ${TAIL}`);
    expect(note(2, 5)).toBe(`With your daily AI limit and the 5 imported images still waiting, reading these may take about a day. ${TAIL}`);
    // 5 to import and 1 earlier: unchanged.
    expect(note(5, 1)).toBe(`With your daily AI limit and the 1 imported image still waiting, reading these may take about a day. ${TAIL}`);
  });

  it("no status and 150 or more waiting: 'several days' the same way", () => {
    expect(note(1, 149, null)).toBe(`With your daily AI limit and the 149 imported images still waiting, reading this image may take several days. ${TAIL}`);
    expect(note(2, 148, null)).toBe(`With your daily AI limit and the 148 imported images still waiting, reading these may take several days. ${TAIL}`);
  });

  it("reading turned off: 'this image won't be described' for 1, today's line for 2", () => {
    const off: BudgetStatus = { ...full, ceilingUsd: 0, paused: "off", importPace: null };
    expect(note(1, 0, off)).toBe("Reading is turned off, so this image won't be described. It'll be in your list.");
    expect(note(2, 0, off)).toBe("Reading is turned off, so these won't be described. They'll be in your list.");
  });

  it("AI credit run out: 'This image is read once credit is added.' for 1, today's line for 2", () => {
    const credit: BudgetStatus = { ...full, paused: "credit", importPace: null };
    expect(note(1, 0, credit)).toBe("Reading is paused: this Tuckaway's AI credit has run out. This image is read once credit is added.");
    expect(note(2, 0, credit)).toBe("Reading is paused: this Tuckaway's AI credit has run out. These are read once credit is added.");
  });

  it("on Chosen, it is the Import button's description, word for word", () => {
    for (const [count, words] of [
      [1, "reading this image may take"],
      [2, "reading these may take"],
    ] as const) {
      const choice = classifyChoice(Array.from({ length: count }, (_, index) => png(index)));
      const chosen = text(
        createElement(ChosenBlock, { chosen: { files: [], choice }, note: startNote({ analyzed: true, budget: full, chosen: importCount(choice)!, earlier: 0 }), summaryRef: createRef<HTMLParagraphElement>(), starting: false, error: null, onImport() {}, onChooseAgain() {} }),
      );
      expect(chosen).toContain(`id="${START_NOTE_ID}"`);
      expect(chosen).toContain(words);
      expect(chosen).toMatch(new RegExp(`aria-describedby="${START_NOTE_ID}"[^>]*>Import ${count} images?</button>`));
    }
  });
});

// --- 3. The Reading block's estimate line (USE-56) ------------------------------

describe("the Reading block's estimate line (USE-88, 3)", () => {
  const draw = (waiting: number, days: number | null) => text(createElement(Reading, { skipAi: false, saved: 388, reading: { pending: waiting, ready: 388 - waiting, failed: 0 }, pause: null, days }));

  it("'the waiting image' with Waiting at 1, today's line with 2", () => {
    expect(draw(1, 2)).toContain(`>With your daily AI limit, the waiting image may take about 2${NBSP}days.</p>`);
    expect(draw(2, 2)).toContain(`>With your daily AI limit, the rest may take about 2${NBSP}days.</p>`);
    expect(draw(2, 2)).not.toContain("the waiting image");
  });

  it("follows this import's Waiting: with 300 earlier imported images waiting too, the days count all of them", () => {
    const days = estimateDays(301, { today: 0, perDay: 150, basis: "typical" });
    expect(days).toBe(3);
    expect(draw(1, days)).toContain(`>With your daily AI limit, the waiting image may take about 3${NBSP}days.</p>`);
    // And agrees with the line above it.
    expect(draw(1, days)).toContain("read the waiting image faster");
  });

  it("home's import row keeps 'The rest may take' with one image waiting", () => {
    const row = text(createElement(ImportRow, { backlog: { waiting: 1, total: 1, latest: "2026-12-06T12:00:00.000Z" }, days: 2, now: DEC_6, timeZone: "UTC" }));
    expect(row).toContain("Reading 1 imported image");
    expect(row).toContain(`>The rest may take about 2${NBSP}days</p>`);
  });
});

// --- 4. An interrupted import of one image ---------------------------------------

describe("'Your last import didn't finish' (USE-88, 4)", () => {
  const draw = (record: ImportRecord) => text(createElement(Interrupted, { record, headingRef: { current: null }, onChoose() {}, onDiscard() {} }));

  it("1 image: the paragraph, button and analyze note written for one, and no line under the buttons", () => {
    const page = draw(recordOf(1));
    expect(page).toContain(">The 1 image you chose on 6 Dec wasn't saved. To import it, choose the same image again.</p>");
    expect(page).toContain("Choose the same image</button>");
    expect(page).not.toContain("Choose the same images");
    expect(page).toContain(">This import is analyzed: its image is sent to an AI provider to describe it for search.</span>");
    expect(page).not.toContain("Discarding keeps");
    expect(page).not.toContain("were saved");
    expect(draw(recordOf(1, 0, { skipAi: true }))).toContain(">Not analyzed. This image isn't sent to an AI provider, and search won't find it.</span>");
  });

  // With 0 saved the paragraph and the line under the buttons are USE-91's (none-saved.test.ts).
  it("2 images: today's button and analyze note", () => {
    const page = draw(recordOf(2));
    expect(page).toContain("Choose the same images</button>");
    expect(page).toContain(">This import is analyzed: its images are sent to an AI provider to describe them for search.</span>");
    expect(draw(recordOf(2, 0, { skipAi: true }))).toContain(">Not analyzed. These images aren't sent to an AI provider, and search won't find them.</span>");
  });

  it("2 images, 1 saved: the analyze note follows the import's images, not those left (QA, USE-88)", () => {
    const analyzed = draw(recordOf(2, 1));
    expect(analyzed).toContain(">This import is analyzed: its images are sent to an AI provider to describe them for search.</span>");
    expect(analyzed).not.toContain("its image is sent");
    const not = draw(recordOf(2, 1, { skipAi: true }));
    expect(not).toContain(">Not analyzed. These images aren't sent to an AI provider, and search won't find them.</span>");
    expect(not).not.toContain("This image");
  });

  it("one left of several: the button stays plural, 'the other 1' stays, the last sentence follows Saved", () => {
    const cases: [number, number, string][] = [
      [3, 2, "2 of 3 images were saved on 6 Dec. To import the other 1, choose the same images again. The ones already saved are skipped."],
      [2, 1, "1 of 2 images was saved on 6 Dec. To import the other 1, choose the same images again. The one already saved is skipped."],
      [3, 1, "1 of 3 images was saved on 6 Dec. To import the other 2, choose the same images again. The one already saved is skipped."],
    ];
    for (const [total, saved, paragraph] of cases) {
      const page = draw(recordOf(total, saved));
      expect(page).toContain(`>${paragraph}</p>`);
      expect(page).toContain("Choose the same images</button>");
    }
  });

  it("'Discard this import?': 'The 1 image in it won't be imported.' for 1, today's line for 2", () => {
    expect(discardText({ total: 1, saved: 0 })).toBe("The 1 image in it won't be imported.");
    expect(discardText({ total: 2, saved: 1 })).toBe("The 1 image already saved stays in Tuckaway. The other 1 won't be imported.");
  });

  it("the Discard dialog and the interrupted screen are drawn from these", () => {
    const source = readFileSync(fileURLToPath(new URL("./import-screen.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/heading="Discard this import\?"\n\s+text=\{discardText\(countsOf\(entriesOf\(record\)\)\)\}/);
    expect(source).toContain('<Interrupted record={record} headingRef={heading} notes={notes} onChoose={choose} onDiscard={() => setConfirmDiscard(true)} />');
  });
});

describe("other lines that send the owner to the same button (USE-88, 4)", () => {
  const signedOut = (total: number, saved = 0) =>
    text(createElement(SaveProvider, null, createElement(BatchView, { owner: ALICE, started: { batch: { ...newBatch(IMPORT, false, DEC_6, entries(total, saved)), phase: "signed_out" }, files: [], note: null }, gate: createUploadGate(), onImportMore() {}, onOver() {}, onGone() {} })));

  it("signed out: 'choose the same image' for 1, today's line for 2", () => {
    expect(signedOut(1)).toContain(">0 of 1 saved. Sign in again, then open Import and choose the same image to carry on.</p>");
    expect(signedOut(2)).toContain(">0 of 2 saved. Sign in again, then open Import and choose the same images to carry on.</p>");
  });

  it("signed out with 2 images and 1 saved: follows the import's images, not those left (QA, USE-88)", () => {
    expect(signedOut(2, 1)).toContain(">1 of 2 saved. Sign in again, then open Import and choose the same images to carry on.</p>");
    expect(signedOut(2, 1)).not.toContain("the same image to");
  });

  it("'Leave the import?': written whole for 1, today's line for 2", () => {
    const counts = (total: number, saved: number) => ({ total, saved, left: total - saved, failed: 0, retryable: 0 });
    expect(leaveText(counts(1, 0))).toBe("The 1 image isn't saved yet. To import it later, open Import and choose the same image again.");
    // With 0 saved, 2 images take USE-91's line (none-saved.test.ts).
    expect(leaveText(counts(2, 1))).toBe("1 of 2 is saved and stays in Tuckaway. To import the rest later, open Import and choose the same images again.");
  });

  const rechosen = (record: ImportRecord, files: number, match: Match, withExtras = false, noteFor: (analyzed: boolean, chosen: number) => ReturnType<typeof startNote> = () => null) =>
    text(
      createElement(Rechosen, {
        view: { kind: "rechosen", record, files: Array.from({ length: files }, (_, index) => new File([], `IMG_${index}.png`)), match },
        headingRef: { current: null },
        noteFor,
        withExtras,
        onExtras() {},
        onImport() {},
        onChooseAgain() {},
        onStartNew() {},
        onDone() {},
      }),
    );
  const noneIn: Match = { toImport: new Map(), alreadySaved: 0, extras: [], matched: 0 };

  it("Continue, none were in it (2b): 'the same image' follows the last import, 'this one' the images chosen", () => {
    expect(rechosen(recordOf(1), 1, noneIn)).toContain(">Choose the same image to carry on, or start a new import with this one.</p>");
    expect(rechosen(recordOf(1), 2, noneIn)).toContain(">Choose the same image to carry on, or start a new import with these.</p>");
    expect(rechosen(recordOf(2), 1, noneIn)).toContain(">Choose the same images to carry on, or start a new import with this one.</p>");
    expect(rechosen(recordOf(2), 2, noneIn)).toContain(">Choose the same images to carry on, or start a new import with these.</p>");
  });

  it("Continue: the analyze note follows the import's images, those that join included", () => {
    // A one-image import, its image chosen again, and 1 more that wasn't in it.
    const match: Match = { toImport: new Map([[0, 0]]), alreadySaved: 0, extras: [1], matched: 1 };
    const ONE = ">This import is analyzed: its image is sent to an AI provider to describe it for search.</span>";
    const MANY = ">This import is analyzed: its images are sent to an AI provider to describe them for search.</span>";
    const off = rechosen(recordOf(1), 2, match, false);
    expect(off).toContain(ONE);
    expect(off).toContain("Import 1 image</button>");
    const on = rechosen(recordOf(1), 2, match, true);
    expect(on).toContain(MANY);
    expect(on).toContain("Import 2 images</button>");
    // A two-image import: today's note.
    expect(rechosen(recordOf(2), 2, { toImport: new Map([[0, 0], [1, 1]]), alreadySaved: 0, extras: [], matched: 2 })).toContain(MANY);
    // A two-image import with one saved: 1 to import, but the import holds 2.
    const oneLeft = rechosen(recordOf(2, 1), 2, { toImport: new Map([[1, 1]]), alreadySaved: 1, extras: [], matched: 2 });
    expect(oneLeft).toContain("Import 1 image</button>");
    expect(oneLeft).toContain(MANY);
    // Not analyzed, one image.
    expect(rechosen(recordOf(1, 0, { skipAi: true }), 1, { ...match, extras: [] })).toContain(">Not analyzed. This image isn't sent to an AI provider, and search won't find it.</span>");
  });

  it("Continue: the note before starting follows the Import button's count, those that join included", () => {
    const full: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: "2026-12-07T00:00:00.000Z", importPace: { today: 0, perDay: 150, basis: "typical" } };
    const noteFor = (analyzed: boolean, chosen: number) => startNote({ analyzed, budget: full, chosen, earlier: 0 });
    const match: Match = { toImport: new Map([[0, 0]]), alreadySaved: 0, extras: [1], matched: 1 };
    expect(rechosen(recordOf(1), 2, match, false, noteFor)).toContain("With your daily AI limit, reading this image may take about a day.");
    expect(rechosen(recordOf(1), 2, match, true, noteFor)).toContain("With your daily AI limit, reading these may take about a day.");
  });
});
