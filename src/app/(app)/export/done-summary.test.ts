import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ExportPlan } from "@/lib/export/client";
import type { ExportState } from "@/lib/export/run";

import { DoneSummary } from "./export-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, back() {}, replace() {} }) }));

// The export's Done screen, its summary rows and the lines under them, for
// items that can't be shown (USE-136; docs/DESIGN.md "This item can't be read
// (USE-136)", section 3). They are counted in "Items", since each is in
// items.json, so they get one muted line and no row of their own: a red row
// would make a finished export read as a failure.

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const plan: ExportPlan = {
  asOf: "2026-12-11T09:00:00.000Z",
  items: 12,
  images: 2,
  bytes: 0,
  missingIds: [],
  parts: [{ number: 1, bytes: 0, images: [] }],
  imageAllowance: { left: 200, fullExportFrom: null, cap: 200, today: "2026-12-11", week: [] },
};

type Done = Extract<ExportState, { phase: "done" }>;

function done(change: { unreadable?: number; failed?: number; missing?: number; withImages?: boolean } = {}): Done {
  return {
    phase: "done",
    plan: { ...plan, missingIds: Array.from({ length: change.missing ?? 0 }, () => ID) },
    withImages: change.withImages ?? true,
    part: 1,
    sent: { parts: 1, images: 2, failed: change.failed ?? 0, notClean: 0, bytes: 0, unreadable: change.unreadable ?? 0 },
    file: { url: "blob:x", name: "tuckaway-export-2026-12-11-part-1-of-1.zip", bytes: 1 },
  };
}

const html = (state: Done) => renderToStaticMarkup(createElement(DoneSummary, { state, parts: 1 }));
/** The labels of the summary rows, in order. */
const labels = (markup: string) => [...markup.matchAll(/<dt class="[^"]*">([^<]*)<\/dt>/g)].map((match) => match[1]);
/** A line under the rows: the 16px error icon, an 8px gap, `meta` and `muted`, `space` below what is above it. */
const line = (space: "mt-2" | "mt-3") =>
  new RegExp(`<p data-fade-in="true" class="flex items-start gap-2 text-meta text-muted ${space}"><span class="flex min-h-\\[1lh\\] shrink-0 items-center"><svg width="16" height="16"[^>]*><circle cx="10" cy="10" r="7.25"></circle><path d="M10 6.5v4"></path>`);

const SEVERAL = "2 items can&#x27;t be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for them. In items.json they&#x27;re marked as unreadable.";
const ONE = "1 item can&#x27;t be shown in Tuckaway, so the export has no link, note, title, summary, tags or read text for it. In items.json it&#x27;s marked as unreadable.";

describe("Done's summary for items that can't be shown (USE-136)", () => {
  it.each([true, false])("adds no row, only the line, 12px below the rows (with images: %s)", (withImages) => {
    const markup = html(done({ unreadable: 2, withImages }));
    expect(labels(markup)).toEqual(withImages ? ["Items", "Images", "Files"] : ["Items", "Files"]);
    expect(markup).not.toContain("text-danger");
    expect(markup).toMatch(line("mt-3"));
    expect(markup).toContain(`<span>${SEVERAL}</span></p>`);
  });

  it("says it for one item, 8px below the images' line when that shows", () => {
    const markup = html(done({ unreadable: 1, failed: 1 }));
    expect(labels(markup)).toEqual(["Items", "Images", "Files", "Images not included"]);
    const images = markup.indexOf("1 image couldn&#x27;t be included");
    const items = markup.indexOf(ONE);
    expect(images).toBeGreaterThan(-1);
    expect(items).toBeGreaterThan(images);
    expect(markup).toMatch(line("mt-2"));
  });

  it("says nothing of them when there are none", () => {
    const markup = html(done());
    expect(labels(markup)).toEqual(["Items", "Images", "Files"]);
    expect(markup).not.toContain("can&#x27;t be shown");
    expect(markup).not.toMatch(/<p[ >]/);
  });
});
