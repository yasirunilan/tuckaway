import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

// USE-238: after a migration push, the owner runs the README's trigger check
// on the hosted project and compares its rows with the README's list. A
// trigger missing from the list looks like a failed push, and one on a table
// the check doesn't read is never seen at all. So the list, the check and the
// app's triggers on the sign-in service's tables are held together here, on
// the local stack the migrations built.
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

afterAll(() => sql.end());

const readme = readFileSync(fileURLToPath(new URL("../../README.md", import.meta.url)), "utf8");
const lines = (start: string) => readme.split("\n").filter((line) => line.startsWith(start));
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

describe("the README's hosted trigger check", () => {
  // Under "On a hosted Supabase project": the query, then `-- expect N rows: a, b, …`.
  const checks = lines("select tgname, tgrelid::regclass from pg_trigger ");
  const [query, expectation = ""] = (checks[0] ?? "").split(" -- expect ");
  const [, count, names = ""] = /^(\d+) rows: (.+)$/.exec(expectation) ?? [];
  const listed = names.split(", ");

  it("is one line that says how many rows to expect and names each once", () => {
    expect(checks).toHaveLength(1);
    expect(listed.length).toBeGreaterThan(0);
    expect(Number(count)).toBe(listed.length);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("gives exactly the rows it names", async () => {
    const rows = await sql.begin("read only", (tx) => tx.unsafe(query));
    expect(rows.map((row) => row.tgname as string).sort()).toEqual([...listed].sort());
  });

  // A trigger on a table the check doesn't read, such as auth.mfa_challenges,
  // would be missing from both the check and the list.
  it("names every trigger the app has on the sign-in service's tables", async () => {
    const triggers = await sql`
      select t.tgname as name
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'auth' and not t.tgisinternal`;
    expect(triggers.map((row) => row.name as string).sort()).toEqual([...listed].sort());
  });

  it("names the same rows, in the same order, in first-deployment step 3", () => {
    const steps = lines("3. **Check the migrations took.**");
    expect(steps).toHaveLength(1);
    const [, word = "", second = ""] = /the second (\w+) rows, (.+?); the third/.exec(steps[0]) ?? [];
    expect(NUMBERS.indexOf(word)).toBe(listed.length);
    expect([...second.matchAll(/`([a-z_]+)`/g)].map(([, name]) => name)).toEqual(listed);
  });
});
