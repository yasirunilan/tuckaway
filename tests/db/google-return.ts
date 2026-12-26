import { randomUUID } from "node:crypto";

import postgres from "postgres";

// A stand-in for the sign-in service's Google return, for an account that is
// already linked (USE-243, plan 888076dc, section 6). Google can't answer on
// the local stack, so the tests run the return's statements in the service's
// order (v2.199.0, the local image; lines are its internal/api/external.go),
// as the service's own role. Every account and address is made up: the
// Google identity's address is at a made-up Workspace domain whose `hd` it
// carries, which google_identity_allowed lets through without a Gmail address.

/** The made-up Workspace domain of the tests' Google accounts. */
export const WORKSPACE = "example.test";

/** An account with a Google identity linked to it. */
export type GoogleAccount = { id: string; email: string; identityId: string };

/**
 * A connection as supabase_auth_admin, the role the sign-in service writes
 * with, with the local stack's credentials: the database owner may not
 * switch to it (as tests/db/google-identities.test.ts).
 */
export function serviceRole(dbUrl: string): postgres.Sql {
  const url = new URL(dbUrl);
  url.username = "supabase_auth_admin";
  return postgres(url.href, { max: 1, onnotice: () => {} });
}

/** A Google identity's data as the service stores it, for an address at WORKSPACE. */
export function googleIdentityData(email: string, sub: string = randomUUID()): Record<string, unknown> {
  return { iss: "https://accounts.google.com", sub, email, email_verified: true, name: "Test Person", custom_claims: { hd: WORKSPACE } };
}

/** Link a Google identity to the account, as a first Google return does (336), on its own or inside a return's transaction. Returns the identity's id. */
export async function linkGoogle(service: postgres.Sql | postgres.TransactionSql, userId: string, email: string): Promise<string> {
  const data = googleIdentityData(email);
  const [row] = await service`
    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (${data.sub as string}, ${userId}, ${service.json(data as postgres.JSONValue)}, 'google', now(), now(), now())
    returning id`;
  return row.id as string;
}

/** A Google sign-in in progress, as /authorize makes it (107–129): its flow-state row, with no account yet. Returns the row's id. */
export async function startGoogle(service: postgres.Sql): Promise<string> {
  const id = randomUUID();
  await service`
    insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
    values (${id}, null, 'google', 'oauth', ${randomUUID()}, 's256', ${randomUUID()}, now(), now())`;
  return id;
}

/**
 * The return's first steps for a linked account, on `tx`: the plain reads of
 * the identity and the account, as DetermineAccountLinking makes them.
 */
export async function returnReads(tx: postgres.TransactionSql, a: GoogleAccount): Promise<void> {
  await tx`select id from auth.identities where user_id = ${a.id} and provider = 'google'`;
  await tx`select id from auth.users where id = ${a.id}`;
}

/** The return's first write for a linked account, on `tx`: the identity's data and sign-in time (411), only the columns the service names, whose row it then keeps until it commits. */
export async function returnIdentity(tx: postgres.TransactionSql, a: GoogleAccount): Promise<void> {
  const data = googleIdentityData(a.email);
  await tx`update auth.identities set identity_data = ${tx.json(data as postgres.JSONValue)}, last_sign_in_at = now() where id = ${a.identityId}`;
}

/**
 * The return's last write, on `tx`: its flow-state row, taken without
 * waiting (236) and filled with the account and Google's tokens, every
 * column written as the service's database library writes them (242–248).
 * Since USE-242 the database refuses it when the account no longer exists.
 */
export async function fillFlow(tx: postgres.TransactionSql, userId: string, flowId: string): Promise<void> {
  await tx`select id from auth.flow_state where id = ${flowId} for update skip locked`;
  await tx`
    update auth.flow_state
       set user_id = ${userId}, auth_code = auth_code, code_challenge_method = code_challenge_method, code_challenge = code_challenge,
           provider_type = provider_type, provider_access_token = 'made-up', provider_refresh_token = 'made-up', updated_at = now(),
           authentication_method = authentication_method, auth_code_issued_at = now(), invite_token = invite_token, referrer = referrer,
           oauth_client_state_id = oauth_client_state_id, linking_target_id = linking_target_id, email_optional = email_optional
     where id = ${flowId}`;
}

/**
 * The return's writes after the identity, on `tx`, in the service's order:
 * the account's user and app metadata (414, 417), each the one column the
 * service's database library names; the `login` log row, with
 * the account as its actor (479); then its flow-state row (fillFlow). The
 * service's database library ignores row counts, so a return whose account
 * has gone still writes the log row and comes to fill the flow-state row,
 * which the database refuses since USE-242, rolling the log row back with
 * it. Answers "committed" once the writes have run.
 */
export async function returnAccount(tx: postgres.TransactionSql, a: GoogleAccount, flowId: string): Promise<string> {
  const data = googleIdentityData(a.email);
  await tx`update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || ${tx.json(data as postgres.JSONValue)} where id = ${a.id}`;
  await tx`update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"providers": ["email", "google"]}'::jsonb where id = ${a.id}`;
  const payload = { actor_id: a.id, actor_via_sso: false, actor_username: a.email, action: "login", log_type: "account", traits: { provider: "google" } };
  await tx`insert into auth.audit_log_entries (instance_id, id, payload, created_at, ip_address)
           values ('00000000-0000-0000-0000-000000000000', ${randomUUID()}, ${tx.json(payload)}, now(), '')`;
  await fillFlow(tx, a.id, flowId);
  return "committed";
}

/** The return for a linked account, on `tx`: its reads, then its writes. */
export async function returnSteps(tx: postgres.TransactionSql, a: GoogleAccount, flowId: string): Promise<string> {
  await returnReads(tx, a);
  await returnIdentity(tx, a);
  return returnAccount(tx, a, flowId);
}

/** The swap's read of the flow-state row's account (api/token.go:319): whether the return's code would give a session. */
export async function swapFindsAccount(conn: postgres.Sql, flowId: string): Promise<boolean> {
  const [row] = await conn`select exists (select 1 from auth.flow_state f join auth.users u on u.id = f.user_id where f.id = ${flowId}) as found`;
  return row.found as boolean;
}
