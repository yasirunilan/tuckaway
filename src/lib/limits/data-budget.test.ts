import { describe, expect, it } from "vitest";

import { DATA_BUDGET_MESSAGE, dataBudgetResponse, parseDataBudget, parseDataBudgetReply, parseDataBudgetRow, readDataBudget } from "./data-budget";
import { allowanceDefinition, allowanceLine, allowanceMb, allowanceValue, countedMb, exportMayNotFit, exportNotDownloadedLine, homeNotice, partsNotBuilt } from "./data-budget-words";

// USE-166: the reader of `data_budget_for_me()`, the image route's 429, and
// the words, word for word from docs/DESIGN.md, "Image allowance (USE-166)".

const NBSP = " ";
const ROW = { used_bytes: 120_500_000, budget_bytes: 300_000_000, resets_at: "2027-01-24T00:00:00+00:00", reached: false };

function client(answer: { data: unknown; error: unknown } | Error, asked: string[] = []) {
  return {
    rpc(name: string, args?: unknown) {
      asked.push(args === undefined ? name : `${name} ${JSON.stringify(args)}`);
      return {
        abortSignal: () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)),
      };
    },
  } as never;
}

describe("the allowance as the database sends it", () => {
  it("is read for the caller with no argument, and parsed into numbers and an ISO time", async () => {
    const asked: string[] = [];
    expect(await readDataBudget(client({ data: [ROW], error: null }, asked))).toEqual({
      usedBytes: 120_500_000,
      budgetBytes: 300_000_000,
      resetsAt: "2027-01-24T00:00:00.000Z",
      reached: false,
    });
    expect(asked).toEqual(["data_budget_for_me"]);
  });

  it("takes a bigint sent as text", () => {
    expect(parseDataBudgetRow({ ...ROW, used_bytes: "302000000" })?.usedBytes).toBe(302_000_000);
  });

  it("is null, never a guess, for an error, no row, a broken row or a failed call", async () => {
    expect(await readDataBudget(client({ data: null, error: { code: "42501" } }))).toBeNull();
    expect(await readDataBudget(client({ data: [], error: null }))).toBeNull();
    expect(await readDataBudget(client(new Error("down")))).toBeNull();
    for (const broken of [{ ...ROW, reached: "yes" }, { ...ROW, used_bytes: -1 }, { ...ROW, budget_bytes: 0 }, { ...ROW, resets_at: "soon" }]) {
      expect(parseDataBudgetRow(broken), JSON.stringify(broken)).toBeNull();
    }
  });

  it("is read back on the client from the app's own JSON, trusting nothing", () => {
    const sent = { usedBytes: 1, budgetBytes: 2, resetsAt: "2027-01-24T00:00:00Z", reached: true };
    expect(parseDataBudget(sent)).toEqual({ ...sent, resetsAt: "2027-01-24T00:00:00.000Z" });
    expect(parseDataBudget({ ...sent, budgetBytes: 0 })).toBeNull();
    expect(parseDataBudget(null)).toBeNull();
  });
});

describe("the image route's reply at the allowance", () => {
  it("is 429 data_budget, never cached, with the wait and the time", async () => {
    const reply = dataBudgetResponse(3600, "2027-01-24T00:00:00.000Z");
    expect(reply.status).toBe(429);
    expect(reply.headers.get("retry-after")).toBe("3600");
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
    const body = await reply.json();
    expect(body).toEqual({ error: "data_budget", message: DATA_BUDGET_MESSAGE, resetsAt: "2027-01-24T00:00:00.000Z" });
    expect(parseDataBudgetReply(body)).toEqual({ resetsAt: "2027-01-24T00:00:00.000Z" });
  });

  it("is told apart from any other body", () => {
    expect(parseDataBudgetReply({ error: "slow_down", retryAfter: 5 })).toBeNull();
    expect(parseDataBudgetReply({ error: "data_budget" })).toBeNull();
  });
});

describe("the words", () => {
  it("write the allowance in whole decimal MB with a no-break space", () => {
    expect(allowanceMb(300_000_000)).toBe(`300${NBSP}MB`);
    expect(countedMb(0)).toBe(`0${NBSP}MB`);
    expect(countedMb(999_999)).toBe(`under 1${NBSP}MB`);
    // Rounded down, and never clamped to the allowance.
    expect(countedMb(120_999_999)).toBe(`120${NBSP}MB`);
    expect(countedMb(302_000_000)).toBe(`302${NBSP}MB`);
  });

  it("give Settings' row value, with 'Reached' only from the server's word", () => {
    expect(allowanceValue(0, 300_000_000, false)).toBe(`0${NBSP}MB of 300${NBSP}MB`);
    expect(allowanceValue(500, 300_000_000, false)).toBe(`Under 1${NBSP}MB of 300${NBSP}MB`);
    expect(allowanceValue(120_500_000, 300_000_000, false)).toBe(`About 120${NBSP}MB of 300${NBSP}MB`);
    expect(allowanceValue(302_000_000, 300_000_000, true)).toBe(`Reached: about 302${NBSP}MB of 300${NBSP}MB`);
    // Over the number but not reached by the server's word: not drawn as reached.
    expect(allowanceValue(300_000_000, 300_000_000, false)).toBe(`About 300${NBSP}MB of 300${NBSP}MB`);
  });

  it("leave the time out of the server's render", () => {
    expect(homeNotice(300_000_000, null).line1).toBe("Images are paused");
    expect(homeNotice(300_000_000, "5:30 on 24 January").line1).toBe("Images are paused until 5:30 on 24 January");
    expect(allowanceLine(null)).not.toContain("starts again");
    expect(allowanceLine("5:30 on 24 January")).toMatch(/ It starts again at 5:30 on 24 January\.$/);
  });

  it("never say egress, data, bandwidth, quota, billing, used up, exceeded or you used", () => {
    const all = [
      allowanceDefinition(300_000_000),
      homeNotice(300_000_000, "5:30").line2,
      allowanceLine("5:30"),
      exportMayNotFit(30_000_000, 44_000_000),
      exportNotDownloadedLine(1770, "5:30"),
    ].join(" ");
    for (const word of [/egress/i, /\bdata\b/i, /bandwidth/i, /quota/i, /billing/i, /used up/i, /exceeded/i, /you used/i]) expect(all).not.toMatch(word);
  });

  it("say 'about' once, and name parts not built", () => {
    expect(exportMayNotFit(30_500_000, 44_100_000)).toBe(
      `Your image allowance has about 30${NBSP}MB left this month, and the images in this export need about 44${NBSP}MB. If it runs out, the export finishes without the rest of the images.`,
    );
    expect(exportMayNotFit(500, 44_100_000)).toMatch(/^Your image allowance has under 1 MB left/);
    expect(partsNotBuilt(2, 5)).toBe("Parts 3 to 5 weren't built.");
    expect(partsNotBuilt(4, 5)).toBe("Part 5 wasn't built.");
    expect(partsNotBuilt(5, 5)).toBe("");
  });
});
