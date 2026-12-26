import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BudgetStatus } from "@/lib/budget/status";
import type { DataBudget } from "@/lib/limits/data-budget";

import { defaultLocale } from "../../../../tests/default-locale";

import { SaveProvider } from "../save-provider";
import { pauseSaid, Reading } from "./batch-view";
import { ImportScreen } from "./import-screen";
import { allowanceHold, StartNoteLine } from "./parts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// The screenshot import while the account's image allowance is reached
// (USE-166; docs/DESIGN.md, "Image allowance (USE-166)", section 9). Uploads
// carry on; analyzed images wait to be read until it starts again. It ranks
// after "off" and "credit", and before every daily pause.

const ALICE = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2027-01-20T12:00:00Z");
const RESETS = "2027-01-24T00:00:00.000Z";
// A time in the browser's own zone, "on 23 January" or "on 24 January" depending on it.
const TIME = String.raw`\d{1,2}:\d{2}(?: ?[AaPp]\.?[Mm]\.?)? on 2[34] January`;
const reached: DataBudget = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: RESETS, reached: true };
const user: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2027-01-21T00:00:00.000Z" };
const DEFINITION = "Each account has an image allowance of 300\u00a0MB a month for loading and reading images, and yours is reached.";

describe("which pause the import shows", () => {
  // The pause is said in the browser, in its own clock style: a browser in en-GB.
  defaultLocale("en-GB");

  it("is the allowance after off and credit, and before every other pause", () => {
    expect(allowanceHold(reached, null, NOW)).toBe(reached);
    for (const paused of ["app", "user", "app_imports", "imports"] as const) expect(allowanceHold(reached, paused, NOW)).toBe(reached);
    for (const paused of ["off", "credit"] as const) expect(allowanceHold(reached, paused, NOW)).toBeNull();
  });

  it("is nothing when the server says it isn't reached, it can't be read, or its time has passed", () => {
    expect(allowanceHold({ ...reached, reached: false }, null, NOW)).toBeNull();
    expect(allowanceHold(null, null, NOW)).toBeNull();
    expect(allowanceHold(reached, null, Date.parse(RESETS) + 1)).toBeNull();
  });

  it("says one pause a visit, the allowance's when it ranks first", () => {
    expect(pauseSaid(user, reached, NOW)).toMatch(new RegExp(`^Reading images paused until ${TIME}\\.$`));
    expect(pauseSaid(null, reached, NOW)).toMatch(/^Reading images paused until /);
    expect(pauseSaid({ ...user, paused: "credit", resumesAt: null }, reached, NOW)).toBe("Reading is paused: this Tuckaway's AI credit has run out.");
    expect(pauseSaid(user, null, NOW)).toMatch(/^Reading paused/);
    expect(pauseSaid(null, null, NOW)).toBeNull();
  });
});

describe("the import start page's note about earlier imports", () => {
  const draw = (budget: BudgetStatus | null, dataBudget: DataBudget | null) =>
    renderToStaticMarkup(createElement(SaveProvider, null, createElement(ImportScreen, { owner: ALICE, skipAiByDefault: false, backlogWaiting: 292, budget, dataBudget, serverNow: NOW })));

  it("says reading them is paused, without the time in the server's render, with the pause-circle in place of the spinner", () => {
    const html = draw(user, reached);
    expect(html).toContain("292 imported images are waiting. Reading them is paused.");
    expect(html).not.toContain("still being read");
    expect(html).not.toContain("animate-spin");
    expect(html).not.toContain("Reading is paused.");
  });

  it("leaves the credit's words in place, and is as before when the allowance isn't reached", () => {
    expect(draw({ ...user, paused: "credit", resumesAt: null }, reached)).toContain("Reading is paused: this Tuckaway&#x27;s AI credit has run out.");
    expect(draw(null, { ...reached, reached: false })).toContain("292 imported images are still being read.");
    expect(draw(null, null)).toContain("292 imported images are still being read.");
  });
});

describe("the note before starting", () => {
  // The note follows the images chosen in the browser, in its own clock style: a browser in en-GB.
  defaultLocale("en-GB");

  it("is the allowance's, in the page's Note style: the pause-circle in pending, the words muted", () => {
    const html = renderToStaticMarkup(createElement(StartNoteLine, { note: { icon: "allowance", resetsAt: RESETS, now: NOW }, id: "import-start-note" }));
    expect(html).toMatch(new RegExp(`Your image allowance for this month is reached, so these are imported now and read after ${TIME}\\.`));
    expect(html).toContain('<p id="import-start-note" data-fade-in="true" class="flex items-start gap-2 text-meta text-muted ">');
    expect(html).toMatch(/<svg[^>]*class="[^"]*text-pending"/);
  });
});

describe("the Reading block", () => {
  const reading = { pending: 292, ready: 96, failed: 0 };
  const draw = (allowance: { budgetBytes: number; time: string | null } | null, days: number | null = 2) =>
    renderToStaticMarkup(
      createElement(Reading, { skipAi: false, saved: 388, reading, pause: { budget: user, paused: "user", now: NOW, inBrowser: true }, allowance, days }),
    );

  it("shows the allowance's notice in place of 'Leave this screen open', and in place of a daily pause", () => {
    const html = draw({ budgetBytes: 300_000_000, time: "5:30 on 24 January" });
    expect(html).toContain("Reading images is paused until 5:30 on 24 January</p>");
    expect(html).toContain(`${DEFINITION} The 292 waiting are read after that by themselves, which may take about 2 days. You can close this screen.`);
    expect(html).not.toContain("Leave this screen open");
    expect(html).not.toContain("Today&#x27;s AI use");
    expect(html).not.toContain("text-danger");
  });

  it("leaves the time out in the server's render, and the estimate when there is none", () => {
    const html = draw({ budgetBytes: 300_000_000, time: null }, null);
    expect(html).toContain("Reading images is paused</p>");
    expect(html).toContain("The 292 waiting are read after that by themselves. You can close this screen.");
  });

  it("says it for one waiting image", () => {
    const html = renderToStaticMarkup(
      createElement(Reading, { skipAi: false, saved: 1, reading: { pending: 1, ready: 0, failed: 0 }, pause: null, allowance: { budgetBytes: 300_000_000, time: "5:30 on 24 January" }, days: 1 }),
    );
    expect(html).toContain("The 1 waiting is read after that by itself, which may take about a day. You can close this screen.");
  });

  it("says nothing of it for an import that isn't analyzed", () => {
    const html = renderToStaticMarkup(createElement(Reading, { skipAi: true, saved: 3, reading: null, pause: null, allowance: { budgetBytes: 300_000_000, time: "5:30 on 24 January" } }));
    expect(html).not.toContain("allowance");
  });
});
