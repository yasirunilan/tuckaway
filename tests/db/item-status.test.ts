import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, sealedItem, type TestUser } from "./helpers";

// Home's ask about its waiting rows (USE-336, decision 237, threats 24 and
// 53): the read behind GET /api/items/status, with real sessions against the
// local database. Whose rows are read is decided by the session alone, so
// another account's ids, whatever state their rows are in, answer nothing.
// A finished row's answer is the row home draws, made by the list's own read.
type Jar = Map<string, string>;
const jars = vi.hoisted(() => ({ current: undefined as unknown as AsyncLocalStorage<Map<string, string>> }));
jars.current = new AsyncLocalStorage<Jar>();

vi.mock("next/headers", () => ({
  cookies: async () => {
    const jar = jars.current.getStore() ?? new Map<string, string>();
    return {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void (value ? jar.set(name, value) : jar.delete(name)),
    };
  },
}));

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// The read must work with no service key in reach, as the list's does.
delete process.env.SUPABASE_SECRET_KEY;

const { proxy } = await import("@/proxy");
const { GET: statusRoute } = await import("@/app/api/items/status/route");
const { listItems, readRows } = await import("@/lib/items/list");
const { toCursorTime } = await import("@/lib/items/cursor");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const SENTINEL = "status-sentinel-not-on-home";

type Rows = { pending: string; ready: string; failed: string; untitled: string; unreadable: string; notAnalyzed: string };
type User = TestUser & { jar: Jar; rows: Rows };

let a: User;
let b: User;

function clientWithJar(jar: Jar) {
  return createServerClient(local.url, local.anonKey, {
    cookieOptions,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
}

/** An emailed-code session for an existing user, as the app signs in, with its cookies. */
async function signIn(user: TestUser): Promise<Jar> {
  const account = await admin.auth.admin.getUserById(user.id);
  const email = account.data.user?.email;
  if (!email) throw new Error("sign in: the test user has no email");
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign in: ${link.error?.message}`);
  const jar: Jar = new Map();
  const { error } = await clientWithJar(jar).auth.verifyOtp({ email, token: code, type: "email" });
  if (error || jar.size === 0) throw new Error(`sign in: ${error?.message ?? "no session cookie"}`);
  return jar;
}

/**
 * One row in each state home can meet, sealed with the account's key, with
 * the states set directly. The jobs the analyzed rows queue are parked, so a
 * worker test elsewhere on the shared stack never claims them.
 */
async function seed(name: string): Promise<User> {
  const user = await createUserWithData(name);
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const states: [string, string][] = [];
  const item = async (status: string, minutes: number, fields: Record<string, unknown>) => {
    const row = await sealedItem({ user_id: user.id, skip_ai: false, created_at: at(minutes), ...fields });
    states.push([row.id, status]);
    return row;
  };
  const made = {
    pending: await item("pending", 1, { kind: "link", source_url: `https://${name}.example.com/waiting`, user_note: `${SENTINEL} ${name} waiting` }),
    ready: await item("ready", 2, { kind: "link", source_url: `https://${name}.example.com/ready?q=${SENTINEL}`, user_note: `${SENTINEL} note` }),
    failed: await item("failed", 3, { kind: "link", source_url: `https://${name}.example.com/failed` }),
    untitled: await item("ready", 4, { kind: "note", user_note: `${name} untitled note ${"x".repeat(320)} ${SENTINEL}` }),
    unreadable: await item("ready", 5, { kind: "link", source_url: `https://${name}.example.com/unreadable` }),
    notAnalyzed: await item("ready", 6, { kind: "link", skip_ai: true, source_url: `https://${name}.example.com/not-analyzed` }),
  };
  const inserted = await admin.from("items").insert(Object.values(made)).select("id");
  if (inserted.error) throw new Error(`seed: ${inserted.error.message}`);
  // The insert sets a row's state from "don't analyze"; the worker's own update sets the rest.
  for (const [id, status] of states) {
    const set = await admin.from("items").update({ status }).eq("id", id);
    if (set.error) throw new Error(`state: ${set.error.message}`);
  }
  const content = [
    await sealedContent({ item_id: made.ready.id, user_id: user.id, title: `${name} ready title`, summary: SENTINEL, tags: [SENTINEL], extracted_text: SENTINEL }),
    // Sealed for another item, so it can't be opened here: the row is "can't be shown".
    await sealedContent({ item_id: made.unreadable.id, user_id: user.id, title: `${name} unreadable title` }, { userId: user.id, itemId: randomUUID() }),
    await sealedContent({ item_id: made.pending.id, user_id: user.id, title: `${SENTINEL} pending title` }),
  ];
  const contentInserted = await admin.from("item_content").insert(content).select("item_id");
  if (contentInserted.error) throw new Error(`seed content: ${contentInserted.error.message}`);
  await parkQueuedJobs(user);
  const rows = Object.fromEntries(Object.entries(made).map(([key, row]) => [key, row.id])) as Rows;
  return { ...user, jar: await signIn(user), rows };
}

type Options = { headers?: Record<string, string> };

/** One ask the way the app makes it: through the proxy, then the route handler. */
async function ask(user: User | null, ids: readonly string[], options: Options = {}): Promise<Response> {
  const jar = user?.jar ?? new Map<string, string>();
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", ...options.headers });
  if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
  const query = ids.map((id) => `id=${id}`).join("&");
  const request = new NextRequest(`${SITE}/api/items/status?${query}`, { method: "GET", headers });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return jars.current.run(jar, () => statusRoute(request));
}

const all = (user: User) => Object.values(user.rows);

function expectNothingOf(victim: User, text: string) {
  expect(text).not.toContain(victim.id);
  for (const id of all(victim)) expect(text).not.toContain(id);
  expect(text).not.toContain("bob");
}

beforeAll(async () => {
  a = await seed("alice");
  b = await seed("bob");
});

afterAll(async () => {
  await deleteUser(a);
  await deleteUser(b);
});

describe("readRows, with the caller's own session", () => {
  it("answers another account's ids with nothing, in every state", async () => {
    for (const id of all(b)) expect(await readRows(a.client, a.id, [id]), id).toEqual([]);
    expect(await readRows(a.client, a.id, all(b))).toEqual([]);
  });

  it("names only the caller's own rows when asked about both accounts' at once", async () => {
    const answered = await readRows(a.client, a.id, [...all(b), ...all(a)]);
    expect(answered.map((row) => row.id).sort()).toEqual(all(a).sort());
    expectNothingOf(b, JSON.stringify(answered));
  });

  it("answers nothing for another account's ids even when the read names that account", async () => {
    // Row-level security, not the filter, keeps B's rows out: A's session naming B reads nothing.
    expect(await readRows(a.client, b.id, all(b))).toEqual([]);
  });

  it("gives each account its own rows, so the cases above cannot pass on an empty database", async () => {
    expect((await readRows(b.client, b.id, all(b))).map((row) => row.id).sort()).toEqual(all(b).sort());
  });

  it("draws each finished row exactly as the list draws it, and a waiting row with nothing of its content", async () => {
    const page = await listItems(a.client, a.id, null);
    const listed = new Map(page.items.map((item) => [item.id, item]));
    const answered = new Map((await readRows(a.client, a.id, all(a))).map((row) => [row.id, row]));
    for (const [name, id] of Object.entries(a.rows)) {
      const row = answered.get(id)!;
      const item = listed.get(id)!;
      expect(item, name).toBeDefined();
      expect(row.status, name).toBe(item.status);
      // The same time, in the cursor's form, which the browser's pace reads (live.ts).
      expect(row.savedAt, name).toBe(toCursorTime(item.createdAt));
      if (name === "pending") {
        expect(Object.keys(row).sort()).toEqual(["id", "savedAt", "status"]);
        continue;
      }
      expect(row.row, name).toEqual({
        status: item.status,
        title: item.title,
        titleFrom: expect.any(String),
        site: item.site,
        notAnalyzed: item.notAnalyzed,
        unreadable: item.unreadable,
        heading: item.heading,
      });
    }
    expect(answered.get(a.rows.ready)!.row).toMatchObject({ title: "alice ready title", titleFrom: "title", site: "alice.example.com", notAnalyzed: false, unreadable: false });
    expect(answered.get(a.rows.untitled)!.row).toMatchObject({ titleFrom: "note", unreadable: false });
    expect(answered.get(a.rows.unreadable)!.row).toMatchObject({ unreadable: true, titleFrom: "kind" });
    expect(answered.get(a.rows.failed)!.row).toMatchObject({ status: "failed", unreadable: false });
    expect(answered.get(a.rows.notAnalyzed)!.row).toMatchObject({ notAnalyzed: true });
    // Never the address, the note past its first words, the summary, the tags, the read text or a picture link.
    const text = JSON.stringify([...answered.values()]);
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain("https://");
    expect(text).not.toContain("/api/items");
  });
});

describe("GET /api/items/status, through the proxy", () => {
  it("answers the signed-in account's rows and its own id, and nothing of another account's", async () => {
    const response = await ask(a, [...all(b), ...all(a)]);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = (await response.json()) as { items: { id: string }[]; owner: string; now: string; budget?: unknown };
    expect(body.owner).toBe(a.id);
    expect(body.items.map((item) => item.id).sort()).toEqual(all(a).sort());
    // A row waits, so the answer carries the account's reading pause too.
    expect(body).toHaveProperty("budget");
    expectNothingOf(b, JSON.stringify(body));
  });

  it("answers only B's ids for B, so the case above cannot pass on an empty answer", async () => {
    const response = await ask(b, all(b));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: { id: string }[]; owner: string };
    expect(body.owner).toBe(b.id);
    expect(body.items.map((item) => item.id).sort()).toEqual(all(b).sort());
  });

  it("refuses with 409 a page drawn for B asking with A's session, and reads nothing", async () => {
    const response = await ask(a, all(b), { headers: { "x-tuckaway-account": b.id } });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
    expectNothingOf(b, text);
  });

  it("answers a page drawn for A with A's own rows, so the refusal above is the header's", async () => {
    const response = await ask(a, [a.rows.pending], { headers: { "x-tuckaway-account": a.id } });
    expect(response.status).toBe(200);
  });

  it("turns a signed-out ask away before anything is read", async () => {
    const response = await ask(null, all(a));
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(a.rows.pending);
  });

  it("refuses an ask from another site, and a parameter that names a user", async () => {
    expect((await ask(a, all(a), { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const jar = a.jar;
    const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") });
    const request = new NextRequest(`${SITE}/api/items/status?id=${b.rows.ready}&user_id=${b.id}`, { method: "GET", headers });
    const response = await jars.current.run(jar, () => statusRoute(request));
    expect(response.status).toBe(400);
    expectNothingOf(b, await response.text());
  });
});
