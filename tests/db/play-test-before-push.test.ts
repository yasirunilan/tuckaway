import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { PAGE_HEADERS, signIn, withJar, type SessionUser } from "./app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "./helpers";

// USE-174's code on a database its migration has not reached yet: the
// owner may merge it first and push the migration after (README, upgrade
// note "USE-174"). The column is renamed for the first part of this file to
// stand in for a database without it. That changes the settings row every
// account reads, so this file runs alone (tests/db/stack-alone.json).
//
// With the links blank, nothing names the column, so nothing changes. With
// them set too early, home's read of the record fails on its own: the
// invitation is not drawn, "Don't analyze new items" and the list are read
// as ever, and a close answers 500. Each logs one line with the code only.

vi.mock("next/headers", async () => (await import("./app-session")).nextHeaders);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
process.env.SUPABASE_SECRET_KEY = local.serviceRoleKey;

const { POST: closeRoute } = await import("@/app/api/play-test-notice/close/route");
const { loadFirstPage } = await import("@/lib/items/deps");

const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

// Made up: no real package, test or group.
const PACKAGE = "com.example.tuckaway";
const FINGERPRINT = Array.from({ length: 32 }, (_, n) => (n * 7).toString(16).padStart(2, "0").toUpperCase()).join(":");
const LINKS = { optIn: `https://play.google.com/apps/testing/${PACKAGE}`, group: "https://groups.google.com/g/tuckaway-testers" };
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

let a: SessionUser;
/** Whether the column is renamed now, so that the file always puts it back. */
let aside = false;

function links(on: boolean) {
  vi.stubEnv("ANDROID_APP_PACKAGE", PACKAGE);
  vi.stubEnv("ANDROID_APP_SHA256", FINGERPRINT);
  vi.stubEnv("PLAY_TEST_OPT_IN_URL", on ? LINKS.optIn : "");
  vi.stubEnv("PLAY_TEST_GROUP_URL", on ? LINKS.group : "");
}

/**
 * Wait until the database API's schema cache has the column, or lacks it: a
 * write naming it that matches no row is refused with PGRST204 until the
 * cache has it.
 */
async function untilTheApiSees(present: boolean) {
  for (let tries = 0; tries < 150; tries += 1) {
    const { error } = await a.client.from("user_settings").update({ play_test_notice_closed: false }).eq("user_id", randomUUID());
    if (present ? error === null : error?.code === "PGRST204") return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`the database API did not ${present ? "find" : "lose"} the column`);
}

async function putAside() {
  await sql`alter table public.user_settings rename column play_test_notice_closed to play_test_notice_closed_aside`;
  aside = true;
  await sql`notify pgrst, 'reload schema'`;
  await untilTheApiSees(false);
}

async function putBack() {
  if (!aside) return;
  await sql`alter table public.user_settings rename column play_test_notice_closed_aside to play_test_notice_closed`;
  aside = false;
  await sql`notify pgrst, 'reload schema'`;
  await untilTheApiSees(true);
}

/** Every line logged while `run` runs that mentions the Play test, and what it returned. */
async function logged<T>(run: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  const log = vi.spyOn(console, "log").mockImplementation(keep);
  const error = vi.spyOn(console, "error").mockImplementation(keep);
  const warn = vi.spyOn(console, "warn").mockImplementation(keep);
  try {
    return { value: await run(), lines: lines.filter((line) => /play_test|PLAY_TEST/i.test(line)) };
  } finally {
    log.mockRestore();
    error.mockRestore();
    warn.mockRestore();
  }
}

const home = () => withJar(a.jar, () => loadFirstPage(), { ...PAGE_HEADERS, "user-agent": ANDROID });

async function close(): Promise<{ status: number; body: unknown }> {
  const request = new Request("http://localhost:3000/api/play-test-notice/close", { method: "POST", headers: { ...PAGE_HEADERS, "x-tuckaway-account": a.id } });
  const response = await withJar(a.jar, () => closeRoute(request));
  return { status: response.status, body: await response.json() };
}

/** The account's settings row, read past row-level security, the column under either name. */
async function row() {
  const rows = await sql`select to_jsonb(s) - 'created_at' - 'updated_at' as row from public.user_settings s where s.user_id = ${a.id}`;
  return rows.map((found) => found.row as Record<string, unknown>);
}

beforeAll(async () => {
  const user = await createUserWithData("play-test-before-push");
  await parkQueuedJobs(user);
  a = await signIn(user);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  try {
    await putBack();
  } finally {
    await sql`delete from public.user_settings where user_id = ${a.id}`;
    await deleteUser(a);
    await sql.end();
  }
});

describe("before the migration is pushed", () => {
  beforeAll(putAside);
  afterAll(putBack);

  it("with the links blank, nothing names the column: home is drawn as ever, and a close is answered 404 before any database call", async () => {
    links(false);
    const { value: first, lines } = await logged(home);
    expect(first.playTest).toBeNull();
    expect(first.page?.items).toHaveLength(2);
    expect(first.skipAi).toEqual({ skipAiByDefault: false, updatedAt: null });
    expect(lines).toEqual([]);
    const closed = await logged(close);
    expect(closed.value).toEqual({ status: 404, body: { error: "not_found", message: expect.any(String) } });
    expect(closed.lines).toEqual([]);
    expect(await row()).toEqual([]);
  });

  it("with the links set too early, only the invitation is missing: its read fails on its own, and a close fails, each with one line holding the code", async () => {
    // "Don't analyze new items" on, so its value is seen to come through the failure.
    const on = await a.client.from("user_settings").upsert({ skip_ai_by_default: true }, { onConflict: "user_id" });
    expect(on.error).toBeNull();
    links(true);
    const { value: first, lines } = await logged(home);
    expect(first.playTest).toBeNull();
    expect(first.page?.items).toHaveLength(2);
    expect(first.skipAi).toMatchObject({ skipAiByDefault: true });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "settings", event: "play_test_notice", outcome: "unread", code: "42703" }]);

    const closed = await logged(close);
    expect(closed.value).toEqual({ status: 500, body: { error: "server_error", message: "Closing the invitation could not be saved. Try again." } });
    expect(closed.lines.map((line) => JSON.parse(line))).toEqual([{ source: "play_test", event: "close", outcome: "server_error", code: "PGRST204" }]);
    expect(await row()).toEqual([{ user_id: a.id, skip_ai_by_default: true, play_test_notice_closed_aside: false }]);
  });
});

describe("once it is pushed", () => {
  it("the same session, with the same links, is invited, and a close is kept", async () => {
    links(true);
    expect((await home()).playTest).toEqual(LINKS);
    expect(await close()).toEqual({ status: 200, body: { closed: true } });
    expect((await home()).playTest).toBeNull();
    expect(await row()).toEqual([{ user_id: a.id, skip_ai_by_default: true, play_test_notice_closed: true }]);
  });
});
