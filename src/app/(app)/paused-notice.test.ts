import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BudgetStatus } from "@/lib/budget/status";
import { toListItem, type ItemSource, type ListItem } from "@/lib/items/summary";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";
import { searchReducer, startSearch, type SearchAction } from "@/lib/search/state";

import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

// Home while a daily AI ceiling holds reading back (USE-38, docs/DESIGN.md,
// "AI spending ceiling"). Rendered as the server renders it.

const NOW = Date.parse("2026-12-05T12:00:00Z");
const ALICE = "11111111-1111-4111-8111-111111111111";
const RESUMES = "2026-12-06T00:00:00.000Z";
const user: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: RESUMES };
const BACKLOG = { waiting: 3, total: 3, latest: "2026-12-05T11:59:30+00:00" };

function source(change: Partial<ItemSource>): ItemSource {
  return {
    id: crypto.randomUUID(),
    kind: "link",
    status: "ready",
    sourceUrl: "https://example.com/",
    note: null,
    skipAi: false,
    createdAt: "2026-12-05T11:00:00+00:00",
    title: null,
    ...change,
  };
}

const pending = () => toListItem(source({ status: "pending" }));
const ready = () => toListItem(source({}));

function draw(items: ListItem[], budget: BudgetStatus | null, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(SaveProvider, { initial: INITIAL_SAVE_STATE }, createElement(ItemList, { owner: ALICE, initial: { items, nextCursor: null }, serverNow: NOW, budget, ...extra })),
  );
}

describe("home's paused notice", () => {
  it("sits between the search box and Recent, with the owner's own use, and leaves the time to the browser", () => {
    const html = draw([pending()], user);
    expect(html).toContain("Reading is paused</p>");
    expect(html).toContain("Today&#x27;s AI use: $0.30 of your $0.30 daily limit. What you save is kept and read after that, with nothing for you to do.");
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf("Reading is paused"));
    expect(html.indexOf("Reading is paused")).toBeLessThan(html.indexOf(">Recent<"));
    // Never in UTC and never "midnight": the server's render has no time at all.
    expect(html.slice(html.indexOf("mt-4 mb-5"), html.indexOf(">Recent<"))).not.toMatch(/midnight|UTC|\d:\d\d/);
  });

  it("stops every spinner while paused, the import row's too", () => {
    expect(draw([pending(), pending()], user, { importBacklog: BACKLOG })).not.toContain("animate-spin");
    expect(draw([pending()], null)).toContain("animate-spin");
  });

  it("is not a live region and has nothing to press", () => {
    const html = draw([pending()], user);
    const start = html.indexOf("mt-4 mb-5");
    // The search status region that follows it; the deleted line (USE-45) has its own before it.
    const notice = html.slice(start, html.indexOf("<p role=\"status\"", start));
    expect(notice).toContain("Reading is paused");
    expect(notice).not.toMatch(/role="(status|alert)"|aria-live|<button|<a /);
  });

  it("says the AI credit has run out, with no amount, to a user with nothing waiting too, and stops the spinners", () => {
    const credit: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.3, paused: "credit", resumesAt: null };
    for (const items of [[pending()], [ready()]]) {
      const html = draw(items, credit);
      expect(html).toContain("Reading is paused: this Tuckaway&#x27;s AI credit has run out.</p>");
      expect(html).toContain("What you save is kept and read once credit is added.");
      expect(html).not.toContain("$0.02");
      expect(html).not.toContain("animate-spin");
    }
  });

  it("says reading is off when the limit is $0", () => {
    const html = draw([pending()], { spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null });
    expect(html).toContain("Reading is turned off");
    expect(html).toContain("This Tuckaway&#x27;s daily AI limit is $0");
  });

  it("is not shown with nothing waiting, once the pause has ended, or with no status", () => {
    expect(draw([ready()], user)).not.toContain("Reading is paused");
    expect(draw([pending()], { ...user, resumesAt: "2026-12-05T11:00:00.000Z" })).not.toContain("Reading is paused");
    expect(draw([pending()], null)).not.toContain("Reading is paused");
    expect(draw([], user)).toContain("Nothing saved yet");
  });

  it("counts folded imported images as waiting", () => {
    expect(draw([ready()], user, { importBacklog: BACKLOG })).toContain("Reading is paused");
  });

  it("stays under the box while a search shows its results, whose rows stop spinning too", () => {
    const item = { ...pending(), titleFrom: "link" as const, match: { in: ["title" as const], meaning: false } };
    let search = startSearch(ALICE);
    const actions = [
      { type: "type", text: "pricing" },
      { type: "start", query: "pricing" },
      { type: "settle", query: "pricing", outcome: { items: [item], more: false } },
    ] as SearchAction[];
    for (const action of actions) search = searchReducer(search, action);
    const html = draw([pending()], user, { search });
    expect(html).toContain("Reading is paused");
    expect(html).not.toContain(">Recent<");
    expect(html).not.toContain("animate-spin");
  });
});
