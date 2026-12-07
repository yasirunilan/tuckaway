import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";

import { CORRECT_BUDGET_MS, handleCorrect } from "./correct";
import { MAX_CORRECTION_BYTES, type ItemDetailDeps } from "./detail-handlers";
import { ID, OTHER, STORAGE, storedRow, USER } from "./detail-testing";

const ORIGIN = "https://tuckaway.example";
const ACCOUNT = "x-tuckaway-account";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };
const HOSTILE = "SECRET <script>alert(1)</script>";

type Answer = { data: unknown; error: unknown } | "throws" | "stall";
type FakeOptions = {
  /** What correct_item answers. */
  answer?: Answer;
  /** What each item read returns, in turn: rows, an error, or a stall. */
  reads?: (unknown[] | "error" | "stall")[];
  signedIn?: boolean;
  /** How far the clock moves at each reading of it. */
  tick?: number;
};

/** The user's own client, as far as a correction uses it: item reads and one function call, recorded. */
function fake(options: FakeOptions = {}) {
  const calls: { name: string; args: unknown; timeout?: number }[] = [];
  const lines: string[] = [];
  const reads = [...(options.reads ?? [[storedRow()], [storedRow({ item_content: { title: "T", summary: null, tags: ["a"], extracted_text: null, owner_title: "New", owner_tags_added: ["b"], owner_tags_removed: ["a"] } })]])];
  let clock = 1000;
  const tick = options.tick ?? 5;
  const answer = options.answer ?? { data: "saved", error: null };
  const query = {
    select: () => query,
    eq: () => query,
    limit: () => query,
    abortSignal: async () => {
      calls.push({ name: "read", args: null });
      const next = reads.shift() ?? [];
      if (next === "stall") {
        clock += 5000;
        return { data: null, error: { message: "canceling statement due to timeout" } };
      }
      if (next === "error") return { data: null, error: { message: `row ${HOSTILE}` } };
      return { data: next, error: null };
    },
  };
  const supabase = {
    from: () => query,
    rpc: (name: string, args: unknown) => ({
      abortSignal: async () => {
        calls.push({ name, args });
        if (answer === "throws") throw new Error(`network down near ${HOSTILE}`);
        if (answer === "stall") {
          clock += 5000;
          return { data: null, error: { message: "aborted" } };
        }
        return answer;
      },
    }),
  } as unknown as SupabaseClient;
  const deps: ItemDetailDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: USER, supabase }),
    storageBase: () => STORAGE,
    log: (line) => lines.push(line),
    now: () => (clock += tick),
  };
  return { deps, calls, lines };
}

/** A request as the item page sends it. A header set to null is removed. */
function ask(deps: ItemDetailDeps, options: { id?: unknown; query?: string; headers?: Record<string, string | null>; body?: BodyInit | null } = {}): Promise<Response> {
  const id = "id" in options ? options.id : ID;
  const headers = new Headers({ origin: ORIGIN, host: "tuckaway.example", "content-type": "application/json", [ACCOUNT]: USER });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const body = options.body === undefined ? JSON.stringify({ title: "New", tagsAdded: ["b"], tagsRemoved: ["a"] }) : options.body;
  const request = new Request(`${ORIGIN}/api/items/${ID}${options.query ?? ""}`, { method: "PATCH", headers, body });
  return handleCorrect(request, id, deps);
}

async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].sort() };
}

describe("PATCH /api/items/[id]", () => {
  it("calls correct_item with the change and nothing else, and answers with the item as stored, never cached", async () => {
    const { deps, calls, lines } = fake();
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body).toMatchObject({ result: "saved", owner: USER, item: { id: ID, title: "New", titleChanged: true, tagsChanged: true, tags: ["b"] } });
    // The removed list never leaves the server.
    expect(JSON.stringify(body)).not.toContain("owner_tags_removed");
    expect(calls.map((call) => call.name)).toEqual(["read", "correct_item", "read"]);
    expect(calls[1].args).toEqual({ p_item_id: ID, p_title: "New", p_tags_added: ["b"], p_tags_removed: ["a"] });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "correct", itemId: ID, kind: "link", outcome: "saved", ms: expect.any(Number) }]);
  });

  it("sends a part that was not changed as null", async () => {
    const { deps, calls } = fake();
    await ask(deps, { body: JSON.stringify({ tagsRemoved: ["Ćevapi"] }) });
    expect(calls[1].args).toEqual({ p_item_id: ID, p_title: null, p_tags_added: null, p_tags_removed: ["Ćevapi"] });
  });

  it("answers the signed-out reply and reads nothing when there is no session", async () => {
    const { deps, calls } = fake({ signedIn: false });
    const response = await ask(deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
    expect(calls).toEqual([]);
  });

  it("makes every check in order, and reads and writes nothing before each refusal", async () => {
    const cases: [string, Parameters<typeof ask>[1], number, string][] = [
      ["another site", { headers: { origin: "https://evil.example" } }, 403, "forbidden_origin"],
      ["no origin", { headers: { origin: null } }, 403, "forbidden_origin"],
      ["a query parameter", { query: "?user_id=x" }, 400, "unknown_parameter"],
      ["another media type", { headers: { "content-type": "text/plain" } }, 415, "unsupported_media_type"],
      ["a form", { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "title=x" }, 415, "unsupported_media_type"],
      ["a body that is not JSON", { body: "{" }, 400, "invalid_json"],
      ["a list", { body: "[]" }, 400, "invalid_json"],
      ["a number title", { body: JSON.stringify({ title: 5 }) }, 400, "invalid_json"],
      ["another field", { body: JSON.stringify({ title: "x", user_id: OTHER }) }, 400, "unknown_field"],
      ["the summary", { body: JSON.stringify({ summary: "x" }) }, 400, "unknown_field"],
      ["text that is not UTF-8", { body: new Uint8Array([0x7b, 0xff, 0x7d]) }, 400, "invalid_json"],
    ];
    for (const [name, options, status, code] of cases) {
      const { deps, calls } = fake();
      const response = await ask(deps, options);
      expect(response.status, name).toBe(status);
      expect((await response.json()).error, name).toBe(code);
      expect(calls, name).toEqual([]);
    }
  });

  it("refuses a Bearer header with the signed-out reply, even beside a session, and asks for nothing", async () => {
    for (const authorization of ["Bearer tka_" + "a".repeat(43), "bearer x", "  BEARER y"]) {
      let asked = false;
      const { deps, calls } = fake();
      const response = await ask({ ...deps, authenticate: async () => ((asked = true), deps.authenticate()) }, { headers: { authorization } });
      expect(response.status, authorization).toBe(401);
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(asked).toBe(false);
      expect(calls).toEqual([]);
    }
    // Another scheme is not a capture token, and is left to the session check.
    const { deps } = fake();
    expect((await ask(deps, { headers: { authorization: "Basic dXNlcjpwYXNz" } })).status).toBe(200);
  });

  it("refuses another account's page with 409 and reads nothing", async () => {
    const { deps, calls } = fake();
    const response = await ask(deps, { headers: { [ACCOUNT]: OTHER } });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("account_changed");
    expect(calls).toEqual([]);
  });

  it("accepts 20,480 bytes and refuses 20,481, counted while reading", async () => {
    const pad = (size: number) => {
      const start = JSON.stringify({ title: "" });
      return JSON.stringify({ title: "x".repeat(size - start.length) });
    };
    expect(new TextEncoder().encode(pad(MAX_CORRECTION_BYTES)).byteLength).toBe(MAX_CORRECTION_BYTES);
    // At the limit the body is read, and the long title is then refused by its rule.
    const at = fake();
    const atLimit = await ask(at.deps, { body: pad(MAX_CORRECTION_BYTES), headers: { "content-length": null } });
    expect(atLimit.status).toBe(400);
    expect((await atLimit.json()).error).toBe("invalid_title");
    const over = fake();
    const overLimit = await ask(over.deps, { body: pad(MAX_CORRECTION_BYTES + 1), headers: { "content-length": null } });
    expect(overLimit.status).toBe(413);
    expect(over.calls).toEqual([]);
  });

  it("gives the not-found reply of every item endpoint, byte for byte, for an id that is not a UUID, an item not found and the database's not_found", async () => {
    const notUuid = fake();
    const missing = fake({ reads: [[]] });
    const gone = fake({ answer: { data: "not_found", error: null } });
    const replies = [await ask(notUuid.deps, { id: ID.toUpperCase() }), await ask(missing.deps), await ask(gone.deps)];
    const [first, ...rest] = await Promise.all(replies.map(whole));
    expect(first.status).toBe(404);
    expect(JSON.parse(first.body)).toEqual(NOT_FOUND);
    for (const other of rest) expect(other).toEqual(first);
    expect(notUuid.calls).toEqual([]);
    expect(missing.calls.map((call) => call.name)).toEqual(["read"]);
  });

  it("checks the rules only after the item is found, so another account's id gets 404 whatever the body", async () => {
    const missing = fake({ reads: [[]] });
    expect((await ask(missing.deps, { body: JSON.stringify({ title: "" }) })).status).toBe(404);
    const cases: [unknown, string][] = [
      [{}, "no_change"],
      [{ tagsAdded: [], tagsRemoved: [] }, "no_change"],
      [{ title: "" }, "invalid_title"],
      [{ title: `a${String.fromCodePoint(0x202e)}b` }, "invalid_title"],
      [{ tagsAdded: ["Upper"] }, "invalid_tags"],
      [{ tagsAdded: ["a"], tagsRemoved: ["a"] }, "invalid_tags"],
      [{ tagsRemoved: ["x".repeat(41)] }, "invalid_tags"],
      [{ tagsRemoved: ["ab\u0000cd"] }, "invalid_tags"],
      [{ tagsRemoved: ["a\u202eb"] }, "invalid_tags"],
      [{ tagsRemoved: ["\ud800"] }, "invalid_tags"],
      [{ title: "a\u0000b" }, "invalid_title"],
    ];
    for (const [body, code] of cases) {
      const { deps, calls } = fake();
      const response = await ask(deps, { body: JSON.stringify(body) });
      expect(response.status, code).toBe(400);
      expect((await response.json()).error).toBe(code);
      expect(calls.map((call) => call.name)).toEqual(["read"]);
    }
  });

  it("answers 400 invalid_correction when the database refuses what the app accepted", async () => {
    const { deps, lines } = fake({ answer: { data: "invalid", error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_correction");
    expect(JSON.parse(lines[0]).outcome).toBe("invalid_in_database");
  });

  it("answers 500 with a fixed message for an unknown word, an error and a thrown call, and logs no value", async () => {
    for (const answer of [{ data: "maybe", error: null }, { data: null, error: { message: HOSTILE } }, "throws"] as Answer[]) {
      const { deps, lines } = fake({ answer });
      const response = await ask(deps, { body: JSON.stringify({ title: HOSTILE, tagsAdded: ["secret tag"] }) });
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: "server_error", message: "Your changes could not be saved. Try again." });
      expect(text + lines.join("\n")).not.toMatch(/SECRET|secret tag|script/);
    }
  });

  it("answers 500 when the read after a save fails, and logs saved_unread", async () => {
    const { deps, lines } = fake({ reads: [[storedRow()], "error"] });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(JSON.parse(lines[0]).outcome).toBe("saved_unread");
    expect(lines.join("\n")).not.toContain("SECRET");
  });

  it("keeps its database calls within one 10-second budget when the database stalls", async () => {
    const stalled = fake({ reads: ["stall"], tick: 1 });
    const started = Date.now();
    expect((await ask(stalled.deps)).status).toBe(500);
    expect(Date.now() - started).toBeLessThan(1000);
    // A read that used 5 seconds and a function call that used 5 more leave nothing for the read after it.
    const slow = fake({ answer: "stall", tick: 1 });
    expect((await ask(slow.deps)).status).toBe(500);
    expect(CORRECT_BUDGET_MS).toBe(10_000);
  });

  it("logs nothing the owner wrote, whatever the outcome", async () => {
    const { deps, lines } = fake();
    await ask(deps, { body: JSON.stringify({ title: HOSTILE, tagsAdded: ["secret tag"], tagsRemoved: ["SECRET removed"] }) });
    const { deps: other, lines: more } = fake({ reads: [[]] });
    await ask(other, { body: JSON.stringify({ title: HOSTILE }) });
    expect([...lines, ...more].join("\n")).not.toMatch(/SECRET|secret|script/);
  });

  it("never gives a 500 for malformed bodies", async () => {
    const bodies = ["", "null", "1", "\"x\"", "{\"title\":null}", "{\"tagsAdded\":null}", "{\"tagsAdded\":[null]}", "{\"tagsRemoved\":[[\"a\"]]}", "{\"title\":\"\\ud800\"}", "{\"__proto__\":{\"title\":\"x\"}}"];
    for (let seed = 0; seed < 300; seed += 1) {
      const chars = Array.from({ length: (seed % 37) + 1 }, (_, at) => String.fromCodePoint(((seed * 7919 + at * 104729) % 0x2fff) + 1));
      bodies.push(JSON.stringify({ title: chars.join(""), tagsAdded: [chars.slice(0, 5).join("")], tagsRemoved: [chars.slice(1, 4).join("")] }));
    }
    for (const body of bodies) {
      const { deps } = fake({ answer: { data: "invalid", error: null } });
      const response = await ask(deps, { body });
      expect(response.status, body).not.toBe(500);
    }
  });
});
