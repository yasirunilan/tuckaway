import { createHash, randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { inject } from "vitest";

const local = inject("supabase");
const options = { auth: { persistSession: false, autoRefreshToken: false } };

/** Bypasses row-level security. Used only to set up and to check results. */
export const admin = createClient(local.url, local.serviceRoleKey, options);

/** A visitor who has not signed in. */
export const anon = createClient(local.url, local.anonKey, options);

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

/** Create a signed-in user who owns one of everything. */
export async function createUserWithData(name: string): Promise<TestUser> {
  const email = `${name}-${randomUUID()}@example.test`;
  const id = await createAccount(email);
  const client = await signInWithCode(email);

  const item = must(
    await admin.from("items").insert({ user_id: id, kind: "link", source_url: `https://example.com/${name}`, user_note: `${name} secret note` }).select("id").single(),
    "seed item",
  );
  must(
    await admin.from("item_content").insert({ item_id: item.id, user_id: id, title: `${name} title`, summary: "s", tags: ["private"], extracted_text: `${name} secret text` }).select("item_id").single(),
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
  must(await admin.storage.from("items").upload(filePath, PNG, { contentType: "image/png" }), "seed file");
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
