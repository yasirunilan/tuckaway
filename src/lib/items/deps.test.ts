import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportBacklog } from "@/lib/import/backlog";
import type { DataBudget } from "@/lib/limits/data-budget";

// What home's first page writes to the log. Everything it reads is made up
// here; what it reads from the database is in tests/db/home.test.ts.

const found = vi.hoisted(() => ({
  backlog: null as ImportBacklog | null | undefined,
  dataBudget: null as DataBudget | null,
  /** What was read, in order, and what the count of imported images waits on before it is read. */
  order: [] as string[],
  gate: null as Promise<void> | null,
}));

vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/import/backlog", () => ({
  readImportBacklog: async () => {
    found.order.push("backlog asked");
    await found.gate;
    found.order.push("backlog read");
    return found.backlog;
  },
}));
vi.mock("@/lib/settings/read", () => ({ readSkipAiByDefault: async () => ({ skipAiByDefault: false, updatedAt: null }) }));
vi.mock("@/lib/budget/status", () => ({ readOwnBudgetStatus: async () => null }));
vi.mock("@/lib/limits/data-budget", () => ({ readDataBudget: async () => found.dataBudget }));
vi.mock("./list", async (original) => ({ ...(await original<typeof import("./list")>()), listItems: async () => (found.order.push("rows asked"), { items: [], nextCursor: null }) }));

const { loadFirstPage } = await import("./deps");

describe("home's first page, when the imported images that wait", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  beforeEach(() => log.mockClear());

  it("could not be counted: says so in the log, once, and nothing of whose they are", async () => {
    found.backlog = undefined;
    expect(await loadFirstPage()).toMatchObject({ importBacklog: undefined });
    expect(log.mock.calls).toEqual([['{"source":"items","event":"home","outcome":"import_backlog_unread"}']]);
  });

  it.each([
    ["are none", null],
    ["are some", { waiting: 2, total: 4, latest: "2026-12-05T12:00:00+00:00" }],
  ])("%s: logs nothing", async (_what, backlog) => {
    found.backlog = backlog;
    expect(await loadFirstPage()).toMatchObject({ importBacklog: backlog });
    expect(log).not.toHaveBeenCalled();
  });
});

// Decision 214: Back compares the count with the one home's rows were read
// under, so the count must never be newer than the rows.
describe("home's first page and the imported images that wait", () => {
  it("reads them before the rows, never beside them", async () => {
    found.backlog = null;
    found.order.length = 0;
    let open = () => {};
    found.gate = new Promise((resolve) => (open = resolve));
    const loading = loadFirstPage();
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(found.order).toEqual(["backlog asked"]);
    } finally {
      // Never left shut: the later tests read through it too.
      open();
    }
    await loading;
    expect(found.order).toEqual(["backlog asked", "backlog read", "rows asked"]);
    found.gate = null;
  });
});

describe("home's first page and the image allowance (USE-166)", () => {
  it("carries it as read, and nothing when it could not be read", async () => {
    found.backlog = null;
    found.dataBudget = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
    expect(await loadFirstPage()).toMatchObject({ dataBudget: found.dataBudget, page: { items: [] } });
    found.dataBudget = null;
    expect(await loadFirstPage()).toMatchObject({ dataBudget: null, page: { items: [] } });
  });
});
