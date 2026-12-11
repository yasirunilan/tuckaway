import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";

import { withMainKey, wrongMainKeys } from "../../../tests/content-key-env";
import { MAX_BODY_BYTES, type ItemEditDeps } from "./detail-handlers";
import { ID, OTHER, USER } from "./detail-testing";
import { handleRetry } from "./retry";

const ORIGIN = "https://tuckaway.example";
const ACCOUNT = "x-tuckaway-account";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };

type Answer = { data: unknown; error: unknown } | "throws";
type Call = { name: string; args: unknown };

/** The user's own client, as far as retry uses it: one function call, recorded. */
function fake(options: { answer?: Answer; signedIn?: boolean; user?: string } = {}) {
  const calls: Call[] = [];
  const lines: string[] = [];
  const answer = options.answer ?? { data: "queued", error: null };
  const supabase = {
    rpc: (name: string, args: unknown) => {
      calls.push({ name, args });
      return {
        abortSignal: async () => {
          if (answer === "throws") throw new Error("network down near secret-title");
          return answer;
        },
      };
    },
    from: () => {
      throw new Error("retry reads no table");
    },
  } as unknown as SupabaseClient;
  let clock = 1000;
  const deps: ItemEditDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: options.user ?? USER, supabase }),
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, lines };
}

/** A request as the item page sends it. A header set to null is removed. */
function ask(deps: ItemEditDeps, options: { id?: unknown; query?: string; headers?: Record<string, string | null>; body?: BodyInit | null } = {}): Promise<Response> {
  const id = "id" in options ? options.id : ID;
  const headers = new Headers({ origin: ORIGIN, host: "tuckaway.example", "content-type": "application/json", [ACCOUNT]: USER });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const request = new Request(`${ORIGIN}/api/items/${ID}/retry${options.query ?? ""}`, { method: "POST", headers, body: options.body === undefined ? "{}" : options.body });
  return handleRetry(request, id, deps);
}

async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].sort() };
}

describe("POST /api/items/[id]/retry", () => {
  // USE-137: with the main key refused the item could not be described.
  it.each(wrongMainKeys())("answers 500, and queues and counts nothing, with $name", async ({ settings }) => {
    const { deps, calls, lines } = fake();
    const response = await withMainKey(settings, () => ask(deps));
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("server_error");
    expect(calls).toEqual([]);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["content_key"]);
    // The right key, set again, lets the same request through.
    expect((await ask(deps)).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it.each(["queued", "already_pending", "ready"])("answers 200 with %s and the caller's own id, never cached", async (word) => {
    const { deps, calls } = fake({ answer: { data: word, error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ result: word, owner: USER });
    // One call, naming the item and nothing else: the user is the session's.
    expect(calls).toEqual([{ name: "retry_item", args: { p_item_id: ID } }]);
  });

  it("answers 409 not_retryable with a fixed sentence that says nothing of why", async () => {
    const { deps } = fake({ answer: { data: "not_retryable", error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "not_retryable", message: "This item cannot be read again." });
  });

  it("answers 429 retry_limit for either limit", async () => {
    const { deps } = fake({ answer: { data: "limit", error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "retry_limit", message: "This item has been tried as often as allowed for now." });
  });

  it("gives the not-found reply of every item endpoint, byte for byte, for the database's not_found and for an id that is not a UUID", async () => {
    const found = fake({ answer: { data: "not_found", error: null } });
    const reference = await whole(await ask(found.deps));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body)).toEqual(NOT_FOUND);
    expect(reference.headers).toContainEqual(["cache-control", "private, no-store"]);
    for (const id of [OTHER, "", "NOT-AN-ID", ID.toUpperCase(), `{${ID}}`, ID.slice(1), `${ID}0`, `${ID} `, "' or 1=1 --", "..", "%00", "%2e%2e", "a".repeat(10_000), undefined, null, 7, [ID]]) {
      const { deps } = fake({ answer: { data: "not_found", error: null } });
      expect(await whole(await ask(deps, { id })), String(id).slice(0, 40)).toEqual(reference);
    }
  });

  it("never asks the database about an id that is not a lower-case UUID, and never answers it 500", async () => {
    for (const id of ["", "NOT-AN-ID", ID.toUpperCase(), `{${ID}}`, ID.slice(1), `${ID}0`, `${ID}\n`, `eq.${ID}`, `${ID},${ID}`, "../session", "%2F", "'; drop table items; --", "\0", "\ud800", "a".repeat(10_000), undefined, null, 7, {}, [ID]]) {
      const { deps, calls } = fake();
      const response = await ask(deps, { id });
      expect(response.status, String(id).slice(0, 40)).toBe(404);
      expect(calls).toEqual([]);
    }
  });

  it("answers 401 with the proxy's body and no session, and calls nothing", async () => {
    const { deps, calls } = fake({ signedIn: false });
    const response = await ask(deps);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    expect(calls).toEqual([]);
  });

  it.each([
    ["no Origin", { origin: null }],
    ["another site's Origin", { origin: "https://evil.example" }],
    ["the literal null Origin", { origin: "null" }],
    ["Origin of another port", { origin: "https://tuckaway.example:8443" }],
  ])("answers 403 to a request with %s, and calls nothing", async (_what, headers) => {
    const { deps, calls } = fake();
    const response = await ask(deps, { headers });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).error).toBe("forbidden_origin");
    expect(calls).toEqual([]);
  });

  it("answers 409 account_changed when the page was drawn for another account, before anything is called", async () => {
    const { deps, calls } = fake();
    const response = await ask(deps, { headers: { [ACCOUNT]: OTHER } });
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("account_changed");
    expect(text).not.toContain(OTHER);
    expect(text).not.toContain(USER);
    expect(calls).toEqual([]);
  });

  it("is not moved by the account header: naming the victim's account gets 409 and calls nothing for either", async () => {
    const { deps, calls } = fake({ user: OTHER });
    expect((await ask(deps, { headers: { [ACCOUNT]: USER } })).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("checks the account before the content type, the size and the body", async () => {
    const { deps, calls } = fake();
    const response = await ask(deps, { headers: { [ACCOUNT]: OTHER, "content-type": "text/plain" }, body: "x".repeat(1000) });
    expect(response.status).toBe(409);
    expect(calls).toEqual([]);
  });

  it.each([`?user_id=${OTHER}`, `?p_user_id=${OTHER}`, `?id=${OTHER}`, "?select=*", "?x"])("refuses a query parameter (%s), and calls nothing", async (query) => {
    const { deps, calls } = fake();
    const response = await ask(deps, { query });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("unknown_parameter");
    expect(text).not.toContain(OTHER);
    expect(calls).toEqual([]);
  });

  it.each([
    ["a form", "application/x-www-form-urlencoded"],
    ["plain text", "text/plain"],
    ["a multipart form", "multipart/form-data; boundary=x"],
    ["no type", null],
  ])("answers 415 to %s, which a page on another site could send without asking", async (_what, type) => {
    const { deps, calls } = fake();
    const response = await ask(deps, { headers: { "content-type": type } });
    expect(response.status).toBe(415);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(calls).toEqual([]);
  });

  it("answers 413 to a body over the limit, by its declared and by its real size", async () => {
    const { deps, calls } = fake();
    const big = JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) });
    for (const response of [await ask(deps, { body: big }), await ask(deps, { body: big, headers: { "content-length": "2" } })]) {
      expect(response.status).toBe(413);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(calls).toEqual([]);
  });

  it.each([
    ["nothing", null, "invalid_json"],
    ["an empty body", "", "invalid_json"],
    ["not JSON", "{", "invalid_json"],
    ["a list", "[]", "invalid_json"],
    ["null", "null", "invalid_json"],
    ["bytes that are not UTF-8", new Uint8Array([0x7b, 0xff, 0x7d]), "invalid_json"],
    ["a user", JSON.stringify({ user_id: OTHER }), "unknown_field"],
    ["a user, as the function would name one", JSON.stringify({ p_user_id: OTHER }), "unknown_field"],
    ["an item", JSON.stringify({ id: OTHER }), "unknown_field"],
  ])("answers 400 to a body that is %s, and calls nothing", async (_what, body, code) => {
    const { deps, calls } = fake();
    const response = await ask(deps, { body });
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text).error).toBe(code);
    expect(text).not.toContain(OTHER);
    expect(calls).toEqual([]);
  });

  it.each([
    ["a database error whose message holds a title", { data: null, error: { message: 'new row for "items" violates check: (TITLE-SECRET)', code: "23514", details: "Failing row contains (NOTE-SECRET)" } }],
    ["a call that throws", "throws" as const],
    ["a word the function never says", { data: "SECRET-word", error: null }],
    ["an answer that is not a word", { data: { status: "queued" }, error: null }],
    ["no answer", { data: null, error: null }],
  ])("answers 500 server_error for %s, with nothing of it in the reply or the log", async (_what, answer) => {
    const { deps, lines } = fake({ answer });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "server_error", message: "The retry could not be started. Try again." });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ source: "items", event: "retry", outcome: "server_error", ms: expect.any(Number) });
    expect(text + lines.join()).not.toMatch(/SECRET|secret|violates|row/);
  });

  it("answers 500, not a crash, when the session check itself throws", async () => {
    const { deps, calls } = fake();
    deps.authenticate = async () => {
      throw new Error("auth is down: secret-token");
    };
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
    expect(calls).toEqual([]);
  });

  it("writes one line per request, with the item's id only when it is the caller's, and never the user", async () => {
    const outcomes: [Answer, Record<string, unknown>][] = [
      [{ data: "queued", error: null }, { itemId: ID, outcome: "queued" }],
      [{ data: "already_pending", error: null }, { itemId: ID, outcome: "already_pending" }],
      [{ data: "ready", error: null }, { itemId: ID, outcome: "ready" }],
      [{ data: "not_retryable", error: null }, { itemId: ID, outcome: "not_retryable" }],
      [{ data: "limit", error: null }, { itemId: ID, outcome: "retry_limit" }],
      // Possibly another account's item: its id is not logged.
      [{ data: "not_found", error: null }, { outcome: "not_found" }],
    ];
    for (const [answer, expected] of outcomes) {
      const { deps, lines } = fake({ answer });
      await ask(deps);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toEqual({ source: "items", event: "retry", ...expected, ms: expect.any(Number) });
      expect(lines[0]).not.toContain(USER);
    }
    const { deps, lines } = fake();
    await ask(deps, { id: "REQUEST-TEXT-SECRET" });
    await ask(deps, { query: "?q=QUERY-SECRET" });
    await ask(deps, { headers: { [ACCOUNT]: OTHER } });
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["not_found", "unknown_parameter", "account_changed"]);
    expect(lines.join()).not.toMatch(/SECRET|22222222/);
  });
});

// USE-54: while "Don't analyze new items" is on, the database refuses a retry.
describe("POST /api/items/[id]/retry while the setting is on", () => {
  it("answers 409 setting_on with fixed words, and logs the outcome with the item's id", async () => {
    const { deps, lines } = fake({ answer: { data: "setting_on", error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "setting_on", message: "Trying again is paused while “Don't analyze new items” is on." });
    expect(JSON.parse(lines[0])).toEqual({ source: "items", event: "retry", itemId: ID, outcome: "setting_on", ms: expect.any(Number) });
    expect(lines[0]).not.toContain(USER);
  });
});
