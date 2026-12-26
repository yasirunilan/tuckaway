import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type postgres from "postgres";

import { parseToml } from "../../scripts/hosted-auth.mjs";

import type { LocalSupabase } from "./global-setup";
import { codeIn, type Mail } from "./mail-code";
import { takeStackLock } from "./stack-lock";

// Before the first test of a database, built-app or live run, the setup waits
// until the local stack sends Tuckaway's own sign-in email (USE-229).
//
// The sign-in service fetches Tuckaway's email templates when it starts. If
// a fetch fails, as it can in a stack's first seconds, the service keeps its
// own default for that email, subject and body: "Your sign-in link", with a
// link and no code. It fetches again about 10 seconds later. A test that asks
// for a code meanwhile finds none in its email and fails, for the stack and
// not for the code. So the setup asks for code emails of its own, one at a
// time, until one has the subject supabase/config.toml gives it and carries a
// code. If none does in time, the run stops before any test.
//
// Each email goes to a new account of the check's own, made for it and then
// deleted with everything it left: its sign-in email record, which a deleted
// account keeps on purpose (decision 138), the service's log entries and the
// email itself. Tests count accounts and sign-in emails, so nothing of it may
// stay, and the setup holds the stack's lock while it runs
// (tests/db/stack-lock.ts).

/** How long a stack may take to send Tuckaway's own email before the run stops. */
export const LIMIT_MS = 60_000;

/** The pause between two code emails. The service tries its templates again 10 seconds after a failed fetch, and checks every 2.5. */
export const GAP_MS = 3_000;

/** How long one code email may take to reach the mail catcher. */
const MAIL_WAIT_MS = 10_000;
const MAIL_POLL_MS = 250;

/** The start of every address the check sends to. Test accounts end in @example.test (tests/db/stack-lock.ts). */
export const CHECK_ADDRESS = "sign-in-email-check";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The subject supabase/config.toml gives the sign-in code email. */
export function ownSubject(root = ROOT): string {
  const config = parseToml(readFileSync(path.join(root, "supabase", "config.toml"), "utf8"));
  const subject = config["auth.email.template.magic_link"]?.subject;
  if (typeof subject !== "string" || subject === "") {
    throw new Error("supabase/config.toml gives the sign-in email, [auth.email.template.magic_link], no subject.");
  }
  return subject;
}

/**
 * What one code email came to. Never the code, the body or the address: an
 * email that is not Tuckaway's own is known by its subject and whether it
 * carries a code at all.
 */
export type Seen =
  | { kind: "own" }
  | { kind: "other"; subject: string; code: boolean }
  /** No email reached the mail catcher in time. */
  | { kind: "none" }
  /** A step before the email failed: a fixed phrase and a status, nothing the service wrote. */
  | { kind: "failed"; reason: string };

/** Whether an email is Tuckaway's own sign-in email: its subject, and a code the tests can read. */
export function seenIn(mail: Pick<Mail, "subject" | "text">, subject: string): Seen {
  let code = true;
  try {
    codeIn(mail);
  } catch {
    code = false;
  }
  return mail.subject === subject && code ? { kind: "own" } : { kind: "other", subject: mail.subject, code };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The emails that were not Tuckaway's own, alike ones counted together, in the order they first came. */
export function summary(seen: readonly Seen[]): string {
  const counts = new Map<string, number>();
  for (const each of seen) {
    let line: string;
    if (each.kind === "own") continue;
    if (each.kind === "other") {
      // A subject is the service's or the template's, never a person's; kept short all the same.
      line = `came with the subject ${JSON.stringify(each.subject.slice(0, 80))} and ${each.code ? "a code" : "no code"}`;
    } else if (each.kind === "none") {
      line = "never reached the mail catcher";
    } else {
      line = `failed: ${each.reason}`;
    }
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [...counts].map(([line, n]) => `${n} ${line}`).join("; ");
}

/** Why the run stopped. */
export function notOwnYet(seen: readonly Seen[], subject: string, limitMs = LIMIT_MS): string {
  return [
    "The local sign-in service isn't sending Tuckaway's own sign-in email yet, so no test has run (USE-229).",
    `In ${limitMs / 1000} seconds the setup asked it for ${plural(seen.length, "code email", "code emails")}: ${summary(seen)}.`,
    `Tuckaway's own has the subject ${JSON.stringify(subject)}, from supabase/config.toml, and carries a code.`,
    "A stack that has just started sends the service's default email for its first seconds. If this one has been up for longer,",
    "its sign-in service isn't loading Tuckaway's email templates (supabase/templates/).",
  ].join(" ");
}

export type WaitOptions = {
  limitMs?: number;
  gapMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type Waited = { asked: number; ms: number; seen: Seen[] };

/**
 * Ask for one code email at a time until one is Tuckaway's own, and stop with
 * a clear message once the next would start after `limitMs`. Never asks again
 * after Tuckaway's own has come.
 */
export async function waitForOwnEmail(ask: () => Promise<Seen>, subject: string, options: WaitOptions = {}): Promise<Waited> {
  const { limitMs = LIMIT_MS, gapMs = GAP_MS, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = options;
  const started = now();
  const seen: Seen[] = [];
  for (;;) {
    const result = await ask();
    seen.push(result);
    if (result.kind === "own") return { asked: seen.length, ms: now() - started, seen };
    if (now() - started + gapMs >= limitMs) throw new Error(notOwnYet(seen, subject, limitMs));
    await sleep(gapMs);
  }
}

export type Stack = Pick<LocalSupabase, "url" | "anonKey" | "serviceRoleKey" | "mailUrl">;
export type CheckAccount = { id: string; email: string };

/** A step's failure, with the service's status when it gave one. */
class StepError extends Error {
  constructor(
    readonly step: string,
    readonly status?: number,
  ) {
    super(step);
  }
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
};

async function mailJson<T>(mailUrl: string, path: string, init?: RequestInit): Promise<T> {
  const reply = await fetch(`${mailUrl}${path}`, init);
  if (!reply.ok) throw new StepError("reading the mail catcher", reply.status);
  return (await reply.json()) as T;
}

/** The mail catcher's ids of the messages to one address. */
async function messageIds(mailUrl: string, email: string): Promise<string[]> {
  const found = await mailJson<{ messages: { ID: string }[] }>(mailUrl, `/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  return found.messages.map(({ ID }) => ID);
}

async function firstMail(mailUrl: string, email: string): Promise<Pick<Mail, "subject" | "text"> | null> {
  const deadline = Date.now() + MAIL_WAIT_MS;
  for (;;) {
    const [id] = await messageIds(mailUrl, email);
    if (id !== undefined) {
      const message = await mailJson<{ Subject: string; Text: string }>(mailUrl, `/api/v1/message/${id}`);
      return { subject: message.Subject, text: message.Text };
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, MAIL_POLL_MS));
  }
}

/**
 * An account made the way tests/db/helpers.ts makes one: an invitation,
 * confirmed at once and never sent. A confirmed account is sent the sign-in
 * code email; an unconfirmed one would be sent the confirmation email instead.
 */
async function makeAccount(admin: SupabaseClient, email: string): Promise<string> {
  const invited = await admin.auth.admin.generateLink({ type: "invite", email });
  if (invited.error || !invited.data.user) throw new StepError("making its account", invited.error?.status);
  const confirmed = await admin.auth.admin.updateUserById(invited.data.user.id, { email_confirm: true });
  if (confirmed.error) throw new StepError("making its account", confirmed.error.status);
  return invited.data.user.id;
}

/**
 * Delete what one code email left: the account, which takes the sign-in
 * service's rows for it along; its sign-in email record and the service's
 * log entries, which stay after a deletion; and the email. The account goes
 * first, so that the service cannot stamp it again in between.
 */
async function forget(mailUrl: string, sql: postgres.Sql, email: string): Promise<void> {
  await sql.begin(async (tx) => {
    const gone = await tx<{ id: string }[]>`delete from auth.users where email = ${email} returning id`;
    for (const { id } of gone) {
      await tx`delete from private.sign_in_emails where user_id = ${id}`;
      await tx`select private.forget_sign_in_records(${id}::uuid, ${email})`;
    }
    // No account: the entries that name the address, if the service wrote any.
    if (gone.length === 0) await tx`select private.forget_sign_in_records(${null}::uuid, ${email})`;
  });
  const ids = await messageIds(mailUrl, email);
  // Never an empty list: the mail catcher takes that as "delete every message".
  if (ids.length === 0) return;
  const reply = await fetch(`${mailUrl}/api/v1/messages`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ IDs: ids }),
  });
  await reply.body?.cancel();
  if (!reply.ok) throw new Error(`The sign-in email check could not delete its email from the mail catcher: ${reply.status}.`);
}

export type AskOptions = {
  /** Called once an email has arrived, before anything is deleted. For the check's own test. */
  observe?: (account: CheckAccount) => Promise<void>;
};

/**
 * One code email, asked for as the sign-in page asks (src/lib/auth/request-code.ts),
 * for a new account of the check's own, then forgotten. Any failure before the
 * email counts as "not yet", except a failure to forget, which stops the run.
 */
export function askOnce(stack: Stack, sql: postgres.Sql, subject: string, { observe }: AskOptions = {}): () => Promise<Seen> {
  const admin = createClient(stack.url, stack.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const send = async (email: string): Promise<{ seen: Seen; id?: string }> => {
    let step = "making its account";
    try {
      const id = await makeAccount(admin, email);
      step = "asking for a code";
      const reply = await fetch(`${stack.url.replace(/\/+$/, "")}/auth/v1/otp`, {
        method: "POST",
        headers: { apikey: stack.anonKey, "content-type": "application/json" },
        body: JSON.stringify({ email, create_user: false }),
      });
      await reply.body?.cancel();
      if (!reply.ok) throw new StepError(step, reply.status);
      step = "reading the mail catcher";
      const mail = await firstMail(stack.mailUrl, email);
      return mail ? { seen: seenIn(mail, subject), id } : { seen: { kind: "none" } };
    } catch (error) {
      const failed = error instanceof StepError ? error : new StepError(step, statusOf(error));
      return { seen: { kind: "failed", reason: `${failed.step}${failed.status === undefined ? "" : ` (${failed.status})`}` } };
    }
  };

  return async () => {
    const email = `${CHECK_ADDRESS}-${randomUUID()}@example.test`;
    try {
      const { seen, id } = await send(email);
      if (id !== undefined) await observe?.({ id, email });
      return seen;
    } finally {
      await forget(stack.mailUrl, sql, email);
    }
  };
}

const say = (line: string) => void process.stdout.write(`${line}\n`);

/**
 * The global setup's wait. It holds the stack's lock shared, as a test file
 * does, so that no file of another run that runs alone, such as one that
 * counts every account or every sign-in email, sees the check's account.
 */
export async function waitForOwnSignInEmail(local: Stack & Pick<LocalSupabase, "dbUrl">, log: (line: string) => void = say): Promise<Waited> {
  const subject = ownSubject();
  const lock = await takeStackLock({ dbUrl: local.dbUrl, mode: "shared", file: "tests/db/global-setup.ts" });
  try {
    const waited = await waitForOwnEmail(askOnce(local, lock.sql, subject), subject);
    const before = waited.asked > 1 ? `; before it, ${summary(waited.seen)}` : "";
    log(`The local stack sent Tuckaway's own sign-in email in ${(waited.ms / 1000).toFixed(1)} seconds, at code email ${waited.asked}${before} (USE-229).`);
    return waited;
  } finally {
    await lock.release();
  }
}
