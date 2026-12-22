import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// A migration that replaces a function to change one statement copies the
// rest of it from the migration that made it. These hold each such copy to
// its source: with that one change undone, the two are the same code, so
// nothing else the function does changed with it.

const migration = (file: string) => readFileSync(path.join(process.cwd(), "supabase", "migrations", file), "utf8");

/** The function `name`'s definition in `sql`, from `create` to the end of its body. */
function definition(sql: string, name: string): string {
  const start = sql.search(new RegExp(`^create (or replace )?function ${name.replace(".", "\\.")}\\(`, "m"));
  if (start < 0) throw new Error(`No definition of ${name}.`);
  return sql.slice(start, sql.indexOf("\n$$;", start) + 4);
}

/** A definition's code: without comments, with `create or replace` as `create`, and every run of white space as one space. */
function code(definition: string): string {
  return definition
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .replace(/^create or replace function/, "create function")
    .replace(/\s+/g, " ");
}

// USE-203: the removals of old sign-in email records choose their rows once,
// in an array, where they chose them with `in`, which a plan may run again
// for each row.
describe("20261221200000_sign_in_emails_bounded.sql", () => {
  const bounded = migration("20261221200000_sign_in_emails_bounded.sql");
  const once = ["where ctid = any (array(select e.ctid", "for update skip locked));"];
  const perRow = ["where ctid in (select e.ctid", "for update skip locked);"];
  const count = (text: string, part: string) => text.split(part).length - 1;

  it.each([
    ["public.check_capacity", "20261218100000_sign_in_emails_sweep.sql", 1000],
    ["private.count_sign_in_email", "20261216180000_sign_in_emails.sql", 100],
  ])("copies %s from %s, changing only how its removal chooses its rows, at most %i", (name, source, limit) => {
    const copy = code(definition(bounded, name));
    const original = code(definition(migration(source), name));
    for (const part of once) expect(count(copy, part)).toBe(1);
    for (const part of perRow) expect(count(original, part)).toBe(1);
    expect(copy.replace(once[0], perRow[0]).replace(once[1], perRow[1])).toBe(original);
    expect(copy.match(/ limit (\d+) for update skip locked/)?.[1]).toBe(String(limit));
  });

  it("keeps their grants as they were", () => {
    expect(bounded).toContain(
      "revoke all on function public.check_capacity(integer, bigint, bigint, bigint, integer) from public, anon, authenticated, service_role;\n" +
        "grant execute on function public.check_capacity(integer, bigint, bigint, bigint, integer) to service_role;",
    );
    expect(bounded).toContain("revoke all on function private.count_sign_in_email() from public, anon, authenticated, service_role;");
    expect(bounded).not.toMatch(/grant [^;]*count_sign_in_email/);
  });
});
