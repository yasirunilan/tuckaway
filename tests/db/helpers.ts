import { createHash, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { inject } from "vitest";

import { asBytea, madeUpAccountKey, sealContent, sealTags, unwrapAccountKey, wrapAccountKey, type TestAccountKey } from "../sealed";

const local = inject("supabase");
const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** Bypasses row-level security. Used only to set up and to check results. */
export const admin = createClient(local.url, local.serviceRoleKey, options);

/** A visitor who has not signed in. */
export const anon = createClient(local.url, local.anonKey, options);

/**
 * Runs `run` with the service key in the process's settings. The image route
 * reads files with it since USE-133 (CLAUDE.md rule 2), so a test file whose
 * own path must work without the key, and deletes it at the top, sets it for
 * the image route's request alone. The setting is put back as it was.
 */
export async function withImageReadKey<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = before;
  }
}

// As the database's owner: no API role may read or write a key row.
const owner = postgres(local.dbUrl, { max: 1, onnotice: () => {}, unref_sockets: true });

/**
 * The account's own key (tests/sealed.ts's copy of the format): the one it
 * has, or a made-up one stored the way the account's first save would store
 * it.
 */
export async function keyOf(userId: string): Promise<TestAccountKey> {
  const read = async () => {
    const [row] = await owner<{ kek_id: string; wrapped: Buffer }[]>`select kek_id, wrapped from public.account_keys where user_id = ${userId}`;
    return row ? unwrapAccountKey(userId, { kekId: row.kek_id, wrapped: row.wrapped }) : null;
  };
  const existing = await read();
  if (existing) return existing;
  const made = wrapAccountKey(madeUpAccountKey(userId));
  await owner`insert into public.account_keys (user_id, kek_id, wrapped) values (${userId}, ${made.kekId}, ${made.wrapped}) on conflict (user_id) do nothing`;
  const kept = await read();
  if (!kept) throw new Error("the account's key was not stored");
  return kept;
}

/**
 * `value` sealed with the account's own key for `field` (`<table>.<column>`,
 * the readable column's name) of item `itemId`, in the form the database API
 * takes a bytea: what the app stores since USE-137 and the only form since
 * USE-143. A list is sealed as a tag list.
 */
export async function sealedFor(userId: string, field: string, itemId: string, value: string | readonly string[]): Promise<string> {
  const key = await keyOf(userId);
  return asBytea(typeof value === "string" ? sealContent(key, field, itemId, value) : sealTags(key, field, itemId, value));
}

export type TestUser = { id: string; client: SupabaseClient; itemId: string; imageItemId: string; tokenId: string; filePath: string };

// Smallest valid PNG: one transparent pixel.
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

function must<T>(result: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  if (result.error || result.data === null || result.data === undefined) {
    throw new Error(`${what}: ${result.error?.message ?? "no data"}`);
  }
  return result.data;
}

/**
 * An account made the way the owner script makes it: an invitation, confirmed
 * at once and never sent. Accounts have no password, and the plain "create
 * user" call stores the hash of a random one, which the database refuses.
 */
export async function createAccount(email: string): Promise<string> {
  const invited = await admin.auth.admin.generateLink({ type: "invite", email });
  if (invited.error || !invited.data.user) throw new Error(`create account: ${invited.error?.message}`);
  const confirmed = await admin.auth.admin.updateUserById(invited.data.user.id, { email_confirm: true });
  if (confirmed.error) throw new Error(`confirm account: ${confirmed.error.message}`);
  return invited.data.user.id;
}

/** A client signed in with a code, the way the app signs the owner in, without sending mail. */
export async function signInWithCode(email: string): Promise<SupabaseClient> {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign-in code: ${link.error?.message}`);
  const client = createClient(local.url, local.anonKey, options);
  const signedIn = await client.auth.verifyOtp({ email, token: code, type: "email" });
  if (signedIn.error || !signedIn.data.session) throw new Error(`sign in: ${signedIn.error?.message ?? "no session"}`);
  return client;
}

const ITEM_FIELDS = ["source_url", "final_url", "user_note"] as const;
const CONTENT_FIELDS = ["title", "summary", "item_type", "tags", "extracted_text", "owner_title", "owner_tags_added", "owner_tags_removed"] as const;

/**
 * An `items` row to insert, written with its readable names, as the database
 * stores it since USE-143: given an id when it has none, and each of
 * `source_url`, `final_url` and `user_note` sealed with the account's own key
 * under its `_sealed` name. Null or absent stays null. Needs `user_id`.
 */
export async function sealedItem<Row extends Record<string, unknown>>(row: Row): Promise<Record<string, unknown> & { id: string }> {
  const id = (row.id as string | undefined) ?? randomUUID();
  const out: Record<string, unknown> = { ...row, id };
  for (const name of ITEM_FIELDS) {
    if (!(name in row)) continue;
    const value = row[name];
    delete out[name];
    out[`${name}_sealed`] = typeof value === "string" ? await sealedFor(String(row.user_id), `items.${name}`, id, value) : null;
  }
  return out as Record<string, unknown> & { id: string };
}

/**
 * An `item_content` row to insert or an update to make, written with its
 * readable names, as the database stores it since USE-143: each content field
 * sealed with the account's own key for item `item_id`, under its `_sealed`
 * name. Null or absent stays null, and so does an empty AI tag list. Needs
 * `user_id` and `item_id`.
 */
export async function sealedContent<Row extends Record<string, unknown>>(row: Row, ids: { userId?: string; itemId?: string } = {}): Promise<Record<string, unknown>> {
  const userId = ids.userId ?? String(row.user_id);
  const itemId = ids.itemId ?? String(row.item_id);
  const out: Record<string, unknown> = { ...row };
  for (const name of CONTENT_FIELDS) {
    if (!(name in row)) continue;
    const value = row[name] as string | string[] | null | undefined;
    delete out[name];
    const none = value === null || value === undefined || (name === "tags" && Array.isArray(value) && value.length === 0);
    out[`${name}_sealed`] = none ? null : await sealedFor(userId, `item_content.${name}`, itemId, value);
  }
  return out;
}

/** Create a signed-in user who owns one of everything. */
export async function createUserWithData(name: string): Promise<TestUser> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  const client = await signInWithCode(email);

  // Sealed with the account's own key, as the app stores them (USE-143).
  const itemId = randomUUID();
  const seal = (field: string, value: string | string[]) => sealedFor(id, field, itemId, value);
  const item = must(
    await admin
      .from("items")
      .insert({ id: itemId, user_id: id, kind: "link", source_url_sealed: await seal("items.source_url", `https://example.com/${name}`), user_note_sealed: await seal("items.user_note", `${name} secret note`) })
      .select("id")
      .single(),
    "seed item",
  );
  must(
    await admin
      .from("item_content")
      .insert({
        item_id: item.id,
        user_id: id,
        title_sealed: await seal("item_content.title", `${name} title`),
        summary_sealed: await seal("item_content.summary", "s"),
        tags_sealed: await seal("item_content.tags", ["private"]),
        extracted_text_sealed: await seal("item_content.extracted_text", `${name} secret text`),
      })
      .select("item_id")
      .single(),
    "seed content",
  );
  must(
    await admin.from("item_embeddings").insert({ item_id: item.id, user_id: id, model: "fake/embed", dimensions: 3, embedding: "[0.1,0.2,0.3]" }).select("item_id").single(),
    "seed embedding",
  );
  const token = must(
    // The column takes only a SHA-256 in hex. This one is the hash of no token.
    await admin.from("capture_tokens").insert({ user_id: id, token_hash: createHash("sha256").update(randomUUID()).digest("hex"), label: `${name} phone` }).select("id").single(),
    "seed token",
  );

  const imageItemId = randomUUID();
  const filePath = `${id}/${imageItemId}.png`;
  const file = sealContent(await keyOf(id), "storage.items", imageItemId, PNG);
  must(await admin.storage.from("items").upload(filePath, file, { contentType: "application/octet-stream" }), "seed file");
  must(
    await admin.from("items").insert({ id: imageItemId, user_id: id, kind: "image", file_path: filePath }).select("id").single(),
    "seed image item",
  );

  return { id, client, itemId: item.id, imageItemId, tokenId: token.id, filePath };
}

/**
 * Make the users' queued jobs not due for a year. For tests that never run a
 * worker: on a database shared with other test runs, a due job can be claimed
 * by someone else's worker test, which changes these users' rows under a test
 * that compares them and uses up the other run's share of the queue.
 */
export async function parkQueuedJobs(...users: TestUser[]) {
  const later = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await admin.from("jobs").update({ run_after: later }).in("user_id", users.map((user) => user.id)).eq("status", "queued");
  if (error) throw new Error(`park jobs: ${error.message}`);
}

export async function deleteUser(user: TestUser | undefined) {
  if (!user) return;
  await deleteAccount(user.id);
}

/**
 * Remove every file the Storage API lists at the top of the account's
 * folder, which is where the app stores them. Since USE-89 the sweep lists
 * the folders of deleted accounts too, so a folder a test run leaves behind
 * would age past 24 hours on a shared stack and take places in later runs'
 * lists of accounts. A name the API cannot remove is left to the test that
 * planted it.
 */
export async function emptyFolder(id: string) {
  const bucket = admin.storage.from("items");
  for (let before = Infinity; ; ) {
    const { data, error } = await bucket.list(id, { limit: 1000 });
    if (error) throw new Error(`list folder: ${error.message}`);
    // Entries with no id are sub-folders.
    const names = data.filter((entry) => entry.id !== null).map((entry) => `${id}/${entry.name}`);
    if (names.length === 0 || names.length >= before) return;
    before = names.length;
    const removed = await bucket.remove(names);
    if (removed.error) throw new Error(`empty folder: ${removed.error.message}`);
  }
}

/**
 * Delete an account and everything it owns, its files first. A failure is
 * not ignored: an account left behind keeps its queued work, which later
 * files' claims would meet. An account that is already gone counts as
 * deleted. `keepFiles` leaves the folder as it is, for the tests of what
 * happens to a deleted account's files.
 */
export async function deleteAccount(id: string, { keepFiles = false }: { keepFiles?: boolean } = {}) {
  if (!keepFiles) await emptyFolder(id);
  const { error } = await admin.auth.admin.deleteUser(id);
  // The status only: the message can name the account.
  if (error && error.status !== 404) throw new Error(`delete account: status ${error.status ?? "unknown"}`);
}

/**
 * Waits until the backend `waiter` waits for a lock that `holder` holds and,
 * when `event` is given, until its pg_stat_activity.wait_event is that event
 * ("advisory" for an advisory lock). Asks every 25 ms on `watcher`, a
 * connection neither of the two holds. Fails at once when `answer`, the
 * waiting call's result, settles first: that call ended without waiting.
 * The 15 s only bounds the wait; nothing depends on how long it takes.
 * `what` names the waiting call in the messages.
 */
export async function blockedBy(
  watcher: postgres.Sql,
  waiter: number,
  holder: number,
  answer: Promise<unknown>,
  { event, what = "the waiting call" }: { event?: string; what?: string } = {},
): Promise<void> {
  let ended: { value: unknown } | undefined;
  void answer.then(
    (value) => (ended = { value }),
    (error: unknown) => (ended = { value: error }),
  );
  const deadline = Date.now() + 15_000;
  for (;;) {
    const [row] = await watcher`select ${holder}::int = any(pg_blocking_pids(${waiter}::int)) as blocked,
                                       (select a.wait_event from pg_stat_activity a where a.pid = ${waiter}::int) as event`;
    if (row.blocked && (event === undefined || row.event === event)) return;
    if (ended) throw new Error(`${what} ended without waiting: ${String(ended.value)}`);
    if (Date.now() > deadline) throw new Error(`${what} never waited for the open call${event ? ` on an ${event} lock` : ""}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * The one backend of `role` that waits for a lock the backend `holder`
 * holds: by default the sign-in service's request, which connects as
 * supabase_auth_admin, while the tests connect as postgres. Its process id,
 * found through pg_blocking_pids and asked every 25 ms on `watcher`. Fails at
 * once when `answer`, the call's result, settles first: that call ended
 * without waiting. The 15 s only bounds the wait.
 */
export async function waiterOf(watcher: postgres.Sql, holder: number, answer: Promise<unknown>, role = "supabase_auth_admin"): Promise<number> {
  let ended: { value: unknown } | undefined;
  void answer.then(
    (value) => (ended = { value }),
    (error: unknown) => (ended = { value: error }),
  );
  const deadline = Date.now() + 15_000;
  for (;;) {
    const rows = await watcher`select pid from pg_stat_activity where usename = ${role} and ${holder}::int = any(pg_blocking_pids(pid))`;
    if (rows.length > 1) throw new Error(`${rows.length} backends of ${role} waited for the held lock`);
    if (rows.length === 1) return rows[0].pid as number;
    if (ended) throw new Error(`the call ended without waiting for the held lock: ${String(ended.value)}`);
    if (Date.now() > deadline) throw new Error(`no backend of ${role} waited for the held lock`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * The answer of a call that must never wait for the backend `holder`:
 * resolves with it, and fails the moment any backend waits for a lock
 * `holder` holds. Asked every 25 ms on `watcher`, a connection neither of the
 * two holds. The answer alone can't tell: a call that waited can still give
 * it once its own lock_timeout runs out. Whether it waited is read from the
 * database, not from a clock, so a slow machine can't fail it and a wait of
 * any length can't pass. The 15 s only bounds a call that never answers.
 * `what` names the call in the messages.
 */
export async function answerWithoutWaitingFor<T>(watcher: postgres.Sql, holder: number, answer: Promise<T>, what = "the call"): Promise<T> {
  let ended = false;
  void answer.then(
    () => (ended = true),
    () => (ended = true),
  );
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (ended) return answer;
    const [row] = await watcher`select exists (select 1 from pg_stat_activity where ${holder}::int = any(pg_blocking_pids(pid))) as blocked`;
    if (row.blocked) throw new Error(`${what} waited for the held lock`);
    if (Date.now() > deadline) throw new Error(`${what} neither answered nor waited for the held lock`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
