import postgres from "postgres";

// A lock on the whole local stack, for test runs that share one (USE-44).
//
// The job queue and the image clean-up queue are shared by every account on a
// stack: a claim takes any account's due row, the global cap counts every
// running job, and the fair order reads every account with work due. So a
// test that claims cannot keep to its own rows, and two runs on one stack take
// each other's. Every database and built-app test file holds this lock while
// it runs (tests/stack-setup.ts): shared, beside other runs' files, or
// exclusive for the files in tests/db/stack-alone.json, which then run beside
// no file of another run. The claims and worker runs in the tests stay the
// real ones, and nothing in the app changes for them.
//
// The app's own worker, started by a dev server or by `pnpm worker:run`, does
// not take this lock, and neither does a run of a branch without it.

export type LockKey = readonly [number, number];
export type LockMode = "shared" | "exclusive";

/**
 * The ASCII of "tuck" and "test", in the two-key form. Every advisory lock of
 * the app (the claim lock, each account's "don't analyze" lock, the capture
 * token lock) takes one key, and Postgres keeps the two forms' keys apart, so
 * no save, retry or claim ever waits on this lock.
 */
export const STACK_LOCK: LockKey = [0x7475636b, 0x74657374];

/** The address of every account the tests make. */
export const TEST_ACCOUNTS = "%@example.test";

export const WAITING = "waiting for another test run on this stack";

const MINUTE = 60_000;

/**
 * Where the lock's lines go by default: straight to stdout, as the search
 * timing line does. Vitest 5's reporter for AI agents hides console output
 * from files that pass, so a console line would never be seen there.
 */
const say = (line: string) => void process.stdout.write(`${line}\n`);

/**
 * The host and port of a database on this machine. Anything else is refused
 * before a connection is made: an exclusive file writes to other accounts'
 * rows. Both go to postgres.js as options of their own, so it connects there
 * whatever else the address names; given a host, it would not read the
 * address's port.
 */
export function localAddress(dbUrl: string): { host: string; port: number } {
  let address: URL | undefined;
  try {
    address = new URL(dbUrl);
  } catch {
    // Not an address at all: refused below.
  }
  const host = address?.hostname;
  if (!address || (host !== "127.0.0.1" && host !== "localhost")) {
    // The address is not repeated: it can carry a password.
    throw new Error("Refusing to run the tests against a database that is not on this machine.");
  }
  return { host, port: Number(address.port) || 5432 };
}

export type StackLockOptions = {
  dbUrl: string;
  mode: LockMode;
  /** The test file, shown in `pg_stat_activity` beside the lock it holds or waits for. */
  file: string;
  key?: LockKey;
  /** How long to wait for other runs before giving up. */
  lockTimeoutMs?: number;
  /** When to say that the file is waiting, and how often after that. */
  noticeAfterMs?: number;
  noticeEveryMs?: number;
  notice?: (line: string) => void;
};

export type StackLock = {
  /** The connection whose session holds the lock. */
  sql: postgres.Sql;
  /** Let go: the lock goes with the session. */
  release: () => Promise<void>;
};

/**
 * Wait for the lock and take it. Postgres queues waiters in the order they
 * came, so a file waiting for the lock alone holds back later files that would
 * share it, and shared holders cannot keep it from that file for ever.
 */
export async function takeStackLock(options: StackLockOptions): Promise<StackLock> {
  const { mode, file, key = STACK_LOCK, lockTimeoutMs = 20 * MINUTE, noticeAfterMs = 5000, noticeEveryMs = MINUTE } = options;
  const notice = options.notice ?? say;
  const sql = postgres(options.dbUrl, {
    ...localAddress(options.dbUrl),
    max: 1,
    onnotice: () => {},
    // The lock lasts as long as this one session. By default postgres.js
    // closes a connection after 30 to 60 minutes, and the lock with it.
    max_lifetime: null,
    idle_timeout: null,
    connection: {
      application_name: `tuckaway-tests-stack-lock ${mode} ${file}`,
      lock_timeout: lockTimeoutMs,
      statement_timeout: 0,
      idle_session_timeout: 0,
    },
  });

  let timer: NodeJS.Timeout | undefined;
  const sayWaiting = (delay: number) => {
    timer = setTimeout(() => {
      notice(WAITING);
      sayWaiting(noticeEveryMs);
    }, delay);
  };
  sayWaiting(noticeAfterMs);
  try {
    if (mode === "exclusive") await sql`select pg_advisory_lock(${key[0]}::int4, ${key[1]}::int4)`;
    else await sql`select pg_advisory_lock_shared(${key[0]}::int4, ${key[1]}::int4)`;
  } catch (error) {
    await sql.end({ timeout: 5 });
    // lock_timeout ran out.
    if ((error as { code?: unknown }).code === "55P03") {
      const waited = lockTimeoutMs % MINUTE === 0 ? `${lockTimeoutMs / MINUTE} minutes` : `${lockTimeoutMs / 1000} seconds`;
      throw Object.assign(
        new Error(
          `Gave up after ${waited} waiting for another test run on this stack. ` +
            "pg_stat_activity shows the files that hold the lock or wait for it, as application_name tuckaway-tests-stack-lock.",
        ),
        { code: "55P03" },
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return { sql, release: () => sql.end({ timeout: 5 }) };
}

export type Counts = { jobs: number; cleanups: number };

export type AccountRule = {
  /** A LIKE pattern for the addresses of test accounts. */
  testAccounts?: string;
  /** The running file's own accounts, which are never left over. */
  own?: string[];
};

/**
 * Park the work that test accounts left on the stack where no claim reaches
 * it: running rows and rows due within a day go back in the queue, unlocked,
 * due a year from now. Rows due later are not touched, so a row already
 * parked keeps its time; `greatest` would keep it for a running row too.
 *
 * Under the exclusive lock no test file of any run is in progress, and every
 * file makes its accounts after it takes the lock and deletes them before it
 * lets go. So every test account on the stack now belongs to a run that
 * stopped before cleaning up. Only queue state changes: never an item, its
 * content, usage or a file.
 */
export async function setAsideLeftovers(sql: postgres.Sql, { testAccounts = TEST_ACCOUNTS, own = [] }: AccountRule = {}): Promise<Counts> {
  const jobs = await sql`
    update public.jobs j
       set status = 'queued', locked_at = null, lock_token = null,
           run_after = greatest(j.run_after, now() + interval '1 year')
     where j.user_id in (select u.id from auth.users u where u.email like ${testAccounts})
       and j.user_id <> all (${own}::uuid[])
       and (j.status = 'running' or (j.status = 'queued' and j.run_after < now() + interval '1 day'))`;
  const cleanups = await sql`
    update public.image_cleanups c
       set status = 'queued', locked_at = null, lock_token = null,
           run_after = greatest(c.run_after, now() + interval '1 year')
     where c.user_id in (select u.id from auth.users u where u.email like ${testAccounts})
       and c.user_id <> all (${own}::uuid[])
       and (c.status = 'running' or (c.status = 'queued' and c.run_after < now() + interval '1 day'))`;
  return { jobs: jobs.count, cleanups: cleanups.count };
}

/**
 * The work of every other account that a claim could take while a file runs:
 * running, or due within a day, the same rows the set-aside parks for test
 * accounts. A retry that falls due during the file counts as much as one due
 * now.
 */
export async function otherAccountsWork(sql: postgres.Sql, { testAccounts = TEST_ACCOUNTS, own = [] }: AccountRule = {}): Promise<Counts> {
  const [row] = await sql<Counts[]>`
    select
      (select count(*)::int from public.jobs j
        where not exists (select 1 from auth.users u where u.id = j.user_id and u.email like ${testAccounts})
          and j.user_id <> all (${own}::uuid[])
          and (j.status = 'running' or (j.status = 'queued' and j.run_after < now() + interval '1 day'))) as jobs,
      (select count(*)::int from public.image_cleanups c
        where not exists (select 1 from auth.users u where u.id = c.user_id and u.email like ${testAccounts})
          and c.user_id <> all (${own}::uuid[])
          and (c.status = 'running' or (c.status = 'queued' and c.run_after < now() + interval '1 day'))) as cleanups`;
  return row;
}

export function otherWorkMessage({ jobs, cleanups }: Counts): string {
  return (
    `Accounts that are not test accounts have ${jobs} jobs and ${cleanups} image clean-ups on this stack that are running or due within a day. ` +
    "This file runs alone on the stack, where its claims or timings would meet that work, so it stops and leaves the work as it is. " +
    "Let that work finish, ask whoever looks after the stack to clear it, or run the tests on a stack of your own."
  );
}

export type StartOptions = AccountRule & {
  /** How long other accounts' work may take to finish before the file stops. */
  waitMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
};

/**
 * What a file that runs alone does once it holds the lock, before it makes
 * any account: set aside what test runs left, then wait for other accounts'
 * work to be done. The tests never write to an account that is not a test
 * account, so if that work stays, the file stops.
 */
export async function startAlone(sql: postgres.Sql, options: StartOptions = {}): Promise<void> {
  const { waitMs = MINUTE, pollMs = 1000, log = say, ...rule } = options;
  const setAside = await setAsideLeftovers(sql, rule);
  if (setAside.jobs > 0 || setAside.cleanups > 0) {
    // Counts only: never an account, an item or a path.
    log(`set aside the work of test runs that stopped: ${setAside.jobs} jobs and ${setAside.cleanups} image clean-ups`);
  }
  const deadline = Date.now() + waitMs;
  for (;;) {
    const other = await otherAccountsWork(sql, rule);
    if (other.jobs === 0 && other.cleanups === 0) return;
    if (Date.now() >= deadline) throw new Error(otherWorkMessage(other));
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
