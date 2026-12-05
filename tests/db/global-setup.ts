import { execFileSync } from "node:child_process";

import type { TestProject } from "vitest/node";

export type LocalSupabase = { url: string; anonKey: string; serviceRoleKey: string; dbUrl: string; mailUrl: string };

declare module "vitest" {
  export interface ProvidedContext {
    supabase: LocalSupabase;
  }
}

/** Read the local stack's connection details from the Supabase CLI. */
export default function setup(project: TestProject) {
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
}
