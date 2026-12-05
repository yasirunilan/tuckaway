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

/** Create a signed-in user who owns one of everything. */
export async function createUserWithData(name: string): Promise<TestUser> {
  const email = `${name}-${randomUUID()}@example.test`;
  const password = randomUUID();
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`create user: ${created.error?.message}`);
  const id = created.data.user.id;

  const client = createClient(local.url, local.anonKey, options);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw new Error(`sign in: ${signedIn.error.message}`);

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
  await admin.storage.from("items").remove([user.filePath]);
  await admin.auth.admin.deleteUser(user.id);
}
