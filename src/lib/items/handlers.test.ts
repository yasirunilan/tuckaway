import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { fetchMore } from "./client";
import { handleList, type ItemsDeps } from "./handlers";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const STORAGE = "http://127.0.0.1:54321";

type Recorded = { filters: string[]; limit?: number; asked: number };

/** A stand-in for the user's database client that records the query and answers with `rows`. */
function fakeDeps(rows: unknown[] | Error, signedIn = true): { deps: ItemsDeps; seen: Recorded; lines: string[] } {
  const seen: Recorded = { filters: [], asked: 0 };
  const lines: string[] = [];
  const query = {
    select: () => query,
    eq: (column: string, value: string) => (seen.filters.push(`${column}=${value}`), query),
    order: () => query,
    limit: (count: number) => ((seen.limit = count), query),
    or: (filter: string) => (seen.filters.push(filter), query),
    abortSignal: async () => {
      seen.asked += 1;
      return rows instanceof Error ? { data: null, error: { message: "relation secret_note_text failed" } } : { data: rows, error: null };
    },
  };
  const supabase = { from: () => query } as unknown as SupabaseClient;
  const deps: ItemsDeps = {
    authenticate: async () => (signedIn ? { userId: USER, supabase } : null),
    storageBase: () => STORAGE,
    log: (line) => lines.push(line),
  };
  return { deps, seen, lines };
}

const row = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  kind: "note",
  status: "ready",
  source_url: null,
  user_note: `note ${n}`,
  skip_ai: true,
  created_at: `2026-12-05T09:00:${String(59 - n).padStart(2, "0")}.000000+00:00`,
  file_path: null,
  item_content: null,
});

const get = (query = "", headers: Record<string, string> = {}) => new Request(`https://tuckaway.example/api/items${query}`, { headers });

describe("GET /api/items", () => {
  it("answers 401 with no session and asks the database nothing", async () => {
    const { deps, seen } = fakeDeps([row(1)], false);
    const response = await handleList(get(), deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(seen.asked).toBe(0);
  });

  it("returns a page for the session's user, never cached", async () => {
    const { deps, seen } = fakeDeps([row(1), row(2)]);
    const response = await handleList(get(), deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.items.map((item: { title: string }) => item.title)).toEqual(["note 1", "note 2"]);
    expect(body.nextCursor).toBeNull();
    expect(seen.filters).toEqual([`user_id=${USER}`]);
  });

  it("hands out a cursor when there is another page, and never the extra row", async () => {
    const { deps, seen } = fakeDeps(Array.from({ length: 31 }, (_unused, n) => row(n)));
    const body = await (await handleList(get(), deps)).json();
    expect(seen.limit).toBe(31);
    expect(body.items).toHaveLength(30);
    expect(body.nextCursor).toBe(`${row(29).created_at}~${row(29).id}`);
  });

  it("starts after the cursor and still reads only the session's user", async () => {
    const { deps, seen } = fakeDeps([]);
    const at = "2026-12-05T09:00:00.000000+00:00";
    const response = await handleList(get(`?cursor=${encodeURIComponent(`${at}~${ID}`)}`), deps);
    expect(response.status).toBe(200);
    expect(seen.filters).toEqual([`user_id=${USER}`, `created_at.lt."${at}",and(created_at.eq."${at}",id.lt.${ID})`]);
  });

  it.each([
    ["a parameter naming a user", "?user_id=22222222-2222-4222-8222-222222222222"],
    ["a parameter naming an item", `?id=${ID}`],
    ["a filter in the database API's own syntax", "?user_id=neq.x"],
    ["a page size", "?limit=100000"],
    ["a cursor beside a stray parameter", `?cursor=${encodeURIComponent(`2026-12-05T09:00:00Z~${ID}`)}&select=*`],
  ])("refuses %s before reading anything", async (_what, query) => {
    const { deps, seen } = fakeDeps([row(1)]);
    const response = await handleList(get(query), deps);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("unknown_parameter");
    expect(seen.asked).toBe(0);
  });

  it.each([
    ["a cursor that carries a filter", `?cursor=${encodeURIComponent(`2026-12-05T09:00:00Z~${ID}),user_id.neq.${USER}`)}`],
    ["a short cursor that carries a filter", `?cursor=${encodeURIComponent("2099-01-01T00:00:00Z~0),id.not.is.null")}`],
    ["a cursor that is not one", "?cursor=next"],
    ["an empty cursor", "?cursor="],
    ["two cursors", `?cursor=a&cursor=b`],
  ])("refuses %s before reading anything", async (_what, query) => {
    const { deps, seen } = fakeDeps([row(1)]);
    const response = await handleList(get(query), deps);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_cursor");
    expect(seen.asked).toBe(0);
  });

  it("refuses a request the browser marks as coming from another site", async () => {
    const { deps, seen } = fakeDeps([row(1)]);
    expect((await handleList(get("", { "sec-fetch-site": "cross-site" }), deps)).status).toBe(403);
    expect(seen.asked).toBe(0);
    expect((await handleList(get("", { "sec-fetch-site": "same-origin" }), deps)).status).toBe(200);
  });

  it("answers a database failure with a fixed reply and logs nothing from it", async () => {
    const { deps, lines } = fakeDeps(new Error("down"));
    const response = await handleList(get(), deps);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("server_error");
    expect(text + lines.join()).not.toContain("secret_note_text");
    expect(lines).toEqual(['{"source":"items","event":"list","outcome":"server_error"}']);
  });

  it("answers rows of an unexpected shape with the same fixed reply", async () => {
    const { deps } = fakeDeps([{ ...row(1), kind: "<script>" }]);
    expect((await handleList(get(), deps)).status).toBe(500);
  });
});

describe("fetchMore", () => {
  const item = { id: ID, kind: "link", status: "ready", title: "t", site: "example.com", notAnalyzed: false, createdAt: "2026-12-05T09:00:00Z", thumbUrl: null };
  const reply = (body: unknown, status = 200) => async () => Response.json(body, { status });

  it("asks for the page after the cursor", async () => {
    let asked = "";
    const page = await fetchMore(
      async (url) => {
        asked = url;
        return Response.json({ items: [item], nextCursor: "c2" });
      },
      "2026-12-05T09:00:00+00:00~x",
      STORAGE,
    );
    expect(asked).toBe("/api/items?cursor=2026-12-05T09%3A00%3A00%2B00%3A00~x");
    expect(page).toEqual({ items: [item], nextCursor: "c2" });
  });

  it("keeps an image link only when it points at the app's own storage", async () => {
    const own = `${STORAGE}/storage/v1/object/sign/items/u/i.webp?token=t`;
    for (const [thumbUrl, kept] of [[own, own], ["https://evil.example/pixel.gif", null], ["javascript:alert(1)", null]] as const) {
      const page = await fetchMore(reply({ items: [{ ...item, thumbUrl }], nextCursor: null }), "c", STORAGE);
      expect(page?.items[0].thumbUrl).toBe(kept);
    }
  });

  it("is null for a refusal, a broken reply, an unknown kind or a dropped connection", async () => {
    expect(await fetchMore(reply({ error: "unauthorized" }, 401), "c", STORAGE)).toBeNull();
    expect(await fetchMore(reply({ items: "none" }), "c", STORAGE)).toBeNull();
    expect(await fetchMore(reply({ items: [{ ...item, kind: "script" }] }), "c", STORAGE)).toBeNull();
    expect(await fetchMore(reply({ items: [{ ...item, status: "uploading" }] }), "c", STORAGE)).toBeNull();
    expect(
      await fetchMore(
        async () => {
          throw new TypeError("Failed to fetch");
        },
        "c",
        STORAGE,
      ),
    ).toBeNull();
  });
});
