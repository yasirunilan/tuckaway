import { describe, expect, it } from "vitest";

import { fetchImageLink, fetchItem, fetchText, isRefusal, toDetail, type Fetcher } from "./detail-client";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const STORAGE = "http://127.0.0.1:54321";
const SIGNED = `${STORAGE}/storage/v1/object/sign/items/u/i.png?token=t`;

const sent = (change: Record<string, unknown> = {}) => ({
  id: ID,
  kind: "link",
  status: "ready",
  createdAt: "2026-11-12T14:05:09.000000Z",
  skipAi: false,
  title: "T",
  url: "https://example.com/",
  note: null,
  summary: null,
  tags: ["a"],
  text: { start: "x", more: false },
  tokenLabel: null,
  image: null,
  ...change,
});

type Seen = { input: string; init: RequestInit }[];
function reply(body: unknown, status = 200, seen: Seen = []): Fetcher {
  return async (input, init) => {
    seen.push({ input, init });
    return typeof body === "string" ? new Response(body, { status }) : Response.json(body, { status });
  };
}

const CALLS = [
  ["fetchItem", "GET", `/api/items/${ID}`, (fetcher: Fetcher, id = ID) => fetchItem(fetcher, id, STORAGE, USER), { item: sent(), owner: USER }],
  ["fetchText", "GET", `/api/items/${ID}/text`, (fetcher: Fetcher, id = ID) => fetchText(fetcher, id, USER), { text: "whole", owner: USER }],
  ["fetchImageLink", "POST", `/api/items/${ID}/image-link`, (fetcher: Fetcher, id = ID) => fetchImageLink(fetcher, id, STORAGE, USER), { url: SIGNED, owner: USER }],
] as const;

describe.each(CALLS)("%s", (_name, method, path, call, good) => {
  it("names the account the page was drawn for, asks for nothing cached, and sends no parameter", async () => {
    const seen: Seen = [];
    expect(isRefusal(await call(reply(good, 200, seen)))).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].input).toBe(path);
    expect(seen[0].init.method).toBe(method);
    expect(new Headers(seen[0].init.headers).get("x-tuckaway-account")).toBe(USER);
    expect(seen[0].init.cache).toBe("no-store");
    expect(seen[0].init.body).toBe(method === "POST" ? "{}" : undefined);
    if (method === "POST") expect(new Headers(seen[0].init.headers).get("content-type")).toBe("application/json");
  });

  it.each(["", "NOT-AN-ID", ID.toUpperCase(), `${ID}/../x`, `${ID}?user_id=${OTHER}`, "../session"])("never builds an address from an id that is not a UUID: %s", async (id) => {
    const seen: Seen = [];
    expect(await call(reply(good, 200, seen), id)).toBe("not_found");
    expect(seen).toHaveLength(0);
  });

  it("tells signed out, not found, another account and failure apart", async () => {
    expect(await call(reply({ error: "unauthorized" }, 401))).toBe("signed_out");
    expect(await call(reply({ error: "not_found" }, 404))).toBe("not_found");
    expect(await call(reply({ error: "account_changed" }, 409))).toBe("account_changed");
    // Another 409 is only a failure.
    expect(await call(reply({ error: "something_else" }, 409))).toBe("failed");
    expect(await call(reply("<html>", 409))).toBe("failed");
    expect(await call(reply({ error: "server_error" }, 500))).toBe("failed");
    expect(await call(reply("<html>not json", 200))).toBe("failed");
    expect(await call(reply("null", 200))).toBe("failed");
    expect(
      await call(async () => {
        throw new TypeError("offline");
      }),
    ).toBe("failed");
  });

  it("keeps nothing of a reply that is for another account, or for none", async () => {
    expect(await call(reply({ ...good, owner: OTHER }))).toBe("account_changed");
    expect(await call(reply({ ...good, owner: undefined }))).toBe("account_changed");
  });
});

describe("fetchItem", () => {
  it("refuses an item other than the one asked for", async () => {
    expect(await fetchItem(reply({ item: sent({ id: OTHER }), owner: USER }), ID, STORAGE, USER)).toBe("failed");
  });

  it("returns the item field by field, dropping anything else in the reply", async () => {
    const item = await fetchItem(reply({ item: sent({ extra: "x", file_path: "p", image: { url: SIGNED, path: "p" } }), owner: USER }), ID, STORAGE, USER);
    expect(item).toEqual(sent({ image: { url: SIGNED } }));
  });
});

describe("toDetail", () => {
  it.each([
    ["no id", { id: undefined }],
    ["an id that is not a UUID", { id: "x" }],
    ["an unknown kind", { kind: "video" }],
    ["an unknown status", { status: "uploading" }],
    ["a time in another form", { createdAt: "yesterday" }],
    ["a title that is not text", { title: { __html: "<b>" } }],
    ["a note that is not text", { note: 7 }],
    ["an address that is not text", { url: ["https://example.com"] }],
    ["tags that are not a list", { tags: "a,b" }],
    ["a tag that is not text", { tags: ["a", { b: 1 }] }],
    ["text of the wrong shape", { text: "all of it" }],
    ["text with no start", { text: { more: true } }],
    ["a flag that is not a flag", { skipAi: "no" }],
    ["a token label that is not text", { tokenLabel: 1 }],
    ["a picture that is not an object", { image: SIGNED }],
  ])("refuses a reply with %s", (_what, change) => {
    expect(toDetail(sent(change), STORAGE)).toBeNull();
  });

  it("refuses what is not an object", () => {
    for (const value of [null, undefined, "x", 7, []]) expect(toDetail(value, STORAGE)).toBeNull();
  });

  it.each(["https://evil.example/x.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "/relative", 7, null])("keeps no picture link that is not this app's storage: %s", (url) => {
    expect(toDetail(sent({ kind: "image", image: { url } }), STORAGE)?.image).toEqual({ url: null });
  });
});

describe("fetchImageLink", () => {
  it.each(["https://evil.example/x.png?token=t", "javascript:alert(1)", "data:image/png;base64,AAAA", "", 7])("accepts only a link to this app's storage: %s", async (url) => {
    expect(await fetchImageLink(reply({ url, owner: USER }), ID, STORAGE, USER)).toBe("failed");
  });
});

describe("fetchText", () => {
  it("fails on a reply with no text", async () => {
    expect(await fetchText(reply({ text: null, owner: USER }), ID, USER)).toBe("failed");
    expect(await fetchText(reply({ owner: USER }), ID, USER)).toBe("failed");
  });
});
