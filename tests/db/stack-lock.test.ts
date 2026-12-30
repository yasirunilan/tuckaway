import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi, type RunnerTestSuite } from "vitest";

import { skipFile } from "../stack-runner";
import { createAccount, deleteAccount } from "./helpers";
import { SEALED_SHAPE } from "./queue-helpers";
import alone from "./stack-alone.json";
import {
  localAddress,
  lockHolders,
  lockModeOf,
  lockName,
  NAME_LIMIT,
  otherAccountsWork,
  OtherWorkError,
  otherWorkMessage,
  recordStop,
  setAsideLeftovers,
  skipNote,
  STACK_LOCK,
  startAlone,
  stopOf,
  takeStackLock,
  testFileOf,
  WAITING,
  type LockKey,
  type LockMode,
  type StackLockOptions,
} from "./stack-lock";

// The lock that keeps test runs which share a stack out of each other's
// queues (USE-44). This file is listed in stack-alone.json, so the setup
// holds the stack lock alone while it runs. The lock's own behaviour is
// tested on a key of the same form that nothing else takes.

const local = inject("supabase");
// A connection of the test's own, which takes no stack lock.
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const SCRATCH: LockKey = [STACK_LOCK[0], 1];

type Taken = { shared: boolean; exclusive: boolean };

/** Whether this connection can take the lock on `key` now, in each mode. It lets go at once of what it took. */
async function canTake(key: LockKey): Promise<Taken> {
  const [{ shared }] = await sql`select pg_try_advisory_lock_shared(${key[0]}::int4, ${key[1]}::int4) as shared`;
  if (shared) await sql`select pg_advisory_unlock_shared(${key[0]}::int4, ${key[1]}::int4)`;
  const [{ exclusive }] = await sql`select pg_try_advisory_lock(${key[0]}::int4, ${key[1]}::int4) as exclusive`;
  if (exclusive) await sql`select pg_advisory_unlock(${key[0]}::int4, ${key[1]}::int4)`;
  return { shared, exclusive };
}

let atFirstHook: Taken;

beforeAll(async () => {
  // This file's first hook. The setup's hook ran before it, or the lock is free here.
  atFirstHook = await canTake(STACK_LOCK);
});

afterAll(async () => {
  await sql.end();
});

async function until(condition: () => Promise<boolean>, what: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What is written to stdout while `run` runs. The lock's own lines go there,
 * not to the console, so that every reporter shows them.
 */
async function stdoutOf(run: () => Promise<void>): Promise<string[]> {
  const written: string[] = [];
  const spy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return written;
}

describe("the stack lock, while a file that runs alone is running", () => {
  it("is held before the file's own first hook runs", () => {
    expect(atFirstHook).toEqual({ shared: false, exclusive: false });
  });

  it("cannot be taken by another connection in either mode", async () => {
    expect(await canTake(STACK_LOCK)).toEqual({ shared: false, exclusive: false });
    // The same check finds a key that nobody holds free in both modes.
    expect(await canTake(SCRATCH)).toEqual({ shared: true, exclusive: true });
  });

  it("is held alone by one connection that names the file", async () => {
    const holders = await sql`
      select a.application_name, l.mode
        from pg_catalog.pg_locks l join pg_catalog.pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and l.granted and l.objsubid = 2
         and l.classid::int8 = ${STACK_LOCK[0]}::int8 and l.objid::int8 = ${STACK_LOCK[1]}::int8`;
    expect(holders).toEqual([{ application_name: "tuckaway-tests-stack-lock exclusive db/stack-lock", mode: "ExclusiveLock" }]);
  });

  it("is taken alone by every file in the list, and the list names only files that exist", () => {
    for (const file of Object.keys(alone)) expect(existsSync(new URL(`../../${file}`, import.meta.url)), file).toBe(true);
    expect(Object.keys(alone)).toContain("tests/db/stack-lock.test.ts");
    for (const file of Object.keys(alone)) expect(lockModeOf(file), file).toBe("exclusive");
    expect(lockModeOf("tests/db/long-items.test.ts")).toBe("shared");
    // Only the list's own entries: nothing an object inherits.
    expect(lockModeOf("constructor")).toBe("shared");
    expect(testFileOf(fileURLToPath(import.meta.url))).toBe("tests/db/stack-lock.test.ts");
  });
});

describe("the name a lock connection shows in pg_stat_activity", () => {
  const testFiles = ["db", "built"].flatMap((folder) =>
    readdirSync(new URL(`../${folder}`, import.meta.url))
      .filter((name) => name.endsWith(".test.ts"))
      .map((name) => `tests/${folder}/${name}`),
  );

  it("holds every test file's name whole, within the 63 bytes Postgres keeps, and tells the files apart", () => {
    expect(testFiles).toContain("tests/db/stack-lock.test.ts");
    for (const file of testFiles) {
      const short = file.replace(/^tests\//, "").replace(/\.test\.ts$/, "");
      for (const mode of ["shared", "exclusive"] as const) {
        const name = lockName(mode, file);
        expect(name, file).toBe(`tuckaway-tests-stack-lock ${mode} ${short}`);
        expect(Buffer.byteLength(name), file).toBeLessThanOrEqual(NAME_LIMIT);
      }
    }
    expect(new Set(testFiles.map((file) => lockName("exclusive", file))).size).toBe(testFiles.length);
  });

  it("is what pg_stat_activity shows, uncut, for the longest name of any test file", async () => {
    const longest = testFiles.reduce((a, b) => (lockName("exclusive", b).length > lockName("exclusive", a).length ? b : a));
    const lock = await takeStackLock({ dbUrl: local.dbUrl, mode: "exclusive", file: longest, key: SCRATCH, notice: () => {} });
    try {
      const [{ pid }] = await lock.sql`select pg_backend_pid() as pid`;
      const [{ name }] = await sql`select application_name as name from pg_catalog.pg_stat_activity where pid = ${pid}`;
      expect(name).toBe(lockName("exclusive", longest));
      expect(await lockHolders(sql, SCRATCH)).toEqual([`${name} (pid ${pid})`]);
    } finally {
      await lock.release();
    }
  });

  it("is cut where a reader can see it when a name is too long, and holds printable ASCII only", () => {
    const long = lockName("exclusive", `tests/db/${"a-very-long-name-".repeat(5)}.test.ts`);
    expect(long).toHaveLength(NAME_LIMIT);
    expect(long).toMatch(/^tuckaway-tests-stack-lock exclusive db\/a-very-long-name-.*\.\.\.$/);
    expect(lockName("shared", "tests/db/café.test.ts")).toBe("tuckaway-tests-stack-lock shared db/caf?");
  });
});

describe("takeStackLock, on a key of its own", () => {
  const take = (mode: LockMode, options: Partial<StackLockOptions> = {}) =>
    takeStackLock({ dbUrl: local.dbUrl, mode, file: `scratch ${mode}`, key: SCRATCH, notice: () => {}, ...options });

  const waiting = async () => {
    const rows = await sql`
      select a.application_name
        from pg_catalog.pg_locks l join pg_catalog.pg_stat_activity a on a.pid = l.pid
       where l.locktype = 'advisory' and not l.granted and l.objsubid = 2
         and l.classid::int8 = ${SCRATCH[0]}::int8 and l.objid::int8 = ${SCRATCH[1]}::int8`;
    return rows.map((row) => row.application_name as string);
  };

  it("lets shared holders in together, and keeps a file that runs alone waiting until every one has let go", async () => {
    const first = await take("shared");
    const second = await take("shared");
    const lines: string[] = [];
    let granted = false;
    const exclusive = take("exclusive", { noticeAfterMs: 100, noticeEveryMs: 100, notice: (line) => lines.push(line) }).then((lock) => {
      granted = true;
      return lock;
    });
    try {
      await until(async () => (await waiting()).length > 0, "the request waits");
      expect(await waiting()).toEqual(["tuckaway-tests-stack-lock exclusive scratch exclusive"]);
      await until(async () => lines.length >= 2, "the waiting line is said twice");
      expect(new Set(lines)).toEqual(new Set([WAITING]));

      await first.release();
      await until(async () => (await lockHolders(sql, SCRATCH)).length === 1, "the first shared holder has let go");
      // The request still waits, for the second.
      expect(await waiting()).toEqual(["tuckaway-tests-stack-lock exclusive scratch exclusive"]);
      expect(granted).toBe(false);
      await second.release();
      await (await exclusive).release();
      expect(granted).toBe(true);
    } finally {
      await Promise.allSettled([first.release(), second.release(), exclusive.then((lock) => lock.release())]);
    }
  });

  it("keeps a later shared request behind a file that waits to run alone", async () => {
    const holder = await take("shared");
    const exclusive = take("exclusive");
    await until(async () => (await waiting()).length === 1, "the request to run alone waits");
    let sharedGranted = false;
    const later = take("shared").then((lock) => {
      sharedGranted = true;
      return lock;
    });
    try {
      // Waiting behind the request to run alone, though only a shared holder holds the lock.
      await until(async () => (await waiting()).length === 2, "the later shared request waits");
      expect(sharedGranted).toBe(false);
      await holder.release();
      const exclusiveLock = await exclusive;
      // The request to run alone came first, and is served first.
      expect(sharedGranted).toBe(false);
      await exclusiveLock.release();
      await (await later).release();
      expect(sharedGranted).toBe(true);
    } finally {
      await Promise.allSettled([holder.release(), exclusive.then((lock) => lock.release()), later.then((lock) => lock.release())]);
    }
  });

  it("gives up with 55P03 when the lock is not free in time, without hanging", async () => {
    const holder = await take("exclusive");
    try {
      const started = Date.now();
      await expect(take("exclusive", { lockTimeoutMs: 300 })).rejects.toMatchObject({ code: "55P03", message: expect.stringContaining(`after 0.3 seconds ${WAITING}`) });
      await expect(take("shared", { lockTimeoutMs: 300 })).rejects.toMatchObject({ code: "55P03" });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(await waiting()).toEqual([]);
    } finally {
      await holder.release();
    }
    // Free again, it is taken at once.
    await (await take("exclusive", { lockTimeoutMs: 300 })).release();
  });

  it("names who held the lock when it gives up, and a query that shows them", async () => {
    const holder = await take("exclusive");
    try {
      const [{ pid }] = await holder.sql`select pg_backend_pid() as pid`;
      const error = (await take("shared", { lockTimeoutMs: 300 }).catch((caught: unknown) => caught)) as Error;
      expect(error).toMatchObject({ code: "55P03" });
      expect(error.message).toBe(
        `Gave up after 0.3 seconds ${WAITING}. It was held by tuckaway-tests-stack-lock exclusive scratch exclusive (pid ${pid}). ` +
          "To see which files hold it or wait for it now: select pid, application_name, wait_event_type from pg_stat_activity where application_name like 'tuckaway-tests-stack-lock %';",
      );
      // The query it gives finds the holder by its whole name.
      const shown = await sql.unsafe(error.message.slice(error.message.indexOf("select ")));
      expect(shown.map((row) => ({ pid: row.pid, name: row.application_name }))).toContainEqual({ pid, name: "tuckaway-tests-stack-lock exclusive scratch exclusive" });
    } finally {
      await holder.release();
    }
  });

  it("says that it is waiting on stdout when it is given nowhere else to say it", async () => {
    const holder = await take("exclusive");
    try {
      const written = await stdoutOf(async () => {
        const waiting = takeStackLock({ dbUrl: local.dbUrl, mode: "shared", file: "scratch stdout", key: SCRATCH, noticeAfterMs: 50, noticeEveryMs: 50, lockTimeoutMs: 400 });
        await expect(waiting).rejects.toMatchObject({ code: "55P03" });
      });
      expect(written).toContain(`${WAITING}\n`);
    } finally {
      await holder.release();
    }
  });
});

// ---------------------------------------------------------------------------
// What a file that runs alone does before it makes any account
// ---------------------------------------------------------------------------

type Seeded = { userId: string; due: string; running: string; parked: string; dueImage: string; runningImage: string };

/**
 * An account with one of each kind of queue row the set-aside tells apart:
 * a due note job, a running job, a job parked two years ahead, a due image
 * clean-up and a running one, and one item with its description.
 */
async function seedAccount(name: string): Promise<Seeded> {
  const userId = await createAccount(`${name}-${randomUUID()}@example.test`);
  // Never opened: a value of the sealed shape is enough.
  const note = async () => {
    const [item] = await sql`insert into public.items (user_id, kind, user_note_sealed) values (${userId}, 'note', ${SEALED_SHAPE}) returning id`;
    const [job] = await sql`select id from public.jobs where item_id = ${item.id}`;
    return job.id as string;
  };
  const image = async () => {
    const id = randomUUID();
    await sql`insert into public.items (id, user_id, kind, file_path, skip_ai) values (${id}, ${userId}, 'image', ${`${userId}/${id}.png`}, true)`;
    return id;
  };
  const seeded = { userId, due: await note(), running: await note(), parked: await note(), dueImage: await image(), runningImage: await image() };
  await sql`update public.jobs set status = 'running', attempts = 1, claimed_at = now(), locked_at = now(), lock_token = gen_random_uuid() where id = ${seeded.running}`;
  await sql`update public.jobs set run_after = now() + interval '2 years' where id = ${seeded.parked}`;
  await sql`update public.image_cleanups set status = 'running', attempts = 1, locked_at = now(), lock_token = gen_random_uuid() where item_id = ${seeded.runningImage}`;
  await sql`
    insert into public.item_content (item_id, user_id, title_sealed, summary_sealed, tags_sealed, extracted_text_sealed)
    select item_id, user_id, ${SEALED_SHAPE}, ${SEALED_SHAPE}, ${SEALED_SHAPE}, ${SEALED_SHAPE} from public.jobs where id = ${seeded.due}`;
  return seeded;
}

/** Every row an account owns in the tables these could reach, as text. */
async function rowsOf(userId: string): Promise<string> {
  return JSON.stringify({
    items: await sql`select * from public.items where user_id = ${userId} order by id`,
    item_content: await sql`select * from public.item_content where user_id = ${userId} order by item_id`,
    jobs: await sql`select * from public.jobs where user_id = ${userId} order by id`,
    image_cleanups: await sql`select * from public.image_cleanups where user_id = ${userId} order by item_id`,
    usage: await sql`select * from public.usage where user_id = ${userId} order by day`,
  });
}

/** Rows that are not queue state: they never change. */
async function contentOf(userId: string): Promise<string> {
  return JSON.stringify({
    items: await sql`select * from public.items where user_id = ${userId} order by id`,
    item_content: await sql`select * from public.item_content where user_id = ${userId} order by item_id`,
    usage: await sql`select * from public.usage where user_id = ${userId} order by day`,
  });
}

type QueueRow = { status: string; unlocked: boolean; aYearAhead: boolean; run_after: Date };

async function queueRow(table: "jobs" | "image_cleanups", key: string): Promise<QueueRow> {
  const [row] =
    table === "jobs"
      ? await sql<QueueRow[]>`select status, locked_at is null and lock_token is null as unlocked, run_after >= now() + interval '364 days' as "aYearAhead", run_after from public.jobs where id = ${key}`
      : await sql<QueueRow[]>`select status, locked_at is null and lock_token is null as unlocked, run_after >= now() + interval '364 days' as "aYearAhead", run_after from public.image_cleanups where item_id = ${key}`;
  return row;
}

async function withAccounts(run: (leftOver: Seeded, own: Seeded) => Promise<void>) {
  const leftOver = await seedAccount("stack-left-over");
  const own = await seedAccount("stack-own");
  try {
    await run(leftOver, own);
  } finally {
    await deleteAccount(leftOver.userId);
    await deleteAccount(own.userId);
  }
}

describe("setting aside what test runs left", () => {
  it("parks a left-over test account's running and due work, and changes nothing else", async () => {
    await withAccounts(async (leftOver, own) => {
      const parkedAt = (await queueRow("jobs", leftOver.parked)).run_after;
      const leftOverContent = await contentOf(leftOver.userId);
      const ownRows = await rowsOf(own.userId);
      const lines: string[] = [];

      // `own` stands for the running file's accounts; `leftOver` for a run that stopped.
      await startAlone(sql, { own: [own.userId], log: (line) => lines.push(line) });

      // Counts only, and exact.
      expect(lines).toEqual(["set aside the work of test runs that stopped: 2 jobs and 2 image clean-ups"]);
      for (const job of [leftOver.due, leftOver.running]) {
        expect(await queueRow("jobs", job)).toMatchObject({ status: "queued", unlocked: true, aYearAhead: true });
      }
      for (const image of [leftOver.dueImage, leftOver.runningImage]) {
        expect(await queueRow("image_cleanups", image)).toMatchObject({ status: "queued", unlocked: true, aYearAhead: true });
      }
      // Already parked further ahead: it keeps its time.
      expect((await queueRow("jobs", leftOver.parked)).run_after).toEqual(parkedAt);
      expect(await contentOf(leftOver.userId)).toBe(leftOverContent);
      expect(await rowsOf(own.userId)).toBe(ownRows);
      // Nothing claimable is left to set aside.
      expect(await setAsideLeftovers(sql, { own: [own.userId] })).toEqual({ jobs: 0, cleanups: 0 });
    });
  });

  it("says what it set aside on stdout when it is given nowhere else to say it", async () => {
    const leftOver = await seedAccount("stack-left-over");
    try {
      // As the setup calls it: every test account on the stack is left over.
      const written = await stdoutOf(() => startAlone(sql));
      expect(written).toEqual(["set aside the work of test runs that stopped: 2 jobs and 2 image clean-ups\n"]);
    } finally {
      await deleteAccount(leftOver.userId);
    }
  });
});

describe("another kind of account's work", () => {
  // The tests never make an account that is not a test account. Here the
  // rule for test addresses is one the left-over account does not match, so
  // it stands for another kind of account.
  const OTHER = "%@not-a-test-account.invalid";

  it("is left as it is, and stops a file that runs alone once its wait is over", async () => {
    await withAccounts(async (other, own) => {
      const rule = { testAccounts: OTHER, own: [own.userId] };
      const before = await rowsOf(other.userId);
      expect(await setAsideLeftovers(sql, rule)).toEqual({ jobs: 0, cleanups: 0 });
      expect(await rowsOf(other.userId)).toBe(before);
      expect(await otherAccountsWork(sql, rule)).toEqual({ jobs: 2, cleanups: 2 });

      const lines: string[] = [];
      const started = Date.now();
      const stopped = startAlone(sql, { ...rule, waitMs: 1500, pollMs: 100, log: (line) => lines.push(line) });
      await expect(stopped).rejects.toThrow(otherWorkMessage({ jobs: 2, cleanups: 2 }));
      expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
      // What the setup records for the run's later files (tests/stack-setup.ts).
      await expect(stopped).rejects.toBeInstanceOf(OtherWorkError);
      await expect(stopped).rejects.toMatchObject({ counts: { jobs: 2, cleanups: 2 } });
      expect(lines).toEqual([]);
      expect(await rowsOf(other.userId)).toBe(before);
    });
  });

  it("lets a file that runs alone go ahead once that work is done within the wait", async () => {
    await withAccounts(async (other, own) => {
      const rule = { testAccounts: OTHER, own: [own.userId] };
      let started = false;
      const going = startAlone(sql, { ...rule, waitMs: 10_000, pollMs: 100 }).then(() => void (started = true));
      // Too short only weakens this check, and the case above fails when a file starts too early.
      await sleep(400);
      expect(started).toBe(false);
      // That work ends, as its own worker would end it.
      await sql`update public.jobs set status = 'done', locked_at = null, lock_token = null where user_id = ${other.userId} and status in ('queued', 'running') and run_after < now() + interval '1 day'`;
      await sql`update public.image_cleanups set status = 'done', locked_at = null, lock_token = null where user_id = ${other.userId}`;
      await going;
      expect(started).toBe(true);
    });
  });
});

describe("a stop for other accounts' work, for the rest of the run (USE-68)", () => {
  const STOPPED = { file: "tests/db/queue.test.ts", jobs: 2, cleanups: 1 };

  async function inFolder(run: (folder: string) => void | Promise<void>) {
    const folder = mkdtempSync(path.join(tmpdir(), "tuckaway-tests-stop-"));
    try {
      await run(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it("is recorded in the run's folder with counts and a file only, and the first stop is the one kept", () =>
    inFolder((folder) => {
      expect(stopOf(folder)).toBeUndefined();
      // Anything else handed over stays out of the record.
      recordStop(folder, { ...STOPPED, ...({ email: "someone@example.test" } as object) });
      recordStop(folder, { file: "tests/db/budget.test.ts", jobs: 9, cleanups: 9 });
      expect(stopOf(folder)).toEqual(STOPPED);
      const files = readdirSync(folder);
      expect(files).toHaveLength(1);
      expect(JSON.parse(readFileSync(path.join(folder, files[0]), "utf8"))).toEqual(STOPPED);
    }));

  it("is not in this run's folder while this file runs: it would have skipped this file, which runs alone", () => {
    const folder = inject("stackRun");
    expect(statSync(folder).isDirectory()).toBe(true);
    expect(stopOf(folder)).toBeUndefined();
  });

  it("gives a later file that runs alone the reason it is skipped", () => {
    expect(skipNote(STOPPED)).toBe(
      "skipped: tests/db/queue.test.ts stopped this run's files that run alone, " +
        "because accounts that are not test accounts had 2 jobs and 1 image clean-ups on this stack running or due within a day",
    );
  });

  it("skips every test of a later file that runs alone, in its blocks too, and reports each with the reason", () => {
    const test = (id: string) => ({ type: "test", id, mode: "run", meta: { id } });
    const inner = { type: "suite", id: "inner", mode: "run", tasks: [test("3")] };
    const block = { type: "suite", id: "block", mode: "run", tasks: [test("2"), inner] };
    const file = { type: "suite", id: "file", mode: "run", tasks: [test("1"), block] };
    const note = skipNote(STOPPED);
    const results = skipFile(file as unknown as RunnerTestSuite, note);
    expect(results).toEqual(["1", "2", "3"].map((id) => [id, { state: "skip", note }, { id }]));
    expect([file.mode, block.mode, inner.mode]).toEqual(["skip", "skip", "skip"]);
    expect([file.tasks[0].mode, block.tasks[0].mode, inner.tasks[0].mode]).toEqual(["skip", "skip", "skip"]);
  });
});

describe("the database it locks", () => {
  it.each([
    "postgresql://postgres:postgres@db.example.com:5432/postgres",
    "postgresql://postgres:postgres@localhost.example.com:5432/postgres",
    "postgresql://postgres:postgres@127.0.0.1.example.com:5432/postgres",
    "postgresql://postgres:postgres@127.0.0.1,db.example.com:5432/postgres",
    "postgresql://postgres:postgres@[::ffff:7f00:1]:5432/postgres",
    "not an address",
  ])("refuses %s before it connects", async (dbUrl) => {
    const refused = takeStackLock({ dbUrl, mode: "shared", file: "stack-lock.test.ts", key: SCRATCH });
    // A connection would have failed some other way, or hung.
    await expect(refused).rejects.toThrow(/^Refusing to run the tests against a database that is not on this machine\.$/);
  });

  it("is on this machine here, and connects to the host and port it checked whatever else the address names", async () => {
    const checked = localAddress(local.dbUrl);
    expect(checked.host).toMatch(/^(127\.0\.0\.1|localhost)$/);
    expect(String(checked.port)).toBe(new URL(local.dbUrl).port);
    const address = new URL(local.dbUrl);
    address.searchParams.set("host", "db.example.invalid");
    address.searchParams.set("port", "1");
    const lock = await takeStackLock({ dbUrl: address.toString(), mode: "shared", file: "stack-lock.test.ts", key: SCRATCH });
    try {
      // The same server as this file's own connection to the stack.
      const [{ started }] = await lock.sql`select pg_postmaster_start_time() as started`;
      const [{ started: stack }] = await sql`select pg_postmaster_start_time() as started`;
      expect(started).toEqual(stack);
    } finally {
      await lock.release();
    }
  });
});
