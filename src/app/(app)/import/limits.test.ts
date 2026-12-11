import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createUploadGate } from "@/lib/import/gate";
import type { ImportRecord } from "@/lib/import/manifest";
import { batchReducer, classifyChoice, entryFor, matchChosen, newBatch, type BatchAction } from "@/lib/import/state";
import type { MyLimits } from "@/lib/limits/limits";

import { BatchView } from "./batch-view";
import { ChosenBlock, fitNow, Rechosen } from "./import-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));

// The import at the account's limits (USE-102, docs/DESIGN.md, "Limits",
// section 4): the note before starting, the Import button that follows what
// fits, and the end state when a limit stops it. The words themselves are
// tested in src/lib/limits/words.test.ts.

const OWNER = "11111111-1111-4111-8111-111111111111";
const IMPORT = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-09T15:00:00Z");
const LIMITS: MyLimits = { items: 312, itemsMax: 500, itemsToday: 12, itemsPerDay: 50, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-10T00:00:00.000Z" };
const text = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element).replaceAll("&#x27;", "'");

const files = (count: number) => Array.from({ length: count }, (_, index) => new File([`image ${index}`], `IMG_${index}.png`, { type: "image/png", lastModified: index }));
const chosen = (count: number) => {
  const list = files(count);
  return { files: list, choice: classifyChoice(list) };
};
const drawChosen = (count: number, limits: MyLimits | null) =>
  text(createElement(ChosenBlock, { chosen: chosen(count), fit: fitNow(limits, count, NOW), note: null, summaryRef: { current: null }, starting: false, error: null, onImport() {}, onChooseAgain() {} }));

describe("Chosen, when not every image fits", () => {
  it("imports only what fits today, and says so before the button", () => {
    const html = drawChosen(400, LIMITS);
    expect(html).toContain("Only 38 of these fit today.");
    expect(html).toContain(">Import 38 images</button>");
    expect(html).toMatch(/aria-describedby="import-fit-note"[^>]*>Import 38 images/);
  });

  it("imports only what fits in the library", () => {
    const html = drawChosen(400, { ...LIMITS, items: 480, itemsToday: 0 });
    expect(html).toContain("Only 20 of these fit. Your library holds up to 500 items and has 480.");
    expect(html).toContain(">Import 20 images</button>");
  });

  it("has no Import button when none fit, and the summary line carries the note", () => {
    const html = drawChosen(3, { ...LIMITS, itemsToday: 50 });
    expect(html).toContain("None of these fit today.");
    expect(html).not.toContain(">Import ");
    expect(html).toContain(">Choose again</button>");
    expect(html).toMatch(/<p[^>]*aria-describedby="import-fit-note"[^>]*>3 images chosen<\/p>/);
  });

  it("is unchanged when everything fits, or when the limits could not be read", () => {
    for (const limits of [LIMITS, null]) {
      const html = drawChosen(5, limits);
      expect(html).not.toContain("import-fit-note");
      expect(html).toContain(">Import 5 images</button>");
    }
  });

  it("has no Import button when the space for images is full (USE-101)", () => {
    const html = drawChosen(3, { ...LIMITS, filesBytes: 25 * 1024 * 1024, filesBytesMax: 25 * 1024 * 1024 });
    expect(html).toContain("None of these fit. Your space for images is full: 25 MB.");
    expect(html).not.toContain(">Import ");
    expect(html).not.toContain("import-space-note");
  });

  it("notes that the space left may not hold them, between the fit note and the estimate, and still imports them (USE-101)", () => {
    const max = 25 * 1024 * 1024;
    const html = drawChosen(40, { ...LIMITS, itemsToday: 0, filesBytes: max - 1024 * 1024, filesBytesMax: max });
    expect(html).toContain("Your space for images has 1.0 MB of 25 MB left, which may not hold all of these. If it fills, the import stops and says so.");
    expect(html).toContain(">Import 40 images</button>");
    expect(html).toMatch(/aria-describedby="import-space-note"[^>]*>Import 40 images/);
    // With room for these, no note.
    expect(drawChosen(2, { ...LIMITS, itemsToday: 0, filesBytes: max - 1024 * 1024, filesBytesMax: max })).not.toContain("import-space-note");
  });

  it("plans the import to stop at the limit it names, and plans nothing when all fit", () => {
    expect(fitNow(LIMITS, 400, NOW)?.plan).toEqual({ room: 38, stop: { outcome: "daily_limit", limit: 50, resetsAt: LIMITS.resetsAt } });
    expect(fitNow(LIMITS, 5, NOW)?.plan).toBeNull();
    expect(fitNow({ ...LIMITS, itemsToday: 50 }, 5, NOW)?.plan).toBeNull();
    expect(fitNow(null, 5, NOW)).toBeNull();
  });
});

describe("'Continue your last import', when not every image fits", () => {
  it("imports only what fits of the ones chosen again", () => {
    const list = files(60);
    const entries = list.map((file, index) => ({ ...entryFor(file, `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`), state: index < 10 ? ("saved" as const) : ("waiting" as const) }));
    const record: ImportRecord = { version: 1, account: OWNER, importId: IMPORT, skipAi: false, createdAt: NOW, savedAt: NOW, entries };
    const view = { kind: "rechosen" as const, record, files: list, match: matchChosen(entries, list) };
    const html = text(
      createElement(Rechosen, {
        view,
        headingRef: { current: null },
        noteFor: () => null,
        fitFor: (wanted: number) => fitNow(LIMITS, wanted, NOW),
        withExtras: false,
        onExtras() {},
        onImport() {},
        onChooseAgain() {},
        onStartNew() {},
        onDone() {},
      }),
    );
    expect(html).toContain("Only 38 of these fit today.");
    expect(html).toContain(">Import 38 images</button>");
  });

  it("has no Import button when none fit, and the 'You chose…' paragraph carries the note", () => {
    const list = files(3);
    const entries = list.map((file, index) => ({ ...entryFor(file, `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`), state: "waiting" as const }));
    const record: ImportRecord = { version: 1, account: OWNER, importId: IMPORT, skipAi: false, createdAt: NOW, savedAt: NOW, entries };
    const html = text(
      createElement(Rechosen, {
        view: { kind: "rechosen" as const, record, files: list, match: matchChosen(entries, list) },
        headingRef: { current: null },
        noteFor: () => null,
        fitFor: (wanted: number) => fitNow({ ...LIMITS, itemsToday: 50 }, wanted, NOW),
        withExtras: false,
        onExtras() {},
        onImport() {},
        onChooseAgain() {},
        onStartNew() {},
        onDone() {},
      }),
    );
    expect(html).toMatch(/<p class="mt-3 text-body-sm text-muted" aria-describedby="import-fit-note">You chose 3 images\./);
    expect(html).toContain('id="import-fit-note"');
    expect(html).toContain("None of these fit today.");
    expect(html).not.toContain(">Import ");
  });
});

describe("the end state when a limit stops the import", () => {
  const send = (index: number): BatchAction[] => [
    { type: "preparing", index },
    { type: "uploading", index },
    { type: "saved", index },
  ];
  const draw = (stop: Parameters<typeof newBatch>[5]) => {
    const entries = files(4).map((file, index) => entryFor(file, `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`));
    const batch = [...send(0)].reduce(batchReducer, newBatch(IMPORT, true, NOW, entries, false, stop));
    expect(batch.phase).toBe("limited");
    return text(createElement(BatchView, { owner: OWNER, started: { batch, files: files(4) }, gate: createUploadGate(), onImportMore() {}, onOver() {}, onGone() {}, serverNow: NOW }));
  };

  it("today's limit: Done for today, the counts, and only 'Go to your items', which keeps the device's record", () => {
    const html = draw({ room: 1, stop: { outcome: "daily_limit", limit: 50, resetsAt: LIMITS.resetsAt } });
    expect(html).toContain("Done for today");
    expect(html).toContain(">1 of 4 imported</h1>");
    expect(html).toContain("Today's limit of 50 new items is reached. The other 3 can be imported from ");
    expect(html).toContain(">Go to your items</a>");
    for (const gone of ["Try ", "Import more", ">Done<", "Cancel import", "Pause"]) expect(html).not.toContain(gone);
    // Never the error icon or `danger` for a limit.
    expect(html).not.toContain("text-danger");
  });

  it("the item limit: Stopped, and the way to make room", () => {
    const html = draw({ room: 1, stop: { outcome: "item_limit", limit: 500 } });
    expect(html).toContain(">Stopped</span>");
    expect(html).toContain("Your library has reached its limit of 500 items, so the other 3 weren't imported.");
    expect(html).toContain(">Go to your items</a>");
  });

  it("the space for images, met part of the way: Stopped, and the way to make room (USE-101)", () => {
    const entries = files(4).map((file, index) => entryFor(file, `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`));
    const refused: BatchAction = { type: "limit", index: 1, stop: { outcome: "storage_full", limitBytes: 25 * 1024 * 1024 } };
    const batch = [...send(0), { type: "preparing", index: 1 } as const, { type: "uploading", index: 1 } as const, refused].reduce(batchReducer, newBatch(IMPORT, true, NOW, entries, false));
    expect(batch.phase).toBe("limited");
    const html = text(createElement(BatchView, { owner: OWNER, started: { batch, files: files(4) }, gate: createUploadGate(), onImportMore() {}, onOver() {}, onGone() {}, serverNow: NOW }));
    expect(html).toContain(">Stopped</span>");
    expect(html).toContain(">1 of 4 imported</h1>");
    expect(html).toContain("There isn't enough space left for images, so the other 3 weren't imported.");
    expect(html).toContain(">Go to your items</a>");
    for (const gone of ["Try ", "Import more", "Cancel import", "Pause"]) expect(html).not.toContain(gone);
    expect(html).not.toContain("text-danger");
  });
});
