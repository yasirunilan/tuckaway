import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { offersTryAgain, READ_FAILURES, toReadFailure } from "./read-failure";

describe("the read failure values (USE-207)", () => {
  it("are the five the database's check allows", () => {
    expect(READ_FAILURES).toEqual(["refused", "not_found", "not_a_page", "cannot", "unreachable"]);
    const migration = readFileSync(fileURLToPath(new URL("../../../supabase/migrations/20261220130000_read_failure.sql", import.meta.url)), "utf8");
    expect(migration).toContain(`check (read_failure in (${READ_FAILURES.map((value) => `'${value}'`).join(", ")}))`);
  });

  it.each(READ_FAILURES)("reads %s as itself", (value) => {
    expect(toReadFailure(value)).toBe(value);
  });

  it.each([null, undefined, "", "Refused", "refused ", "http_refused", "timeout", "unknown", 1, true, {}, ["refused"]])(
    "reads %j as none, so the page offers Try again and the database decides",
    (value) => {
      expect(toReadFailure(value)).toBeNull();
    },
  );

  it("offers Try again only when the site didn't answer or the reason is not known", () => {
    expect(offersTryAgain(null)).toBe(true);
    expect(offersTryAgain("unreachable")).toBe(true);
    for (const value of ["refused", "not_found", "not_a_page", "cannot"] as const) expect(offersTryAgain(value)).toBe(false);
  });

  it("imports nothing, so the page can use it", () => {
    const source = readFileSync(fileURLToPath(new URL("./read-failure.ts", import.meta.url)), "utf8");
    expect(source).not.toMatch(/^import /m);
  });
});
