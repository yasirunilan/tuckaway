import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BudgetStatus } from "@/lib/budget/status";
import { toListItem, type ItemSource, type ListItem } from "@/lib/items/summary";
import type { DataBudget } from "@/lib/limits/data-budget";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import { searchReducer, startSearch, type SearchAction } from "@/lib/search/state";

import { defaultLocale } from "../../../tests/default-locale";

import { AllowanceNotice } from "./allowance-notice";
import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

// Home while the account's image allowance is reached (USE-166,
// docs/DESIGN.md, "Image allowance (USE-166)", sections 1 and 2). Rendered
// as the server renders it, so the time is left to the browser.

const NOW = Date.parse("2027-01-20T12:00:00Z");
const ALICE = "11111111-1111-4111-8111-111111111111";
const reached: DataBudget = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
// The day the reset falls on in the browser's own zone, here the machine's:
// the 24th in UTC and east of it, the 23rd west of it (USE-231).
const RESET_DAY = new Date(reached.resetsAt).getDate();
const open: DataBudget = { ...reached, usedBytes: 120_000_000, reached: false };
const aiPaused: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2027-01-21T00:00:00.000Z" };
const BACKLOG = { waiting: 292, total: 388, latest: "2027-01-20T11:59:30+00:00" };

const LINE1 = "Images are paused</p>";
const LINE2 =
  "Each account has an image allowance of 300\u00a0MB a month for loading and reading images, and yours is reached. Your images are kept and load again then. Saving, notes, links and search work as usual, and new images are read after that, with nothing for you to do.";
// The icons' own marks: the pause-circle's two bars, the image icon's frame, the clock's hands.
const PAUSE = 'd="M8.25 7.5v5M11.75 7.5v5"';
const IMAGE = 'd="m3.5 14 4-3.5 3 2.5 2.5-2 3.5 3"';
const CLOCK = 'd="M10 6v4l2.5 1.5"';

function source(change: Partial<ItemSource>): ItemSource {
  return {
    id: crypto.randomUUID(),
    kind: "link",
    status: "ready",
    sourceUrl: "https://example.com/",
    note: null,
    skipAi: false,
    createdAt: "2027-01-20T11:00:00+00:00",
    title: null,
    ...change,
  };
}

const image = (status: ItemSource["status"] = "ready") => {
  const id = crypto.randomUUID();
  return toListItem(source({ id, kind: "image", sourceUrl: null, status }), `/api/items/${id}/image`);
};
const link = (status: ItemSource["status"] = "ready") => toListItem(source({ status }));
const note = (status: ItemSource["status"] = "ready") => toListItem(source({ kind: "note", sourceUrl: null, note: "a note", status }));

function draw(items: ListItem[], dataBudget: DataBudget | null, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemList, { owner: ALICE, initial: { items, nextCursor: null }, serverNow: NOW, dataBudget, ...extra })),
  );
}

/** The placeholder of the row whose `<li>` holds `marker`. */
function thumbWith(html: string, marker: string): string {
  const row = rowWith(html, marker);
  // The thumbnail only: the row's Delete comes after it (USE-214).
  const end = row.indexOf("<button");
  return row.slice(row.indexOf("size-[64px]"), end === -1 ? undefined : end);
}

/** The markup of the row whose `<li>` holds `marker`. */
function rowWith(html: string, marker: string): string {
  const at = html.indexOf(marker);
  return html.slice(html.lastIndexOf("<li", at), html.indexOf("</li>", at));
}

describe("home's image allowance notice", () => {
  it("sits between the search box and Recent, says what still works, and leaves the time to the browser", () => {
    const html = draw([link()], reached);
    expect(html).toContain(LINE1);
    expect(html).toContain(LINE2);
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf(LINE1));
    expect(html.indexOf(LINE1)).toBeLessThan(html.indexOf(">Recent<"));
    // 16px below the box and 20px above "Recent", in pending with the pause-circle.
    const notice = html.slice(html.indexOf("mt-4 mb-5"), html.indexOf(">Recent<"));
    expect(notice).toContain("Images are paused");
    expect(notice).toContain("text-pending");
    expect(notice).not.toMatch(/midnight|UTC|\d:\d\d|text-danger|billing|egress|used up|quota/);
  });

  it("is not a live region and has nothing to press", () => {
    const html = draw([link()], reached);
    const notice = html.slice(html.indexOf("mt-4 mb-5"), html.indexOf("<p role=\"status\"", html.indexOf("mt-4 mb-5")));
    expect(notice).toContain("Images are paused");
    expect(notice).not.toMatch(/role="(status|alert)"|aria-live|<button|<a /);
  });

  it("is not shown before the allowance is reached, nor when it could not be read", () => {
    expect(draw([image()], open)).not.toContain("Images are paused");
    expect(draw([image()], null)).not.toContain("Images are paused");
    // Only the server's word counts, never the two numbers.
    expect(draw([image()], { ...open, usedBytes: 400_000_000 })).not.toContain("Images are paused");
  });

  it("is not shown in the empty state", () => {
    expect(draw([], reached)).not.toContain("Images are paused");
  });

  it("comes first, with the AI's notice 16px below it and Recent 20px below that", () => {
    const html = draw([image("pending")], reached, { budget: aiPaused });
    const allowance = html.indexOf(LINE1);
    const ai = html.indexOf("Reading is paused</p>");
    expect(allowance).toBeGreaterThan(-1);
    expect(allowance).toBeLessThan(ai);
    expect(ai).toBeLessThan(html.indexOf(">Recent<"));
    // The first has no bottom margin of its own: the second's top margin is the 16px.
    const outer = (at: number) => html.slice(html.lastIndexOf('<div data-fade-in="true" class="flex items-start gap-2', at), at);
    expect(outer(allowance)).toContain('gap-2 mt-4 px-4 md:px-3"');
    expect(outer(ai)).toContain("gap-2 mt-4 mb-5 px-4");
  });

  it("stays under the box while a search shows its results, whose image placeholders show the pause-circle", () => {
    const found = image();
    const item = { ...found, titleFrom: "kind" as const, match: { in: ["note" as const], meaning: false, loose: false } };
    let search = startSearch(ALICE);
    const actions = [
      { type: "type", text: "receipt" },
      { type: "start", query: "receipt" },
      { type: "settle", query: "receipt", outcome: { items: [item], more: false } },
    ] as SearchAction[];
    for (const action of actions) search = searchReducer(search, action);
    const html = draw([link()], reached, { search });
    expect(html).toContain(LINE1);
    expect(html).not.toContain(">Recent<");
    expect(rowWith(html, found.thumbUrl!)).toContain(PAUSE);
  });
});

describe("home's rows while the image allowance is reached", () => {
  it("shows the pause-circle in muted in an image's placeholder, under the picture, which is still asked for", () => {
    const picture = image();
    const row = thumbWith(draw([picture], reached), picture.thumbUrl!);
    expect(row).toContain(PAUSE);
    expect(row).not.toContain(IMAGE);
    expect(row).toContain("bg-sunken text-muted");
    expect(row).toContain(`src="${picture.thumbUrl}"`);
    expect(row).not.toContain("text-danger");
  });

  it("keeps the image icon before it is reached, and a link its site tile always", () => {
    const picture = image();
    expect(thumbWith(draw([picture], open), picture.thumbUrl!)).toContain(IMAGE);
    expect(thumbWith(draw([picture], null), picture.thumbUrl!)).toContain(IMAGE);
    expect(thumbWith(draw([picture], open), picture.thumbUrl!)).not.toContain(PAUSE);
    const html = draw([link()], reached);
    expect(html.slice(html.indexOf(">Recent<"))).not.toContain(PAUSE);
    expect(html).toContain("bg-tile");
  });

  it("stops a waiting image's spinner with the still clock, and leaves links and notes spinning", () => {
    const html = draw([image("pending"), link("pending"), note("pending")], reached);
    const spinners = html.split("animate-spin").length - 1;
    expect(spinners).toBe(2);
    const row = rowWith(html, "Reading this image…");
    expect(row).not.toContain("animate-spin");
    expect(row).toContain(CLOCK);
    expect(row).toContain("Reading this image…");
    expect(rowWith(html, "Reading this page…")).toContain("animate-spin");
    expect(rowWith(html, "Reading this note…")).toContain("animate-spin");
    // Before it is reached every waiting row spins.
    expect(draw([image("pending"), link("pending")], open).split("animate-spin").length - 1).toBe(2);
  });

  it("gives the import row the still clock and no third line", () => {
    const pace: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: "2027-01-21T00:00:00.000Z", importPace: { today: 0, perDay: 150, basis: "typical" } };
    const importRow = (html: string) => rowWith(html, "Reading 292 imported images");
    const held = importRow(draw([link()], reached, { importBacklog: BACKLOG, budget: pace }));
    expect(held).not.toContain("animate-spin");
    expect(held).not.toContain("may take");
    // The same row before the allowance is reached keeps its estimate.
    expect(importRow(draw([link()], open, { importBacklog: BACKLOG, budget: pace }))).toContain("may take");
    expect(importRow(draw([link()], open, { importBacklog: BACKLOG }))).toContain("animate-spin");
  });
});

describe("AllowanceNotice in the browser", () => {
  // The browser's own clock style follows its language: this is a browser in en-GB.
  defaultLocale("en-GB");

  it("gives the time it ends in the browser's own words, never UTC or midnight", () => {
    const html = renderToStaticMarkup(createElement(AllowanceNotice, { dataBudget: reached, now: NOW, inBrowser: true }));
    expect(html).toMatch(new RegExp(`Images are paused until \\d{1,2}[:.]\\d\\d.* on ${RESET_DAY} January</p>`));
    expect(html).not.toMatch(/midnight|UTC/);
  });
});

describe("AllowanceNotice in a browser in en-US", () => {
  defaultLocale("en-US");

  it("gives the same time the US way, as DESIGN's own example does", () => {
    const html = renderToStaticMarkup(createElement(AllowanceNotice, { dataBudget: reached, now: NOW, inBrowser: true }));
    expect(html).toMatch(new RegExp(`Images are paused until \\d{1,2}:\\d\\d\\s[AP]M on January ${RESET_DAY}</p>`));
    expect(html).not.toMatch(/midnight|UTC/);
  });
});
