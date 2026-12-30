import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { fillFlow, googleIdentityData, linkGoogle, returnAccount, returnIdentity, returnReads, returnSteps, serviceRole, startGoogle, swapFindsAccount, WORKSPACE, type GoogleAccount } from "./google-return";
import { blockedBy, createAccount } from "./helpers";

// USE-242 (threat 233, decision 208): a trigger on the sign-in service's
// auth.flow_state, flow_state_account_exists, refuses a row that names an
// account that no longer exists, at the moment the row gets its account. A
// Google sign-in that comes back from Google in the last milliseconds of its
// account's deletion, after the deletion has cleared the account's sign-in
// records, then fails and rolls back with its log row, instead of keeping
// Google's tokens and the address. Google can't answer on the local stack,
// so the service's statements stand in for it, in its order (v2.199.0, the
// local image), on its own role, which owns the table
// (tests/db/google-return.ts). The real service against the trigger is QA's
// run with a stand-in sign-in provider (plan 21bcce71, test 9).

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const service = serviceRole(local.dbUrl);
// A deletion on a connection of its own, and one to watch who waits for whom.
const deleter = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const watcher = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

type Account = { id: string; email: string };
type Linked = GoogleAccount & { flow: string };

const made: Account[] = [];
const flows: string[] = [];

afterAll(async () => {
  try {
    // The accounts no case deleted, then every account's sign-in records, which a plain delete leaves.
    for (const a of made) await sql`select private.delete_account_now(${a.id}::uuid)`;
    for (const a of made) await sql`select private.forget_sign_in_records(${a.id}::uuid, ${a.email})`;
    await sql`delete from auth.flow_state where id = any(${flows}::uuid[])`;
  } finally {
    await Promise.all([sql, service, deleter, watcher].map((conn) => conn.end()));
  }
});

const REFUSED = "error:23503:flow_state_account_missing";
const ROLLBACK = new Error("rollback");

/** A call's answer, or its error's code and message: for a refusal, the trigger's fixed word. */
const ended = (run: Promise<string>) => run.catch((error: { code?: string; message?: string }) => `error:${error.code ?? "unknown"}:${error.message ?? ""}`);

/** A write's end: "written", or its error. */
const wrote = (run: Promise<unknown>) => ended(run.then(() => "written"));

/** An account at a made-up address of the made-up Workspace domain, deleted after the file if no case deletes it. */
async function account(): Promise<Account> {
  const email = `flow-guard-${randomUUID()}@${WORKSPACE}`;
  const a = { id: await createAccount(email), email };
  made.push(a);
  return a;
}

/** A Google sign-in in progress, as the service's /authorize makes it: a row with no account. */
async function startFlow(): Promise<string> {
  const id = await startGoogle(service);
  flows.push(id);
  return id;
}

/** An account with a Google identity linked, as a first Google return links it, and a Google sign-in in progress. */
async function linked(): Promise<Linked> {
  const a = await account();
  return { ...a, identityId: await linkGoogle(service, a.id, a.email), flow: await startFlow() };
}

/** A row that names `userId` from its insert, as a code request with a PKCE challenge makes one (api/magic_link.go:149). */
async function insertFlow(userId: string): Promise<string> {
  const id = randomUUID();
  flows.push(id);
  await service`insert into auth.flow_state (id, user_id, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
                values (${id}, ${userId}, 'email', 'magiclink', ${randomUUID()}, 's256', ${randomUUID()}, now(), now())`;
  return id;
}

/** The row's account, and whether it holds Google's tokens; null once it is gone. */
async function flowOf(id: string): Promise<{ userId: string | null; tokens: boolean } | null> {
  const [row] = await sql`select user_id, provider_access_token is not null as tokens from auth.flow_state where id = ${id}`;
  return row ? { userId: (row.user_id as string | null) ?? null, tokens: row.tokens as boolean } : null;
}

/** What names the account: its row, flow-state rows by its id, and log rows by its id or its address, matched as forget_sign_in_records matches them. */
async function naming(a: Account): Promise<{ account: number; flows: number; log: number }> {
  const [row] = await sql`
    select (select count(*)::int from auth.users where id = ${a.id}) as account,
           (select count(*)::int from auth.flow_state where user_id = ${a.id}) as flows,
           (select count(*)::int from auth.audit_log_entries l
             where l.payload ->> 'actor_id' = ${a.id} or l.payload -> 'traits' ->> 'user_id' = ${a.id}
                or lower(l.payload ->> 'actor_username') = lower(${a.email}) or lower(l.payload -> 'traits' ->> 'user_email') = lower(${a.email})) as log`;
  return { account: row.account as number, flows: row.flows as number, log: row.log as number };
}

/** private.delete_account_now on `deleter`, as the owner runs it, in a transaction of its own: its answer or its error. */
const deletion = (id: string) =>
  ended(
    deleter.begin(async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      const [row] = await tx`select private.delete_account_now(${id}::uuid) as answer`;
      return row.answer as string;
    }),
  );

describe("a flow-state row gets an account only while that account exists (USE-242, threat 233)", () => {
  it("1. an insert that names an account is written, as is one that names none, as a Google sign-in's start makes it; one that names an account that doesn't exist is refused and writes nothing", async () => {
    const a = await account();
    expect(await flowOf(await insertFlow(a.id))).toEqual({ userId: a.id, tokens: false });
    expect(await flowOf(await startFlow())).toEqual({ userId: null, tokens: false });
    const missing = randomUUID();
    expect(await wrote(insertFlow(missing))).toBe(REFUSED);
    expect(await sql`select 1 from auth.flow_state where user_id = ${missing}`).toHaveLength(0);
  });

  it("2. the Google return's fill of an empty row, every column written, is written for an account and refused for one that doesn't exist, which leaves the row as it was", async () => {
    const a = await account();
    const flow = await startFlow();
    expect(await wrote(service.begin((tx) => fillFlow(tx, a.id, flow)))).toBe("written");
    expect(await flowOf(flow)).toEqual({ userId: a.id, tokens: true });
    const other = await startFlow();
    expect(await wrote(service.begin((tx) => fillFlow(tx, randomUUID(), other)))).toBe(REFUSED);
    expect(await flowOf(other)).toEqual({ userId: null, tokens: false });
  });

  it("3. a row that already names a deleted account is rewritten with that account, as the service's code check does, and deleted, as its swap does", async () => {
    const a = await account();
    const flow = await insertFlow(a.id);
    // A plain delete forgets no sign-in record, as a deletion in the Supabase dashboard doesn't.
    await sql`delete from auth.users where id = ${a.id}`;
    expect(await flowOf(flow)).toEqual({ userId: a.id, tokens: false });
    // Every column, the account as read, and the time the code was issued (models/flow_state.go:217–223).
    const rewrite = service.begin(
      (tx) => tx`
        update auth.flow_state
           set user_id = ${a.id}, auth_code = auth_code, code_challenge_method = code_challenge_method, code_challenge = code_challenge,
               provider_type = provider_type, provider_access_token = provider_access_token, provider_refresh_token = provider_refresh_token,
               updated_at = now(), authentication_method = authentication_method, auth_code_issued_at = now(), invite_token = invite_token,
               referrer = referrer, oauth_client_state_id = oauth_client_state_id, linking_target_id = linking_target_id, email_optional = email_optional
         where id = ${flow}`,
    );
    expect(await wrote(rewrite)).toBe("written");
    expect(await service`delete from auth.flow_state where id = ${flow} returning id`).toHaveLength(1);
  });
});

/**
 * A plain deletion of the account on `deleter`, held open: `end(true)`
 * commits it and `end(false)` rolls it back. Resolves once the account's row
 * is deleted, with the transaction's process id.
 */
async function openDeletion(id: string) {
  let decide!: (commit: boolean) => void;
  const decided = new Promise<boolean>((resolve) => (decide = resolve));
  let opened!: (pid: number) => void;
  const ready = new Promise<number>((resolve) => (opened = resolve));
  const done = deleter
    .begin(async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      await tx`delete from auth.users where id = ${id}`;
      opened(pid as number);
      if (!(await decided)) throw ROLLBACK;
      return "committed";
    })
    .catch((error: { code?: string }) => (error === ROLLBACK ? "rolled back" : `error:${error.code ?? "unknown"}`));
  const pid = await Promise.race([ready, done]);
  if (typeof pid === "string") throw new Error(`the deletion ended before it was held: ${pid}`);
  return { pid, end: (commit: boolean) => (decide(commit), done) };
}

/** The Google return's fill on `service`, in a transaction of its own: its process id once it is sent, and its end. */
async function startFill(userId: string, flowId: string) {
  let sent!: (pid: number) => void;
  const ready = new Promise<number>((resolve) => (sent = resolve));
  const end = ended(
    service.begin(async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      sent(pid as number);
      await fillFlow(tx, userId, flowId);
      return "written";
    }),
  );
  const pid = await Promise.race([ready, end]);
  if (typeof pid === "string") throw new Error(`the fill ended before it was sent: ${pid}`);
  return { pid, end };
}

describe("4. the trigger waits for a deletion of the account in progress, as a foreign key's check does", () => {
  it.each([
    ["commits: the fill is then refused, and the row stays empty", true, REFUSED],
    ["rolls back: the fill is then written", false, "written"],
  ])("when the deletion %s", async (_what, commit, filled) => {
    const a = await account();
    const flow = await startFlow();
    const open = await openDeletion(a.id);
    try {
      const fill = await startFill(a.id, flow);
      await blockedBy(watcher, fill.pid, open.pid, fill.end, { what: "the fill" });
      expect(await open.end(commit)).toBe(commit ? "committed" : "rolled back");
      expect(await fill.end).toBe(filled);
    } finally {
      // Ends the deletion when a step above failed too.
      await open.end(false);
    }
    expect(await flowOf(flow)).toEqual(commit ? { userId: null, tokens: false } : { userId: a.id, tokens: true });
  }, 60_000);
});

/**
 * As the sign-in service's own migrations run when it starts: `change` on
 * auth.flow_state as the table's owner, then each write in a savepoint,
 * answering "written" or its error. All in a transaction that is always
 * rolled back, since it holds the whole table while it is open.
 */
async function afterUpgrade(change: string, writes: ((tx: postgres.TransactionSql) => Promise<unknown>)[]): Promise<string[]> {
  const answers: string[] = [];
  await service
    .begin(async (tx) => {
      await tx`set local lock_timeout = '10s'`;
      await tx.unsafe(change);
      for (const write of writes) answers.push(await wrote(tx.savepoint((sp) => write(sp))));
      throw ROLLBACK;
    })
    .catch((error) => {
      if (error !== ROLLBACK) throw error;
    });
  return answers;
}

/** An insert whose `column` holds `value`, the column named as the upgrade left it. */
const insertNaming = (column: string, value: string) => (tx: postgres.TransactionSql) =>
  tx.unsafe(
    `insert into auth.flow_state (id, ${column}, provider_type, authentication_method, auth_code, code_challenge_method, code_challenge, created_at, updated_at)
     values ($1, $2, 'email', 'magiclink', $3, 's256', $4, now(), now())`,
    [randomUUID(), value, randomUUID(), randomUUID()],
  );

describe("5. the sign-in service's own migrations still run with the trigger in place, which lets every row through where they change the column (stand-ins, each rolled back)", () => {
  it("renaming user_id: the change runs, and a row naming an account that doesn't exist under the new name is written", async () => {
    expect(await afterUpgrade("alter table auth.flow_state rename column user_id to user_id_renamed", [insertNaming("user_id_renamed", randomUUID())])).toEqual(["written"]);
  });

  it("changing user_id's type to text: the change runs, a value that isn't a uuid is written, and a uuid naming no account is still refused", async () => {
    const a = await account();
    const answers = await afterUpgrade("alter table auth.flow_state alter column user_id type text", [
      insertNaming("user_id", "not-a-uuid"),
      insertNaming("user_id", randomUUID()),
      insertNaming("user_id", a.id),
    ]);
    expect(answers).toEqual(["written", REFUSED, "written"]);
  });

  it("adding a column: the change runs, and the trigger still writes a row for an account and refuses one for an account that doesn't exist", async () => {
    const a = await account();
    const answers = await afterUpgrade("alter table auth.flow_state add column made_up_column text", [insertNaming("user_id", a.id), insertNaming("user_id", randomUUID())]);
    expect(answers).toEqual(["written", REFUSED]);
  });
});

/**
 * Run `first` in a transaction on `service` and keep it open: `finish` runs
 * `second` and commits, and resolves with its answer or its error. Resolves
 * once `first` has run.
 */
async function holdReturn(first: (tx: postgres.TransactionSql) => Promise<unknown>, second: (tx: postgres.TransactionSql) => Promise<string>) {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  let held!: () => void;
  const ready = new Promise<void>((resolve) => (held = resolve));
  const done = ended(
    service.begin(async (tx) => {
      await tx`set local lock_timeout = '20s'`;
      await first(tx);
      held();
      await gate;
      return second(tx);
    }),
  );
  const opened = await Promise.race([ready, done]);
  if (typeof opened === "string") throw new Error(`the held return ended before its writes: ${opened}`);
  return { finish: () => (go(), done) };
}

// The USE-242 upgrade note, step 5: if the project ever refuses to drop the
// trigger, the owner empties its function instead. Its line, run here as the
// SQL Editor runs it, as postgres, in a transaction that is rolled back.
describe("the upgrade note's way to let every row through if the trigger can't be dropped (USE-242 note, step 5)", () => {
  it("keeps the trigger, and a row naming an account that doesn't exist is then written", async () => {
    const notes = readFileSync(fileURLToPath(new URL("../../docs/UPGRADE_NOTES.md", import.meta.url)), "utf8");
    const lines = notes
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("create or replace function private.flow_state_account_exists()"));
    expect(lines).toHaveLength(1);
    let answers: string[] = [];
    await sql
      .begin(async (tx) => {
        await tx`set local lock_timeout = '10s'`;
        await tx.unsafe(lines[0]);
        const [row] = await tx`select count(*)::int as n from pg_trigger where tgrelid = 'auth.flow_state'::regclass and tgname = 'flow_state_account_exists' and tgenabled = 'O'`;
        answers = [await wrote(tx.savepoint((sp) => insertNaming("user_id", randomUUID())(sp))), `triggers:${row.n}`];
        throw ROLLBACK;
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
      });
    expect(answers).toEqual(["written", "triggers:1"]);
    // Rolled back, so the trigger refuses such a row again.
    expect(await wrote(insertFlow(randomUUID()))).toBe(REFUSED);
  });
});

describe("6. a Google sign-in that comes back after its account's deletion leaves nothing (Done when, line 2)", () => {
  it("its return (stand-in) reads the account, the deletion runs and commits, and the return's writes then end at its flow-state row: refused, with no flow-state row and no log row naming the account", async () => {
    const a = await linked();
    // DetermineAccountLinking's reads of the identity and the account, which take no lock.
    const r = await holdReturn(
      (tx) => returnReads(tx, a),
      async (tx) => {
        // 411, 414 and 417 find nothing, and the log row is written (479): the service's library doesn't check row counts.
        await returnIdentity(tx, a);
        return returnAccount(tx, a, a.flow);
      },
    );
    try {
      expect(await deletion(a.id)).toBe("deleted");
      expect(await r.finish()).toBe(REFUSED);
    } finally {
      await r.finish();
    }
    expect(await naming(a)).toEqual({ account: 0, flows: 0, log: 0 });
    // The return's own row is as Google's start left it: no account and no tokens, so its code finds no account.
    expect(await flowOf(a.flow)).toEqual({ userId: null, tokens: false });
    expect(await swapFindsAccount(sql, a.flow)).toBe(false);
  }, 60_000);
});

describe("7. Google sign-in works as before (Done when, line 3): the sign-in service's steps, in its order, as its role", () => {
  it("the start makes a row with no account", async () => {
    expect(await flowOf(await startFlow())).toEqual({ userId: null, tokens: false });
  });

  it("a first return for an existing account links its identity, writes the account, logs, and fills the row with it (336, 340, 344, 479, 242–248)", async () => {
    const a = await account();
    const flow = await startFlow();
    const returned = await ended(
      service.begin(async (tx) => {
        const identityId = await linkGoogle(tx, a.id, a.email);
        return returnAccount(tx, { ...a, identityId }, flow);
      }),
    );
    expect(returned).toBe("committed");
    expect(await flowOf(flow)).toEqual({ userId: a.id, tokens: true });
    expect(await swapFindsAccount(sql, flow)).toBe(true);
  });

  // Rolled back once the row is filled: sign-ups are off in the service, so
  // it never makes an account here, and one made by hand is left on no stack.
  it("a return that makes the account earlier in its own transaction fills the row with it (397–401, then 242–248)", async () => {
    const a = { id: randomUUID(), email: `flow-guard-new-${randomUUID()}@${WORKSPACE}` };
    const flow = await startFlow();
    let filled: Record<string, unknown> | undefined;
    await service
      .begin(async (tx) => {
        await tx`
          insert into auth.users (instance_id, id, aud, role, email, encrypted_password, confirmation_token, recovery_token, email_change_token_new, email_change,
                                  is_super_admin, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
          values ('00000000-0000-0000-0000-000000000000', ${a.id}, 'authenticated', 'authenticated', ${a.email}, '', '', '', '', '',
                  false, '{"provider": "google", "providers": ["google"]}'::jsonb, ${tx.json(googleIdentityData(a.email) as postgres.JSONValue)}, now(), now())`;
        const identityId = await linkGoogle(tx, a.id, a.email);
        await tx`update auth.users set email_confirmed_at = now() where id = ${a.id}`;
        expect(await returnAccount(tx, { ...a, identityId }, flow)).toBe("committed");
        [filled] = await tx`select user_id, provider_access_token is not null as tokens from auth.flow_state where id = ${flow}`;
        throw ROLLBACK;
      })
      .catch((error) => {
        if (error !== ROLLBACK) throw error;
      });
    expect({ ...filled }).toEqual({ user_id: a.id, tokens: true });
    expect(await flowOf(flow)).toEqual({ userId: null, tokens: false });
    expect(await sql`select 1 from auth.users where id = ${a.id}`).toHaveLength(0);
  });

  it("a return for an account already linked fills the row (411–417, 479, 242–248), and the swap then logs, opens a session and deletes the row (api/token.go:328–350)", async () => {
    const a = await linked();
    expect(await ended(service.begin((tx) => returnSteps(tx, a, a.flow)))).toBe("committed");
    expect(await flowOf(a.flow)).toEqual({ userId: a.id, tokens: true });
    const swapped = await ended(
      service.begin(async (tx) => {
        const payload = { actor_id: a.id, actor_via_sso: false, actor_username: a.email, action: "login", log_type: "account", traits: { provider_type: "google" } };
        await tx`insert into auth.audit_log_entries (instance_id, id, payload, created_at, ip_address)
                 values ('00000000-0000-0000-0000-000000000000', ${randomUUID()}, ${tx.json(payload)}, now(), '')`;
        await tx`insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (gen_random_uuid(), ${a.id}, now(), now(), 'aal1')`;
        await tx`update auth.users set last_sign_in_at = now() where id = ${a.id}`;
        return `flows:${(await tx`delete from auth.flow_state where id = ${a.flow} returning id`).length}`;
      }),
    );
    expect(swapped).toBe("flows:1");
    expect(await flowOf(a.flow)).toBeNull();
  });
});
