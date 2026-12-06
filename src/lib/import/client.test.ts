import { describe, expect, it } from "vitest";

import { checkImport } from "./client";

const OWNER = "11111111-1111-4111-8111-111111111111";
const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";

const answering = (body: unknown, status = 200) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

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
    expect(result).toEqual({ ok: true, counts, budget: null, skipAi: expected });
  });

  it("is a failure, with no choice, when the counts cannot be read", async () => {
    expect(await checkImport(answering({ pending: -1, ready: 0, failed: 0, skipAi: true }), IMPORT, OWNER)).toEqual({ ok: false, error: "failed" });
    expect(await checkImport(answering({ error: "unauthorized" }, 401), IMPORT, OWNER)).toEqual({ ok: false, error: "signed_out" });
  });
});
