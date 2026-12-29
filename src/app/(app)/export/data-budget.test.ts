import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ExportPlan } from "@/lib/export/client";
import type { ExportRun, ExportState } from "@/lib/export/run";
import type { DataBudget } from "@/lib/limits/data-budget";

import { defaultLocale } from "../../../../tests/default-locale";

import { allowanceNeeded, Body, imagesHeld, PlanReady } from "./export-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {} }) }));

// The export and the account's image allowance (USE-166; docs/DESIGN.md,
// "Image allowance (USE-166)", section 10): reached before starting (10a),
// may not fit (10b), and reached part-way (10c). Every state the allowance
// causes carries the pause-circle in `pending`, never `danger`.

// Export draws all of this in the browser only: its plan and its parts
// arrive after the page opens. The allowance's time is in the browser's own
// clock style, which follows its language: these tests are a browser in en-GB.
defaultLocale("en-GB");

const NOW = Date.parse("2027-01-20T12:00:00Z");
const RESETS = "2027-01-24T00:00:00.000Z";
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// A time in the browser's own zone, "on 23 January" or "on 24 January" depending on it.
const TIME = /\d{1,2}:\d{2}(?: ?[AaPp]\.?[Mm]\.?)? on 2[34] January/;

const budget = (change: Partial<DataBudget> = {}): DataBudget => ({ usedBytes: 120_000_000, budgetBytes: 300_000_000, resetsAt: RESETS, reached: false, ...change });

function plan(change: Partial<ExportPlan> = {}): ExportPlan {
  return {
    asOf: "2027-01-20T12:00:00.000000Z",
    items: 12,
    images: 2,
    bytes: 2_000,
    missingIds: [],
    parts: [{ number: 1, bytes: 2_000, images: [{ id: ID(1), bytes: 1_000 }, { id: ID(2), bytes: 1_000 }] }],
    imageAllowance: { left: 200, fullExportFrom: "2027-01-20", cap: 200, today: "2027-01-20", week: [] },
    dataBudget: budget(),
    ...change,
  };
}

const ready = (value: ExportPlan) => renderToStaticMarkup(createElement(PlanReady, { plan: value, now: NOW, onStart() {} }));
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

function body(state: ExportState, parts: number): string {
  return renderToStaticMarkup(
    createElement(Body, {
      state,
      parts,
      wide: false,
      now: NOW,
      headingRef: createRef<HTMLHeadingElement>(),
      saveRef: createRef<HTMLButtonElement>(),
      buildRef: createRef<HTMLButtonElement>(),
      countAgainRef: createRef<HTMLButtonElement>(),
      run: {} as ExportRun,
      onCountAgain() {},
      onSave() {},
      onBuild() {},
      onCancel() {},
      onDone() {},
    }),
  );
}

describe("before starting, with the allowance reached (10a)", () => {
  it("offers only the export without images, with the notice in place of the parts line and Start export", () => {
    const markup = ready(plan({ dataBudget: budget({ usedBytes: 302_000_000, reached: true }) }));
    const words = text(markup);
    expect(words).toMatch(new RegExp(`Images can be exported again from ${TIME.source}`));
    expect(words).toContain("Each account has an image allowance of 300 MB a month for loading and reading images, and yours is reached. Your items, notes and links can be exported now.");
    expect(words).toContain("Export without images");
    expect(words).toContain("Your items, notes and links, in one file. Images aren't included, so this doesn't use your image allowance.");
    expect(words).not.toContain("Start export");
    expect(words).not.toContain("Weekly");
    // Never the early warning beside it.
    expect(words).not.toContain("left this month");
    expect(markup).toContain("text-pending");
    expect(markup).not.toContain("text-danger");
  });

  it("shows whichever of the weekly limit and the allowance ends later, never both", () => {
    const reached = budget({ reached: true });
    // The weekly limit ends on 22 January, before the allowance.
    const sooner = plan({ images: 2, dataBudget: reached, imageAllowance: { left: 1, fullExportFrom: "2027-01-22", cap: 200, today: "2027-01-20", week: [] } });
    expect(imagesHeld(sooner, NOW)?.kind).toBe("allowance");
    expect(text(ready(sooner))).not.toContain("You can export up to");
    // The weekly limit ends on 30 January, after it.
    const later = plan({ images: 2, dataBudget: reached, imageAllowance: { left: 1, fullExportFrom: "2027-01-30", cap: 200, today: "2027-01-20", week: [] } });
    expect(imagesHeld(later, NOW)?.kind).toBe("weekly");
    const words = text(ready(later));
    expect(words).toContain("You can export up to 200 images in 7 days");
    expect(words).not.toContain("image allowance of");
    // Pictures don't keep loading while the allowance is reached, so line 2 doesn't say they do.
    expect(words).toContain("You can export up to 200 images in 7 days. 1 is left this week, and your library has 2.");
    expect(words).not.toContain("keep loading");
    const many = plan({ images: 300, dataBudget: reached, imageAllowance: { left: 150, fullExportFrom: "2027-01-30", cap: 200, today: "2027-01-20", week: [] } });
    expect(text(ready(many))).toContain("You can export up to 200 images in 7 days. 150 are left this week, and your library has 300.");
    // With the allowance not reached, the weekly notice keeps its reason.
    const weeklyOnly = plan({ images: 300, imageAllowance: { left: 150, fullExportFrom: "2027-01-30", cap: 200, today: "2027-01-20", week: [] } });
    expect(text(ready(weeklyOnly))).toContain(
      "You can export up to 200 images in 7 days, so pictures keep loading in the app for the rest of the month. 150 are left this week, and your library has 300.",
    );
    // Images not exported here at all, or never within a week: the weekly words stand.
    expect(imagesHeld(plan({ dataBudget: reached, imageAllowance: { left: 0, fullExportFrom: null, cap: 0, today: "2027-01-20", week: [] } }), NOW)?.kind).toBe("weekly");
    expect(imagesHeld(plan({ dataBudget: reached, imageAllowance: { left: 1, fullExportFrom: null, cap: 200, today: "2027-01-20", week: [] } }), NOW)?.kind).toBe("weekly");
  });

  it("says nothing about the allowance for a plan with no images, or when it is not known", () => {
    const empty = plan({ images: 0, bytes: 0, parts: [{ number: 1, bytes: 0, images: [] }], dataBudget: budget({ reached: true }) });
    expect(imagesHeld(empty, NOW)).toBeNull();
    expect(text(ready(empty))).not.toContain("allowance");
    expect(text(ready(plan({ dataBudget: null })))).not.toContain("allowance");
    expect(text(ready(plan({ dataBudget: undefined })))).toContain("Start export");
  });
});

describe("before starting, when the images may not fit (10b)", () => {
  // Two images of 22,000,000 bytes as the route sends them: 84 units of 256 KiB each.
  const big = plan({
    parts: [{ number: 1, bytes: 44_000_058, images: [{ id: ID(1), bytes: 22_000_029 }, { id: ID(2), bytes: 22_000_029 }] }],
    dataBudget: budget({ usedBytes: 270_000_000 }),
  });

  it("counts each image as the route will, opened and in whole 256 KiB units", () => {
    expect(allowanceNeeded(big)).toBe(2 * 84 * 262_144);
    expect(allowanceNeeded(plan())).toBe(2 * 262_144);
  });

  it("says so word for word, as Start export's description, and keeps Start export", () => {
    const markup = ready(big);
    expect(text(markup)).toContain(
      "Your image allowance has about 30 MB left this month, and the images in this export need about 44 MB. If it runs out, the export finishes without the rest of the images.",
    );
    expect(markup).toMatch(/<p id="export-may-not-fit" data-fade-in="true" class="flex items-start gap-2 text-meta text-muted mt-3">/);
    expect(markup).toMatch(/aria-describedby="export-may-not-fit"[^>]*>.*Start export/);
  });

  it("says nothing when they fit, and Start export has no description", () => {
    const markup = ready(plan());
    expect(markup).not.toContain("export-may-not-fit");
    expect(markup).not.toContain("aria-describedby");
  });
});

describe("ended part-way by the allowance (10c)", () => {
  const base = { plan: plan({ images: 3_000, parts: [1, 2, 3, 4, 5].map((number) => ({ number, bytes: 1, images: [] })) }), withImages: true };
  const ended = { resetsAt: RESETS, notExported: 1_770, firstFile: "tuckaway-export-2026-12-06-part-1-of-5.zip" };
  const partReady = (failed: number): ExportState => ({
    ...base,
    phase: "part_ready",
    part: 2,
    sent: { parts: 1, images: 600, failed: 0, notClean: 0, bytes: 0, unreadable: 0 },
    ended,
    file: { url: "blob:x", name: "tuckaway-export-2026-12-06-part-2-of-5.zip", bytes: 1_000 },
    counts: { images: 610, imagesTotal: 900, bytes: 0, bytesTotal: 0, failed },
    failedIds: Array.from({ length: failed }, (_, n) => ID(n)),
    notCleanIds: [],
  });

  it("Part ready: the last part, its rows, its line, Save part 2, and no other try even with images that couldn't download", () => {
    const markup = body(partReady(2), 5);
    const words = text(markup);
    expect(words).toContain("Part 2 ready");
    expect(words).toContain("Your export ends with part 2");
    expect(words).toContain("Your image allowance for this month was reached while this part was built. Save it to finish the export.");
    expect(words).toMatch(/Not exported yet 1,770/);
    expect(words).toMatch(
      new RegExp(`1,770 images weren't downloaded because your image allowance for this month is reached. Their items are in the export, marked as missing an image. Images can be exported again from ${TIME.source}: start a new export then.`),
    );
    expect(words).toContain("Save part 2 ");
    expect(words).not.toContain("Save part 2 of 5");
    expect(words).not.toContain("Try the");
    expect(words).toContain("Couldn't download 2");
    expect(words).toContain("2 images couldn't be downloaded. 1,770");
    // "Not exported yet" is a wait, in `foreground` with the pause-circle in `pending`: never `danger`.
    expect(markup).toMatch(/<dt class="[^"]*">Not exported yet<\/dt><dd class="[^"]*text-foreground">1,770<svg[^>]*class="[^"]*text-pending"/);
  });

  it("Part ready of one planned part keeps its heading and says to save it now", () => {
    const one: ExportState = { ...partReady(0), part: 1, plan: plan(), ended: { ...ended, notExported: 1 } } as ExportState;
    const words = text(body(one, 1));
    expect(words).toContain("Your export is ready");
    expect(words).toContain("Save it now. Your image allowance for this month was reached while it was built.");
    expect(words).toContain("1 image wasn't downloaded because your image allowance for this month is reached. Its item is in the export, marked as missing an image.");
    expect(words).toContain("Save export");
  });

  const done = (file: boolean): ExportState => ({
    ...base,
    phase: "done",
    part: 2,
    sent: { parts: 2, images: 1_210, failed: 0, notClean: 0, bytes: 0, unreadable: 0 },
    ended,
    file: file ? { url: "blob:x", name: "tuckaway-export-2026-12-06-part-2-of-5.zip", bytes: 1 } : null,
  });

  it("Done: the files built, the parts not built, the row and the line", () => {
    const markup = body(done(true), 5);
    const words = text(markup);
    expect(words).toContain("12 items and 1,210 images in 2 files, named tuckaway-export-2026-12-06-part-1-of-5.zip and so on. Parts 3 to 5 weren't built.");
    expect(words).toMatch(/Files 2/);
    expect(words).toMatch(/Not exported yet 1,770/);
    expect(words).toContain("Images can be exported again from");
    expect(words).toContain("Save part 2 again");
    expect(markup).not.toContain("text-danger");
  });

  it("Done with one file built names it, and offers nothing to save again when the last part wasn't built", () => {
    const one: ExportState = { ...done(false), sent: { parts: 1, images: 600, failed: 0, notClean: 0, bytes: 0, unreadable: 0 } } as ExportState;
    const words = text(body(one, 5));
    expect(words).toContain("12 items and 600 images in 1 file, tuckaway-export-2026-12-06-part-1-of-5.zip. Parts 2 to 5 weren't built.");
    expect(words).not.toContain("Save part");
    expect(words).not.toContain("Save again");
  });
});
