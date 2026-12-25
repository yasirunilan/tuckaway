import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";
import { totp } from "./totp";

// USE-301 (threat 292, decision 232): the owner's functions that take an
// account's address refuse an address that isn't plain, by the README's rule
// ("Requests about an account"), before they look up any account, and
// change nothing. One shared check, private.plain_address, makes them refuse
// exactly the same addresses. USE-222's remove_authenticator calls it too.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

// Every function that takes an address and calls the check, in name order.
const ADDRESS_FUNCTIONS = ["private.delete_account", "private.remove_authenticator", "private.restart_account", "private.stop_account"] as const;
type AddressFunction = (typeof ADDRESS_FUNCTIONS)[number];

// Each function's refusal: delete_account and remove_authenticator answer a
// word, and the other two raise, as they do for an unknown address.
const NOT_PLAIN = "That address is not plain. Nothing was changed.";
const REFUSAL: Record<AddressFunction, string> = {
  "private.delete_account": "not_plain",
  "private.remove_authenticator": "not_plain",
  "private.restart_account": `22023: ${NOT_PLAIN}`,
  "private.stop_account": `22023: ${NOT_PLAIN}`,
};

// Built from code points, so no character that is hard to see is typed raw.
const E_ACUTE = String.fromCodePoint(0xe9);
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

/** The three kinds of address that isn't plain that the tests give an account: an apostrophe, a non-ASCII letter, an invisible character. */
const notPlainFor = (id: string) => ({
  apostrophe: `apos'trophe-${id}@example.test`,
  "non-ASCII letter": `ren${E_ACUTE}e-${id}@example.test`,
  "invisible character": `zero${ZERO_WIDTH_SPACE}width-${id}@example.test`,
});

/** ASCII addresses that aren't plain either: two @, an inner space, a leading tab, a trailing newline, no @. */
const asciiNotPlain = (id: string) => [
  `two@at@${id}.example.test`,
  `inner space-${id} @example.test`,
  `\tleading-tab-${id}@example.test`,
  `trailing-newline-${id}@example.test\n`,
  `no-at-${id}.example.test`,
];

/** What the function answers for `address`: delete_account's or remove_authenticator's word, "done" for the other two, or a raised error's code and message. */
async function answerOf(fn: AddressFunction, address: string | null): Promise<string> {
  try {
    if (fn === "private.delete_account") return (await sql`select private.delete_account(${address}) as answer`)[0].answer as string;
    if (fn === "private.remove_authenticator") return (await sql`select private.remove_authenticator(${address}) as answer`)[0].answer as string;
    if (fn === "private.stop_account") await sql`select * from private.stop_account(${address})`;
    else await sql`select private.restart_account(${address})`;
    return "done";
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    return `${code}: ${message}`;
  }
}

/** Gives the account `address` as its stored address. */
async function setAddress(id: string, address: string) {
  await sql`update auth.users set email = ${address} where id = ${id}`;
}

/** Everything about the account that the functions could change, to compare before and after. */
async function stateOf(id: string) {
  const users = await sql`select to_jsonb(u) as row from auth.users u where u.id = ${id}`;
  const sessions = await sql`select id from auth.sessions where user_id = ${id} order by id`;
  const factors = await sql`select id, status::text as status from auth.mfa_factors where user_id = ${id} order by id`;
  const tokens = await sql`select id, revoked_at from public.capture_tokens where user_id = ${id} order by id`;
  const settings = await sql`select skip_ai_by_default from public.user_settings where user_id = ${id}`;
  const items = await sql`select id, status, skip_ai from public.items where user_id = ${id} order by id`;
  return {
    user: users[0]?.row ?? null,
    sessions: sessions.map((row) => row.id as string),
    factors: factors.map((row) => ({ ...row })),
    tokens: tokens.map((row) => ({ ...row })),
    settings: settings.map((row) => ({ ...row })),
    items: items.map((row) => ({ ...row })),
  };
}

/** Whether the lookup the functions used before USE-301 would have found exactly this account for `address`. */
async function oldLookupFinds(id: string, address: string): Promise<boolean> {
  const rows = await sql`select u.id from auth.users u where lower(u.email) = lower(btrim(${address}::text))`;
  return rows.length === 1 && rows[0].id === id;
}

/** Whether the account is stopped, as every request and capture asks it (USE-265). */
const stopped = async (id: string) => (await sql`select private.account_stopped(${id}::uuid) as stopped`)[0].stopped === true;

/** Stops the account by a plain address of its own, with stop_account itself, then gives it `address`. */
async function stopThenAddress(id: string, address: string) {
  const plain = `stopped-${randomUUID()}@example.test`;
  await setAddress(id, plain);
  expect(await answerOf("private.stop_account", plain)).toBe("done");
  await setAddress(id, address);
  expect(await stopped(id)).toBe(true);
}

/** Turns the authenticator app on for the account, from its own session, through the sign-in service. */
async function appOn(user: TestUser) {
  const enrolled = await user.client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
  if (enrolled.error) throw new Error(`enroll: ${enrolled.error.code}`);
  const verified = await user.client.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.code}`);
}

const made: TestUser[] = [];
async function account(name: string): Promise<TestUser> {
  const user = await createUserWithData(name);
  made.push(user);
  await parkQueuedJobs(user);
  return user;
}

afterAll(async () => {
  for (const user of made) await deleteUser(user);
  await sql.end();
});

describe("private.plain_address, the one check", () => {
  it("gives a plain address back trimmed and in lower case, capitals and spaces at either end included", async () => {
    const plain = ["someone@example.com", "  Some.One-Two+x_1@Mail-2.Example.COM ", "a_b+c@d-e.f"];
    const values: unknown[] = [];
    for (const address of plain) values.push((await sql`select private.plain_address(${address}) as value`)[0].value);
    expect(values).toEqual(["someone@example.com", "some.one-two+x_1@mail-2.example.com", "a_b+c@d-e.f"]);
  });

  it("gives null for an address that isn't plain, and for null or empty text", async () => {
    const id = randomUUID();
    const cases = [
      ...Object.values(notPlainFor(id)),
      null,
      "",
      "   ",
      ...asciiNotPlain(id),
    ];
    for (const address of cases) {
      expect((await sql`select private.plain_address(${address}) as value`)[0].value, JSON.stringify(address)).toBeNull();
    }
  });
});

describe("the owner's functions that take an address, for an address that isn't plain", () => {
  const holders: Record<string, { user: TestUser; address: string }> = {};

  beforeAll(async () => {
    // One account for each kind, stored with exactly that address, so the
    // lookup without the check would reach it, with an authenticator app for
    // remove_authenticator to remove.
    for (const [kind, address] of Object.entries(notPlainFor(randomUUID()))) {
      const user = await account("not-plain-holder");
      await appOn(user);
      await setAddress(user.id, address);
      holders[kind] = { user, address };
    }
  });

  it("are the functions that call the check, every one of them", async () => {
    const rows = await sql`
      select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname not in ('pg_catalog', 'information_schema')
         and regexp_replace(p.prosrc, '--[^\n]*', '', 'g') like '%private.plain_address(%'
       order by 1`;
    expect(rows.map((row) => row.name)).toEqual([...ADDRESS_FUNCTIONS]);
  });

  describe.each(ADDRESS_FUNCTIONS)("%s", (fn) => {
    it.each(["apostrophe", "non-ASCII letter", "invisible character"])(
      "refuses an address that isn't plain (%s) for an account that has it, and the account is unchanged",
      async (kind) => {
        const { user, address } = holders[kind];
        // Without the check, the lookup would find this account.
        expect(await oldLookupFinds(user.id, address)).toBe(true);
        const before = await stateOf(user.id);
        expect(before.user).not.toBeNull();
        expect(before.sessions.length).toBeGreaterThan(0);
        expect(before.tokens.length).toBeGreaterThan(0);
        expect(before.items.length).toBeGreaterThan(0);
        expect(before.factors).toEqual([expect.objectContaining({ status: "verified" })]);

        expect(await answerOf(fn, address)).toBe(REFUSAL[fn]);
        expect(await stateOf(user.id)).toEqual(before);
      },
    );

    it("answers an address that isn't plain the same whether or not an account has it, so the answer never says whether one exists", async () => {
      const kinds = notPlainFor(randomUUID());
      const nobody = [...Object.values(kinds), null, "", "   ", ...asciiNotPlain(randomUUID())];
      for (const address of nobody) {
        expect(await answerOf(fn, address), JSON.stringify(address)).toBe(REFUSAL[fn]);
      }
      for (const { address } of Object.values(holders)) {
        expect(await answerOf(fn, address)).toBe(REFUSAL[fn]);
      }
    });
  });

  it("refuse exactly the addresses the check refuses, and no plain one", async () => {
    const id = randomUUID();
    const addresses = [
      `nobody-${id}@example.test`,
      `  Nobody-${id}@Example.TEST `,
      `nobody+${id}@sub-1.example.test`,
      ...Object.values(notPlainFor(id)),
      null,
      "",
      "   ",
      ...asciiNotPlain(id),
    ];
    for (const address of addresses) {
      const [{ value }] = await sql`select private.plain_address(${address}) as value`;
      for (const fn of ADDRESS_FUNCTIONS) {
        const refused = (await answerOf(fn, address)) === REFUSAL[fn];
        expect(refused, `${fn} ${JSON.stringify(address)}`).toBe(value === null);
      }
    }
  });
});

describe("the owner's functions that take an address, for a plain address", () => {
  it("delete_account still deletes the one account with the address, given in capitals with spaces at either end", async () => {
    const target = await account("plain-delete");
    const bystander = await account("plain-delete-bystander");
    const address = `plain-delete-${randomUUID()}@example.test`;
    await setAddress(target.id, address);
    const theirs = await stateOf(bystander.id);

    expect(await answerOf("private.delete_account", `  ${address.toUpperCase()} `)).toBe("deleted");
    expect((await stateOf(target.id)).user).toBeNull();
    expect(await stateOf(bystander.id)).toEqual(theirs);
  });

  it("stop_account still stops the one account with the address, given in capitals with spaces at either end", async () => {
    const target = await account("plain-stop");
    const bystander = await account("plain-stop-bystander");
    const address = `plain-stop-${randomUUID()}@example.test`;
    await setAddress(target.id, address);
    const theirs = await stateOf(bystander.id);
    expect(await stopped(target.id)).toBe(false);

    expect(await answerOf("private.stop_account", `  ${address.toUpperCase()} `)).toBe("done");
    expect(await stopped(target.id)).toBe(true);
    expect((await stateOf(target.id)).sessions).toEqual([]);
    expect(await stateOf(bystander.id)).toEqual(theirs);
  });

  it("restart_account still restarts the one account with the address, given in capitals with spaces at either end", async () => {
    const target = await account("plain-restart");
    const bystander = await account("plain-restart-bystander");
    const address = `plain-restart-${randomUUID()}@example.test`;
    await stopThenAddress(target.id, address);
    const theirs = await stateOf(bystander.id);

    expect(await answerOf("private.restart_account", `  ${address.toUpperCase()} `)).toBe("done");
    expect(await stopped(target.id)).toBe(false);
    expect(await stateOf(bystander.id)).toEqual(theirs);
  });

  it("remove_authenticator still removes the app of the one account with the address, given in capitals with spaces at either end, and ends its sessions", async () => {
    const target = await account("plain-remove");
    const bystander = await account("plain-remove-bystander");
    await appOn(target);
    await appOn(bystander);
    const address = `plain-remove-${randomUUID()}@example.test`;
    await setAddress(target.id, address);
    const theirs = await stateOf(bystander.id);
    expect(theirs.factors).toEqual([expect.objectContaining({ status: "verified" })]);

    expect(await answerOf("private.remove_authenticator", `  ${address.toUpperCase()} `)).toBe("removed");
    expect(await stateOf(target.id)).toMatchObject({ factors: [], sessions: [] });
    expect(await stateOf(bystander.id)).toEqual(theirs);
  });

  it("an unknown plain address still answers not found", async () => {
    const address = `plain-nobody-${randomUUID()}@example.test`;
    expect(await answerOf("private.delete_account", address)).toBe("not_found");
    expect(await answerOf("private.remove_authenticator", address)).toBe("not_found");
    expect(await answerOf("private.stop_account", address)).toBe("P0002: No account has that address.");
    expect(await answerOf("private.restart_account", address)).toBe("P0002: No account has that address.");
  });
});

// Two accounts whose addresses differ by one character: the one that isn't
// plain is refused and reaches neither, and the plain one reaches its own
// account and nothing of the other.
describe.each(ADDRESS_FUNCTIONS)("%s, for two accounts whose addresses differ by one character", (fn) => {
  it("refuses the address that isn't plain and changes neither account, and acts on the plain one's account alone", async () => {
    const id = randomUUID();
    const a = await account("neighbour-a");
    const b = await account("neighbour-b");
    const plain = `twin-${id}@example.test`;
    const notPlain = `tw'in-${id}@example.test`;
    if (fn === "private.restart_account") {
      await stopThenAddress(a.id, plain);
      await stopThenAddress(b.id, notPlain);
    } else {
      if (fn === "private.remove_authenticator") await Promise.all([appOn(a), appOn(b)]);
      await setAddress(a.id, plain);
      await setAddress(b.id, notPlain);
    }

    const before = { a: await stateOf(a.id), b: await stateOf(b.id) };
    expect(await answerOf(fn, notPlain)).toBe(REFUSAL[fn]);
    expect({ a: await stateOf(a.id), b: await stateOf(b.id) }).toEqual(before);

    expect(await answerOf(fn, plain)).toBe({ "private.delete_account": "deleted", "private.remove_authenticator": "removed" }[fn as string] ?? "done");
    const after = await stateOf(a.id);
    if (fn === "private.delete_account") expect(after.user).toBeNull();
    if (fn === "private.remove_authenticator") expect(after).toMatchObject({ factors: [], sessions: [] });
    if (fn === "private.stop_account") expect(await stopped(a.id)).toBe(true);
    if (fn === "private.restart_account") expect(await stopped(a.id)).toBe(false);
    expect(await stateOf(b.id)).toEqual(before.b);
  });
});

describe("the check, in the catalog", () => {
  it("is immutable, has a pinned search path, and no API role or the service role may call it", async () => {
    const [row] = await sql`
      select p.provolatile as volatility, p.proconfig::text[] as config, p.prosecdef as definer,
             has_function_privilege('anon', p.oid, 'execute') as anon,
             has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
             has_function_privilege('service_role', p.oid, 'execute') as service_role,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl where acl.grantee = 0) as everyone
        from pg_proc p where p.oid = 'private.plain_address(text)'::regprocedure`;
    expect({ ...row }).toEqual({ volatility: "i", config: ['search_path=""'], definer: false, anon: false, authenticated: false, service_role: false, everyone: false });
  });

  it("applies the README's rule to the address with spaces at either end taken off, and gives that address back in lower case", async () => {
    const [row] = await sql`select regexp_replace(prosrc, '--[^\n]*', '', 'g') as body from pg_proc where oid = 'private.plain_address(text)'::regprocedure`;
    const body = (row.body as string).replace(/\s+/g, " ").trim();
    expect(body).toBe("select case when pg_catalog.btrim(p_email) ~ '^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$' then pg_catalog.lower(pg_catalog.btrim(p_email)) end");
  });

  it("has each function look the account up with the check's value, and use the address it was given for nothing else", async () => {
    const rows = await sql`
      select p.oid::regprocedure::text as name, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') as body
        from pg_proc p where p.oid in ('private.delete_account(text)'::regprocedure, 'private.stop_account(text)'::regprocedure, 'private.restart_account(text)'::regprocedure,
                                       'private.remove_authenticator(text)'::regprocedure)
       order by 1`;
    expect(rows).toHaveLength(4);
    for (const { name, body } of rows) {
      const text = (body as string).replace(/\s+/g, " ");
      expect(text, name).not.toContain("pg_catalog.lower(pg_catalog.btrim(");
      expect(text, name).not.toMatch(/\bp_email\b(?!\);)/);
      expect(text.split("v_email := private.plain_address(p_email);"), name).toHaveLength(2);
      expect(text.split("where pg_catalog.lower(u.email) = v_email;"), name).toHaveLength(2);
      // The check comes before the lookup.
      expect(text.indexOf("private.plain_address("), name).toBeLessThan(text.indexOf("from auth.users u"));
    }
  });
});
