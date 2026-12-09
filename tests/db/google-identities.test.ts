import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { admin, createAccount, deleteAccount } from "./helpers";

// Threat 200 (USE-119): the sign-in service links a Google identity to an
// existing account by itself, even with sign-ups off, whenever Google calls
// the address verified. Google is authoritative only for Gmail addresses and
// for Workspace addresses whose token carries a matching `hd`, so the trigger
// google_identity_allowed on auth.identities refuses every other Google
// identity, and any Google identity whose address is not its account's own.
//
// Each write runs as supabase_auth_admin, the role the sign-in service writes
// with, inside a transaction that is always rolled back, so nothing is left
// behind. The sign-in service's own Google flow needs Google, which no test
// reaches; it is checked by hand on the hosted project (README).

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
// The sign-in service's own role, with the local stack's credentials: the
// database owner may not switch to it.
const service = (() => {
  const url = new URL(inject("supabase").dbUrl);
  url.username = "supabase_auth_admin";
  return postgres(url.href, { max: 1, onnotice: () => {} });
})();
const created: string[] = [];

type Account = { id: string; email: string };

/** Made-up addresses with a random part: never sent anything, and gone after the file. */
async function account(domain: string): Promise<Account> {
  const email = `tuckaway-test-${randomUUID()}@${domain}`;
  const id = await createAccount(email);
  created.push(id);
  return { id, email };
}

let gmail: Account;
let googlemail: Account;
let workspace: Account;
let other: Account;
let gmailB: Account;

beforeAll(async () => {
  gmail = await account("gmail.com");
  googlemail = await account("googlemail.com");
  workspace = await account("example.test");
  other = await account("example.org");
  gmailB = await account("gmail.com");
});

afterAll(async () => {
  for (const id of created) await deleteAccount(id);
  await sql.end();
  await service.end();
});

type IdentityData = Record<string, unknown>;

function googleData(email: string, extra: IdentityData = {}): IdentityData {
  return { iss: "https://accounts.google.com", sub: randomUUID(), email, email_verified: true, name: "Test Person", picture: "https://example.test/p.png", ...extra };
}

const rollback = new Error("rollback");

/**
 * Run `write` as the sign-in service in a transaction that is always rolled
 * back. Returns the error it raised, or null, and what `check` read before
 * the rollback.
 */
async function asSignInService<T>(write: (tx: postgres.TransactionSql) => Promise<unknown>, check?: (tx: postgres.TransactionSql) => Promise<T>): Promise<{ error: { code?: string; message: string } | null; seen?: T }> {
  let error: { code?: string; message: string } | null = null;
  let seen: T | undefined;
  await service
    .begin(async (tx) => {
      expect((await tx`select current_user as role`)[0].role).toBe("supabase_auth_admin");
      try {
        await tx.savepoint(write);
      } catch (caught) {
        error = caught as { code?: string; message: string };
      }
      if (check) seen = await check(tx);
      throw rollback;
    })
    .catch((caught) => {
      if (caught !== rollback) throw caught;
    });
  return { error, seen };
}

function insertIdentity(userId: string, provider: string, data: IdentityData) {
  return (tx: postgres.TransactionSql) => tx`
    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (${String(data.sub ?? randomUUID())}, ${userId}, ${tx.json(data as postgres.JSONValue)}, ${provider}, now(), now(), now())`;
}

async function identitiesOf(tx: postgres.TransactionSql, userId: string) {
  return tx`select provider from auth.identities where user_id = ${userId} order by provider`;
}

const REFUSED = { code: "23514", message: "google_identity_refused" };

describe("a Google identity the trigger lets through", () => {
  it.each([
    ["a verified Gmail address", () => gmail, {}],
    ["a verified Googlemail address", () => googlemail, {}],
    ["a verified Workspace address with a matching hd", () => workspace, { custom_claims: { hd: "example.test" } }],
    ["a Workspace hd in capitals", () => workspace, { custom_claims: { hd: "EXAMPLE.TEST" } }],
    ["email_verified stored as the string true", () => gmail, { email_verified: "true" }],
  ])("%s", async (_what, who, extra) => {
    const { id, email } = who();
    const { error, seen } = await asSignInService(insertIdentity(id, "google", googleData(email, extra)), (tx) => identitiesOf(tx, id));
    expect(error).toBeNull();
    expect(seen?.map((row) => row.provider)).toEqual(["email", "google"]);
  });

  it("the account's own address in other capitals", async () => {
    const { error } = await asSignInService(insertIdentity(gmail.id, "google", googleData(gmail.email.toUpperCase())));
    expect(error).toBeNull();
  });
});

describe("a Google identity the trigger refuses", () => {
  it.each([
    ["an unverified Gmail address", () => gmail, (email: string) => googleData(email, { email_verified: false })],
    ["a Gmail address whose verification is missing", () => gmail, (email: string) => { const data = googleData(email); delete data.email_verified; return data; }],
    ["email_verified as the string false", () => gmail, (email: string) => googleData(email, { email_verified: "false" })],
    ["email_verified as 1", () => gmail, (email: string) => googleData(email, { email_verified: 1 })],
    ["another domain with no hd", () => other, (email: string) => googleData(email)],
    ["another domain with an empty hd", () => other, (email: string) => googleData(email, { custom_claims: { hd: "" } })],
    ["a Workspace address whose hd is another domain", () => workspace, (email: string) => googleData(email, { custom_claims: { hd: "example.org" } })],
    ["a Workspace address whose hd is its parent domain", () => workspace, (email: string) => googleData(email, { custom_claims: { hd: "test" } })],
    ["an hd at the top level instead of in custom_claims", () => other, (email: string) => googleData(email, { hd: "example.org" })],
    ["no address", () => gmail, () => googleData("")],
    ["an address with two @", () => gmail, (email: string) => googleData(`x@${email}`)],
    // lower() folds the Kelvin sign to "k": only ASCII is compared (QA on PR #117).
    ["the account's address with the Kelvin sign for k", () => gmail, (email: string) => googleData(email.replace("k", "K"))],
    ["the account's address with a Cyrillic a", () => gmail, (email: string) => googleData(email.replace("a", "а"))],
    ["a full-width @", () => gmail, (email: string) => googleData(email.replace("@", "＠"))],
    ["a trailing space", () => gmail, (email: string) => googleData(`${email} `)],
    ["a trailing newline", () => gmail, (email: string) => googleData(`${email}\n`)],
  ])("%s", async (_what, who, data) => {
    const { id, email } = who();
    const { error, seen } = await asSignInService(insertIdentity(id, "google", data(email)), (tx) => identitiesOf(tx, id));
    expect(error).toMatchObject(REFUSED);
    expect(seen?.map((row) => row.provider)).toEqual(["email"]);
  });

  // Cross-account: one account's verified Gmail address never attaches to
  // another account, and the other account's rows stay as they were.
  it("another account's Gmail address, attached to this account", async () => {
    const before = await sql`select row_to_json(i)::text as row from auth.identities i where user_id in (${gmail.id}, ${gmailB.id}) order by 1`;
    const { error, seen } = await asSignInService(insertIdentity(gmail.id, "google", googleData(gmailB.email)), (tx) =>
      tx`select row_to_json(i)::text as row from auth.identities i where user_id in (${gmail.id}, ${gmailB.id}) order by 1`,
    );
    expect(error).toMatchObject(REFUSED);
    expect(seen?.map((row) => row.row)).toEqual(before.map((row) => row.row));
  });

  it("a Gmail address of an account that does not exist", async () => {
    const { error } = await asSignInService(insertIdentity(randomUUID(), "google", googleData(`tuckaway-test-${randomUUID()}@gmail.com`)));
    // Refused by the trigger before the foreign key is checked.
    expect(error).toMatchObject(REFUSED);
  });

  it("a linked Google identity moved to another account", async () => {
    const data = googleData(gmail.email);
    const { error } = await asSignInService(async (tx) => {
      await insertIdentity(gmail.id, "google", data)(tx);
      await tx`update auth.identities set user_id = ${gmailB.id} where provider = 'google' and provider_id = ${String(data.sub)}`;
    });
    expect(error).toMatchObject(REFUSED);
  });

  it("a linked Google identity whose address later stops being verified, or changes", async () => {
    for (const change of [{ email_verified: false }, { email: gmailB.email }, { email: other.email }]) {
      const data = googleData(gmail.email);
      const { error } = await asSignInService(async (tx) => {
        await insertIdentity(gmail.id, "google", data)(tx);
        await tx`update auth.identities set identity_data = identity_data || ${tx.json(change)} where provider = 'google' and provider_id = ${String(data.sub)}`;
      });
      expect(error, JSON.stringify(change)).toMatchObject(REFUSED);
    }
  });

  it("an email identity turned into a Google one", async () => {
    const { error } = await asSignInService((tx) => tx`update auth.identities set provider = 'google' where user_id = ${other.id} and provider = 'email'`);
    expect(error).toMatchObject(REFUSED);
  });
});

describe("everything that is not Google", () => {
  it("is untouched: an email identity on any address, verified or not", async () => {
    for (const verified of [true, false]) {
      const { error } = await asSignInService(insertIdentity(other.id, "email", { sub: randomUUID(), email: other.email, email_verified: verified, phone_verified: false }));
      expect(error).toBeNull();
    }
    const { error } = await asSignInService(insertIdentity(other.id, "github", { sub: randomUUID(), email: "anyone@example.org", email_verified: false }));
    expect(error).toBeNull();
  });

  it("still lets the owner script make an account, which writes an email identity", async () => {
    const fresh = await account("example.org");
    const rows = await sql`select provider, identity_data ->> 'email' as email from auth.identities where user_id = ${fresh.id}`;
    expect(rows.map((row) => ({ ...row }))).toEqual([{ provider: "email", email: fresh.email }]);
    const { data } = await admin.auth.admin.getUserById(fresh.id);
    expect(data.user?.email).toBe(fresh.email);
  });
});

describe("the trigger and its function", () => {
  it("is on auth.identities, before insert and before a change of the columns it reads", async () => {
    const rows = await sql`
      select t.tgname, pg_get_triggerdef(t.oid) as definition from pg_trigger t
      where t.tgrelid = 'auth.identities'::regclass and not t.tgisinternal`;
    expect(rows.map((row) => row.tgname)).toEqual(["google_identity_allowed"]);
    expect(rows[0].definition).toMatch(/BEFORE INSERT OR UPDATE OF identity_data, provider, user_id ON auth\.identities FOR EACH ROW EXECUTE FUNCTION private\.google_identity_allowed\(\)/);
  });

  it("can be run by the sign-in service only", async () => {
    const rows = await sql`
      select r.rolname, has_function_privilege(r.rolname, 'private.google_identity_allowed()', 'execute') as allowed
      from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'supabase_auth_admin') order by 1`;
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { rolname: "anon", allowed: false },
      { rolname: "authenticated", allowed: false },
      { rolname: "service_role", allowed: false },
      { rolname: "supabase_auth_admin", allowed: true },
    ]);
  });
});
