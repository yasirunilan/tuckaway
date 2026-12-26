import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";

import { handleDelete } from "./delete";
import { MAX_BODY_BYTES, type ItemEditDeps } from "./detail-handlers";
import { ID, OTHER, storedRow, USER } from "./detail-testing";

const ORIGIN = "https://tuckaway.example";
const ACCOUNT = "x-tuckaway-account";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };
const SERVER_ERROR = { error: "server_error", message: "The item could not be deleted. It is still saved. Try again." };
const PATH = `${USER}/${ID}.png`;

type Remove = { data: unknown; error: unknown } | "throws" | "hangs";
type Options = {
  rows?: unknown[] | Error;
  remove?: Remove;
  answer?: { data: unknown; error: unknown } | "throws";
  signedIn?: boolean;
  user?: string;
};

/** The user's own client, as far as delete uses it: one read, one storage remove, one function call. All recorded. */
function fake(options: Options = {}) {
  const calls: string[] = [];
  const removed: string[][] = [];
  const rpcs: { name: string; args: unknown }[] = [];
  const lines: string[] = [];
  const rows = options.rows ?? [storedRow()];
  const query = {
    select: () => query,
    eq: () => query,
    limit: () => query,
    abortSignal: async () => {
      calls.push("read");
      return rows instanceof Error ? { data: null, error: { message: rows.message, code: "XX000" } } : { data: rows, error: null };
    },
  };
  const supabase = {
    from: () => query,
    storage: {
      from: (bucket: string) => ({
        remove: async (paths: string[]) => {
          calls.push(`remove:${bucket}`);
          removed.push(paths);
          const answer = options.remove ?? { data: [{ name: paths[0] }], error: null };
          if (answer === "throws") throw new Error(`storage failed for ${paths[0]}`);
          if (answer === "hangs") return new Promise(() => {});
          return answer;
        },
      }),
    },
    rpc: (name: string, args: unknown) => {
      calls.push("rpc");
      rpcs.push({ name, args });
      return {
        abortSignal: async () => {
          const answer = options.answer ?? { data: "deleted", error: null };
          if (answer === "throws") throw new Error(`database down near ${PATH}`);
          return answer;
        },
      };
    },
  } as unknown as SupabaseClient;
  let clock = 1000;
  const deps: ItemEditDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: options.user ?? USER, supabase }),
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, removed, rpcs, lines };
}

/** A request as the item page sends it. A header set to null is removed. */
function ask(deps: ItemEditDeps, options: { id?: unknown; query?: string; method?: string; headers?: Record<string, string | null>; body?: BodyInit | null } = {}): Promise<Response> {
  const id = "id" in options ? options.id : ID;
  const headers = new Headers({ origin: ORIGIN, host: "tuckaway.example", "content-type": "application/json", [ACCOUNT]: USER });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const request = new Request(`${ORIGIN}/api/items/${ID}${options.query ?? ""}`, { method: options.method ?? "DELETE", headers, body: options.body === undefined ? "{}" : options.body });
  return handleDelete(request, id, deps);
}

async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].sort() };
}

const imageRow = (change: Record<string, unknown> = {}) => storedRow({ kind: "image", source_url: null, file_path: PATH, ...change });

describe("DELETE /api/items/[id]", () => {
  it.each([
    ["a link", storedRow()],
    ["a pending note", storedRow({ kind: "note", status: "pending", source_url: null })],
    ["a failed link", storedRow({ status: "failed" })],
    ["an item marked don't analyze", storedRow({ skip_ai: true })],
  ])("deletes %s without asking storage, and answers with the caller's own id, never cached", async (_name, row) => {
    const { deps, calls, rpcs } = fake({ rows: [row] });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ result: "deleted", owner: USER });
    expect(calls).toEqual(["read", "rpc"]);
    // One call, naming the item and nothing else: the user is the session's.
    expect(rpcs).toEqual([{ name: "delete_item", args: { p_item_id: ID } }]);
  });

  it("removes an image's file and both names of its small copy first, in one call to the items bucket with the caller's own client, then the row", async () => {
    const { deps, calls, removed } = fake({ rows: [imageRow()] });
    const response = await ask(deps);
    expect(response.status).toBe(200);
    expect(calls).toEqual(["read", "remove:items", "rpc"]);
    // USE-115: attached or not, both small names go with the original.
    expect(removed).toEqual([[PATH, `${USER}/${ID}.small.jpg`, `${USER}/${ID}.small.webp`]]);
  });

  it("makes the small copy's names from the caller's own id and the item's, never from the row", async () => {
    const { deps, removed } = fake({ rows: [imageRow({ small_file_path: `${OTHER}/${ID}.small.webp` })] });
    expect((await ask(deps)).status).toBe(200);
    expect(removed).toEqual([[PATH, `${USER}/${ID}.small.jpg`, `${USER}/${ID}.small.webp`]]);
  });

  it("deletes an image whose file is already missing: storage answers with an empty list", async () => {
    const { deps, calls } = fake({ rows: [imageRow()], remove: { data: [], error: null } });
    expect((await ask(deps)).status).toBe(200);
    expect(calls).toEqual(["read", "remove:items", "rpc"]);
  });

  it("deletes an image whose file is already missing: storage answers not found as an error", async () => {
    const { deps, calls } = fake({ rows: [imageRow()], remove: { data: null, error: { message: "Object not found", status: 404, statusCode: "404" } } });
    expect((await ask(deps)).status).toBe(200);
    expect(calls).toEqual(["read", "remove:items", "rpc"]);
  });

  it.each([
    ["an error that is not not-found", { data: null, error: { message: `Internal error for ${PATH}`, status: 500, statusCode: "500" } }],
    ["a missing bucket", { data: null, error: { message: "Bucket not found", status: 404, statusCode: "404" } }],
    ["no list", { data: null, error: null }],
    ["a throw", "throws"],
  ] as const)("keeps the item when storage gives %s: 500, and the database is not asked", async (_name, remove) => {
    const { deps, calls, lines } = fake({ rows: [imageRow()], remove: remove as Remove });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(SERVER_ERROR);
    expect(calls).toEqual(["read", "remove:items"]);
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["storage_error"]);
  });

  it("gives up on storage that does not answer: 500, and the database is not asked", async () => {
    const { deps, calls } = fake({ rows: [imageRow()], remove: "hangs" });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(calls).toEqual(["read", "remove:items"]);
  }, 10_000);

  it.each(["../other/x.png", `${OTHER}/${ID}.png`, `${USER}/../${OTHER}/x.png`, `${USER}/a%2f.png`])("never hands storage a recorded path outside the caller's folder: %s", async (path) => {
    // The database still refuses to delete an item whose file it can see, so nothing is left behind.
    const { deps, calls } = fake({ rows: [imageRow({ file_path: path })], answer: { data: "file_present", error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(calls).toEqual(["read", "rpc"]);
  });

  it("answers 500 when the database still sees the file, and logs it as file_present", async () => {
    const { deps, lines } = fake({ rows: [imageRow()], answer: { data: "file_present", error: null } });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(SERVER_ERROR);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "delete", itemId: ID, kind: "image", outcome: "file_present" });
  });

  it.each([
    ["an unknown word", { data: "gone", error: null }],
    ["no word", { data: null, error: null }],
    ["a number", { data: 1, error: null }],
    ["an error that quotes a row", { data: null, error: { message: `row ${PATH} secret title`, code: "XX000" } }],
    ["a throw", "throws"],
  ] as const)("answers 500 for %s from the database", async (_name, answer) => {
    const { deps, lines } = fake({ answer });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(SERVER_ERROR);
    expect(lines.join("\n")).not.toMatch(/secret|\.png|database down/);
  });

  it("answers the same 404 when the item went between the read and the delete", async () => {
    const { deps, lines } = fake({ answer: { data: "not_found", error: null } });
    const raced = await whole(await ask(deps));
    const unknown = await whole(await ask(fake({ rows: [] }).deps));
    expect(raced).toEqual(unknown);
    expect(raced.status).toBe(404);
    expect(JSON.parse(lines[0])).not.toHaveProperty("itemId");
  });

  it("answers one 404 for an unknown id, a deleted or another account's item (zero rows), and an id that is not a UUID", async () => {
    const replies = [];
    for (const id of [ID, "not-a-uuid", ID.toUpperCase(), `${ID}/../x`, "", 42, null]) {
      const { deps, calls } = fake({ rows: [] });
      const response = await ask(deps, { id });
      replies.push(await whole(response));
      // Nothing is removed and nothing is deleted.
      expect(calls.filter((call) => call !== "read")).toEqual([]);
    }
    for (const reply of replies) expect(reply).toEqual(replies[0]);
    expect(replies[0].status).toBe(404);
    expect(JSON.parse(replies[0].body)).toEqual(NOT_FOUND);
  });

  it("answers 500 and touches nothing when the read fails", async () => {
    const { deps, calls } = fake({ rows: new Error(`timeout reading ${PATH}`) });
    const response = await ask(deps);
    expect(response.status).toBe(500);
    expect(calls).toEqual(["read"]);
  });

  describe("refuses before reading, in order", () => {
    it("401 for a signed-out caller, with the proxy's body", async () => {
      const { deps, calls } = fake({ signedIn: false });
      const response = await ask(deps, { headers: { origin: "https://evil.example" } });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
      expect(calls).toEqual([]);
    });

    it.each([
      ["another site", { origin: "https://evil.example" }],
      ["no origin", { origin: null }],
      ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
      ["the literal null origin", { origin: "null" }],
    ])("403 for %s", async (_name, headers) => {
      const { deps, calls } = fake();
      const response = await ask(deps, { headers, query: "?x=1", body: "nonsense" });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("forbidden_origin");
      expect(calls).toEqual([]);
    });

    it("409 account_changed when the page was drawn for another account, before anything else", async () => {
      const { deps, calls } = fake();
      const response = await ask(deps, { headers: { [ACCOUNT]: OTHER }, query: "?x=1", body: "nonsense" });
      expect(response.status).toBe(409);
      expect((await response.json()).error).toBe("account_changed");
      expect(calls).toEqual([]);
    });

    it.each(["?user_id=x", "?id=x", `?p_user_id=${OTHER}`])("400 for a query parameter: %s", async (query) => {
      const { deps, calls } = fake();
      const response = await ask(deps, { query, body: "nonsense" });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("unknown_parameter");
      expect(calls).toEqual([]);
    });

    it("415 for a body that is not JSON", async () => {
      const { deps, calls } = fake();
      const response = await ask(deps, { headers: { "content-type": "text/plain" } });
      expect(response.status).toBe(415);
      expect(calls).toEqual([]);
    });

    it("413 for a body larger than an empty object needs", async () => {
      const { deps, calls } = fake();
      const response = await ask(deps, { body: JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) }) });
      expect(response.status).toBe(413);
      expect(calls).toEqual([]);
    });

    it.each([
      ["a field", JSON.stringify({ user_id: OTHER }), "unknown_field"],
      ["another field", JSON.stringify({ p_user_id: OTHER }), "unknown_field"],
      ["an array", "[]", "invalid_json"],
      ["no body", null, "invalid_json"],
      ["broken JSON", "{", "invalid_json"],
    ])("400 for %s", async (_name, body, code) => {
      const { deps, calls } = fake();
      const response = await ask(deps, { body });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(code);
      expect(calls).toEqual([]);
    });
  });

  it("logs one line of ids and outcomes: never a path, an address, a title or a link", async () => {
    const lines: string[] = [];
    for (const options of [{ rows: [imageRow()] }, { rows: [imageRow()], remove: "throws" as const }, { rows: [] }, { answer: "throws" as const }]) {
      const { deps, lines: own } = fake(options);
      await ask(deps);
      expect(own).toHaveLength(1);
      lines.push(...own);
    }
    const text = lines.join("\n");
    expect(text).not.toContain(USER);
    expect(text).not.toContain(".png");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("A title");
    expect(text).not.toContain("storage failed");
    expect(lines.map((line) => JSON.parse(line).outcome)).toEqual(["deleted", "storage_error", "not_found", "server_error"]);
    for (const line of lines) expect(Object.keys(JSON.parse(line)).every((key) => ["source", "event", "itemId", "kind", "outcome", "ms"].includes(key))).toBe(true);
  });
});
