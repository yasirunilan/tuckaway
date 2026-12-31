import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SESSION_HOOK } from "../scripts/hosted-auth.mjs";

// The hook that keeps a session short (USE-409) is a setting of the project,
// and its function comes from a migration. While the setting is on and the
// function is missing or fails, nobody can sign in. So every place that names
// the function names the same one, no later migration may take it away, and
// the README has the setting turned on only after the function is there.
// tests/db/short-session.test.ts runs it in the real sign-in service.

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const readme = read("README.md");
const MIGRATION = "20261224000000_short_session.sql";
const migrations = readdirSync(path.join(root, "supabase", "migrations")).filter((file) => file.endsWith(".sql")).sort();

/** The README's lines from the one that starts with `start` to the next heading or numbered step. */
function passage(start: string): string {
  const lines = readme.split("\n");
  const at = lines.findIndex((line) => line.startsWith(start));
  if (at < 0) throw new Error(`The README has no line that starts with ${start}`);
  const end = lines.findIndex((line, index) => index > at && /^(#+ |\d+\. |\*\*)/.test(line));
  return lines.slice(at, end).join("\n");
}

/** A migration's statements, without its comments, on one line each. */
const statements = (sql: string) => sql.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ").toLowerCase();

/**
 * What in a later migration would take the hook's function away, or the
 * sign-in service's right to run it.
 */
function takesItAway(sql: string): string[] {
  const text = statements(sql);
  const reasons: string[] = [];
  if (/\bshort_session\b/.test(text)) reasons.push("names private.short_session");
  if (/\bdrop schema\b[^;]*\bprivate\b/.test(text) || /\balter schema private\b/.test(text)) reasons.push("drops or renames the schema private");
  if (/\brevoke\b[^;]*\bon schema\b[^;]*\bprivate\b[^;]*\bsupabase_auth_admin\b/.test(text)) reasons.push("takes the sign-in service's right to the schema private");
  if (/\brevoke\b[^;]*\bon all (functions|routines) in schema\b[^;]*\bprivate\b[^;]*\bsupabase_auth_admin\b/.test(text)) reasons.push("takes the sign-in service's right to the functions in private");
  if (/\bdrop owned\b/.test(text)) reasons.push("drops everything a role owns");
  return reasons;
}

describe("the session hook's function", () => {
  it("is made by one migration, for the sign-in service alone, and is the one the script checks for", () => {
    const [, schema, name] = /^pg-functions:\/\/postgres\/([a-z_]+)\/([a-z_]+)$/.exec(SESSION_HOOK)!;
    expect(`${schema}.${name}`).toBe("private.short_session");
    const sql = statements(read(`supabase/migrations/${MIGRATION}`));
    expect(sql).toContain("create function private.short_session(event jsonb) returns jsonb");
    expect(sql).toContain("revoke all on function private.short_session(jsonb) from public, anon, authenticated, service_role;");
    expect(sql).toContain("grant execute on function private.short_session(jsonb) to supabase_auth_admin;");
  });

  // If this fails: while the hook is on, a migration that does this stops
  // every sign-in from the moment it is pushed. Have the owner turn the hook
  // off before the push and on after it, say so in the upgrade note, and only
  // then list the migration here.
  it("is touched by no later migration, and neither is the sign-in service's right to run it", () => {
    const later = migrations.slice(migrations.indexOf(MIGRATION) + 1);
    expect(migrations).toContain(MIGRATION);
    for (const file of later) expect(takesItAway(read(`supabase/migrations/${file}`)), `${file} could stop every sign-in while the session hook is on`).toEqual([]);
  });

  it.each([
    "drop function private.short_session(jsonb);",
    "DROP FUNCTION IF EXISTS private.short_session;",
    "alter function private.short_session(jsonb) rename to session_claims;",
    "revoke all on function private.short_session(jsonb)\n  from supabase_auth_admin;",
    "drop schema private cascade;",
    "alter schema private rename to inner;",
    "revoke usage on schema private from supabase_auth_admin;",
    "revoke all on schema public, private\n  from anon, supabase_auth_admin;",
    "revoke execute on all functions in schema private from public, supabase_auth_admin;",
    "drop owned by postgres;",
  ])("would be found missing: %s", (sql) => {
    expect(takesItAway(`-- A made-up later migration.\n${sql}`)).toHaveLength(1);
  });

  it("isn't found missing for what other migrations do", () => {
    const harmless = "-- As private.short_session does.\ncreate function private.other(event jsonb) returns jsonb language sql as $$ select event $$;\nrevoke all on function private.other(jsonb) from public, anon;\ngrant execute on function private.other(jsonb) to supabase_auth_admin;\nrevoke all on schema private from anon;";
    expect(takesItAway(harmless)).toEqual([]);
  });
});

describe("the README on the session hook", () => {
  const setup = passage("**The session hook** (USE-409).");

  it("lists it among the sign-in settings, to be turned on last, after the check", () => {
    const row = readme.split("\n").filter((line) => line.startsWith("| Customize Access Token (JWT) Claims hook (Hooks) |"));
    expect(row).toHaveLength(1);
    expect(row[0]).toContain("On, type Postgres, schema `private`, function `short_session` (USE-409).");
    expect(row[0]).toContain("**Turn it on last, after the migrations, and only once the ready check below answers `true`:** while it is on and its function is missing or fails, nobody can sign in.");
  });

  it("has the check run before the hook is turned on, and says to leave it off on anything but true", () => {
    const check = setup.indexOf("as ready;");
    expect(check).toBeGreaterThan(0);
    expect(setup.indexOf("Run this ready check in the SQL editor before you turn the hook on:")).toBeLessThan(check);
    expect(setup.indexOf('choose "Add a new hook"')).toBeGreaterThan(check);
    expect(setup).toContain("**Anything else, or an error that the function does not exist:** leave the hook off and tell the team.");
  });

  // Someone who sets Tuckaway up for the first time turns the hook on before
  // the app runs, so there the check is their first sign-in.
  it("has a sign-in tried afterwards, on a new project once the app runs, and the way back next to it in both places", () => {
    const on = setup.slice(setup.indexOf("- **`true`:** turn it on."), setup.indexOf("- **Anything else,"));
    expect(on).toContain("**Where Tuckaway is already in use,** leave the browser you are signed in with open, and sign in once with an email code in a private window.");
    expect(on).toContain('**On a new project,** where there is no account or no running app yet, your first sign-in to the app is this test (health check 6 under "After deploying").');
    expect(on).toMatch(/Either way, if that sign-in fails, turn the hook off again at once, and try again\.\s*$/);
    expect(readme.indexOf("### After deploying: health checks")).toBeGreaterThan(0);
    const check = passage("6. **Sign in, then sign in on a second device.**");
    expect(check).toContain("Open `https://<app>` on your phone, ask for a code for your address, and sign in with it.");
    expect(check).toContain('If the session hook is on and a right code doesn\'t sign you in, turn the hook off at once, as "The session hook" under "On a hosted Supabase project" says, and try again with a new code.');
  });

  it("says how to turn it off with its switch, and warns of the button that takes more than that", () => {
    expect(setup).toContain('choose "Edit hook", turn its switch off and press "Update hook".');
    expect(setup).toContain('**Don\'t choose "Delete hook",** for this hook or for the Send SMS hook.');
    expect(setup).toContain("So deleting the Send SMS hook while this one is on stops every sign-in.");
    // tests/db/short-session.test.ts runs them after what the button does.
    expect(setup).toContain("run these three lines in the SQL editor, with `private.refuse_sms(jsonb)` in the last two if it was the Send SMS hook, and tell the team:");
    const row = readme.split("\n").filter((line) => line.startsWith("| Send SMS hook (Hooks) |"));
    expect(row).toHaveLength(1);
    expect(row[0]).toContain('Don\'t use "Delete hook" on it: "The session hook" below says why');
  });

  it("has a restored project turn it on only after its migrations, and not at all without this one", () => {
    const step = passage("1. **Make the new project** as in");
    expect(step.indexOf("push every migration from a checkout of the deployed commit")).toBeLessThan(step.indexOf("Turn the session hook on only after that push"));
    expect(step).toContain("a new project starts with it off, and with it on and no function nobody could sign in.");
    expect(step).toContain(`If that commit has no \`${MIGRATION}\`, leave the hook off.`);
  });
});
