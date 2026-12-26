import { describe, expect, it } from "vitest";

import { allowEveryRequest, recordRequests } from "@/lib/limits/requests-testing";

import { FILE } from "../../../tests/storage-path-cases";
import { handleItemDetail, handleItemText, type ItemDetailDeps } from "./detail-handlers";
import { fakeSupabase, ID, OTHER, storedRow, USER, type FakeOptions } from "./detail-testing";

const ORIGIN = "https://tuckaway.example";
const ACCOUNT = "x-tuckaway-account";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };

function fake(options: FakeOptions & { signedIn?: boolean; user?: string } = {}) {
  const { supabase, calls } = fakeSupabase(options);
  const lines: string[] = [];
  let clock = 1000;
  const deps: ItemDetailDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: options.user ?? USER, supabase }),
    takeRequest: allowEveryRequest,
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, lines };
}

const imageRow = (change: Record<string, unknown> = {}) => storedRow({ kind: "image", source_url: null, file_path: `${USER}/${FILE}`, ...change });

type Route = "detail" | "text";
const ROUTES: Route[] = ["detail", "text"];

/** A request as the app's own page sends it. `change` overrides or (with null) removes a header. */
function ask(route: Route, deps: ItemDetailDeps, options: { id?: unknown; query?: string; headers?: Record<string, string | null> } = {}): Promise<Response> {
  const id = "id" in options ? options.id : ID;
  const headers = new Headers();
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const suffix = route === "detail" ? "" : `/${route}`;
  const request = new Request(`${ORIGIN}/api/items/${ID}${suffix}${options.query ?? ""}`, { method: "GET", headers });
  const handler = route === "detail" ? handleItemDetail : handleItemText;
  return handler(request, id, deps);
}

/** Status, body and every header: what a caller can tell two replies apart by. */
async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].sort() };
}

describe.each(ROUTES)("the %s endpoint", (route) => {
  const rows = () => [storedRow()];

  it("answers 200 for the caller's own item, never cached, with the caller's id as owner", async () => {
    const { deps, calls } = fake({ rows: rows() });
    const response = await ask(route, deps, { headers: { [ACCOUNT]: USER } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await response.json()).owner).toBe(USER);
    expect(calls.filters).toEqual([`id=${ID}`, `user_id=${USER}`]);
  });

  it("answers 401 with no session, and reads and signs nothing", async () => {
    const { deps, calls } = fake({ rows: rows(), signedIn: false });
    const response = await ask(route, deps);
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(calls.reads).toBe(0);
    expect(calls.storage).toEqual([]);
  });

  it("answers 409 when the page was drawn for another account, before any read", async () => {
    const { deps, calls } = fake({ rows: rows() });
    const response = await ask(route, deps, { headers: { [ACCOUNT]: OTHER } });
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("account_changed");
    expect(text).not.toContain(OTHER);
    expect(text).not.toContain(USER);
    expect(calls.reads).toBe(0);
    expect(calls.storage).toEqual([]);
  });

  it("is not moved by the account header: naming another account never reads that account", async () => {
    // Signed in as OTHER, with a page that claims USER: a refusal, and no read for either.
    const { deps, calls } = fake({ rows: rows(), user: OTHER });
    expect((await ask(route, deps, { headers: { [ACCOUNT]: USER } })).status).toBe(409);
    expect(calls.reads).toBe(0);
  });

  it("refuses a request from another site, before any read", async () => {
    const { deps, calls } = fake({ rows: rows() });
    for (const site of ["cross-site", "same-site", "none"]) {
      const response = await ask(route, deps, { headers: { "sec-fetch-site": site } });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("forbidden_origin");
    }
    expect(calls.reads).toBe(0);
    expect((await ask(route, deps, { headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
  });

  it.each([
    ["names a user", `?user_id=${OTHER}`],
    ["names a user in the database API's syntax", `?user_id=eq.${OTHER}`],
    ["names another item", `?id=${OTHER}`],
    ["names a path", `?path=${OTHER}/${FILE}`],
    ["names a lifetime", "?seconds=31536000"],
    ["asks for other columns", "?select=*"],
    ["has an empty parameter", "?="],
    ["has a bare question mark and a name", "?x"],
  ])("refuses a request that %s, and reads nothing", async (_what, query) => {
    const { deps, calls } = fake({ rows: rows() });
    const response = await ask(route, deps, { query });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("unknown_parameter");
    expect(text).not.toContain(OTHER);
    expect(calls.reads).toBe(0);
    expect(calls.storage).toEqual([]);
  });

  it("gives one reply, the same in status, body and headers, for every id with nothing behind it for this caller", async () => {
    const none = fake({ rows: [] });
    const reference = await whole(await ask(route, none.deps));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body)).toEqual(NOT_FOUND);
    expect(reference.headers).toContainEqual(["cache-control", "private, no-store"]);

    // Never existed, deleted, and another account's are the same empty read (row-level security).
    for (const id of [ID, OTHER, "", "NOT-AN-ID", ID.toUpperCase(), `${ID} `, "' or 1=1 --", "..", "%00", "a".repeat(10_000), undefined, 7, [ID]]) {
      const { deps } = fake({ rows: [] });
      expect(await whole(await ask(route, deps, { id })), String(id).slice(0, 40)).toEqual(reference);
    }
  });

  it("never asks the database about an id that is not a lower-case UUID, and never answers it 500", async () => {
    for (const id of ["", "NOT-AN-ID", ID.toUpperCase(), `{${ID}}`, `${ID}\n`, `eq.${ID}`, `${ID},${ID}`, "\0", "\ud800", "😀".repeat(36), undefined, null, 7, {}, [ID]]) {
      const { deps, calls } = fake({ rows: rows() });
      const response = await ask(route, deps, { id });
      expect(response.status, String(id).slice(0, 40)).toBe(404);
      expect(calls.reads).toBe(0);
      expect(calls.storage).toEqual([]);
    }
  });

  it("answers 500 with a fixed message when the database fails, and puts nothing of the error in the reply or the log", async () => {
    const { deps, lines } = fake({ rows: new Error("row holds secret-note-text") });
    const response = await ask(route, deps);
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("server_error");
    expect(text + lines.join()).not.toContain("secret");
  });

  it("answers 500, not a crash, when the session check itself throws", async () => {
    const { deps } = fake();
    deps.authenticate = async () => {
      throw new Error("auth is down: secret-token");
    };
    const response = await ask(route, deps);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
  });

  it("writes one log line per request, holding ids, kinds and outcomes only", async () => {
    const secret = { title: "TITLE-SECRET", summary: "SUMMARY-SECRET", tags: ["TAG-SECRET"], extracted_text: "TEXT-SECRET" };
    const row = storedRow({ user_note: "NOTE-SECRET", source_url: "https://address-secret.example/", item_content: secret });
    const { deps, lines } = fake({ rows: [row] });
    await ask(route, deps, { headers: { [ACCOUNT]: USER } });
    await ask(route, deps, { id: "REQUEST-TEXT-SECRET" });
    await ask(route, deps, { query: "?q=QUERY-SECRET" });
    expect(lines).toHaveLength(3);
    const event = route;
    expect(JSON.parse(lines[0])).toEqual({ source: "items", event, itemId: ID, kind: row.kind, outcome: "ok", ms: expect.any(Number) });
    expect(JSON.parse(lines[1])).toEqual({ source: "items", event, outcome: "not_found", ms: expect.any(Number) });
    expect(JSON.parse(lines[2])).toEqual({ source: "items", event, outcome: "unknown_parameter", ms: expect.any(Number) });
    const all = lines.join("\n");
    expect(all).not.toMatch(/SECRET|secret|token|signed|storage\/v1/);
    expect(all).not.toContain(USER);
    expect(all).not.toContain(FILE);
  });

  it("does not log a well-formed id that found nothing: it may be another account's item", async () => {
    // The allow-list lets a UUID through as `itemId`, so its shape alone does
    // not keep a requested id out of the log. Only the handler does, by never
    // passing one for an item it did not find.
    const asked = "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
    const { deps, calls, lines } = fake({ rows: [] });
    const response = await ask(route, deps, { id: asked });
    expect(response.status).toBe(404);
    expect(calls.reads).toBe(1);
    expect(lines).toHaveLength(1);
    const event = route;
    expect(JSON.parse(lines[0])).toEqual({ source: "items", event, outcome: "not_found", ms: expect.any(Number) });
    expect(lines[0]).not.toContain(asked);
  });
});

describe("GET /api/items/[id]", () => {
  it("sends the item as the page shows it, with at most the start of its text", async () => {
    const { deps, calls } = fake({ rows: [storedRow({ item_content: { title: "T", summary: "S", tags: ["a"], extracted_text: "x".repeat(200_000) } })] });
    const body = await (await ask("detail", deps)).json();
    expect(body.item).toMatchObject({ id: ID, kind: "link", status: "ready", title: "T", summary: "S", tags: ["a"], url: "https://example.com/page", tokenLabel: null, image: null });
    expect(body.item.text).toEqual({ start: "x".repeat(1200), more: true });
    expect(Object.keys(body).sort()).toEqual(["item", "owner"]);
    expect(calls.storage).toEqual([]);
  });

  it("gives an image item its image route, asks storage for nothing, and never sends the path (USE-130)", async () => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const text = await (await ask("detail", deps)).text();
    expect(JSON.parse(text).item.image).toEqual({ url: `/api/items/${ID}/image`, small: false });
    expect(calls.storage).toEqual([]);
    expect(text).not.toContain("file_path");
    expect(text).not.toContain(FILE);
    expect(text).not.toContain("/storage/");
  });

  it("sends an image whose recorded path is outside the caller's folder with no address, and asks storage for nothing", async () => {
    const { deps, calls } = fake({ rows: [imageRow({ file_path: `${OTHER}/${FILE}` })] });
    const text = await (await ask("detail", deps)).text();
    expect(JSON.parse(text).item.image).toEqual({ url: null, small: false });
    expect(calls.storage).toEqual([]);
    expect(text).not.toContain(OTHER);
  });

  it("hides the description of an item marked don't analyze", async () => {
    const { deps } = fake({ rows: [storedRow({ skip_ai: true })] });
    expect((await (await ask("detail", deps)).json()).item).toMatchObject({ skipAi: true, title: null, summary: null, tags: [], text: null });
  });

  it("refuses a row the database should not have returned", async () => {
    const { deps } = fake({ rows: [storedRow({ id: OTHER })] });
    expect((await ask("detail", deps)).status).toBe(500);
  });
});

describe("GET /api/items/[id]/text", () => {
  it("sends the whole read text, however long, and nothing else of the item", async () => {
    const long = `${"x".repeat(199_990)}😀‮<b>`;
    const { deps } = fake({ rows: [storedRow({ user_note: "NOTE", item_content: { title: "TITLE", summary: "SUMMARY", tags: ["TAG"], extracted_text: long } })] });
    const body = await (await ask("text", deps)).json();
    expect(body).toEqual({ text: long, owner: USER });
  });

  it("sends null for an item with no read text, and for one marked don't analyze", async () => {
    for (const row of [storedRow({ item_content: null }), storedRow({ item_content: { title: "T", summary: null, tags: [], extracted_text: "" } }), storedRow({ skip_ai: true })]) {
      const { deps } = fake({ rows: [row] });
      const response = await ask("text", deps);
      expect(response.status).toBe(200);
      expect((await response.json()).text).toBeNull();
    }
  });
});

describe.each(ROUTES)("the %s endpoint and the account's request limits (USE-116)", (route) => {
  const rows = () => [storedRow()];

  it("counts the request as the item page's data", async () => {
    const { deps } = fake({ rows: rows() });
    const requests = recordRequests();
    deps.takeRequest = requests.take;
    expect((await ask(route, deps)).status).toBe(200);
    expect(requests.kinds).toEqual(["item"]);
  });

  it("answers 429 slow_down with Retry-After over a limit, and reads nothing", async () => {
    const { deps, calls, lines } = fake({ rows: rows() });
    deps.takeRequest = recordRequests({ outcome: "slow_down", retryAfter: 48 }).take;
    const response = await ask(route, deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("48");
    expect(await response.json()).toEqual({ error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 48 });
    expect(calls.reads).toBe(0);
    expect(calls.storage).toEqual([]);
    expect(JSON.parse(lines.at(-1)!).outcome).toBe("slow_down");
  });

  it("does not count a request from another account's page", async () => {
    const { deps } = fake({ rows: rows() });
    const requests = recordRequests();
    deps.takeRequest = requests.take;
    expect((await ask(route, deps, { headers: { [ACCOUNT]: OTHER } })).status).toBe(409);
    expect(requests.kinds).toEqual([]);
  });
});
