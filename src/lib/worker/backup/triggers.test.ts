import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { EXPECTED_TRIGGERS, isTriggersField, triggerAlarms, triggersField, TRIGGERS_OK, UNREADABLE, type TriggerRow } from "./triggers";

// The comparison behind the backup run's trigger check (USE-246, decision
// 217), with made-up catalog rows. The real catalog, read as the backup role,
// is tests/db/backup.test.ts; the list against the migrations,
// tests/db/catalog.test.ts.

const README = readFileSync(path.resolve(import.meta.dirname, "../../../../README.md"), "utf8");

/** The catalog's rows when every listed trigger is as listed and on. */
const asListed = (): TriggerRow[] => EXPECTED_TRIGGERS.map(({ schema, table, name, definition }) => ({ schema, table, name, definition, enabled: "O" }));

/** The rows with `name`'s changed by `change`, or left out when `change` is null. */
function rowsWith(name: string, change: ((row: TriggerRow) => TriggerRow) | null): TriggerRow[] {
  const rows = asListed();
  const at = rows.findIndex((row) => row.name === name);
  expect(at).toBeGreaterThanOrEqual(0);
  if (change === null) rows.splice(at, 1);
  else rows[at] = change(rows[at]);
  return rows;
}

describe("the list of triggers", () => {
  it("names each trigger once, each definition its own, on its own table", () => {
    const names = EXPECTED_TRIGGERS.map((trigger) => trigger.name);
    expect(new Set(names).size).toBe(names.length);
    for (const { schema, table, name, definition } of EXPECTED_TRIGGERS) {
      expect(definition, name).toMatch(new RegExp(`^CREATE TRIGGER ${name} (BEFORE|AFTER) .* ON ${schema}\\.${table} FOR EACH ROW .*EXECUTE FUNCTION private\\.[a-z_]+\\(\\)$`));
    }
  });

  it("holds the sign-in service's fourteen and storage's two", () => {
    expect(EXPECTED_TRIGGERS.map(({ schema, table, name }) => `${schema}.${table}.${name}`)).toEqual([
      "auth.users.count_sign_in_email",
      "auth.users.refuse_account_password",
      "auth.users.sign_up_claim",
      "auth.users.account_details_bounded",
      "auth.refresh_tokens.refresh_takes_account_first",
      "auth.sessions.second_step_in_time",
      "auth.mfa_factors.a_write_pace",
      "auth.mfa_factors.one_authenticator",
      "auth.mfa_factors.removal_needs_code",
      "auth.mfa_factors.removal_takes_account_first",
      "auth.mfa_factors.review_account_no_factor",
      "auth.mfa_challenges.confirm_takes_account_first",
      "auth.identities.google_identity_allowed",
      "auth.flow_state.flow_state_account_exists",
      "storage.objects.items_file_limit",
      "storage.s3_multipart_uploads.items_no_multipart",
    ]);
  });

  it("fits whole in the field, so the alert can always name every one", () => {
    const all = EXPECTED_TRIGGERS.map((trigger) => trigger.name);
    const field = triggersField({ missing: all.slice(0, 5), changed: all.slice(5) });
    expect(isTriggersField(field)).toBe(true);
    expect(isTriggersField(triggersField({ missing: all, changed: [] }))).toBe(true);
    expect(isTriggersField(triggersField({ missing: [], changed: all }))).toBe(true);
  });

  it("has one line each in the README's table of what is open while it's missing, and no other line", () => {
    const header = "| Trigger | What is open while it's missing | Meanwhile |";
    expect(README.split(header)).toHaveLength(2);
    const after = README.slice(README.indexOf(header)).split("\n").slice(2);
    const rows = after.slice(0, after.findIndex((line) => !line.startsWith("| ")));
    const named = rows.map((line) => /^\| `([a-z_]+)` \|/.exec(line)?.[1]);
    expect([...named].sort()).toEqual(EXPECTED_TRIGGERS.map((trigger) => trigger.name).sort());
  });
});

describe("comparing the catalog with the list", () => {
  it("finds nothing when every trigger is there, as listed and on: the field is ok", () => {
    expect(triggerAlarms(asListed())).toEqual({ missing: [], changed: [] });
    expect(triggersField(triggerAlarms(asListed()))).toBe(TRIGGERS_OK);
    expect(TRIGGERS_OK).toBe("ok");
  });

  it("names a trigger that is not there as missing", () => {
    expect(triggerAlarms(rowsWith("one_authenticator", null))).toEqual({ missing: ["one_authenticator"], changed: [] });
    expect(triggerAlarms([])).toEqual({ missing: EXPECTED_TRIGGERS.map((trigger) => trigger.name), changed: [] });
  });

  it("names a trigger that calls another function as changed", () => {
    const rows = rowsWith("google_identity_allowed", (row) => ({ ...row, definition: row.definition.replace("private.google_identity_allowed()", "private.made_up_probe()") }));
    expect(triggerAlarms(rows)).toEqual({ missing: [], changed: ["google_identity_allowed"] });
  });

  it.each(["D", "R", "A"])("names a trigger whose tgenabled is %s, turned off or set to fire otherwise, as changed", (enabled) => {
    expect(triggerAlarms(rowsWith("items_file_limit", (row) => ({ ...row, enabled })))).toEqual({ missing: [], changed: ["items_file_limit"] });
  });

  it.each([
    ["other columns", "second_step_in_time", "UPDATE OF aal ON", "UPDATE OF aal, created_at ON"],
    ["no columns", "review_account_no_factor", "UPDATE OF status ON", "UPDATE ON"],
    ["another condition", "items_no_multipart", "'items'::text", "'other'::text"],
    ["no condition", "items_file_limit", "WHEN ((new.bucket_id = 'items'::text)) ", ""],
    ["AFTER instead of BEFORE", "removal_needs_code", "BEFORE DELETE", "AFTER DELETE"],
    ["another event", "refuse_account_password", "BEFORE INSERT OR UPDATE ON", "BEFORE INSERT ON"],
  ])("names a trigger with %s as changed", (_what, name, from, to) => {
    const rows = rowsWith(name, (row) => {
      expect(row.definition).toContain(from);
      return { ...row, definition: row.definition.replace(from, to) };
    });
    expect(triggerAlarms(rows)).toEqual({ missing: [], changed: [name] });
  });

  it("names a trigger of the name on another table as missing from its own", () => {
    const rows = rowsWith("sign_up_claim", (row) => ({ ...row, table: "identities", definition: row.definition.replace("ON auth.users", "ON auth.identities") }));
    expect(triggerAlarms(rows)).toEqual({ missing: ["sign_up_claim"], changed: [] });
    const moved = rowsWith("items_no_multipart", (row) => ({ ...row, schema: "auth" }));
    expect(triggerAlarms(moved)).toEqual({ missing: ["items_no_multipart"], changed: [] });
  });

  it("ignores a row of a name not in the list, and never names it", () => {
    const strange = "a0000000-0000-4000-8000-000000000000";
    const rows = [...asListed(), { schema: "auth", table: "users", name: strange, definition: `CREATE TRIGGER ${strange}`, enabled: "D" }];
    expect(triggerAlarms(rows)).toEqual({ missing: [], changed: [] });
    // Nor when something else is wrong.
    const alarms = triggerAlarms(rows.slice(1));
    expect(alarms).toEqual({ missing: ["count_sign_in_email"], changed: [] });
    expect(JSON.stringify(alarms)).not.toContain(strange);
  });

  it("names each in the list's order, missing first", () => {
    const rows = rowsWith("removal_needs_code", null).filter((row) => row.name !== "count_sign_in_email");
    rows[rows.findIndex((row) => row.name === "items_no_multipart")].enabled = "D";
    rows[rows.findIndex((row) => row.name === "second_step_in_time")].enabled = "D";
    expect(triggersField(triggerAlarms(rows))).toBe("missing:count_sign_in_email,removal_needs_code;changed:second_step_in_time,items_no_multipart");
  });
});

describe("the field", () => {
  it("says ok, what is missing, what changed, both, or that the catalog was unreadable", () => {
    expect(triggersField({ missing: [], changed: [] })).toBe("ok");
    expect(triggersField({ missing: ["one_authenticator"], changed: [] })).toBe("missing:one_authenticator");
    expect(triggersField({ missing: [], changed: ["google_identity_allowed", "items_file_limit"] })).toBe("changed:google_identity_allowed,items_file_limit");
    expect(triggersField({ missing: ["one_authenticator"], changed: ["google_identity_allowed"] })).toBe("missing:one_authenticator;changed:google_identity_allowed");
    expect(triggersField(UNREADABLE)).toBe("unreadable");
  });

  it.each(["ok", "missing:one_authenticator", "changed:a,b_2", "missing:a;changed:b", "unreadable"])("takes %j", (value) => {
    expect(isTriggersField(value)).toBe(true);
  });

  it.each([
    ["nothing", ""],
    ["no name", "missing:"],
    ["capitals", "missing:One_authenticator"],
    ["a name that starts with a digit", "missing:1abc"],
    ["a second line", "missing:a\nchanged:b"],
    ["an equals sign", "missing:a=b"],
    ["a space", "missing:a, b"],
    ["changed before missing", "changed:a;missing:b"],
    ["a separator with nothing before it", ";changed:a"],
    ["another word", "unknown"],
    ["unreadable with more", "unreadable;missing:a"],
    ["ok with more", "ok;missing:a"],
    ["ok in capitals", "OK"],
    ["missing and changed with no separator", "missing:achanged:b"],
    ["an account's id", "missing:a0000000-0000-4000-8000-000000000000"],
    ["a name longer than Postgres keeps", `missing:${"a".repeat(64)}`],
    ["more than 400 characters", `missing:${Array.from({ length: 30 }, () => "a".repeat(20)).join(",")}`],
    ["not text", 42],
  ])("refuses %s", (_what, value) => {
    expect(isTriggersField(value)).toBe(false);
  });
});
