import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Reading } from "./batch-view";
import { AnalyzeNote } from "./parts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// An import whose analysis "Don't analyze new items" stopped while it ran
// (USE-54; docs/DESIGN.md, "Turning "Don't analyze" on stops waiting items",
// state 8).

const STOPPED =
  "Analysis stopped: “Don&#x27;t analyze new items” was turned on. Images already read keep their descriptions. The rest won&#x27;t be analyzed, and search won&#x27;t find them.";
const reading = { pending: 0, ready: 96, failed: 2 };
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

describe("the stopped note", () => {
  it("takes the analyze note's place while running or paused, and on the interrupted and continue screens, with the crossed eye", () => {
    for (const interrupted of [false, true]) {
      const note = html(createElement(AnalyzeNote, { skipAi: false, stopped: true, interrupted, count: 2 }));
      expect(note).toContain(STOPPED);
      // The crossed eye: its slash is the path "m4 16 12-12".
      expect(note).toContain("m4 16 12-12");
      expect(note).toContain("text-meta text-muted");
      expect(note).not.toContain("will be sent");
      expect(note).not.toContain("is analyzed");
    }
  });

  it("is never shown for a batch that started as don't analyze, nor for one that was not stopped", () => {
    expect(html(createElement(AnalyzeNote, { skipAi: true, stopped: true, count: 2 }))).toContain("Not analyzed. These images aren&#x27;t sent to an AI provider");
    expect(html(createElement(AnalyzeNote, { skipAi: false, count: 2 }))).toContain("These images will be sent to an AI provider");
    expect(html(createElement(AnalyzeNote, { skipAi: false, interrupted: true, count: 2 }))).toContain("This import is analyzed");
  });

  it("replaces the Reading section when finished or cancelled: no Read, Waiting or Couldn't read counts", () => {
    const stopped = html(createElement(Reading, { skipAi: false, stopped: true, saved: 98, reading, pause: null }));
    expect(stopped).toBe(`<div class="mt-4">${html(createElement(AnalyzeNote, { skipAi: false, stopped: true, count: 2 }))}</div>`);
    for (const count of ["Read", "Waiting", "Couldn&#x27;t read", "Leave this screen open", "are read"]) expect(stopped).not.toContain(count);
    // Positive case: the same batch not stopped shows its counts.
    expect(html(createElement(Reading, { skipAi: false, saved: 98, reading, pause: null }))).toContain("Couldn&#x27;t read");
  });
});

describe("the open import page", () => {
  const source = readFileSync(fileURLToPath(new URL("./batch-view.tsx", import.meta.url)), "utf8");

  it("records the change and says it once, politely, when a check first finds it, then stops checking", () => {
    expect(source).toMatch(/if \(result\.skipAi === true\) \{\n\s+\/\/ [^\n]*\n\s+store\.dispatch\(\{ type: "analysis_stopped" \}\);\n\s+announce\("Analysis stopped for this import\."\);\n\s+return;\n\s+\}/);
    expect(source).toContain("if (batch.skipAi || analysisStopped || stopped) return;");
  });

  it("follows the stopped choice in the helper for images that join a continued import", () => {
    const screen = readFileSync(fileURLToPath(new URL("./import-screen.tsx", import.meta.url)), "utf8");
    // The singular for one image (USE-82); the choice is followed either way.
    expect(screen).toContain('helper={`${extras === 1 ? "It joins this import and follows" : "They join this import and follow"} its choice: ${record.skipAi || record.analysisStopped ? "not analyzed" : "analyzed"}.`}');
  });
});
