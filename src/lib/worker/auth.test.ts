import { describe, expect, it } from "vitest";

import { isAuthorizedWorkerRequest } from "./auth";

const SECRET = "s".repeat(40);
const URL = "http://localhost:3000/api/worker/run";

const request = (method: string, authorization?: string) =>
  new Request(URL, { method, headers: authorization === undefined ? {} : { authorization } });

describe.each(["GET", "POST"])("the worker secret check (%s)", (method) => {
  // Without this, every refusal below would pass against a check that refuses everyone.
  it("accepts the right secret", () => {
    expect(isAuthorizedWorkerRequest(request(method, `Bearer ${SECRET}`), { CRON_SECRET: SECRET })).toBe(true);
  });

  it.each([
    ["no header", undefined],
    ["an empty header", ""],
    ["a wrong secret of the same length", `Bearer ${"x".repeat(40)}`],
    ["a wrong secret of another length", "Bearer short"],
    ["a prefix of the secret", `Bearer ${SECRET.slice(0, 39)}`],
    ["the secret with extra characters", `Bearer ${SECRET}x`],
    ["the secret without the scheme", SECRET],
    ["another scheme", `Basic ${SECRET}`],
    ["a lowercase scheme", `bearer ${SECRET}`],
    ["an empty token", "Bearer "],
  ])("refuses %s", (_name, authorization) => {
    expect(isAuthorizedWorkerRequest(request(method, authorization), { CRON_SECRET: SECRET })).toBe(false);
  });

  it("refuses everything when no secret is configured", () => {
    expect(isAuthorizedWorkerRequest(request(method, "Bearer "), {})).toBe(false);
    expect(isAuthorizedWorkerRequest(request(method, "Bearer undefined"), {})).toBe(false);
    expect(isAuthorizedWorkerRequest(request(method, "Bearer "), { CRON_SECRET: "" })).toBe(false);
  });

  it("refuses everything when the configured secret is shorter than 32 characters", () => {
    const short = "a".repeat(31);
    expect(isAuthorizedWorkerRequest(request(method, `Bearer ${short}`), { CRON_SECRET: short })).toBe(false);
    const enough = "a".repeat(32);
    expect(isAuthorizedWorkerRequest(request(method, `Bearer ${enough}`), { CRON_SECRET: enough })).toBe(true);
  });
});
