import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { startNote } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { createUploadGate } from "@/lib/import/gate";
import { entryFor, newBatch } from "@/lib/import/state";

import { SaveProvider } from "../save-provider";
import { BatchView, Reading } from "./batch-view";
import { ChosenBlock, ImportScreen } from "./import-screen";
import { START_NOTE_ID, StartNoteLine } from "./parts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// The import page for big imports (USE-56, docs/DESIGN.md, "Big imports
// leave room for new saves"). Rendered as the server renders them.

const ALICE = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-07T12:00:00Z");
const MIDNIGHT = "2026-12-08T00:00:00.000Z";
const open: BudgetStatus = { spentUsd: 0, ceilingUsd: 0.3, paused: null, resumesAt: null, importPace: { today: 150, perDay: 150, basis: "typical" } };
const imports: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: MIDNIGHT, importPace: { today: 0, perDay: 150, basis: "typical" } };
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

const chosen = (count: number) => ({ files: [], choice: { kind: "ok" as const, chosen: count, usable: Array.from({ length: count }, (_, index) => index), unusable: 0 } });
const drawChosen = (note: ReturnType<typeof startNote>) =>
  html(createElement(ChosenBlock, { chosen: chosen(400), note, summaryRef: createRef<HTMLParagraphElement>(), starting: false, error: null, onImport() {}, onChooseAgain() {} }));

describe("Chosen, before starting (states 1 to 4)", () => {
  it("says about how many days between the count and the buttons, and the Import button carries it as its description", () => {
    const page = drawChosen(startNote({ analyzed: true, budget: open, chosen: 400, earlier: 0 }));
    expect(page).toContain("With your daily AI limit, reading these may take about 2 days. It goes on by itself after the upload, and what you save meanwhile is still read.");
    expect(page.indexOf("400 images chosen")).toBeLessThan(page.indexOf("may take about"));
    expect(page.indexOf("may take about")).toBeLessThan(page.indexOf("Import 400 images"));
    expect(page).toContain(`id="${START_NOTE_ID}"`);
    expect(page).toMatch(new RegExp(`<button[^>]*aria-describedby="${START_NOTE_ID}"[^>]*>Import 400 images</button>`));
    // A note, never a step: nothing to tick, nothing live, and the button unchanged.
    expect(page).not.toMatch(/type="checkbox"|aria-live|role="status"/);
  });

  it("has no note, and no description on the button, when there is none", () => {
    const page = drawChosen(null);
    expect(page).not.toContain(START_NOTE_ID);
    expect(page).not.toContain("may take");
  });

  it("draws the clock in muted, the crossed eye in muted, and the pause-circle in pending, never danger", () => {
    const clock = html(createElement(StartNoteLine, { note: { icon: "clock", text: "x" } }));
    expect(clock).toContain("text-muted");
    const off = html(createElement(StartNoteLine, { note: startNote({ analyzed: true, budget: { ...open, ceilingUsd: 0, paused: "off", importPace: null }, chosen: 5, earlier: 0 })! }));
    expect(off).toContain("m4 16 12-12");
    expect(off).toContain("text-muted");
    const credit = html(createElement(StartNoteLine, { note: startNote({ analyzed: true, budget: { ...open, paused: "credit", importPace: null }, chosen: 5, earlier: 0 })! }));
    expect(credit).toContain("text-pending");
    for (const page of [clock, off, credit]) expect(page).not.toContain("text-danger");
  });
});

describe("while uploading (state 5)", () => {
  const note = startNote({ analyzed: true, budget: open, chosen: 400, earlier: 0 });
  const started = (skipAi = false) => ({
    batch: newBatch("5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b", skipAi, NOW, [entryFor({ name: "a.png", size: 1, lastModified: 1 }, "6b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b")]),
    files: [null],
    note,
  });

  it("shows the note word for word as it stood when Import was pressed, after the analyze note", () => {
    const page = html(createElement(SaveProvider, null, createElement(BatchView, { owner: ALICE, started: started(), gate: createUploadGate(), onImportMore() {}, onOver() {}, onGone() {}, budget: imports, serverNow: NOW })));
    expect(page).toContain(note!.text.replace("'", "&#x27;"));
    // The batch holds one image, so the analyze note speaks of one (USE-88).
    expect(page).toContain("This image will be sent to an AI provider");
    expect(page.indexOf("This image will be sent to an AI provider")).toBeLessThan(page.indexOf("may take about 2"));
    // Not worked out again from what the page heard since.
    expect(page).not.toContain("may take about a day");
  });

  it("shows no note for a batch started without one", () => {
    const page = html(createElement(SaveProvider, null, createElement(BatchView, { owner: ALICE, started: { ...started(), note: null }, gate: createUploadGate(), onImportMore() {}, onOver() {}, onGone() {}, budget: open, serverNow: NOW })));
    expect(page).not.toContain("may take");
  });
});

describe("the Reading block (states 6 and 7)", () => {
  const reading = { pending: 292, ready: 96, failed: 0 };

  it("while reading goes on: the estimate under 'Leave this screen open', quiet and muted", () => {
    const page = html(createElement(Reading, { skipAi: false, saved: 388, reading, pause: null, days: 2 }));
    expect(page).toContain("Leave this screen open to read them faster.");
    expect(page).toContain('<p class="mt-1 text-meta text-muted">With your daily AI limit, the rest may take about 2 days.</p>');
    expect(page.indexOf("Leave this screen open")).toBeLessThan(page.indexOf("may take about 2"));
  });

  it("no estimate line when the rest fits today, or the waiting count could not be read", () => {
    for (const days of [null, 0]) expect(html(createElement(Reading, { skipAi: false, saved: 388, reading, pause: null, days }))).not.toContain("may take");
  });

  it("while imports are paused: the notice in place of the line, with the estimate, the Waiting clock, and nothing in danger", () => {
    const page = html(createElement(Reading, { skipAi: false, saved: 388, reading, pause: { budget: imports, paused: "imports", now: NOW, inBrowser: false }, days: 2 }));
    expect(page).toContain("Reading imported images is paused</p>");
    expect(page).toContain(
      "Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today&#x27;s AI use: $0.24 of your $0.30. The pause can end sooner if this Tuckaway&#x27;s limit is raised. The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen.",
    );
    expect(page).not.toContain("Leave this screen open");
    expect(page).toContain("Waiting");
    expect(page).not.toContain("text-danger");
  });

  it("the user's own pause gains the same estimate; once none wait, 'All are read' as before", () => {
    const user: BudgetStatus = { ...imports, spentUsd: 0.3, paused: "user" };
    expect(html(createElement(Reading, { skipAi: false, saved: 388, reading, pause: { budget: user, paused: "user", now: NOW, inBrowser: false }, days: 2 }))).toContain(
      "Today&#x27;s AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway&#x27;s limit is raised. The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen.",
    );
    const done = html(createElement(Reading, { skipAi: false, saved: 388, reading: { pending: 0, ready: 388, failed: 0 }, pause: null, days: 2 }));
    expect(done).toContain("All 388 are read.");
    expect(done).not.toContain("may take");
  });
});

describe("the start page's note about earlier imports (state 8)", () => {
  it("says reading them is paused, with the pause-circle and no spinner; the time is added in the browser", () => {
    const page = html(createElement(SaveProvider, null, createElement(ImportScreen, { owner: ALICE, skipAiByDefault: false, backlogWaiting: 292, budget: imports, serverNow: NOW })));
    expect(page).toContain("292 imported images are waiting. Reading them is paused.");
    expect(page).not.toContain("still being read");
    expect(page).not.toContain("animate-spin");
    expect(page).not.toMatch(/midnight|UTC/);
  });
});
