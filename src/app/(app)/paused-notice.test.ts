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
    expect(html).toContain("Today&#x27;s AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway&#x27;s limit is raised. What you save is kept and read after that, with nothing for you to do.");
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
    expect(draw([], user)).toContain("Save your first item");
  });

  it("counts folded imported images as waiting", () => {
    expect(draw([ready()], user, { importBacklog: BACKLOG })).toContain("Reading is paused");
  });

  it("stays under the box while a search shows its results, whose rows stop spinning too", () => {
    const item = { ...pending(), titleFrom: "link" as const, match: { in: ["title" as const], meaning: false, loose: false } };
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

// USE-56: imports held at 80% of the limit (docs/DESIGN.md, "Big imports
// leave room for new saves", states 10 to 12).
describe("home while imported images wait at 80%", () => {
  const imports: BudgetStatus = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: RESUMES, importPace: { today: 0, perDay: 150, basis: "typical" } };
  const WAITING = { waiting: 292, total: 388, latest: "2026-12-05T11:59:30+00:00" };
  /** The import row: the first row under "Recent". */
  const importRow = (html: string) => html.slice(html.indexOf("Reading 292 imported images"), html.indexOf("</li>", html.indexOf("Reading 292 imported images")));
  const spinners = (html: string) => html.split("animate-spin").length - 1;

  it("says so under the search box, with the rule, today's use, and no estimate", () => {
    const html = draw([pending()], imports, { importBacklog: WAITING });
    expect(html).toContain("Reading imported images is paused</p>");
    expect(html).toContain(
      "Imported images are read up to 80% of your daily AI limit, so what you save is still read. Today&#x27;s AI use: $0.24 of your $0.30. The pause can end sooner if this Tuckaway&#x27;s limit is raised. They&#x27;re read after that, with nothing for you to do.",
    );
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf("Reading imported images is paused"));
    expect(html.indexOf("Reading imported images is paused")).toBeLessThan(html.indexOf(">Recent<"));
    const notice = html.slice(html.indexOf("mt-4 mb-5"), html.indexOf(">Recent<"));
    expect(notice).not.toMatch(/may take|midnight|UTC|\d:\d\d|text-danger/);
  });

  it("stops only the import row's spinner: every other waiting row is still read", () => {
    const paused = draw([pending(), pending()], imports, { importBacklog: WAITING });
    expect(importRow(paused)).not.toContain("animate-spin");
    expect(spinners(paused)).toBe(2);
    expect(spinners(draw([pending(), pending()], null, { importBacklog: WAITING }))).toBe(3);
  });

  it("is not shown, and nothing stops, while only other items wait", () => {
    const html = draw([pending()], imports);
    expect(html).not.toContain("Reading imported images is paused");
    expect(html).not.toContain("Reading is paused");
    expect(spinners(html)).toBe(1);
  });

  it("goes once its time has passed, and the import row's spinner comes back", () => {
    const html = draw([pending()], { ...imports, resumesAt: "2026-12-05T11:00:00.000Z" }, { importBacklog: WAITING });
    expect(html).not.toContain("Reading imported images is paused");
    expect(importRow(html)).toContain("animate-spin");
  });

  it("gives the import row a third line with the estimate for its waiting count, in muted with no full stop", () => {
    const html = draw([ready()], imports, { importBacklog: WAITING });
    expect(importRow(html)).toContain('<p class="mt-1 text-meta text-muted">The rest may take about 2\u00a0days</p>');
    // With room today for all of them, or with no pace, there is no line 3.
    expect(importRow(draw([ready()], { ...imports, paused: null, resumesAt: null, importPace: { today: 300, perDay: 150, basis: "own" } }, { importBacklog: WAITING }))).not.toContain("may take");
    expect(importRow(draw([ready()], { ...imports, importPace: null }, { importBacklog: WAITING }))).not.toContain("may take");
    expect(importRow(draw([ready()], null, { importBacklog: WAITING }))).not.toContain("may take");
  });

  it("keeps the still clock on the import row under every other pause, with the estimate under the user's own", () => {
    const user: BudgetStatus = { ...imports, spentUsd: 0.3, paused: "user" };
    const html = draw([pending()], user, { importBacklog: WAITING });
    expect(html).not.toContain("animate-spin");
    expect(importRow(html)).toContain("The rest may take about 2\u00a0days");
  });
});

// USE-100: the whole app's ceiling (docs/DESIGN.md, "Limits", section 5).
describe("home while reading is paused for everyone", () => {
  const app: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app", resumesAt: RESUMES };
  const appImports: BudgetStatus = { spentUsd: 0.02, ceilingUsd: 0.1, paused: "app_imports", resumesAt: RESUMES };
  const WAITING = { waiting: 292, total: 388, latest: "2026-12-05T11:59:30+00:00" };
  const LINE2 =
    "Everyone using this Tuckaway shares one daily AI limit, and it has been reached. The pause can end sooner if that limit is raised. What you save is kept and read after that, with nothing for you to do.";

  it("says so under the search box with nothing waiting too, with no amount, and stops every spinner", () => {
    for (const items of [[pending()], [ready()]]) {
      const html = draw(items, app);
      // The server's render stops before the time; the browser adds it.
      expect(html).toContain("Reading is paused for everyone</p>");
      expect(html).toContain(LINE2);
      expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf("Reading is paused for everyone"));
      expect(html.indexOf("Reading is paused for everyone")).toBeLessThan(html.indexOf(">Recent<"));
      expect(html.slice(html.indexOf("mt-4 mb-5"), html.indexOf(">Recent<"))).not.toMatch(/\$|midnight|UTC|\d:\d\d|text-danger/);
      expect(html).not.toContain("animate-spin");
    }
  });

  it("is not shown in the empty state", () => {
    expect(draw([], app)).not.toContain("Reading is paused");
  });

  it("holds imported images back at the app's 80% only while they wait, and stops only the import row's spinner", () => {
    const html = draw([pending()], appImports, { importBacklog: WAITING });
    expect(html).toContain("Reading imported images is paused for everyone</p>");
    expect(html).toContain(
      "When this Tuckaway&#x27;s shared daily AI limit is nearly reached, imported images wait so that what everyone saves is still read. The pause can end sooner if that limit is raised. They&#x27;re read after that, with nothing for you to do.",
    );
    expect(html.split("animate-spin").length - 1).toBe(1);
    const others = draw([pending()], appImports);
    expect(others).not.toContain("Reading imported images is paused");
    expect(others).toContain("animate-spin");
  });

  it("for the AI Gateway's own budget: paused for everyone, with no time and not the credit words", () => {
    const html = draw([ready()], { ...app, resumesAt: null });
    expect(html).toContain("Reading is paused for everyone</p>");
    expect(html).toContain("This Tuckaway&#x27;s daily AI limit has been reached. What you save is kept and read once it resets, with nothing for you to do.");
    expect(html).not.toContain("credit");
  });
});
