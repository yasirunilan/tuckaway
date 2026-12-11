import { AsyncLocalStorage } from "node:async_hooks";

import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";
import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { cookieOptions } from "@/lib/supabase/cookie-options";

import { admin } from "./helpers";
import { seedForApp } from "./search-both";
import { createSearchUser, deleteSearchUser, searchUsage, type SearchUser, type Seed } from "./search-helpers";

// Search the way the app runs it (USE-20): the real route handler behind the
// real proxy, with real session cookies, against the local database, and with
// the fake embedding model or none. Nothing here calls a live model. The
// stand-in is the cookie store, which Next.js provides only inside a server.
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

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// Search must work with no service key in reach. If a module on this path
// asked for one, these tests would fail here rather than quietly pass.
delete process.env.SUPABASE_SECRET_KEY;

const { proxy } = await import("@/proxy");
const { POST: searchRoute } = await import("@/app/api/search/route");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const MODEL = "fake/embed-v2";
const SENTINEL = "zzsentinelzz";

type User = SearchUser & { jar: Jar };
type Reply = { items: { id: string; title: string; match: { in: string[]; meaning: boolean } }[]; more: boolean; owner: string };

async function signIn(user: SearchUser): Promise<Jar> {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: user.email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign in: ${link.error?.message}`);
  const jar: Jar = new Map();
  const client = createServerClient(local.url, local.anonKey, {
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
  const { error } = await client.auth.verifyOtp({ email: user.email, token: code, type: "email" });
  if (error || jar.size === 0) throw new Error(`sign in: ${error?.message ?? "no session cookie"}`);
  return jar;
}

async function createUser(name: string): Promise<User> {
  const user = await createSearchUser(name);
  return { ...user, jar: await signIn(user) };
}

type PostOptions = { headers?: Record<string, string>; raw?: string };

/** One search the way the app receives it: through the proxy, then the route handler. */
async function post(user: User | null, query: string, options: PostOptions = {}): Promise<Response> {
  const jar = user?.jar ?? new Map<string, string>();
  const headers = new Headers({ host: HOST, origin: SITE, "sec-fetch-site": "same-origin", "content-type": "application/json", ...options.headers });
  if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
  const request = new NextRequest(`${SITE}/api/search`, { method: "POST", headers, body: options.raw ?? JSON.stringify({ q: query }) });
  const gate = await proxy(request);
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  return jars.current.run(jar, () => searchRoute(request));
}

async function results(user: User, query: string): Promise<Reply> {
  const response = await post(user, query, { headers: { [PAGE_ACCOUNT_HEADER]: user.id } });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return (await response.json()) as Reply;
}

const LIBRARY: Record<string, Seed> = {
  page: {
    url: "https://example.org/reports/q3",
    content: { title: "Quarterly zebrafish report", summary: "About heliotrope budgets", tags: ["marmalade"], text: "The xylophone was invoiced twice" },
  },
  note: { note: `remember the kumquat recipe ${SENTINEL}` },
  link: { url: "https://www.example.com/blog/pricing-guide" },
  pending: { url: "https://example.net/aardvark-page", note: "pending narwhal words", state: "pending" },
  // "car" shares no word and no word start with this. Only the fake model's synonym list joins them.
  meaning: { note: "sell the automobile", vector: { model: MODEL, values: fakeEmbedding("sell the automobile") } },
};

async function seedLibrary(user: User): Promise<Record<string, string>> {
  const ids = await seedForApp(user, Object.values(LIBRARY));
  return Object.fromEntries(Object.keys(LIBRARY).map((name, n) => [name, ids[n]]));
}

// User A is the attacker in the cross-account tests. User B is the victim, and owns the same things word for word.
let a: User;
let b: User;
let aIds: Record<string, string>;
let bIds: Record<string, string>;
let logged: string[];

const AI_SETTINGS = ["AI_EMBED_PROVIDER", "AI_EMBED_MODEL", "AI_EMBED_API_KEY", "AI_EMBED_BASE_URL", "AI_DESCRIBE_PROVIDER", "AI_DESCRIBE_MODEL", "AI_DESCRIBE_API_KEY", "SEARCH_MIN_SIMILARITY", "SEARCH_STRONG_SIMILARITY", "SEARCH_DAILY_EMBED_CAP", "SEARCH_EMBED_TIMEOUT_MS"];
const withModel = () => void (process.env.AI_EMBED_PROVIDER = "fake");

beforeAll(async () => {
  a = await createUser("search-route-alice");
  b = await createUser("search-route-bob");
  aIds = await seedLibrary(a);
  bIds = await seedLibrary(b);
});

afterAll(async () => {
  await deleteSearchUser(a);
  await deleteSearchUser(b);
});

beforeEach(() => {
  // No model, and no describe settings either, unless a test sets them.
  for (const name of AI_SETTINGS) delete process.env[name];
  logged = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => void logged.push(parts.map(String).join(" ")));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const searchLines = () => logged.filter((line) => line.includes('"source":"search"')).map((line) => JSON.parse(line));

describe("POST /api/search with no embedding model (lines 1, 2, 4, 7)", () => {
  it.each([
    ["the title", "zebrafish", "page"],
    ["the summary", "heliotrope", "page"],
    ["a tag", "marmalade", "page"],
    ["the page text", "xylophone", "page"],
    ["a note", "kumquat", "note"],
    ["a link", "pricing", "link"],
    ["the note of an item still waiting to be read", "narwhal", "pending"],
    ["the link of an item still waiting to be read", "aardvark", "pending"],
  ])("finds an item by a word from %s", async (_field, word, item) => {
    const reply = await results(a, word);
    expect(reply.items.map((row) => row.id)).toEqual([aIds[item]]);
    expect(reply.owner).toBe(a.id);
    expect(reply.more).toBe(false);
  });

  it("answers a meaning-only query with an empty list of the same shape, and reads no counter", async () => {
    const before = await searchUsage(a);
    const response = await post(a, "car");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], more: false, owner: a.id });
    expect(await searchUsage(a)).toEqual(before);
    expect(searchLines().at(-1)).toMatchObject({ outcome: "ok", embed: "off", results: 0 });
  });

  it("says so plainly when nothing matches", async () => {
    expect(await results(a, "qqqnomatchqqq")).toEqual({ items: [], more: false, owner: a.id });
  });
});

describe("POST /api/search with the fake embedding model (line 3)", () => {
  beforeEach(withModel);

  it("finds a note about an automobile by the word car, on meaning alone", async () => {
    const reply = await results(a, "car");
    expect(reply.items.map((row) => row.id)).toEqual([aIds.meaning]);
    expect(reply.items[0].match).toEqual({ in: [], meaning: true });
    expect(searchLines().at(-1)).toMatchObject({ outcome: "ok", embed: "ok", counted: "ok", results: 1 });
  });

  it("combines keyword and meaning matches in one list", async () => {
    const reply = await results(a, "car kumquat");
    expect(reply.items.map((row) => row.id).sort()).toEqual([aIds.meaning, aIds.note].sort());
    expect(reply.items.find((row) => row.id === aIds.note)?.match.in).toEqual(["note"]);
  });

  it("counts each embedded query for the caller, and for nobody else", async () => {
    const mine = await searchUsage(a);
    const theirs = await searchUsage(b);
    await results(a, "car");
    await results(a, "kumquat");
    const after = await searchUsage(a);
    expect(after.searches).toBe(mine.searches + 2);
    expect(after.tokens).toBeGreaterThan(mine.tokens);
    expect(after.captures).toBe(mine.captures);
    expect(await searchUsage(b)).toEqual(theirs);
  });

  it("stops embedding at the daily cap, silently, and still answers by keyword", async () => {
    const used = (await searchUsage(a)).searches;
    process.env.SEARCH_DAILY_EMBED_CAP = String(used);
    const capped = await results(a, "car");
    expect(capped).toEqual({ items: [], more: false, owner: a.id });
    expect((await results(a, "kumquat")).items.map((row) => row.id)).toEqual([aIds.note]);
    expect((await searchUsage(a)).searches).toBe(used);
    expect(searchLines().at(-1)).toMatchObject({ outcome: "ok", embed: "capped" });
    // B has their own count, and is not capped by A's.
    process.env.SEARCH_DAILY_EMBED_CAP = "1000"; // The most the setting takes since USE-100.
    expect((await results(b, "car")).items.map((row) => row.id)).toEqual([bIds.meaning]);
  });

  it("answers by keyword, with a log line that says why, when the settings are wrong", async () => {
    process.env.SEARCH_EMBED_TIMEOUT_MS = "1";
    expect((await results(a, "kumquat")).items.map((row) => row.id)).toEqual([aIds.note]);
    expect(searchLines().at(-1)).toMatchObject({ outcome: "ok", embed: "config_error" });
  });
});

describe("POST /api/search across accounts (line 5)", () => {
  beforeEach(withModel);

  it("returns only the caller's rows for words both accounts hold, with and without meaning", async () => {
    const theirs = new Set(Object.values(bIds));
    for (const query of ["zebrafish", "kumquat", "pricing", "narwhal", "car", "words example com report recipe automobile"]) {
      const reply = await results(a, query);
      expect(reply.items.length, query).toBeGreaterThan(0);
      expect(reply.owner).toBe(a.id);
      for (const row of reply.items) {
        expect(theirs.has(row.id), query).toBe(false);
        expect(Object.values(aIds)).toContain(row.id);
      }
      // B finds their own copy with the same words: the check above did not pass on an empty table.
      const other = await results(b, query);
      expect(other.items.length).toBe(reply.items.length);
      for (const row of other.items) expect(theirs.has(row.id)).toBe(true);
    }
  });

  it("refuses a body that names a user, an item, a model or a limit", async () => {
    for (const extra of [{ user_id: b.id }, { p_user_id: b.id }, { owner: b.id }, { id: bIds.note }, { model: "x" }, { limit: 500 }, { embedding: fakeEmbedding("car") }]) {
      const response = await post(a, "", { raw: JSON.stringify({ q: "kumquat", ...extra }) });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("unknown_field");
    }
  });

  it("refuses a page drawn for another account, and reads nothing for it", async () => {
    const before = await searchUsage(a);
    const response = await post(a, "car", { headers: { [PAGE_ACCOUNT_HEADER]: b.id } });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("account_changed");
    expect(text).not.toContain(aIds.meaning);
    expect(text).not.toContain(bIds.meaning);
    expect(await searchUsage(a)).toEqual(before);
  });
});

describe("POST /api/search: who may ask", () => {
  it("refuses a signed-out request at the proxy", async () => {
    const response = await post(null, "kumquat");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "unauthorized" });
  });

  it("refuses a request from another site, though the session is good", async () => {
    const elsewhere: Record<string, string>[] = [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of elsewhere) {
      const response = await post(a, "kumquat", { headers });
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain(aIds.note);
    }
  });

  it("answers no hostile or malformed query with a server error", async () => {
    withModel();
    for (const query of ["'; drop table public.items; --", "kumquat & !narwhal | (", "kumquat:*A", "\\", "%_%", "🙂".repeat(200), "a".repeat(200), "ශ්‍රී ලංකා", "<script>alert(1)</script>"]) {
      const response = await post(a, query);
      expect(response.status, query).toBe(200);
    }
    for (const raw of ['{"q":"a\\u0000"}', '{"q":"a\\ud800"}', `{"q":"${"a".repeat(201)}"}`, "{", "", '{"q":7}']) {
      const response = await post(a, "", { raw });
      expect(response.status, raw).toBe(400);
    }
    // The table is still there.
    expect((await results(a, "kumquat")).items).toHaveLength(1);
  });
});

describe("POST /api/search: the query is never written down", () => {
  it("logs one line of codes and numbers per search, with no word of the query, no id and no saved text", async () => {
    withModel();
    await results(a, `${SENTINEL} kumquat`);
    await post(a, SENTINEL, { headers: { [PAGE_ACCOUNT_HEADER]: b.id } });
    await post(a, "", { raw: `{"q":"${SENTINEL}` });
    await post(a, "", { raw: JSON.stringify({ q: SENTINEL, [SENTINEL]: 1 }) });
    const lines = searchLines();
    expect(lines.map((line) => line.outcome)).toEqual(["ok", "account_changed", "invalid_json", "unknown_field"]);
    for (const line of logged) {
      expect(line).not.toContain(SENTINEL);
      expect(line).not.toContain("kumquat");
      expect(line).not.toContain(a.id);
      expect(line).not.toContain(aIds.note);
    }
  });
});

// Line 6 of "Done when": with 1,000 saved items, results come back in under a
// second. Measured as the coordinator set it: the slowest of 20 searches
// through the endpoint, with the fake model, against 1,000 items of which 200
// carry long page text, on the machine the tests run on. Another account
// holds 1,000 items of the same words, so the time includes passing them by.
describe("POST /api/search with 1,000 items (line 6)", () => {
  const WORDS = Array.from({ length: 600 }, (_unused, n) => ["ba", "co", "du", "fe", "gi", "ho", "ju", "ke", "li", "mo"][n % 10] + ["ran", "sel", "tov", "nix", "pur", "dag"][Math.floor(n / 10) % 6] + ["a", "e", "i", "o", "u", "y", "ar", "en", "is", "ot"][Math.floor(n / 60)]);
  let seed = 4242;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const words = (count: number) => Array.from({ length: count }, () => WORDS[next() % WORDS.length]).join(" ");

  function bigLibrary(): Seed[] {
    return Array.from({ length: 1000 }, (_unused, n) => {
      const note = words(6);
      const long = n < 200;
      return {
        url: n % 2 === 0 ? `https://site${n % 40}.example.com/${words(2).replace(" ", "-")}` : undefined,
        note,
        content: n % 4 === 3 ? undefined : { title: words(5), summary: words(25), tags: [words(1), words(1)], text: long ? words(2900).slice(0, 20_000) : words(60) },
        vector: { model: MODEL, values: fakeEmbedding(note) },
        createdAt: new Date(Date.now() - n * 60_000).toISOString(),
      };
    });
  }

  let big: User;
  let other: User;

  beforeAll(async () => {
    big = await createUser("search-speed-alice");
    other = await createUser("search-speed-bob");
    const library = bigLibrary();
    await seedForApp(big, library);
    await seedForApp(other, library);
    // Timed against settled tables, as a library saved over weeks would be.
    // Just after the seeding, the full-text indexes hold unmerged entries and
    // the planner's statistics predate the 2,000 items, until autovacuum's
    // next visit, which can fall in the middle of the timing. VACUUM runs
    // outside any transaction, so it has a connection of its own.
    const direct = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
    try {
      await direct`vacuum (analyze) public.items, public.item_content, public.item_embeddings`;
    } finally {
      await direct.end();
    }
  }, 240_000);

  afterAll(async () => {
    await deleteSearchUser(big);
    await deleteSearchUser(other);
  });

  it("answers each of 20 searches in under a second, from the caller's 1,000 items only", async () => {
    withModel();
    const counted = await admin.from("items").select("id", { count: "exact", head: true }).eq("user_id", big.id);
    expect(counted.count).toBe(1000);

    const queries = [
      WORDS[0],
      WORDS[17],
      `${WORDS[3]} ${WORDS[44]}`,
      `${WORDS[5]} ${WORDS[120]} ${WORDS[301]}`,
      WORDS[9].slice(0, 3),
      "ba",
      "example",
      "site7.example.com",
      "qqqnomatchqqq",
      "car",
      `${WORDS[250]} ${WORDS[251]} ${WORDS[252]} ${WORDS[253]} ${WORDS[254]} ${WORDS[255]}`,
      WORDS[599],
      `${WORDS[1]} qqqnomatchqqq`,
      "the of and",
      WORDS.slice(0, 12).join(" "),
      "https://site3.example.com/",
      WORDS[88].toUpperCase(),
      `${WORDS[10]}s`,
      "ශ්‍රී ලංකා",
      `${WORDS[400]} ${WORDS[2]}`,
    ];
    expect(queries).toHaveLength(20);

    // One search first, not timed: it loads the route's modules.
    await results(big, WORDS[300]);

    const times: number[] = [];
    let full = 0;
    for (const query of queries) {
      const started = performance.now();
      const response = await post(big, query, { headers: { [PAGE_ACCOUNT_HEADER]: big.id } });
      const reply = (await response.json()) as Reply;
      times.push(performance.now() - started);
      expect(response.status).toBe(200);
      expect(reply.owner).toBe(big.id);
      expect(reply.items.length).toBeLessThanOrEqual(50);
      if (reply.more) full++;
    }
    const sorted = [...times].sort((x, y) => x - y);
    // The numbers only: which query took how long is not written.
    process.stdout.write(`search timing over 20 searches, ms: fastest ${sorted[0].toFixed(0)}, median ${sorted[10].toFixed(0)}, slowest ${sorted[19].toFixed(0)}\n`);
    expect(sorted[19]).toBeLessThan(1000);
    // Some of these really did have more than a page of matches, and one had none.
    expect(full).toBeGreaterThan(0);

    // Every row came from the caller's library, though the other account holds the same words.
    const mine = await admin.from("items").select("id").eq("user_id", big.id).limit(1000);
    const own = new Set((mine.data ?? []).map((row) => row.id));
    expect(own.size).toBe(1000);
    for (const query of queries.slice(0, 6)) {
      for (const row of (await results(big, query)).items) expect(own.has(row.id)).toBe(true);
    }

    // A word nothing holds: an empty list, by keyword. (The fake model places
    // words in 64 slots, so with it on, an unknown word can land on the slot
    // of a saved one and come back as a match on meaning.)
    delete process.env.AI_EMBED_PROVIDER;
    expect(await results(big, "qqqnomatchqqq")).toEqual({ items: [], more: false, owner: big.id });
  }, 120_000);
});
