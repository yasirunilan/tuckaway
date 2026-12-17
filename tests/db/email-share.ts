import type { Sql } from "postgres";

// New accounts' share of the sign-in emails (USE-104), set the way the owner
// sets it: one `create or replace` of private.sign_up_email_limits(). The
// test helpers sign accounts in with an admin link, which stamps the same
// column a sent code does and so is counted too; a test that wants sign-ups
// open sets the share out of its way and puts it back afterwards.

export type EmailShare = { per_hour: number | null; per_day: number | null; month_stop: number | null };

/** A share no test reaches. */
export const NO_EMAIL_SHARE: EmailShare = { per_hour: 1_000_000, per_day: 1_000_000, month_stop: 1_000_000 };

const value = (n: number | null) => (n === null ? "null::integer" : String(Math.trunc(n)));

export async function readEmailShare(sql: Sql): Promise<EmailShare> {
  const [row] = await sql`select per_hour, per_day, month_stop from private.sign_up_email_limits()`;
  return { per_hour: row.per_hour, per_day: row.per_day, month_stop: row.month_stop };
}

export async function setEmailShare(sql: Sql, share: EmailShare): Promise<void> {
  await sql.unsafe(`create or replace function private.sign_up_email_limits(out per_hour integer, out per_day integer, out month_stop integer)
    returns record language sql stable set search_path = '' as $$ select ${value(share.per_hour)}, ${value(share.per_day)}, ${value(share.month_stop)} $$`);
}
