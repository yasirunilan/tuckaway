import { describe, expect, it } from "vitest";

import { allowEveryRequest, recordRequests } from "@/lib/limits/requests-testing";

import { A as FOLDER_OWNER, FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";
import { handleImageLink, handleItemDetail, handleItemText, MAX_BODY_BYTES, type ItemDetailDeps } from "./detail-handlers";
import { IMAGE_LINK_SECONDS } from "./detail";
import { fakeSupabase, ID, OTHER, STORAGE, storedRow, USER, type FakeOptions } from "./detail-testing";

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
    storageBase: () => STORAGE,
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, lines };
}

const imageRow = (change: Record<string, unknown> = {}) => storedRow({ kind: "image", source_url: null, file_path: `${USER}/${FILE}`, ...change });

type Route = "detail" | "text" | "image-link";
const ROUTES: Route[] = ["detail", "text", "image-link"];

/** A request as the app's own page sends it. `change` overrides or (with null) removes a header. */
function ask(route: Route, deps: ItemDetailDeps, options: { id?: unknown; query?: string; headers?: Record<string, string | null>; body?: BodyInit | null } = {}): Promise<Response> {
  const id = "id" in options ? options.id : ID;
  const post = route === "image-link";
  const headers = new Headers(post ? { origin: ORIGIN, host: "tuckaway.example", "content-type": "application/json" } : {});
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const suffix = route === "detail" ? "" : `/${route}`;
  const request = new Request(`${ORIGIN}/api/items/${ID}${suffix}${options.query ?? ""}`, {
    method: post ? "POST" : "GET",
    headers,
    body: post ? (options.body === undefined ? "{}" : options.body) : undefined,
  });
  const handler = route === "detail" ? handleItemDetail : route === "text" ? handleItemText : handleImageLink;
  return handler(request, id, deps);
}

/** Status, body and every header: what a caller can tell two replies apart by. */
async function whole(response: Response) {
  return { status: response.status, body: await response.text(), headers: [...response.headers].sort() };
}

describe.each(ROUTES)("the %s endpoint", (route) => {
  const rows = () => [route === "image-link" ? imageRow() : storedRow()];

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
    expect(calls.signed).toEqual([]);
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
    expect(calls.signed).toEqual([]);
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
    expect(calls.signed).toEqual([]);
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
      expect(calls.signed).toEqual([]);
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
    const row = route === "image-link" ? imageRow({ user_note: "NOTE-SECRET", item_content: secret }) : storedRow({ user_note: "NOTE-SECRET", source_url: "https://address-secret.example/", item_content: secret });
    const { deps, lines } = fake({ rows: [row] });
    await ask(route, deps, { headers: { [ACCOUNT]: USER } });
    await ask(route, deps, { id: "REQUEST-TEXT-SECRET" });
    await ask(route, deps, { query: "?q=QUERY-SECRET" });
    expect(lines).toHaveLength(3);
    const event = route === "detail" ? "detail" : route === "text" ? "text" : "image_link";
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
    const event = route === "detail" ? "detail" : route === "text" ? "text" : "image_link";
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
    expect(calls.signed).toEqual([]);
  });

  it("signs the picture of an image item, from its recorded path, and sends the link but never the path", async () => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const text = await (await ask("detail", deps)).text();
    expect(calls.signed).toEqual([{ path: `${USER}/${FILE}`, seconds: IMAGE_LINK_SECONDS }]);
    expect(JSON.parse(text).item.image.url).toContain("/storage/v1/object/sign/items/");
    expect(text).not.toContain("file_path");
  });

  it.each(["error", "throws"] as const)("still sends the page, without a link, when storage %s", async (storage) => {
    const { deps } = fake({ rows: [imageRow()], storage });
    const response = await ask("detail", deps);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text).item.image).toEqual({ url: null });
    expect(text).not.toContain(FILE);
  });

  it("sends an image whose recorded path is outside the caller's folder with no link, and asks storage for nothing", async () => {
    const { deps, calls } = fake({ rows: [imageRow({ file_path: `${OTHER}/${FILE}` })] });
    const text = await (await ask("detail", deps)).text();
    expect(JSON.parse(text).item.image).toEqual({ url: null });
    expect(calls.signed).toEqual([]);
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

describe("POST /api/items/[id]/image-link", () => {
  it("signs only the item's recorded path, for the standard lifetime", async () => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const response = await ask("image-link", deps);
    expect(await response.json()).toEqual({ url: `${STORAGE}/storage/v1/object/sign/items/${USER}/${FILE}?token=signed-token-value`, owner: USER });
    expect(calls.signed).toEqual([{ path: `${USER}/${FILE}`, seconds: IMAGE_LINK_SECONDS }]);
    expect(IMAGE_LINK_SECONDS).toBeLessThanOrEqual(300);
  });

  it.each(["link", "note"])("answers a %s the not-found reply, even one with a path, and asks storage for nothing", async (kind) => {
    const { deps, calls, lines } = fake({ rows: [storedRow({ kind, file_path: `${USER}/${FILE}` })] });
    const response = await ask("image-link", deps);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
    expect(calls.signed).toEqual([]);
    expect(JSON.parse(lines[0]).outcome).toBe("not_an_image");
  });

  // The folder rule shared with the worker: the same spellings its own test refuses.
  it.each(REFUSED_PATHS)("answers not found and asks storage for nothing when the recorded path is %s", async (_name, path) => {
    const { deps, calls, lines } = fake({ rows: [imageRow({ file_path: path })], user: FOLDER_OWNER });
    const response = await ask("image-link", deps);
    expect(response.status).toBe(404);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual(NOT_FOUND);
    expect(calls.signed).toEqual([]);
    expect(JSON.parse(lines[0]).outcome).toBe("path_refused");
    expect(lines[0]).not.toContain(FILE);
  });

  it("signs a path in the caller's own folder, so the cases above are not refused for another reason", async () => {
    const { deps, calls } = fake({ rows: [imageRow({ file_path: `${FOLDER_OWNER}/${FILE}` })], user: FOLDER_OWNER });
    expect((await ask("image-link", deps)).status).toBe(200);
    expect(calls.signed).toHaveLength(1);
  });

  it("answers an image with no recorded path not found", async () => {
    const { deps, calls } = fake({ rows: [imageRow({ file_path: null })] });
    expect((await ask("image-link", deps)).status).toBe(404);
    expect(calls.signed).toEqual([]);
  });

  it("answers a picture whose file is not in storage the not-found reply, every time, and logs why", async () => {
    const reference = await whole(await ask("image-link", fake({ rows: [] }).deps));
    const { deps, calls, lines } = fake({ rows: [imageRow()], storage: "missing" });
    for (let asked = 0; asked < 2; asked += 1) expect(await whole(await ask("image-link", deps))).toEqual(reference);
    expect(calls.signed).toHaveLength(2);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "image_link", itemId: ID, kind: "image", outcome: "file_missing" });
    expect(lines.join()).not.toContain(FILE);
  });

  it("still sends the page of an item whose file is missing, with no link", async () => {
    const { deps } = fake({ rows: [imageRow()], storage: "missing" });
    const response = await ask("detail", deps);
    expect(response.status).toBe(200);
    expect((await response.json()).item.image).toEqual({ url: null });
  });

  it.each([
    ["storage refuses", { storage: "error" as const }],
    ["storage throws", { storage: "throws" as const }],
    ["storage answers with a link to another site", { storage: { signedUrl: "https://evil.example/x?token=t" } }],
  ])("answers 500 with nothing of the path when %s", async (_what, options) => {
    const { deps, lines } = fake({ rows: [imageRow()], ...options });
    const response = await ask("image-link", deps);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe("server_error");
    expect(text + lines.join()).not.toContain(FILE);
    expect(text).not.toContain("evil");
    expect(JSON.parse(lines[0]).outcome).toBe("sign_failed");
  });

  it.each([
    ["no Origin", { origin: null }],
    ["another site's Origin", { origin: "https://evil.example" }],
    ["the literal null Origin", { origin: "null" }],
    ["Origin of another port", { origin: "https://tuckaway.example:8443" }],
  ])("refuses a request with %s, before any read", async (_what, headers) => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const response = await ask("image-link", deps, { headers });
    expect(response.status).toBe(403);
    expect(calls.reads).toBe(0);
    expect(calls.signed).toEqual([]);
  });

  it.each([
    ["a form", "application/x-www-form-urlencoded"],
    ["plain text", "text/plain"],
    ["a multipart form", "multipart/form-data; boundary=x"],
    ["no type", null],
  ])("answers 415 to %s, which a page on another site could send without asking", async (_what, type) => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const response = await ask("image-link", deps, { headers: { "content-type": type } });
    expect(response.status).toBe(415);
    expect(calls.reads).toBe(0);
  });

  it("answers 413 to a body over the limit, by its declared and by its real size", async () => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const big = JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) });
    expect((await ask("image-link", deps, { body: big })).status).toBe(413);
    expect((await ask("image-link", deps, { body: big, headers: { "content-length": "2" } })).status).toBe(413);
    expect(calls.reads).toBe(0);
  });

  it.each([
    ["nothing", null, "invalid_json"],
    ["an empty body", "", "invalid_json"],
    ["not JSON", "{", "invalid_json"],
    ["a list", "[]", "invalid_json"],
    ["null", "null", "invalid_json"],
    ["a string", '"x"', "invalid_json"],
    ["bytes that are not UTF-8", new Uint8Array([0x7b, 0xff, 0x7d]), "invalid_json"],
    // Short enough to be read: a whole path is over the size limit and gets 413.
    ["a path", JSON.stringify({ path: "../other/file.png" }), "unknown_field"],
    ["a user", JSON.stringify({ user_id: OTHER }), "unknown_field"],
    ["a lifetime", JSON.stringify({ expiresIn: 9e9 }), "unknown_field"],
    ["an item", JSON.stringify({ id: OTHER }), "unknown_field"],
  ])("answers 400 to a body that is %s, and reads and signs nothing", async (_what, body, code) => {
    const { deps, calls } = fake({ rows: [imageRow()] });
    const response = await ask("image-link", deps, { body });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text).error).toBe(code);
    expect(text).not.toContain(OTHER);
    expect(calls.reads).toBe(0);
    expect(calls.signed).toEqual([]);
  });
});

describe.each(ROUTES)("the %s endpoint and the account's request limits (USE-116)", (route) => {
  const rows = () => [route === "image-link" ? imageRow() : storedRow()];

  it("counts the request as the item page's data", async () => {
    const { deps } = fake({ rows: rows() });
    const requests = recordRequests();
    deps.takeRequest = requests.take;
    expect((await ask(route, deps)).status).toBe(200);
    expect(requests.kinds).toEqual(["item"]);
  });

  it("answers 429 slow_down with Retry-After over a limit, and reads and signs nothing", async () => {
    const { deps, calls, lines } = fake({ rows: rows() });
    deps.takeRequest = recordRequests({ outcome: "slow_down", retryAfter: 48 }).take;
    const response = await ask(route, deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("48");
    expect(await response.json()).toEqual({ error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: 48 });
    expect(calls.reads).toBe(0);
    expect(calls.signed).toEqual([]);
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
