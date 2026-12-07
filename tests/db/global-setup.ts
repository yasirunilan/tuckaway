import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import type { TestProject } from "vitest/node";

export type LocalSupabase = { url: string; anonKey: string; serviceRoleKey: string; dbUrl: string; mailUrl: string };

declare module "vitest" {
  export interface ProvidedContext {
    supabase: LocalSupabase;
    /** A folder of this run's own, where one test file leaves word for the run's later files (tests/db/stack-lock.ts). */
    stackRun: string;
  }
}

/** The object every test run keeps at the top of the items bucket (see `keepBucketFolder`). */
export const KEPT_OBJECT = "tuckaway-tests-keep.png";

// The smallest valid PNG, one transparent pixel: the bucket takes images only.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Read the local stack's connection details from the Supabase CLI. */
export default async function setup(project: TestProject) {
  let output: string;
  try {
    output = execFileSync("supabase", ["status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    throw new Error("The local Supabase stack is not running. Run `supabase start` first.");
  }
  const env = Object.fromEntries(
    output
      .split("\n")
      .map((line) => line.match(/^([A-Z0-9_]+)="?(.*?)"?$/))
      .filter((match): match is RegExpMatchArray => match !== null)
      .map((match) => [match[1], match[2]]),
  );
  for (const key of ["API_URL", "ANON_KEY", "SERVICE_ROLE_KEY", "DB_URL", "MAILPIT_URL"]) {
    if (!env[key]) throw new Error(`supabase status did not report ${key}.`);
  }
  // These tests create and delete users and rows, so refuse anything but localhost.
  if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(env.API_URL)) {
    throw new Error(`Refusing to run database tests against ${env.API_URL}.`);
  }
  project.provide("supabase", {
    url: env.API_URL,
    anonKey: env.ANON_KEY,
    serviceRoleKey: env.SERVICE_ROLE_KEY,
    dbUrl: env.DB_URL,
    mailUrl: env.MAILPIT_URL,
  });
  await keepBucketFolder(env.API_URL, env.SERVICE_ROLE_KEY);
  const run = mkdtempSync(path.join(tmpdir(), "tuckaway-tests-"));
  project.provide("stackRun", run);
  return () => rmSync(run, { recursive: true, force: true });
}

/**
 * Make sure the items bucket holds one object that no test deletes (USE-68).
 * The local Storage service keeps files in folders, and after each delete it
 * removes every folder above the file that is left empty, up to its root, as
 * a recursive removal. So when the last object of the bucket goes, the
 * bucket's folder goes with it, and so does a folder that another request
 * made in it meanwhile: two test runs that share a stack could fail each
 * other's uploads with "No such file or directory". This object keeps the
 * bucket's folder from ever being empty. It sits outside every account's
 * folder, where only the service role reaches it, and stays on the stack.
 */
async function keepBucketFolder(url: string, serviceRoleKey: string): Promise<void> {
  const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await admin.storage.from("items").upload(KEPT_OBJECT, PNG, { contentType: "image/png", upsert: false });
  // "409": an earlier run made it, and it stays as it is.
  if (error && !("statusCode" in error && error.statusCode === "409")) {
    throw new Error(`Could not keep an object in the items bucket: ${error.message}`);
  }
}
