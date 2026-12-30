import { describe, expect, it } from "vitest";

import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { allowEveryRequest } from "@/lib/limits/requests-testing";

import { fetchSearch, type Fetcher } from "./client";
import { handleSearch, type SearchDeps } from "./handlers";
import { createSearchLogger } from "./log";
import { row, stubClient, type Script } from "./testing";

// The browser's side of a search, against the real handler: what the page
// sends, and what it will and will not take from a reply.

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const HOST = "tuckaway.example";
const QUERY = "SENTINEL pricing";
const PICTURE = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";

type Seen = { url: string; init: RequestInit };

/** A fetch that reaches the handler as the browser would, signed in as `session`. */
function browser(session: string | null, script: Script = { search: [{ data: [row()], error: null }] }): { fetcher: Fetcher; seen: Seen[] } {
  const seen: Seen[] = [];
  const { client } = stubClient(script);
  const deps: SearchDeps = {
    authenticate: async () => (session ? { userId: session, supabase: client } : null),
    takeRequest: allowEveryRequest,
    meaning: () => ({ state: "off" }),
    log: createSearchLogger(() => {}),
    writeLine: () => {},
    now: Date.now,
    defer: () => {},
  };
  const fetcher: Fetcher = (url, init) => {
    seen.push({ url, init });
    const headers = new Headers(init.headers);
    headers.set("host", HOST);
    headers.set("origin", `https://${HOST}`);
    headers.set("sec-fetch-site", "same-origin");
    return handleSearch(new Request(`https://${HOST}${url}`, { ...init, headers }), deps);
  };
  return { fetcher, seen };
}

const replying = (status: number, body: unknown): Fetcher => async () => (typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status }));
const never = new AbortController().signal;
const good = (change: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  kind: "note",
  status: "ready",
  title: "A title",
  site: null,
  notAnalyzed: false,
  createdAt: "2026-12-05T11:00:00+00:00",
  thumbUrl: null,
  titleFrom: "title",
  match: { in: ["note"], meaning: false, loose: false },
  ...change,
});

describe("fetchSearch", () => {
  it("posts the query in the body, never in the address, and names the page's account", async () => {
    const { fetcher, seen } = browser(ALICE);
    const result = await fetchSearch(fetcher, QUERY, ALICE, never);
    expect(result).toMatchObject({ more: false });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("/api/search");
    expect(seen[0].url).not.toContain("SENTINEL");
    expect(seen[0].init.method).toBe("POST");
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ q: QUERY });
    const headers = new Headers(seen[0].init.headers);
    expect(headers.get(PAGE_ACCOUNT_HEADER)).toBe(ALICE);
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("hands on the rows with why they matched", async () => {
    const link = row({ kind: "link", source_url: "https://example.com/pricing", user_note: null, matched: ["link", "meaning"] });
    const { fetcher } = browser(ALICE, { search: [{ data: [link], error: null }] });
    const result = await fetchSearch(fetcher, QUERY, ALICE, never);
    expect(result).toEqual({
      more: false,
      items: [{ id: link.id, kind: "link", status: "ready", title: "example.com/pricing", site: "example.com", notAnalyzed: false, createdAt: link.created_at, thumbUrl: null, unreadable: false, heading: "example.com", titleFrom: "link", match: { in: ["link"], meaning: true, loose: false } }],
    });
  });

  // USE-313: the same rule as home's rows, for a tap on a result.
  it("takes a result's heading only as words within a title's bound, and as none otherwise", async () => {
    for (const [sent, kept] of [
      ["A heading", "A heading"],
      ["a".repeat(300), "a".repeat(300)],
      ["a".repeat(301), null],
      ["", null],
      [7, null],
      [undefined, null],
    ] as const) {
      const result = await fetchSearch(replying(200, { items: [good({ heading: sent })], more: false, owner: ALICE }), QUERY, ALICE, never);
      expect(result, JSON.stringify(sent)).toMatchObject({ items: [{ heading: kept }] });
    }
    // A result that can't be read has the fixed words, whatever the reply says.
    const unreadable = await fetchSearch(replying(200, { items: [good({ unreadable: true, heading: "made-up words" })], more: false, owner: ALICE }), QUERY, ALICE, never);
    expect(unreadable).toMatchObject({ items: [{ unreadable: true, heading: "This item can't be shown" }] });
  });

  it("reports the end of the session, and the session having become another account's", async () => {
    expect(await fetchSearch(browser(null).fetcher, QUERY, ALICE, never)).toBe("signed_out");
    // The page was drawn for Alice; the cookie is now Bob's.
    expect(await fetchSearch(browser(BOB).fetcher, QUERY, ALICE, never)).toBe("account_changed");
  });

  it("uses no row from a reply that is for another account, even one that looks complete", async () => {
    const reply = { items: [good()], more: false, owner: BOB };
    expect(await fetchSearch(replying(200, reply), QUERY, ALICE, never)).toBe("account_changed");
    expect(await fetchSearch(replying(200, { items: [good()], more: false }), QUERY, ALICE, never)).toBe("account_changed");
  });

  it.each([
    ["a server error", replying(500, { error: "server_error" })],
    ["a refusal", replying(400, { error: "invalid_query" })],
    ["another 409", replying(409, { error: "conflict" })],
    ["a reply that is not JSON", replying(200, "<html>")],
    ["JSON null", replying(200, "null")],
    ["no list", replying(200, { owner: ALICE, more: false })],
    ["a row of another shape", replying(200, { owner: ALICE, items: [{ id: 1 }] })],
    ["a row with no reason", replying(200, { owner: ALICE, items: [{ ...good(), match: null }] })],
    ["a row with an unknown title source", replying(200, { owner: ALICE, items: [good({ titleFrom: "<b>" })] })],
    ["more rows than a search returns", replying(200, { owner: ALICE, items: Array.from({ length: 51 }, () => good()) })],
    [
      "a request that never arrived",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("reports %s as not having worked", async (_name, fetcher) => {
    expect(await fetchSearch(fetcher as Fetcher, QUERY, ALICE, never)).toBeNull();
  });

  it("keeps only reasons it knows, a picture address only when it is the row's own small copy's route, and no markup anywhere", async () => {
    const reply = {
      owner: ALICE,
      more: "yes",
      items: [
        good({ kind: "image", thumbUrl: "https://evil.example/x.png", match: { in: ["link", "<img>", "note", 5], meaning: "true" } }),
        good({ id: PICTURE, kind: "image", thumbUrl: `/api/items/${PICTURE}/image?size=small` }),
        good({ kind: "image", thumbUrl: "http://storage.test/sign/a.webp?token=t" }),
        // The original's own route: a row shows only its small copy (USE-115).
        good({ id: PICTURE, kind: "image", thumbUrl: `/api/items/${PICTURE}/image` }),
      ],
    };
    const result = await fetchSearch(replying(200, reply), QUERY, ALICE, never);
    if (!result || typeof result === "string" || "slowDown" in result) throw new Error("expected rows");
    expect(result.more).toBe(false);
    expect(result.items[0].thumbUrl).toBeNull();
    expect(result.items[0].match).toEqual({ in: ["note", "link"], meaning: false, loose: false });
    expect(result.items[1].thumbUrl).toBe(`/api/items/${PICTURE}/image?size=small`);
    expect(result.items[2].thumbUrl).toBeNull();
    expect(result.items[3].thumbUrl).toBeNull();
  });

  it("reads a loose row only from a plain true, and a row that doesn't say as not loose (USE-92)", async () => {
    const matches = [{ in: [], meaning: true, loose: true }, { in: [], meaning: true }, { in: [], meaning: true, loose: "true" }, { in: ["note"], meaning: true, loose: false }];
    const result = await fetchSearch(replying(200, { owner: ALICE, more: false, items: matches.map((match) => good({ match })) }), QUERY, ALICE, never);
    if (!result || typeof result === "string" || "slowDown" in result) throw new Error("expected rows");
    expect(result.items.map(({ match }) => match)).toEqual([
      { in: [], meaning: true, loose: true },
      { in: [], meaning: true, loose: false },
      { in: [], meaning: true, loose: false },
      { in: ["note"], meaning: true, loose: false },
    ]);
  });

  // Its own limit is part of the test: with the caller's signal ignored, the
  // request would still be given up, after its usual 15 seconds, and be reported
  // the same (USE-234).
  it("reports a search that was given up as such, not as a failure", async () => {
    const stop = new AbortController();
    const hanging: Fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const pending = fetchSearch(hanging, QUERY, ALICE, stop.signal);
    stop.abort();
    expect(await pending).toBe("aborted");
  }, 3_000);
});

describe("a search turned away for the account's request limits (USE-116)", () => {
  const slowReply = (wait: number) => async () => Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } });

  it("brings back the wait, for a minute and for the day", async () => {
    expect(await fetchSearch(slowReply(20), QUERY, ALICE, never)).toMatchObject({ slowDown: { retryAfter: 20, forTheDay: false } });
    expect(await fetchSearch(slowReply(5000), QUERY, ALICE, never)).toMatchObject({ slowDown: { retryAfter: 5000, forTheDay: true } });
  });

  it("keeps any other 429 as not having worked", async () => {
    expect(await fetchSearch(replying(429, { error: "too_many" }), QUERY, ALICE, never)).toBeNull();
  });
});

// USE-162: the proxy's busy answer has words of its own; a plain 503 is still "didn't work".
describe("a search while Tuckaway is busy", () => {
  it("is busy, never not having worked, and never signed out", async () => {
    const busy = async () => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": "60" } });
    expect(await fetchSearch(busy, QUERY, ALICE, never)).toBe("session_busy");
    expect(await fetchSearch(replying(503, { error: "server_error" }), QUERY, ALICE, never)).toBeNull();
    expect(await fetchSearch(async () => new Response("Service Unavailable", { status: 503 }), QUERY, ALICE, never)).toBeNull();
  });
});
