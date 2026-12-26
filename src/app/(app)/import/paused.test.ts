import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BudgetStatus } from "@/lib/budget/status";

import { SaveProvider } from "../save-provider";
import { Reading } from "./batch-view";
import { ImportScreen } from "./import-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

// The import start page while a daily AI ceiling holds reading back (USE-38).

const ALICE = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-05T12:00:00Z");
const user: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-06T00:00:00.000Z" };

const draw = (budget: BudgetStatus | null) =>
  renderToStaticMarkup(createElement(SaveProvider, null, createElement(ImportScreen, { owner: ALICE, skipAiByDefault: false, backlogWaiting: 292, budget, serverNow: NOW })));

describe("the import start page's note about earlier imports", () => {
  it("says reading is paused, with the still icon in place of the spinner", () => {
    const html = draw(user);
    expect(html).toContain("292 imported images are waiting. Reading is paused.");
    expect(html).not.toContain("still being read");
    expect(html).not.toContain("animate-spin");
  });

  it("says so when the AI credit has run out, and when reading is off, with the crossed eye for off", () => {
    expect(draw({ ...user, paused: "credit", resumesAt: null })).toContain("292 imported images are waiting. Reading is paused: this Tuckaway&#x27;s AI credit has run out.");
    const offHtml = draw({ spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null });
    // The crossed eye (its slash is the path "m4 16 12-12"), with the icon and the words both in muted, not pending.
    const offNote = offHtml.slice(offHtml.lastIndexOf("<p ", offHtml.indexOf("Reading is turned off")), offHtml.indexOf("Reading is turned off"));
    expect(offNote).toContain("m4 16 12-12");
    expect(offNote).toContain("text-muted");
    expect(offNote).not.toContain("text-pending");
    expect(draw({ spentUsd: 0, ceilingUsd: 0, paused: "off", resumesAt: null })).toContain("292 imported images are waiting. Reading is turned off.");
  });

  it("the Reading block replaces 'Leave this screen open' with the notice while paused, and keeps the counts and the clock", () => {
    const reading = { pending: 292, ready: 96, failed: 0 };
    const paused = renderToStaticMarkup(
      createElement(Reading, { skipAi: false, saved: 388, reading, pause: { budget: user, paused: "user", now: NOW, inBrowser: false } }),
    );
    expect(paused).toContain("Reading is paused</p>");
    expect(paused).toContain("Today&#x27;s AI use: $0.30 of your $0.30 daily limit. The pause can end sooner if this Tuckaway&#x27;s limit is raised. The 292 waiting are read after that by themselves. You can close this screen.");
    expect(paused).not.toContain("Leave this screen open");
    expect(paused).toContain("Waiting");
    expect(paused).not.toContain("text-danger");

    const going = renderToStaticMarkup(createElement(Reading, { skipAi: false, saved: 388, reading, pause: null }));
    expect(going).toContain("Leave this screen open");
    expect(going).not.toContain("Reading is paused");
  });

  it("is as before when nothing is paused, the pause has ended, or the status is unknown", () => {
    for (const budget of [null, { ...user, paused: null, resumesAt: null }, { ...user, resumesAt: "2026-12-05T11:00:00.000Z" }]) {
      expect(draw(budget)).toContain("292 imported images are still being read.");
    }
  });
});
