import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ImportRecord } from "@/lib/import/manifest";
import { classifyChoice, type Choice, type Match } from "@/lib/import/state";

import { Reading } from "./batch-view";
import { AnalyzeChoice, ChosenBlock, ImportScreen, importCount, Rechosen } from "./import-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// Lines on the import page that speak of the images without a number take
// the singular when the count each follows is exactly 1, and are unchanged
// for 2 or more (USE-83, docs/DESIGN.md, "Lines without a number, for one
// image"). Rendered as the server renders them; apostrophes put back.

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
    const start = (skipAiByDefault: boolean) => text(createElement(ImportScreen, { owner: ALICE, skipAiByDefault, backlogWaiting: 0 }));
    expect(start(false)).toContain(`>${PLURAL.helper}</span>`);
    expect(start(false)).toContain(`>${PLURAL.off}</span>`);
    expect(start(true)).toContain(`>${PLURAL.on}</span>`);
  });

  it("are what the page passes: the Import button's count, or none before images are chosen", () => {
    const source = readFileSync(fileURLToPath(new URL("./import-screen.tsx", import.meta.url)), "utf8");
    expect(source).toContain("<AnalyzeChoice setting={setting} skipAi={skipAi} onChange={setSkipAi} count={chosen ? importCount(chosen.choice) : null}>");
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
