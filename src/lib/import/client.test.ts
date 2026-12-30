import { describe, expect, it } from "vitest";

import { sessionBusyResponse } from "@/lib/auth/session-busy";

import { checkImport, createImport } from "./client";

const OWNER = "11111111-1111-4111-8111-111111111111";
const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";

const answering = (body: unknown, status = 200) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("createImport", () => {
  const start = (response: () => Response | Promise<Response>) => createImport(async () => response(), IMPORT, undefined, OWNER);

  it("reads the batch's choice as the server fixed it", async () => {
    expect(await start(() => Response.json({ id: IMPORT, skipAi: true }, { status: 201 }))).toEqual({ ok: true, skipAi: true });
  });

  // USE-395: trying again at once can't help, so the page has other words for it.
  it.each([
    ["too many started", 429, { error: "import_limit" }, "import_limit"],
    ["another 429", 429, { error: "slow_down" }, "failed"],
    ["the code with another status", 500, { error: "import_limit" }, "failed"],
    ["a 429 that isn't the app's", 429, null, "failed"],
    ["another account's session", 409, { error: "account_changed" }, "account_changed"],
    ["a taken id", 409, { error: "id_conflict" }, "failed"],
    ["no session", 401, { error: "unauthorized" }, "signed_out"],
  ])("reads %s: %s %j", async (_name, status, body, error) => {
    expect(await start(() => Response.json(body, { status }))).toEqual({ ok: false, error });
  });

  it("reads the busy answer, a reply that isn't JSON and no reply", async () => {
    expect(await start(() => sessionBusyResponse())).toEqual({ ok: false, error: "session_busy" });
    expect(await start(() => new Response("<html>", { status: 429 }))).toEqual({ ok: false, error: "failed" });
    expect(await start(() => Promise.reject(new TypeError("offline")))).toEqual({ ok: false, error: "failed" });
  });
});

describe("checkImport", () => {
  const counts = { pending: 0, ready: 3, failed: 1 };

  // USE-54: the batch's "don't analyze" as it is now.
  it.each([
    [true, true],
    [false, false],
    [null, null],
    ["yes", null],
    [undefined, null],
  ])("reads the batch's choice %s as %s, and the counts either way", async (skipAi, expected) => {
    const result = await checkImport(answering({ ...counts, budget: null, skipAi }), IMPORT, OWNER);
    expect(result).toEqual({ ok: true, counts, budget: null, importsWaiting: null, skipAi: expected, dataBudget: null });
  });

  // USE-166: the image allowance, while items wait, only when it is well formed.
  it("reads the image allowance, and nothing that is not one", async () => {
    const allowance = { usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true };
    const read = await checkImport(answering({ ...counts, budget: null, dataBudget: allowance }), IMPORT, OWNER);
    expect(read.ok && read.dataBudget).toEqual(allowance);
    for (const odd of [{ ...allowance, reached: 1 }, { ...allowance, usedBytes: -1 }, "reached", null]) {
      const result = await checkImport(answering({ ...counts, budget: null, dataBudget: odd }), IMPORT, OWNER);
      expect(result.ok && result.dataBudget, JSON.stringify(odd)).toBeNull();
    }
  });

  // USE-56: every imported image still waiting, for the Reading block's estimate.
  it.each([
    [292, 292],
    [0, 0],
    [null, null],
    [undefined, null],
    [-1, null],
    [2.5, null],
    ["292", null],
    [Number.MAX_SAFE_INTEGER + 2, null],
  ])("reads importsWaiting %s as %s", async (importsWaiting, expected) => {
    const result = await checkImport(answering({ ...counts, pending: 3, budget: null, importsWaiting, skipAi: false }), IMPORT, OWNER);
    expect(result).toMatchObject({ ok: true, importsWaiting: expected });
  });

  it("reads the import pace inside budget, and drops a budget whose pace is not whole numbers of images", async () => {
    const budget = { spentUsd: 0.24, ceilingUsd: 0.3, paused: "imports", resumesAt: "2026-12-08T00:00:00.000Z", importPace: { today: 0, perDay: 150, basis: "own" } };
    expect(await checkImport(answering({ ...counts, budget, importsWaiting: 292, skipAi: false }), IMPORT, OWNER)).toMatchObject({ ok: true, budget });
    const wrong = { ...budget, importPace: { today: 0, perDay: 0.5, basis: "own" } };
    expect(await checkImport(answering({ ...counts, budget: wrong, importsWaiting: 292, skipAi: false }), IMPORT, OWNER)).toMatchObject({ ok: true, budget: null });
  });

  it("is a failure, with no choice, when the counts cannot be read", async () => {
    expect(await checkImport(answering({ pending: -1, ready: 0, failed: 0, skipAi: true }), IMPORT, OWNER)).toEqual({ ok: false, error: "failed" });
    expect(await checkImport(answering({ error: "unauthorized" }, 401), IMPORT, OWNER)).toEqual({ ok: false, error: "signed_out" });
  });
});
