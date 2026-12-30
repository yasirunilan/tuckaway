import { beforeEach, describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import type { Embedder, EmbedResult } from "@/lib/ai/adapter";
import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { RequestCountError, type TakeRequest } from "@/lib/limits/requests";
import { recordRequests } from "@/lib/limits/requests-testing";

import { DEFAULT_SEARCH_SETTINGS, type SearchSettings } from "./config";
import { queryWords } from "./fingerprints";
import { handleSearch, MAX_BODY_BYTES, type SearchDeps } from "./handlers";
import { createSearchLogger } from "./log";
import { LATE_EMBED_LIMIT_MS, type Meaning } from "./search";
import { row, rowBeforePush, stubClient, stubKey, type Calls, type Script } from "./testing";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const HOST = "tuckaway.example";
const ORIGIN = `https://${HOST}`;
// A query that would be recognised anywhere it leaked to.
const QUERY = "SENTINEL-7f3a9c divorce lawyer";
const VECTOR = [0.6, 0.8];
/** The query's vector as search sends it: scrambled with the signed-in account's key (USE-139). */
const SENT = () => stubKey(USER).scramble(VECTOR);

let lines: string[];
let signedInAs: string | null;
let calls: Calls;
let meaning: () => Meaning;
let deps: SearchDeps;
// Work handed to `after` in the app: what runs once the reply is sent.
let deferred: Promise<unknown>[];
// The account's request count (USE-116): what it answers, and what it was asked.
let requests: { take: TakeRequest; kinds: string[] };

function use(script: Script) {
  const stub = stubClient(script);
  calls = stub.calls;
  deps = {
    authenticate: async () => (signedInAs ? { userId: signedInAs, supabase: stub.client } : null),
    takeRequest: (supabase, kind) => requests.take(supabase, kind),
    meaning: () => meaning(),
    log: createSearchLogger((line) => lines.push(line)),
    writeLine: (line) => lines.push(line),
    now: (() => {
      let clock = Date.parse("2026-12-05T10:00:00Z");
      return () => (clock += 5);
    })(),
    defer: (task) => {
      deferred.push(task);
    },
  };
}

type EmbedCall = { text: string; options: { signal?: AbortSignal; maxRetries?: number } | undefined };

/** An embedding model that does what the test says and records how it was called. */
function embedder(answer: (text: string) => Promise<EmbedResult | null>): { embedder: Embedder; asked: EmbedCall[] } {
  const asked: EmbedCall[] = [];
  return {
    asked,
    embedder: {
      model: "test/embed",
      embed(text, options) {
        asked.push({ text, options });
        return answer(text);
      },
    },
  };
}

const vector = (embedding: number[] = VECTOR, tokens = 9): EmbedResult => ({ embedding, dimensions: embedding.length, model: "test/embed", tokens });

function on(model: Embedder, settings: Partial<SearchSettings> = {}): () => Meaning {
  return () => ({ state: "on", embedder: model, settings: { ...DEFAULT_SEARCH_SETTINGS, ...settings }, budget: FAR_CEILINGS });
}

beforeEach(() => {
  lines = [];
  deferred = [];
  signedInAs = USER;
  requests = recordRequests();
  meaning = () => ({ state: "off" });
  use({ search: [{ data: [row()], error: null }] });
});

type Options = { headers?: Record<string, string | null>; raw?: BodyInit | null; method?: string };

function post(body: unknown, { headers = {}, raw, method = "POST" }: Options = {}): Request {
  const all = new Headers({ host: HOST, origin: ORIGIN, "content-type": "application/json" });
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) all.delete(name);
    else all.set(name, value);
  }
  return new Request(`${ORIGIN}/api/search`, { method, headers: all, body: raw !== undefined ? raw : JSON.stringify(body) });
}

/** A query's words as the database function takes them, made with the signed-in account's key. */
function wordArgs(query: string) {
  const { title, about, text, note, link } = queryWords(stubKey(USER), query);
  expect(title.length).toBeGreaterThan(0);
  return { p_title: title, p_about: about, p_text: text, p_note: note, p_link: link };
}

const searchFor = (body: unknown, options?: Options) => handleSearch(post(body, options), deps);

async function expectRefused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const text = await response.text();
  expect(JSON.parse(text).error).toBe(code);
  expect(text).not.toContain("SENTINEL");
  // Refused before anything was read, counted or sent to a model.
  expect(calls.key).toEqual([]);
  expect(calls.search).toEqual([]);
  expect(calls.usage).toEqual([]);
  expect(calls.record).toEqual([]);
  expect(calls.budget).toEqual([]);
}

function expectNoLeak() {
  for (const line of lines) {
    expect(line).not.toContain("SENTINEL");
    expect(line).not.toContain("divorce");
    expect(line).not.toContain(USER);
  }
}

describe("POST /api/search: who may ask", () => {
  it("refuses a signed-out request itself, with the proxy's own body", async () => {
    signedInAs = null;
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    expect(calls.search).toEqual([]);
  });

  it.each([
    ["no Origin header", { origin: null }],
    ["another site's origin", { origin: "https://evil.example" }],
    ["a request the browser marks cross-site", { "sec-fetch-site": "cross-site" }],
    ["a request the browser marks same-site", { "sec-fetch-site": "same-site" }],
    ["the literal null origin", { origin: "null" }],
  ])("refuses %s", async (_name, headers) => {
    await expectRefused(await searchFor({ q: QUERY }, { headers }), 403, "forbidden_origin");
  });

  it("refuses a page drawn for another account, before it reads anything", async () => {
    const response = await searchFor({ q: QUERY }, { headers: { [PAGE_ACCOUNT_HEADER]: OTHER } });
    await expectRefused(response, 409, "account_changed");
  });

  it("serves a page drawn for this account, and a caller that names none", async () => {
    expect((await searchFor({ q: QUERY }, { headers: { [PAGE_ACCOUNT_HEADER]: USER } })).status).toBe(200);
    expect((await searchFor({ q: QUERY })).status).toBe(200);
  });
});

describe("POST /api/search: the account's request limits (USE-116)", () => {
  it("counts each search once, as a search, before reading the body", async () => {
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(requests.kinds).toEqual(["search"]);
    // Counted even when the body is then refused: the count comes first.
    await searchFor(null, { raw: "{" });
    expect(requests.kinds).toEqual(["search", "search"]);
  });

  it("answers 429 slow_down with Retry-After over a limit, and reads, counts and asks nothing else", async () => {
    requests = recordRequests({ outcome: "slow_down", retryAfter: 42 });
    let asked = 0;
    meaning = on(
      embedder(async () => {
        asked += 1;
        return vector();
      }).embedder,
    );
    const response = await searchFor({ q: QUERY });
    expect(response.headers.get("retry-after")).toBe("42");
    expect(await response.clone().json()).toEqual({ error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 42 });
    await expectRefused(response, 429, "slow_down");
    expect(calls.storage).toEqual([]);
    expect(asked).toBe(0);
    expect(deferred).toEqual([]);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["slow_down"]);
    expectNoLeak();
  });

  it("answers signed out, and does nothing else, when the database refused the session before counting", async () => {
    requests = recordRequests({ outcome: "signed_out" });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    expect(calls.search).toEqual([]);
    expect(calls.usage).toEqual([]);
  });

  it("fails, and does nothing else, when the count cannot be taken", async () => {
    requests = {
      kinds: [],
      take: async () => {
        throw new RequestCountError();
      },
    };
    await expectRefused(await searchFor({ q: QUERY }), 500, "server_error");
  });

  it("does not count a request turned away before it: signed out, from another site, or for another account", async () => {
    await searchFor({ q: QUERY }, { headers: { origin: "https://evil.example" } });
    await searchFor({ q: QUERY }, { headers: { [PAGE_ACCOUNT_HEADER]: OTHER } });
    signedInAs = null;
    await searchFor({ q: QUERY });
    expect(requests.kinds).toEqual([]);
  });
});

describe("POST /api/search: what may be sent", () => {
  it.each([
    ["a form post", "application/x-www-form-urlencoded"],
    ["plain text", "text/plain"],
    ["no content type", null],
  ])("refuses %s", async (_name, type) => {
    await expectRefused(await searchFor({ q: QUERY }, { headers: { "content-type": type } }), 415, "unsupported_media_type");
  });

  it("refuses a body over the limit by its declared length, and by its real length when none is declared", async () => {
    const big = JSON.stringify({ q: "x".repeat(MAX_BODY_BYTES) });
    await expectRefused(await searchFor(null, { raw: big }), 413, "body_too_large");

    const chunks = [new TextEncoder().encode(big.slice(0, 3000)), new TextEncoder().encode(big.slice(3000))];
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (next) controller.enqueue(next);
        else controller.close();
      },
    });
    const request = new Request(`${ORIGIN}/api/search`, {
      method: "POST",
      headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    await expectRefused(await handleSearch(request, deps), 413, "body_too_large");
  });

  it.each([
    ["an empty body", "", "empty_request"],
    ["only spaces", "   ", "empty_request"],
    ["text that is not JSON", "{q:", "invalid_json"],
    ["bytes that are not UTF-8", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]), "invalid_json"],
    ["a JSON string", '"kumquat"', "invalid_json"],
    ["a JSON list", '[{"q":"kumquat"}]', "invalid_json"],
    ["JSON null", "null", "invalid_json"],
    ["an object without q", "{}", "invalid_query"],
    ["a number", '{"q":5}', "invalid_query"],
    ["a list", '{"q":["kumquat"]}', "invalid_query"],
    ["null", '{"q":null}', "invalid_query"],
    ["nothing", '{"q":""}', "invalid_query"],
    ["only spaces and line breaks", '{"q":" \\n\\t "}', "invalid_query"],
    ["U+0000", '{"q":"kum\\u0000quat"}', "invalid_query"],
    ["half a surrogate pair", '{"q":"kumquat\\ud83d"}', "invalid_query"],
    ["201 characters", JSON.stringify({ q: "é".repeat(201) }), "query_too_long"],
    ["201 characters outside the basic plane", JSON.stringify({ q: "🙂".repeat(201) }), "query_too_long"],
    ["a field that names a user", JSON.stringify({ q: "kumquat", user_id: OTHER }), "unknown_field"],
    ["a field that names a limit", JSON.stringify({ q: "kumquat", limit: 1000 }), "unknown_field"],
    ["a field that names a model", JSON.stringify({ q: "kumquat", model: "x" }), "unknown_field"],
    ["a cursor", JSON.stringify({ q: "kumquat", cursor: "x" }), "unknown_field"],
  ])("refuses %s", async (_name, raw, code) => {
    await expectRefused(await searchFor(null, { raw }), 400, code);
  });

  it("accepts 200 characters, counted as the database counts them", async () => {
    const query = `${"🙂".repeat(192)} pricing`;
    expect((await searchFor({ q: query })).status).toBe(200);
    expect(calls.search[0].args).toMatchObject(wordArgs("pricing"));
  });

  it("trims the query and turns control characters into spaces before searching", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    expect((await searchFor({ q: "  pricing\n\tguide\u0007 " })).status).toBe(200);
    expect(model.asked[0].text).toBe("pricing  guide");
    expect(calls.search[0].args).toMatchObject(wordArgs("pricing guide"));
  });

  it("answers no malformed body with a server error", async () => {
    const pieces = ["{", "}", "[", "]", '"', "q", ":", ",", "\\", "u", "0000", "null", "1e999", "true", " ", "\n", "🙂", "\ud800", "'", "-", "é"];
    let seed = 7;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let round = 0; round < 400; round++) {
      const raw = Array.from({ length: next() % 14 }, () => pieces[next() % pieces.length]).join("");
      const response = await searchFor(null, { raw });
      expect([200, 400], JSON.stringify(raw)).toContain(response.status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    // And well-formed JSON of every other shape.
    for (const value of [0, -1, 1.5, true, false, [], [[]], {}, { q: {} }, { q: [] }, { q: true }, { Q: "x" }, { q: "x", q2: "y" }, { __proto__: null, q: "x" }, { constructor: "x" }]) {
      const response = await searchFor(value);
      expect([200, 400], JSON.stringify(value)).toContain(response.status);
    }
  });
});

describe("POST /api/search: the reply", () => {
  it("is the rows in the home list's shape, why each matched, and whose they are", async () => {
    const link = row({ kind: "link", source_url: "https://www.example.com/blog/pricing-guide", user_note: null, matched: ["link"] });
    const pictureId = crypto.randomUUID();
    const image = row({
      id: pictureId,
      kind: "image",
      file_path: `${USER}/${pictureId}.webp`,
      small_file_path: `${USER}/${pictureId}.small.webp`,
      user_note: null,
      ai_title: "Boarding pass",
      matched: ["text", "meaning"],
    });
    const note = row({ user_note: "sell the automobile", matched: ["meaning"], skip_ai: true });
    use({ search: [{ data: [link, image, note], error: null }] });

    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["items", "more", "owner"]);
    expect(body.owner).toBe(USER);
    expect(body.more).toBe(false);
    expect(body.items).toEqual([
      { id: link.id, kind: "link", status: "ready", title: "www.example.com/blog/pricing-guide", site: "example.com", notAnalyzed: false, createdAt: link.created_at, thumbUrl: null, unreadable: false, heading: "www.example.com", titleFrom: "link", match: { in: ["link"], meaning: false, loose: false } },
      { id: image.id, kind: "image", status: "ready", title: "Boarding pass", site: null, notAnalyzed: false, createdAt: image.created_at, thumbUrl: `/api/items/${image.id}/image?size=small`, unreadable: false, heading: "Boarding pass", titleFrom: "title", match: { in: ["text"], meaning: true, loose: false } },
      { id: note.id, kind: "note", status: "ready", title: "sell the automobile", site: null, notAnalyzed: true, createdAt: note.created_at, thumbUrl: null, unreadable: false, heading: "Note", titleFrom: "note", match: { in: [], meaning: true, loose: false } },
    ]);
    // Not the note beyond the title, not the path of the file, not a score,
    // and storage was not asked: a picture is shown through its image route (USE-130).
    expect(calls.storage).toEqual([]);
    expect(JSON.stringify(body)).not.toContain("file_path");
    expect(JSON.stringify(body)).not.toContain(".small.");
    expect(JSON.stringify(body)).not.toContain("user_note");
  });

  it("asks for one more than it shows, and says so when there was one", async () => {
    use({ search: [{ data: Array.from({ length: 51 }, () => row()), error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(calls.search[0].args.p_limit).toBe(51);
    expect(body.items).toHaveLength(50);
    expect(body.more).toBe(true);
  });

  it("is an empty list of the same shape when nothing matched", async () => {
    use({ search: [{ data: [], error: null }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], more: false, owner: USER });
  });

  it("sends the query as fingerprints, in the body of the database call, and names no user in it", async () => {
    await searchFor({ q: QUERY });
    expect(calls.search).toHaveLength(1);
    // No third argument: `{ get: true }` would put them in an address.
    expect(calls.search[0].options).toBeUndefined();
    expect(calls.search[0].args).toEqual({ ...wordArgs(QUERY), p_embedding: null, p_embedding_model: null, p_min_similarity: 1, p_strong_similarity: null, p_limit: 51 });
    expect(JSON.stringify(calls.search[0].args)).not.toMatch(new RegExp(`${USER}|divorc|lawyer`, "i"));
  });

  it("drops reasons it does not know and keeps the fixed order", async () => {
    use({ search: [{ data: [row({ matched: ["link", "<b>x</b>", "note", "title", "score"] })], error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(body.items[0].match).toEqual({ in: ["title", "note", "link"], meaning: false, loose: false });
  });

  // USE-92. A database without its migration never says so, and a word it may say one day is dropped.
  it("says which rows were found by meaning alone and only just, and nothing of how close any was", async () => {
    const said = [["meaning", "loose"], ["meaning"], ["note", "meaning"], ["meaning", "looser", "0.354"]];
    use({ search: [{ data: said.map((matched) => row({ matched })), error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(body.items.map((item: { match: unknown }) => item.match)).toEqual([
      { in: [], meaning: true, loose: true },
      { in: [], meaning: true, loose: false },
      { in: ["note"], meaning: true, loose: false },
      { in: [], meaning: true, loose: false },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/looser|0\.354|similarity/);
  });

  it("answers 500 with a fixed body when the database fails, and nothing of the query", async () => {
    use({ search: [{ data: null, error: { code: "57014", message: `canceling statement: ${QUERY}` } }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "server_error", message: "The search could not be run. Try again." });
    expect(text).not.toContain("SENTINEL");
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["server_error"]);
    expectNoLeak();
  });

  it("treats rows it cannot read as a database failure", async () => {
    use({ search: [{ data: [{ ...row(), id: "not-a-uuid" }], error: null }] });
    expect((await searchFor({ q: QUERY })).status).toBe(500);
    use({ search: [{ data: { rows: [] }, error: null }] });
    expect((await searchFor({ q: QUERY })).status).toBe(500);
  });

  // The search fails, rather than showing rows without their titles.
  it.each(["source_url_sealed", "user_note_sealed", "owner_title_sealed", "title_sealed", "read_failure", "shared_title_sealed"])("fails on a row without %s", async (column) => {
    const short: Record<string, unknown> = row();
    delete short[column];
    use({ search: [{ data: [short], error: null }] });
    expect((await searchFor({ q: QUERY })).status).toBe(500);
  });
});

describe("POST /api/search: a link's shared title (USE-209)", () => {
  const failedLink = (change: Record<string, unknown> = {}) =>
    row({ kind: "link", status: "failed", read_failure: "gone", source_url: "https://www.example.com/a", user_note: null, shared_title: "Storm lantern repair", matched: ["title"], ...change });
  // Not a sealed value at all: opening it would make the row unreadable.
  const NEVER_OPENED = "\\x01" + "00".repeat(40);

  it("is the row's title once the page couldn't be read, and a match in it is in the title", async () => {
    const link = failedLink();
    use({ search: [{ data: [link], error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(body.items).toEqual([
      // Its heading for the item page's first frame (USE-313) is the page's own: the shared title too.
      { id: link.id, kind: "link", status: "failed", title: "Storm lantern repair", site: "example.com", notAnalyzed: false, createdAt: link.created_at, thumbUrl: null, unreadable: false, heading: "Storm lantern repair", titleFrom: "title", match: { in: ["title"], meaning: false, loose: false } },
    ]);
  });

  it("is the row's title on a link marked don't analyze, and a match only in the address still says so (USE-261)", async () => {
    const link = { status: "ready", skip_ai: true, read_failure: null };
    use({ search: [{ data: [failedLink(link), failedLink({ ...link, matched: ["link"] })], error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    const row = { status: "ready", title: "Storm lantern repair", site: "example.com", notAnalyzed: true, unreadable: false, heading: "Storm lantern repair", titleFrom: "title" };
    // The row's title isn't the address, so the screen says "Found in the link" of the second (src/lib/search/reason.ts).
    expect(body.items).toMatchObject([
      { ...row, match: { in: ["title"], meaning: false, loose: false } },
      { ...row, match: { in: ["link"], meaning: false, loose: false } },
    ]);
  });

  it.each([
    ["while the link waits to be read", { status: "pending", read_failure: null }],
    ["when it failed with no stored reason, marked don't analyze", { read_failure: null, skip_ai: true }],
    ["when it is marked don't analyze and the owner gave a title", { status: "ready", skip_ai: true, read_failure: null, owner_title: "Mine" }],
    ["once the reading gave a title", { ai_title: "Reading's title" }],
    ["once the owner gave a title", { owner_title: "Mine" }],
  ])("is never opened %s", async (_when, change) => {
    const link = failedLink({ ...change, shared_title: null, shared_title_sealed: NEVER_OPENED, matched: ["link"] });
    use({ search: [{ data: [link], error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(body.items[0]).toMatchObject({ unreadable: false });
    expect(body.items[0].title).not.toBe("Storm lantern repair");
  });

  it("is never a note's or an image's", async () => {
    const note = row({ shared_title: null, shared_title_sealed: NEVER_OPENED, read_failure: "missing", status: "failed" });
    use({ search: [{ data: [note], error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(body.items[0]).toMatchObject({ unreadable: false, title: "a note" });
  });

  it("makes the row unreadable, as any field, when it won't open", async () => {
    use({ search: [{ data: [failedLink({ shared_title: null, shared_title_sealed: NEVER_OPENED })], error: null }] });
    const body = await (await searchFor({ q: QUERY })).json();
    expect(body.items[0]).toMatchObject({ unreadable: true, title: "" });
  });
});

describe("POST /api/search: a row as the database sent it before USE-143's push", () => {
  it("is read as its sealed columns only: the readable ones are never shown", async () => {
    const note = rowBeforePush();
    const link = rowBeforePush({ kind: "link", matched: ["link"] });
    use({ search: [{ data: [note, link], error: null }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toMatch(/readable (note|owner|title)|readable\.example|before the push/);
    const items = JSON.parse(text).items;
    expect(items.map((item: { id: string; unreadable: boolean }) => [item.id, item.unreadable])).toEqual([
      [note.id, false],
      [link.id, false],
    ]);
    // Each falls back to its kind, as an item with no title, address or note does.
    expect(items.map((item: { title: string }) => item.title)).toEqual(["Note", "Link"]);
  });
});

describe("POST /api/search: the meaning half never fails a search", () => {
  const embedOf = () => JSON.parse(lines.at(-1)!).embed;

  it("with no model set: reads no counter, calls no provider, counts nothing", async () => {
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect(calls.usage).toEqual([]);
    expect(calls.record).toEqual([]);
    // No floor and no strong mark: the order is the keyword order.
    expect(calls.search[0].args).toMatchObject({ p_embedding: null, p_embedding_model: null, p_min_similarity: 1, p_strong_similarity: null });
    expect(embedOf()).toBe("off");
  });

  it("with a model: embeds the query once, without retries, and passes the vector on", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder, { minSimilarity: 0.42, strongSimilarity: 0.61 });
    const response = await searchFor({ q: QUERY }, { headers: { [PAGE_ACCOUNT_HEADER]: USER } });
    expect(response.status).toBe(200);
    expect(model.asked).toHaveLength(1);
    expect(model.asked[0].text).toBe(QUERY);
    expect(model.asked[0].options?.maxRetries).toBe(0);
    expect(model.asked[0].options?.signal).toBeInstanceOf(AbortSignal);
    expect(calls.search).toHaveLength(1);
    expect(calls.search[0].args).toMatchObject({ ...wordArgs(QUERY), p_embedding: SENT(), p_embedding_model: "test/embed", p_min_similarity: 0.42, p_strong_similarity: 0.61 });
    // Never the vector the model returned (USE-139).
    expect(calls.search[0].args.p_embedding).not.toEqual(VECTOR);
    // The counter was read for this user and today, and took the call.
    expect(calls.usage[0].filters).toEqual([
      ["user_id", USER],
      ["day", "2026-12-05"],
    ]);
    expect(calls.record).toEqual([{ args: { p_tokens: 9 } }]);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ source: "search", event: "search", outcome: "ok", embed: "ok", counted: "ok", results: 1 });
    expectNoLeak();
  });

  it("at the daily cap: calls no provider and searches by keyword", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder, { dailyEmbedCap: 3 });
    use({ usage: { data: [{ search_embeddings: 3 }], error: null }, search: [{ data: [row()], error: null }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect((await response.json()).items).toHaveLength(1);
    expect(model.asked).toEqual([]);
    expect(calls.record).toEqual([]);
    expect(calls.search[0].args.p_embedding).toBeNull();
    expect(embedOf()).toBe("capped");
  });

  it("one below the cap: still embeds", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder, { dailyEmbedCap: 3 });
    use({ usage: { data: [{ search_embeddings: 2 }], error: null }, search: [{ data: [], error: null }] });
    await searchFor({ q: QUERY });
    expect(model.asked).toHaveLength(1);
    expect(embedOf()).toBe("ok");
  });

  it.each([
    ["user", "ceiling", "at the user's daily AI ceiling"],
    ["credit", "credit_out", "while the AI credit has run out"],
    // USE-100: the whole app's ceiling, the gateway's own budget, and an app ceiling of 0.
    ["app", "app_ceiling", "while the whole app is at its ceiling"],
    ["quota", "app_ceiling", "while the AI Gateway's daily budget refuses"],
    ["app_zero", "app_ceiling", "with the whole app's ceiling at 0"],
  ])("%s: %s: calls no provider, searches by keyword, and replies in the same shape", async (verdict, outcome) => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    // Far ceilings and prices of 0 in these tests: the user's case sets their own ceiling to 0, the credit case sends its bit.
    if (verdict === "user") meaning = () => ({ state: "on", embedder: model.embedder, settings: DEFAULT_SEARCH_SETTINGS, budget: { ...FAR_CEILINGS, userCeilingUsd: 0 } });
    if (verdict === "app_zero") meaning = () => ({ state: "on", embedder: model.embedder, settings: DEFAULT_SEARCH_SETTINGS, budget: { ...FAR_CEILINGS, appCeilingUsd: 0 } });
    const bits = { credit_out: verdict === "credit", app_paused: verdict === "app", app_held_imports: verdict === "app", app_quota: verdict === "quota" };
    use({ budget: { data: [{ input_tokens: 5, output_tokens: 5, embedding_tokens: 5, ...bits }], error: null }, search: [{ data: [row()], error: null }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["items", "more", "owner"]);
    expect(body.items).toHaveLength(1);
    expect(model.asked).toEqual([]);
    expect(calls.record).toEqual([]);
    expect(calls.search[0].args.p_embedding).toBeNull();
    // Read with the caller's own session, which names no user.
    // Asked with no argument: nothing the app sends can change what it reveals.
    expect(calls.budget).toEqual([{ args: undefined }]);
    expect(embedOf()).toBe(outcome);
  });

  it("when the ceiling cannot be read: calls no provider", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    use({ budget: { data: null, error: { code: "XX000", message: "SENTINEL" } }, search: [{ data: [row()], error: null }] });
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(model.asked).toEqual([]);
    expect(embedOf()).toBe("skipped");
    expectNoLeak();
  });

  it("when the ceiling's answer cannot be used: calls no provider", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    use({ budget: { data: [{ input_tokens: -1, output_tokens: 0, embedding_tokens: 0, credit_out: "maybe" }], error: null }, search: [{ data: [], error: null }] });
    await searchFor({ q: QUERY });
    expect(model.asked).toEqual([]);
    expect(embedOf()).toBe("skipped");
  });

  it("with the cap set to 0: the same as no model, and no counter read", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder, { dailyEmbedCap: 0 });
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(model.asked).toEqual([]);
    expect(calls.usage).toEqual([]);
    expect(calls.search[0].args).toMatchObject({ p_embedding: null, p_min_similarity: 1, p_strong_similarity: null });
    expect(embedOf()).toBe("off");
  });

  it.each([
    ["answers with an error", { data: null, error: { code: "42501", message: "denied" } }],
    ["answers with something that is not rows", { data: { search_embeddings: 0 }, error: null }],
    ["answers with a count that is not a number", { data: [{ search_embeddings: "many" }], error: null }],
    [
      "throws",
      () => {
        throw new Error(`network down ${QUERY}`);
      },
    ],
  ])("when the counter read %s: calls no provider (the cap fails closed)", async (_name, usage) => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    use({ usage: usage as Script["usage"], search: [{ data: [row()], error: null }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect(model.asked).toEqual([]);
    expect(calls.record).toEqual([]);
    expect(embedOf()).toBe("skipped");
    expectNoLeak();
  });

  it("when the provider throws: keyword results, the call still counted, and the error never logged", async () => {
    // A provider error carries the request it failed on.
    const model = embedder(async () => {
      throw Object.assign(new Error(`400 bad request: {"input":"${QUERY}"}`), { requestBodyValues: { input: QUERY } });
    });
    meaning = on(model.embedder);
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text).items).toHaveLength(1);
    expect(text).not.toContain("SENTINEL");
    expect(model.asked).toHaveLength(1);
    expect(calls.search).toHaveLength(1);
    expect(calls.search[0].args.p_embedding).toBeNull();
    expect(calls.record).toEqual([{ args: { p_tokens: 0 } }]);
    expect(embedOf()).toBe("failed");
    expectNoLeak();
  });

  /**
   * A provider that answers `answer` after `ms` (never, if `ms` is null), and
   * stops when told to. `state.aborted` says whether it was told.
   */
  function slow(ms: number | null, answer: () => EmbedResult) {
    const state = { aborted: false };
    const model = embedder(
      () =>
        new Promise<EmbedResult>((resolve, reject) => {
          const timer = ms === null ? undefined : setTimeout(() => resolve(answer()), ms);
          model.asked.at(-1)?.options?.signal?.addEventListener("abort", () => {
            state.aborted = true;
            clearTimeout(timer);
            reject(new Error(`aborted ${QUERY}`));
          });
        }),
    );
    return { model, state };
  }

  it("when the provider is slower than the deadline: keyword results without waiting for it, and its tokens counted once it answers", async () => {
    const { model, state } = slow(400, () => vector(VECTOR, 7));
    meaning = on(model.embedder, { embedTimeoutMs: 100 });
    const started = Date.now();
    const response = await searchFor({ q: QUERY });
    expect(Date.now() - started).toBeLessThan(400);
    expect(response.status).toBe(200);
    expect((await response.json()).items).toHaveLength(1);
    expect(calls.search[0].args.p_embedding).toBeNull();
    expect(embedOf()).toBe("timeout");
    expect(JSON.parse(lines.at(-1)!).counted).toBe("deferred");
    // The reply did not wait for the count, and the call was not stopped at the deadline.
    expect(calls.record).toEqual([]);
    expect(state.aborted).toBe(false);
    expect(deferred).toHaveLength(1);

    await Promise.all(deferred);
    // Counted once, with the tokens the provider reported, though its vector came too late to use.
    expect(calls.record).toEqual([{ args: { p_tokens: 7 } }]);
    expect(calls.search).toHaveLength(1);
    expect(JSON.parse(lines.at(-1)!)).toEqual({ source: "search", event: "search", outcome: "late_count", counted: "ok" });
    expectNoLeak();
  });

  it("when a late call fails: counted once with 0 tokens", async () => {
    const model = embedder(() => new Promise<EmbedResult>((_resolve, reject) => setTimeout(() => reject(new Error(`late failure ${QUERY}`)), 200)));
    meaning = on(model.embedder, { embedTimeoutMs: 50 });
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(calls.record).toEqual([]);
    await Promise.all(deferred);
    expect(calls.record).toEqual([{ args: { p_tokens: 0 } }]);
    expectNoLeak();
  });

  it(`when a late call never answers: stopped ${LATE_EMBED_LIMIT_MS} ms after it started and counted once with 0 tokens`, async () => {
    vi.useFakeTimers();
    try {
      const { model, state } = slow(null, () => vector());
      meaning = on(model.embedder, { embedTimeoutMs: 100 });
      const replying = searchFor({ q: QUERY });
      await vi.advanceTimersByTimeAsync(100);
      expect((await replying).status).toBe(200);
      expect(deferred).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(LATE_EMBED_LIMIT_MS - 101);
      expect(state.aborted).toBe(false);
      expect(calls.record).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(deferred);
      expect(state.aborted).toBe(true);
      expect(calls.record).toEqual([{ args: { p_tokens: 0 } }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it(`when a late call ignores the signal and answers after ${LATE_EMBED_LIMIT_MS} ms: given up at the limit, counted once with 0 tokens, its answer ignored`, async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      // A provider that never listens to the signal and answers at 12 s with tokens.
      const model = embedder(
        () =>
          new Promise<EmbedResult>((resolve) => {
            signal = model.asked.at(-1)?.options?.signal;
            setTimeout(() => resolve(vector(VECTOR, 11)), LATE_EMBED_LIMIT_MS + 2000);
          }),
      );
      meaning = on(model.embedder, { embedTimeoutMs: 100 });
      const replying = searchFor({ q: QUERY });
      await vi.advanceTimersByTimeAsync(100);
      expect((await replying).status).toBe(200);
      expect(deferred).toHaveLength(1);

      // Not waited for with Promise.all: without the limit it would never settle.
      await vi.advanceTimersByTimeAsync(LATE_EMBED_LIMIT_MS - 100);
      expect(signal?.aborted).toBe(true);
      expect(calls.record).toEqual([{ args: { p_tokens: 0 } }]);

      // The answer that comes after the limit changes nothing.
      await vi.advanceTimersByTimeAsync(3000);
      expect(calls.record).toEqual([{ args: { p_tokens: 0 } }]);
      expect(deferred).toHaveLength(1);
      expect(lines.filter((line) => JSON.parse(line).outcome === "late_count")).toHaveLength(1);
      expectNoLeak();
    } finally {
      vi.useRealTimers();
    }
  });

  it("when the host cannot keep work after the reply: the search still answers by keyword, and the log names a fixed code", async () => {
    const { model } = slow(200, () => vector(VECTOR, 6));
    meaning = on(model.embedder, { embedTimeoutMs: 50 });
    deps.defer = (task) => {
      // As Next.js `after` does without `waitUntil`. The task still runs, unowned.
      deferred.push(task);
      throw new Error(`no waitUntil ${QUERY}`);
    };
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect((await response.json()).items).toHaveLength(1);
    const logged = lines.map((line) => JSON.parse(line));
    expect(logged).toContainEqual({ source: "search", event: "search", outcome: "defer_failed" });
    expect(logged.at(-1)).toMatchObject({ outcome: "ok", embed: "timeout", counted: "deferred" });
    await Promise.all(deferred);
    expect(calls.record).toEqual([{ args: { p_tokens: 6 } }]);
    expectNoLeak();
  });

  it("when the database fails after a late call: 500, and the late call is still counted once", async () => {
    const { model } = slow(200, () => vector(VECTOR, 5));
    meaning = on(model.embedder, { embedTimeoutMs: 50 });
    use({ search: [{ data: null, error: { code: "XX000", message: QUERY } }] });
    expect((await searchFor({ q: QUERY })).status).toBe(500);
    expect(deferred).toHaveLength(1);
    await Promise.all(deferred);
    expect(calls.record).toEqual([{ args: { p_tokens: 5 } }]);
    expectNoLeak();
  });

  it("when the provider answers in time: counted before the reply, nothing left for later", async () => {
    const model = embedder(async () => vector(VECTOR, 4));
    meaning = on(model.embedder);
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(calls.record).toEqual([{ args: { p_tokens: 4 } }]);
    expect(deferred).toEqual([]);
  });

  it.each([
    ["holds NaN", [0.1, Number.NaN]],
    ["holds infinity", [0.1, Number.POSITIVE_INFINITY]],
    ["is empty", []],
    ["is longer than 4,096", new Array(4097).fill(0.1)],
    ["holds a value the database cannot store", [1e300, 0]],
    ["holds something that is not a number", [0.1, "0.2"]],
  ])("when the vector %s: keyword results", async (_name, embedding) => {
    const model = embedder(async () => vector(embedding as number[]));
    meaning = on(model.embedder);
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect(calls.search[0].args).toMatchObject({ p_embedding: null, p_embedding_model: null });
    expect(calls.record).toHaveLength(1);
    expect(embedOf()).toBe("failed");
  });

  it("when the provider returns nothing: keyword results", async () => {
    const model = embedder(async () => null);
    meaning = on(model.embedder);
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(calls.search[0].args.p_embedding).toBeNull();
    expect(embedOf()).toBe("failed");
  });

  it("when the search with a vector fails: searches once more by keyword", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    use({ search: [{ data: null, error: { code: "XX000", message: QUERY } }, { data: [row()], error: null }] });
    const response = await searchFor({ q: QUERY });
    expect(response.status).toBe(200);
    expect((await response.json()).items).toHaveLength(1);
    expect(calls.search.map((call) => call.args.p_embedding)).toEqual([SENT(), null]);
    expect(embedOf()).toBe("failed");
    expectNoLeak();
  });

  it("when both searches fail: 500, after exactly two tries", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    use({ search: [{ data: null, error: { code: "XX000", message: "x" } }] });
    expect((await searchFor({ q: QUERY })).status).toBe(500);
    expect(calls.search).toHaveLength(2);
  });

  it("when the counter cannot be written: the search still answers, and the log says so", async () => {
    const model = embedder(async () => vector());
    meaning = on(model.embedder);
    use({ search: [{ data: [row()], error: null }], record: { data: null, error: { code: "42501", message: QUERY } } });
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ outcome: "ok", embed: "ok", counted: "failed" });
    expectNoLeak();
  });

  // USE-100: the database refuses more than 1,000 a call (threat 204).
  it("counts tokens as a whole number from 0 to 1,000, whatever the provider reports", async () => {
    for (const [reported, counted] of [[-4, 0], [2.5, 0], [Number.NaN, 0], [50_000, 1_000], [1_001, 1_000], [12, 12]] as const) {
      const model = embedder(async () => vector(VECTOR, reported));
      meaning = on(model.embedder);
      use({ search: [{ data: [], error: null }] });
      await searchFor({ q: QUERY });
      expect(calls.record).toEqual([{ args: { p_tokens: counted } }]);
    }
  });

  it("when the settings are wrong: keyword results, and the log names a configuration error", async () => {
    meaning = () => ({ state: "config_error" });
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(calls.usage).toEqual([]);
    expect(calls.search[0].args).toMatchObject({ p_embedding: null, p_min_similarity: 1, p_strong_similarity: null });
    expect(embedOf()).toBe("config_error");

    meaning = () => {
      throw new Error("AI_EMBED_API_KEY is not set.");
    };
    expect((await searchFor({ q: QUERY })).status).toBe(200);
    expect(embedOf()).toBe("config_error");
  });

  it("sends the same reply whether or not the meaning half ran", async () => {
    const same = row();
    const bodies: string[] = [];
    for (const state of [() => ({ state: "off" }) as Meaning, on(embedder(async () => vector()).embedder), on(embedder(async () => Promise.reject(new Error("x"))).embedder)]) {
      meaning = state;
      use({ search: [{ data: [same], error: null }] });
      bodies.push(await (await searchFor({ q: QUERY })).text());
    }
    expect(new Set(bodies).size).toBe(1);
  });
});

describe("POST /api/search: the log", () => {
  it("holds one line per request with fixed codes and numbers, and never the query", async () => {
    await searchFor({ q: QUERY });
    await searchFor({ q: QUERY, extra: 1 });
    await searchFor(null, { raw: `{"q":"${QUERY}` });
    signedInAs = null;
    await searchFor({ q: QUERY });
    expect(lines).toHaveLength(4);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["ok", "unknown_field", "invalid_json", "unauthorized"]);
    for (const line of lines) {
      const fields = JSON.parse(line);
      expect(Object.keys(fields).every((name) => ["source", "event", "outcome", "embed", "counted", "results", "ms"].includes(name))).toBe(true);
      expect(fields.source).toBe("search");
    }
    expectNoLeak();
  });
});
