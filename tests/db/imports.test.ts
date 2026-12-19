import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { admin, createAccount, createUserWithData, deleteUser, parkQueuedJobs, PNG, sealedItem, signInWithCode, type TestUser } from "./helpers";
import { claim, completeArgs, SEALED_SHAPE, tokenSaveArgs, type Claimed } from "./queue-helpers";
import { storeSealedImage } from "./sealed-files";

// Screenshot import (USE-24, threats 104 to 108): the imports table, an
// item's import, the background lane in claim_jobs, check_import and
// import_backlog. A and B are two accounts; in the cross-account cases B is
// the one trying, and every case also shows the same thing working for the
// account it belongs to, so it cannot pass on an empty database.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
// Counted instead of run: whether a route starts a worker run is what these tests check.
const runs = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => void (runs.count += 1) }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
delete process.env.CAPTURE_TOKEN_DAILY_CAP;

const { POST: createRoute } = await import("@/app/api/imports/route");
const { POST: checkRoute } = await import("@/app/api/imports/[id]/check/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { GET: itemsRoute } = await import("@/app/api/items/route");
const { listItems } = await import("@/lib/items/list");
const { readImportBacklog } = await import("@/lib/import/backlog");
const { createToken } = await import("@/lib/tokens/manage");
const { hashToken } = await import("@/lib/tokens/format");

// The database's owner: the service role has no privilege on imports at all.
const sql = postgres(local.dbUrl, { max: 2, onnotice: () => {} });

let a: SessionUser;
let b: SessionUser;

beforeAll(async () => {
  const [userA, userB] = await Promise.all([createUserWithData("import-a"), createUserWithData("import-b")]);
  [a, b] = await Promise.all([signIn(userA), signIn(userB)]);
  // The seeded items' jobs: nothing here should claim them.
  await parkQueuedJobs(a, b);
});

afterEach(async () => {
  // Every item a test added, with its jobs; the seeded ones stay.
  for (const user of [a, b]) {
    await admin.from("items").delete().eq("user_id", user.id).not("id", "in", `(${user.itemId},${user.imageItemId})`);
  }
  await sql`delete from public.queue_served where user_id in (${a.id}, ${b.id})`;
  await sql`delete from public.usage where user_id in (${a.id}, ${b.id})`;
  await sql`delete from public.user_settings where user_id in (${a.id}, ${b.id})`;
  runs.count = 0;
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A request from one of the app's pages, drawn for `user`. */
function pageRequest(path: string, body: unknown, user: TestUser, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { ...PAGE_HEADERS, "content-type": "application/json", "x-tuckaway-account": user.id, ...headers },
    body: JSON.stringify(body),
  });
}

async function createImport(user: SessionUser, body: Record<string, unknown>): Promise<Response> {
  return withJar(user.jar, () => createRoute(pageRequest("/api/imports", body, user)));
}

async function checkImport(user: SessionUser, id: string): Promise<Response> {
  return withJar(user.jar, () => checkRoute(pageRequest(`/api/imports/${id}/check`, {}, user), { params: Promise.resolve({ id }) }));
}

/** A new import of `user`'s, made through the endpoint. */
async function newImport(user: SessionUser, skipAi?: boolean): Promise<string> {
  const id = randomUUID();
  const response = await createImport(user, skipAi === undefined ? { id } : { id, skipAi });
  expect(response.status).toBe(201);
  return id;
}

/** An imported image inserted with the owner's own client, as the database API allows. */
async function insertImported(user: TestUser, importId: string, extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  return { id, result: await user.client.from("items").insert({ id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId, ...extra }).select("id, skip_ai, status").maybeSingle() };
}

/** `count` imported images, inserted with the owner's client. */
async function addImported(user: TestUser, importId: string, count: number): Promise<string[]> {
  const rows = Array.from({ length: count }, () => {
    const id = randomUUID();
    return { id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId };
  });
  const { error } = await user.client.from("items").insert(rows);
  if (error) throw new Error(`add imported: ${error.message}`);
  return rows.map((row) => row.id);
}

/**
 * `count` imported images inserted with the service key. Since USE-102 an
 * account holds at most 500 items and adds 50 a day, and since USE-189 its
 * own session imports at most 40 of them, so only the service key, which
 * those limits do not bind, can fill an import to its 1,000. The trigger
 * queues their jobs as it does for the owner's.
 */
async function seedImported(user: TestUser, importId: string, count: number): Promise<string[]> {
  const rows = Array.from({ length: count }, () => {
    const id = randomUUID();
    return { id, user_id: user.id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId };
  });
  const { error } = await admin.from("items").insert(rows);
  if (error) throw new Error(`seed imported: ${error.message}`);
  return rows.map((row) => row.id);
}

/** One imported image inserted with the service key: the import's cap binds it as it binds the owner. */
async function serviceImported(user: TestUser, importId: string) {
  const id = randomUUID();
  return { id, result: await admin.from("items").insert({ id, user_id: user.id, kind: "image", file_path: `${user.id}/${id}.png`, import_id: importId }).select("id").maybeSingle() };
}

async function jobsOf(itemIds: string[]) {
  const { data, error } = await admin.from("jobs").select("id, item_id, priority, status").in("item_id", itemIds);
  if (error) throw new Error(`jobs: ${error.message}`);
  return data;
}

/** The rows of these imports, as the database holds them. Imports outlive the tests that made them: only the account's deletion removes one. */
async function importRows(...ids: string[]) {
  const rows = await sql`select id, user_id, skip_ai from public.imports where id = any (${ids}::uuid[]) order by created_at`;
  return rows.map((row) => ({ ...row }));
}

async function usage(userId: string) {
  const [row] = await sql`select coalesce(sum(captures), 0)::int as captures, coalesce(sum(imported), 0)::int as imported, coalesce(sum(import_checks), 0)::int as import_checks from public.usage where user_id = ${userId}`;
  return { ...row };
}

/** Make jobs due a moment ago, oldest first in the given order. */
async function makeDue(itemIds: string[], secondsAgo = 600) {
  for (const [index, itemId] of itemIds.entries()) {
    await sql`update public.jobs set run_after = now() - make_interval(secs => ${secondsAgo - index}) where item_id = ${itemId} and status = 'queued'`;
  }
}

async function addNote(user: TestUser): Promise<string> {
  const { data, error } = await admin.from("items").insert(await sealedItem({ user_id: user.id, kind: "note", user_note: "saved during the import" })).select("id").single();
  if (error) throw new Error(`note: ${error.message}`);
  return data.id;
}

const kinds = ["image", "note"];
const name = (job: Claimed, notes: string[]) => (notes.includes(job.item_id) ? "note" : "import");

async function finish(jobs: Claimed[]) {
  for (const job of jobs) {
    const { error } = await admin.rpc("complete_enrich_job", completeArgs(job, { p_embedding: null, p_embedding_model: null }));
    if (error) throw new Error(`complete: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Cross-account
// ---------------------------------------------------------------------------

describe("imports between accounts", () => {
  it("1. shows each account only its own imports", async () => {
    const mine = await newImport(a);
    const theirs = await newImport(b);
    const seenByB = await b.client.from("imports").select("id, user_id");
    expect(seenByB.error).toBeNull();
    expect(seenByB.data).toEqual([{ id: theirs, user_id: b.id }]);
    const seenByA = await a.client.from("imports").select("id");
    expect(seenByA.data).toEqual([{ id: mine }]);
  });

  it("2. refuses an import that names another user, and lets nobody change or delete one, their own included", async () => {
    const mine = await newImport(a, false);
    const forged = await b.client.from("imports").insert({ id: randomUUID(), user_id: a.id, skip_ai: false });
    expect(forged.error).not.toBeNull();

    const own = await newImport(b, false);
    for (const target of [mine, own]) {
      const updated = await b.client.from("imports").update({ skip_ai: true }).eq("id", target).select("id");
      expect(updated.error ?? updated.data?.length === 0).toBeTruthy();
      const deleted = await b.client.from("imports").delete().eq("id", target).select("id");
      expect(deleted.error ?? deleted.data?.length === 0).toBeTruthy();
    }
    expect(await importRows(mine, own)).toEqual([
      { id: mine, user_id: a.id, skip_ai: false },
      { id: own, user_id: b.id, skip_ai: false },
    ]);
  });

  it("3. refuses an item that names another account's import, through the database API and through capture", async () => {
    const theirs = await newImport(a);
    const { result } = await insertImported(b, theirs);
    expect(result.error).not.toBeNull();

    // Through the endpoint, with a real upload in B's own folder.
    const id = randomUUID();
    const path = `${b.id}/${id}.png`;
    await storeSealedImage(admin, path, b.id, id, PNG);
    try {
      const response = await withJar(b.jar, () => captureRoute(pageRequest("/api/capture", { kind: "image", id, contentType: "image/png", importId: theirs }, b)));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("invalid_import");
      expect((await admin.from("items").select("id").eq("id", id)).data).toEqual([]);
      expect(runs.count).toBe(0);

      // B's own import takes the same image.
      const own = await newImport(b);
      const saved = await withJar(b.jar, () => captureRoute(pageRequest("/api/capture", { kind: "image", id, contentType: "image/png", importId: own }, b)));
      expect(saved.status).toBe(201);
      // An imported image starts no run: its import's check does.
      expect(runs.count).toBe(0);
      expect((await admin.from("items").select("import_id").eq("id", id)).data).toEqual([{ import_id: own }]);
    } finally {
      await admin.storage.from("items").remove([path]);
    }
  });

  it("4. answers a check of another account's import as not found, counts nothing and starts no run", async () => {
    const theirs = await newImport(a);
    await addImported(a, theirs, 2);
    const before = [await usage(a.id), await usage(b.id)];

    const response = await checkImport(b, theirs);
    expect(response.status).toBe(404);
    expect(runs.count).toBe(0);
    const direct = await b.client.rpc("check_import", { p_import_id: theirs });
    expect(direct.error).toBeNull();
    expect(direct.data).toEqual([]);
    expect([await usage(a.id), await usage(b.id)]).toEqual(before);

    // The owner's check counts and starts one run.
    const own = await checkImport(a, theirs);
    expect(own.status).toBe(200);
    // With the owner's own spend today and ceiling, read with their session.
    // And the batch's choice as it is now (USE-54), and the import pace and
    // every imported image still waiting (USE-56).
    expect(await own.json()).toEqual({
      pending: 2,
      ready: 0,
      failed: 0,
      budget: { spentUsd: 0, ceilingUsd: 0.1, paused: null, resumesAt: null, importPace: { today: 50, perDay: 50, basis: "typical" } },
      importsWaiting: 2,
      skipAi: false,
      // USE-166: the owner's own image allowance, read with their session while items wait.
      dataBudget: { usedBytes: 0, budgetBytes: 300_000_000, resetsAt: expect.any(String), reached: false },
    });
    expect(runs.count).toBe(1);
  });

  it("4b. starts no run while the owner is at their daily AI ceiling, and says until when; the other account is not stopped", async () => {
    const mine = await newImport(a);
    await addImported(a, mine, 1);
    const theirs = await newImport(b);
    await addImported(b, theirs, 1);
    // A million describe output tokens at the default $0.50 per million: $0.50, over the default $0.10 ceiling.
    await sql`insert into public.usage (user_id, day, ai_output_tokens) values (${a.id}, (now() at time zone 'utc')::date, 1000000)
              on conflict (user_id, day) do update set ai_output_tokens = 1000000`;

    const paused = await checkImport(a, mine);
    expect(paused.status).toBe(200);
    const body = await paused.json();
    const now = new Date();
    expect(body).toEqual({
      pending: 1,
      ready: 0,
      failed: 0,
      budget: {
        spentUsd: 0.5,
        ceilingUsd: 0.1,
        paused: "user",
        resumesAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString(),
        // USE-56: a typical screenshot at the default prices is $0.0016, so 80% of the default $0.10 holds 50 a day, and none today.
        importPace: { today: 0, perDay: 50, basis: "typical" },
      },
      importsWaiting: 1,
      skipAi: false,
      // USE-166: the owner's own image allowance, read with their session while items wait.
      dataBudget: { usedBytes: 0, budgetBytes: 300_000_000, resetsAt: expect.any(String), reached: false },
    });
    expect(runs.count).toBe(0);

    const open = await checkImport(b, theirs);
    expect((await open.json()).budget).toEqual({ spentUsd: 0, ceilingUsd: 0.1, paused: null, resumesAt: null, importPace: { today: 50, perDay: 50, basis: "typical" } });
    expect(runs.count).toBe(1);
  });

  // USE-166: images wait while the owner is at their image allowance, so the check starts no run for them.
  it("4c. starts no run while the owner is at their image allowance, and says until when; the other account is not stopped", async () => {
    const mine = await newImport(a);
    await addImported(a, mine, 1);
    const theirs = await newImport(b);
    await addImported(b, theirs, 1);
    await sql`insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
              values (${a.id}, 'image', now(), 0, (now() at time zone 'utc')::date, 0, private.capacity_count_start((now() at time zone 'utc')::date), 0,
                      (select account_budget_mb::bigint * 1000000 from private.capacity))
              on conflict (user_id, kind) do update set month_start = excluded.month_start, month_units = 0, month_read_bytes = excluded.month_read_bytes`;
    try {
      const held = await (await checkImport(a, mine)).json();
      expect(held.dataBudget).toMatchObject({ reached: true, resetsAt: expect.any(String) });
      expect(runs.count).toBe(0);
      const open = await (await checkImport(b, theirs)).json();
      expect(open.dataBudget).toMatchObject({ usedBytes: 0, reached: false });
      expect(runs.count).toBe(1);
    } finally {
      await sql`delete from private.request_counts where user_id = ${a.id} and kind = 'image'`;
    }
  });

  it("5. answers 409 to an import id that is another account's, and nothing else", async () => {
    const theirs = await newImport(a, true);
    const response = await createImport(b, { id: theirs, skipAi: false });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "id_conflict", message: expect.any(String) });
    // A repeat by the owner is answered with the first request's choice.
    const repeat = await createImport(a, { id: theirs, skipAi: false });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ id: theirs, skipAi: true });
  });

  it("6. refuses a capture token that names an import, and saves nothing", async () => {
    const own = await newImport(a);
    const issued = await withJar(a.jar, () => createToken(a.id, "import test"));
    if (!issued.ok) throw new Error("token");
    const id = randomUUID();
    const response = await captureRoute(
      new Request("http://localhost:3000/api/capture", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${issued.token}` },
        body: JSON.stringify({ kind: "image", id, contentType: "image/png", importId: own }),
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_import");
    expect((await admin.from("items").select("id").eq("id", id)).data).toEqual([]);
    expect(runs.count).toBe(0);
    // The import endpoints refuse a token outright, even beside a session.
    const withToken = await withJar(a.jar, () => createRoute(pageRequest("/api/imports", { id: randomUUID() }, a, { authorization: `Bearer ${issued.token}` })));
    expect(withToken.status).toBe(401);
    await admin.from("capture_tokens").delete().eq("token_hash", hashToken(issued.token));
  });

  it("keeps import_backlog to the caller's own images", async () => {
    const theirs = await newImport(a);
    await addImported(a, theirs, 3);
    expect(await readImportBacklog(b.client)).toBeNull();
    expect(await readImportBacklog(a.client)).toMatchObject({ waiting: 3, total: 3 });
  });

  // Home shown again reads its first page from GET /api/items (USE-154).
  it("keeps the import row in GET /api/items to the caller's own images, also when the request names the other account", async () => {
    await addImported(a, await newImport(a), 3);
    const read = (as: SessionUser, drawnFor: SessionUser = as) =>
      withJar(as.jar, () => itemsRoute(new Request("http://localhost:3000/api/items", { headers: { ...PAGE_HEADERS, "x-tuckaway-account": drawnFor.id } })));

    const own = await (await read(a)).json();
    expect(own).toMatchObject({ owner: a.id, importBacklog: { waiting: 3, total: 3 }, budget: { spentUsd: 0, importPace: { basis: "typical" } } });
    // The images themselves are not rows of the page: they are the import row.
    expect(own.items.map((item: { id: string }) => item.id).sort()).toEqual([a.itemId, a.imageItemId].sort());

    const other = await (await read(b)).json();
    expect(other).toMatchObject({ owner: b.id, importBacklog: null });
    expect(other.items.map((item: { id: string }) => item.id).sort()).toEqual([b.itemId, b.imageItemId].sort());
    expect("importPace" in other.budget).toBe(false);
    expect(JSON.stringify(other)).not.toContain(a.id);

    const named = await read(b, a);
    expect(named.status).toBe(409);
    expect(await named.text()).not.toContain("importBacklog");
  });
});

// ---------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------

describe("an import's own rules", () => {
  it("7. applies the import's 'don't analyze' to every image, whatever the request says", async () => {
    const skipped = await newImport(a, true);
    const { result } = await insertImported(a, skipped, { skip_ai: false });
    expect(result.error).toBeNull();
    expect(result.data).toMatchObject({ skip_ai: true, status: "ready" });
    expect(await jobsOf([result.data!.id])).toEqual([]);

    const analyzed = await newImport(a, false);
    const forced = await insertImported(a, analyzed, { skip_ai: true });
    expect(forced.result.data).toMatchObject({ skip_ai: false, status: "pending" });
    const ids = await addImported(a, analyzed, 3);
    const jobs = await jobsOf([forced.id, ...ids]);
    expect(jobs).toHaveLength(4);
    expect(new Set(jobs.map((job) => job.priority))).toEqual(new Set([1]));
  });

  it("8. takes the owner's setting when the import starts, and keeps it when the setting changes", async () => {
    await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    const id = randomUUID();
    const created = await createImport(a, { id });
    expect(await created.json()).toEqual({ id, skipAi: true });
    await a.client.from("user_settings").upsert({ skip_ai_by_default: false }, { onConflict: "user_id" });
    const { result } = await insertImported(a, id);
    expect(result.data).toMatchObject({ skip_ai: true, status: "ready" });

    // With the setting on, the owner can still start an analyzed import.
    await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    const analyzed = randomUUID();
    expect(await (await createImport(a, { id: analyzed, skipAi: false })).json()).toEqual({ id: analyzed, skipAi: false });
  });

  it("9. queues an item that is not imported at priority 0, and a retried imported image at 0 too", async () => {
    const note = await addNote(a);
    expect((await jobsOf([note]))[0].priority).toBe(0);

    const own = await newImport(a, false);
    const [image] = await addImported(a, own, 1);
    await sql`update public.jobs set status = 'failed', last_error = 'ai_error' where item_id = ${image}`;
    await sql`update public.items set status = 'failed' where id = ${image}`;
    const retried = await a.client.rpc("retry_item", { p_item_id: image });
    expect(retried.data).toBe("queued");
    const jobs = await jobsOf([image]);
    expect(jobs.find((job) => job.status === "queued")?.priority).toBe(0);
  });

  it("12. counts imported images apart from captures, so an import does not close saving with a token", async () => {
    const own = await newImport(a, true);
    await addImported(a, own, 4);
    expect(await usage(a.id)).toMatchObject({ captures: 0, imported: 4 });

    const [{ token_hash: tokenHash }] = await sql`select token_hash from public.capture_tokens where user_id = ${a.id} and revoked_at is null limit 1`;
    const saved = await admin.rpc("capture_with_token", tokenSaveArgs(tokenHash, {
      p_skip_ai: true,
      // Lower than the import: it would refuse if imports counted.
      p_daily_cap: 2,
    }));
    expect(saved.data).toBe("created");
    expect(await usage(a.id)).toMatchObject({ captures: 1, imported: 4 });
  });

  it("13. counts by status, and starts runs only while something waits, at most 300 a day", async () => {
    const own = await newImport(a, false);
    const ids = await addImported(a, own, 3);
    await sql`update public.items set status = 'ready' where id = ${ids[0]}`;
    await sql`update public.items set status = 'failed' where id = ${ids[1]}`;

    const first = await a.client.rpc("check_import", { p_import_id: own });
    expect(first.data).toEqual([{ pending: 1, ready: 1, failed: 1, run: true }]);
    expect(await usage(a.id)).toMatchObject({ import_checks: 1 });

    // The 300th of the UTC day starts a run; the 301st does not.
    await sql`update public.usage set import_checks = 299 where user_id = ${a.id}`;
    expect((await a.client.rpc("check_import", { p_import_id: own })).data).toEqual([{ pending: 1, ready: 1, failed: 1, run: true }]);
    expect((await a.client.rpc("check_import", { p_import_id: own })).data).toEqual([{ pending: 1, ready: 1, failed: 1, run: false }]);
    expect(await usage(a.id)).toMatchObject({ import_checks: 300 });
    const refused = await checkImport(a, own);
    expect(refused.status).toBe(200);
    expect(runs.count).toBe(0);

    // Two at once at 299: exactly one gets through.
    await sql`update public.usage set import_checks = 299 where user_id = ${a.id}`;
    const twice = await Promise.all([a.client.rpc("check_import", { p_import_id: own }), a.client.rpc("check_import", { p_import_id: own })]);
    expect(twice.map((answer) => answer.data[0].run).sort()).toEqual([false, true]);

    // Nothing waits: nothing is counted and no run starts.
    await sql`update public.usage set import_checks = 0 where user_id = ${a.id}`;
    await sql`update public.items set status = 'ready' where id = ${ids[2]}`;
    expect((await a.client.rpc("check_import", { p_import_id: own })).data).toEqual([{ pending: 0, ready: 2, failed: 1, run: false }]);
    expect(await usage(a.id)).toMatchObject({ import_checks: 0 });
  });

  it("14. keeps an import when its items are deleted, and deletes it with its account", async () => {
    const own = await newImport(a);
    const ids = await addImported(a, own, 2);
    // Through delete_item, the only way a signed-in user deletes an item (USE-45).
    for (const id of ids) expect((await a.client.rpc("delete_item", { p_item_id: id })).data).toBe("deleted");
    expect((await admin.from("items").select("id").in("id", ids)).data).toEqual([]);
    expect((await importRows(own)).map((row) => row.id)).toEqual([own]);

    const email = `import-gone-${randomUUID()}@example.test`;
    const userId = await createAccount(email);
    const client = await signInWithCode(email);
    const gone = randomUUID();
    expect((await client.from("imports").insert({ id: gone }).select("id").single()).error).toBeNull();
    expect((await client.from("items").insert({ id: randomUUID(), kind: "image", file_path: `${userId}/x.png`, import_id: gone })).error).toBeNull();
    expect(await importRows(gone)).toHaveLength(1);
    await admin.auth.admin.deleteUser(userId);
    expect(await importRows(gone)).toHaveLength(0);
  });

  it("holds at most 1,000 images in an import, whoever saves them, and still answers a repeat as a repeat (threat 109)", async () => {
    const own = await newImport(a, true);
    await seedImported(a, own, 500);
    await seedImported(a, own, 499);

    // Two saves at once for the last place: exactly one is kept. With the
    // service key, which the account's item limits do not bind (USE-102); the
    // owner's own saves into a full import are below.
    const twice = await Promise.all([serviceImported(a, own), serviceImported(a, own)]);
    expect(twice.filter(({ result }) => result.error === null)).toHaveLength(1);
    const refused = twice.find(({ result }) => result.error !== null)!;
    expect(refused.result.error?.code).toBe("TI001");
    const [{ n }] = await sql`select count(*)::int as n from public.items where import_id = ${own}`;
    expect(n).toBe(1000);

    // Full: the database API and the capture endpoint both refuse a new image.
    expect((await insertImported(a, own)).result.error?.code).toBe("TI001");
    const id = randomUUID();
    const path = `${a.id}/${id}.png`;
    await storeSealedImage(admin, path, a.id, id, PNG);
    try {
      const response = await withJar(a.jar, () => captureRoute(pageRequest("/api/capture", { kind: "image", id, contentType: "image/png", importId: own }, a)));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("import_full");
      expect((await admin.from("items").select("id").eq("id", id)).data).toEqual([]);

      // A repeat of an image already in the full import is still a repeat, not a refusal.
      const saved = twice.find(({ result }) => result.error === null)!;
      const repeat = await a.client.from("items").insert({ id: saved.id, kind: "image", file_path: `${a.id}/${saved.id}.png`, import_id: own });
      expect(repeat.error?.code).toBe("23505");
    } finally {
      await admin.storage.from("items").remove([path]);
    }

    // Another import of the same account still takes images: the cap is the
    // import's. With the service key, since the account itself is now past
    // its own item limits (USE-102).
    const next = await newImport(a, true);
    expect((await serviceImported(a, next)).result.error).toBeNull();
  });

  it("allows only images in an import", async () => {
    const own = await newImport(a);
    const note = await a.client.from("items").insert({ id: randomUUID(), kind: "note", user_note_sealed: SEALED_SHAPE, import_id: own });
    // The import's own rule refuses it, not a missing column.
    expect(note.error?.code).toBe("23514");
  });

  it("lets nobody move an item into an import, or out of one, after it is saved", async () => {
    const own = await newImport(a);
    const [image] = await addImported(a, own, 1);
    const moved = await a.client.from("items").update({ import_id: null }).eq("id", image).select("id");
    expect(moved.error).not.toBeNull();
    expect((await admin.from("items").select("import_id").eq("id", image)).data).toEqual([{ import_id: own }]);
  });
});

// ---------------------------------------------------------------------------
// The background lane in claim_jobs (threat 105)
// ---------------------------------------------------------------------------

describe("claiming: imported images are background work", () => {
  beforeEach(async () => {
    await parkQueuedJobs(a, b);
  });

  it("10a. takes a link saved after 50 imported images first", async () => {
    const own = await newImport(a, false);
    // A day's worth, more than the account's own session may import since USE-189.
    const images = await seedImported(a, own, 50);
    await makeDue(images);
    const note = await addNote(a);

    const [next] = await claim({ p_limit: 1, p_item_kinds: kinds });
    expect(next.item_id).toBe(note);
    await finish([next]);
  });

  it("10b. with two slots and one imported image running, takes no second imported image but does take a new save", async () => {
    const own = await newImport(a, false);
    const images = await addImported(a, own, 5);
    await makeDue(images);
    const running = await claim({ p_limit: 1, p_per_user_max: 2, p_item_kinds: kinds });
    expect(running.map((job) => job.item_id)).toEqual([images[0]]);

    expect(await claim({ p_per_user_max: 2, p_item_kinds: kinds })).toEqual([]);

    const note = await addNote(a);
    const next = await claim({ p_per_user_max: 2, p_item_kinds: kinds });
    expect(next.map((job) => name(job, [note]))).toEqual(["note"]);
    await finish([...running, ...next]);
  });

  it("10c. with one slot, an imported image can still run", async () => {
    const own = await newImport(a, false);
    const images = await addImported(a, own, 3);
    await makeDue(images);
    const jobs = await claim({ p_per_user_max: 1, p_item_kinds: kinds });
    expect(jobs.map((job) => job.item_id)).toEqual([images[0]]);
    await finish(jobs);
  });

  it("10d. lets background jobs use every slot but one", async () => {
    const own = await newImport(a, false);
    const images = await addImported(a, own, 6);
    await makeDue(images);
    const jobs = await claim({ p_per_user_max: 3, p_item_kinds: kinds });
    // Which two, not in which order: claim_jobs hands its jobs back through
    // `update … returning`, whose row order Postgres does not fix, and this
    // was seen to come back swapped on a local stack.
    expect(jobs.map((job) => job.item_id).sort()).toEqual(images.slice(0, 2).sort());
    await finish(jobs);
  });

  it("11. at the same place in the queue, puts another account's new save before an imported image", async () => {
    const own = await newImport(a, false);
    const images = await addImported(a, own, 2);
    // A's imported images have waited longest, and neither account was ever served.
    await makeDue(images, 3600);
    const note = await addNote(b);
    const [first] = await claim({ p_limit: 1, p_item_kinds: kinds });
    expect(first.item_id).toBe(note);
    const [second] = await claim({ p_limit: 1, p_item_kinds: kinds });
    expect(second.item_id).toBe(images[0]);
    await finish([first, second]);
  });
});

// ---------------------------------------------------------------------------
// Home's list (USE-24, the folded import row)
// ---------------------------------------------------------------------------

describe("home's list", () => {
  it("leaves out imported images waiting to be read, and shows each once it is read, on every page", async () => {
    const own = await newImport(a, false);
    const images = await addImported(a, own, 3);
    await sql`update public.items set status = 'ready' where id = ${images[0]}`;
    await sql`update public.items set status = 'failed' where id = ${images[1]}`;
    const note = await addNote(a);

    // One row a page, so every page after the first goes through the cursor's filter as well.
    const { decodeCursor } = await import("@/lib/items/cursor");
    const all: string[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 10; pages++) {
      const page = await listItems(a.client, a.id, cursor ? decodeCursor(cursor) : null, 1);
      all.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(all[0]).toBe(note);
    // The read one and the failed one are ordinary rows; the seeded link and image are there too.
    expect(new Set(all)).toEqual(new Set([note, images[0], images[1], a.itemId, a.imageItemId]));
    // The one still waiting is in the import row, not in the list.
    expect(all).not.toContain(images[2]);
    expect(await readImportBacklog(a.client)).toMatchObject({ waiting: 1, total: 3 });
  });

  it("never folds anything that is not imported", async () => {
    const note = await addNote(a);
    const page = await listItems(a.client, a.id, null);
    expect(page.items.map((item) => item.id)).toContain(note);
    expect(await readImportBacklog(a.client)).toBeNull();
  });
});
