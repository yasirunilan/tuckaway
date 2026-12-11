import { afterAll, beforeAll, describe, expect, it, inject } from "vitest";

import { fakeEmbedding } from "@/lib/ai/fake";

import { admin } from "./helpers";
import { SEARCH_FUNCTIONS, searchWith, seedForBoth, wordArgs } from "./search-both";
import { createSearchUser, deleteSearchUser, KEYWORD_ONLY, searchUsage, type SearchUser } from "./search-helpers";

// Added in QA for USE-20. Cases the first search tests did not try, each sent
// straight to the database API with A's own session: similarity floors and
// vector entries that are not finite numbers, request headers that name
// another account, the counting function called many times at once, and the
// counting function called with a time zone preference. B owns the same items
// as A, word for word and vector for vector.

const local = inject("supabase");
const MODEL = "fake/embed-v2";

let a: SearchUser;
let b: SearchUser;
let aIds: string[];
let bIds: string[];

const library = () => [
  { note: "sell the automobile", vector: { model: MODEL, values: fakeEmbedding("sell the automobile") } },
  { note: "remember the kumquat recipe", vector: { model: MODEL, values: fakeEmbedding("remember the kumquat recipe") } },
];

async function token(user: SearchUser): Promise<string> {
  const { data } = await user.client.auth.getSession();
  if (!data.session) throw new Error("no session");
  return data.session.access_token;
}

/** A call to a database function with headers of the caller's choosing. */
async function rawRpc(user: SearchUser, name: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${local.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: local.anonKey, authorization: `Bearer ${await token(user)}`, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: response.status === 204 ? null : ((await response.json()) as unknown) };
}

async function usageRows(user: SearchUser) {
  const { data, error } = await admin.from("usage").select("day, search_embeddings, embedding_tokens").eq("user_id", user.id).order("day");
  if (error) throw new Error(`usage: ${error.message}`);
  return data ?? [];
}

beforeAll(async () => {
  a = await createSearchUser("search-qa-alice");
  b = await createSearchUser("search-qa-bob");
  aIds = await seedForBoth(a, library());
  bIds = await seedForBoth(b, library());
});

afterAll(async () => {
  await deleteSearchUser(a);
  await deleteSearchUser(b);
});

describe.each(SEARCH_FUNCTIONS)("%s", (name) => {
  const { found } = searchWith(name);

  describe("numbers that are not finite", () => {
    // PostgREST passes these strings on as the double precision values they name.
    it.each(["NaN", "Infinity", "-Infinity"])("stays inside A's rows with a similarity floor of %s", async (floor) => {
      const rows = await found(a.client, "kumquat", { p_embedding: fakeEmbedding("car"), p_embedding_model: MODEL, p_min_similarity: floor });
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(aIds).toContain(row.id);
        expect(bIds).not.toContain(row.id);
      }
    });

    it.each(["NaN", "Infinity", "-Infinity"])("ignores a vector that holds %s, without an error, and the keyword half still answers", async (value) => {
      const vector = [...fakeEmbedding("car").slice(0, 63), value];
      expect(await found(a.client, "car", { p_embedding: vector, p_embedding_model: MODEL, p_min_similarity: 0 })).toEqual([]);
      const rows = await found(a.client, "kumquat", { p_embedding: vector, p_embedding_model: MODEL, p_min_similarity: 0 });
      expect(rows.map((row) => row.id)).toEqual([aIds[1]]);
    });
  });

  describe("request headers that name another account", () => {
    it("do not move the search off the session's own user", async () => {
      const reply = await rawRpc(
        a,
        name,
        { ...wordArgs(name, "kumquat automobile"), ...KEYWORD_ONLY },
        { "x-tuckaway-account": b.id, "x-user-id": b.id, "x-forwarded-user": b.id },
      );
      expect(reply.status).toBe(200);
      const ids = (reply.body as { id: string }[]).map((row) => row.id).sort();
      expect(ids).toEqual([...aIds].sort());
    });
  });
});

describe("record_search_embedding under pressure", () => {
  it("counts every one of 25 calls made at once, on the caller's row only", async () => {
    const before = await searchUsage(a);
    const theirs = await searchUsage(b);
    const results = await Promise.all(Array.from({ length: 25 }, () => a.client.rpc("record_search_embedding", { p_tokens: 3 })));
    expect(results.map((result) => result.error?.code ?? null)).toEqual(new Array(25).fill(null));
    const after = await searchUsage(a);
    expect(after.searches - before.searches).toBe(25);
    expect(after.tokens - before.tokens).toBe(75);
    expect(await searchUsage(b)).toEqual(theirs);
  });

  // When QA wrote this the function used the session's current date, and a
  // caller could ask the API for another time zone and move that date by up
  // to a day. The function now uses the UTC day (see the last test in this
  // file); these bounds are kept as they were: the caller's own rows, for a
  // day next to today, and never a lower count.
  it.each(["Pacific/Kiritimati", "Etc/GMT+12"])("with the time zone preference %s it still writes only the caller's rows, and lowers nothing", async (zone) => {
    const before = await usageRows(a);
    const theirs = await usageRows(b);
    const reply = await rawRpc(a, "record_search_embedding", { p_tokens: 1 }, { prefer: `timezone=${zone}` });
    expect(reply.status).toBe(204);
    const after = await usageRows(a);
    expect(await usageRows(b)).toEqual(theirs);
    const total = (rows: { search_embeddings: number }[]) => rows.reduce((sum, row) => sum + row.search_embeddings, 0);
    expect(total(after) - total(before)).toBe(1);
    for (const row of before) {
      const now = after.find((candidate) => candidate.day === row.day);
      expect(now, `the row for ${row.day} is still there`).toBeDefined();
      expect(now!.search_embeddings).toBeGreaterThanOrEqual(row.search_embeddings);
      expect(Number(now!.embedding_tokens)).toBeGreaterThanOrEqual(Number(row.embedding_tokens));
    }
    const today = Date.now();
    for (const row of after) {
      const distance = Math.abs(new Date(`${row.day}T12:00:00Z`).getTime() - today) / 86_400_000;
      expect(distance, `a row for ${row.day}`).toBeLessThan(2);
    }
  });
});

// Added with the fix for the finding above (round 2): the function now works
// out the day in UTC from the clock, so the header no longer chooses the row.
describe("record_search_embedding and the caller's time zone", () => {
  it("writes the UTC day's row whatever time zone the request asks for", async () => {
    const user = await createSearchUser("search-qa-zone");
    try {
      // Between them these two zones are never on the same date, so at least one differs from UTC's.
      const zones = ["Pacific/Kiritimati", "Etc/GMT+12", "UTC"];
      const started = new Date().toISOString().slice(0, 10);
      for (const zone of zones) {
        const reply = await rawRpc(user, "record_search_embedding", { p_tokens: 2 }, { prefer: `timezone=${zone}` });
        expect(reply.status).toBe(204);
      }
      const plain = await rawRpc(user, "record_search_embedding", { p_tokens: 2 });
      expect(plain.status).toBe(204);
      const ended = new Date().toISOString().slice(0, 10);
      const rows = await usageRows(user);
      if (started === ended) {
        // One row, for the UTC day, holding all four calls.
        expect(rows).toEqual([{ day: started, search_embeddings: 4, embedding_tokens: 8 }]);
      } else {
        // The run crossed midnight UTC: still only those two days.
        for (const row of rows) expect([started, ended]).toContain(row.day);
      }
    } finally {
      await deleteSearchUser(user);
    }
  });
});
