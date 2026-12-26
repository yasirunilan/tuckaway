import { describe, expect, it } from "vitest";

import { analyzeItem, checkImage, correctItem, deleteItem, fetchItem, fetchText, isOverAllowance, isRefusal, isSlowed, retryItem, toDetail, type Fetcher } from "./detail-client";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ROUTE = `/api/items/${ID}/image`;
const SIGNED = "http://127.0.0.1:54321/storage/v1/object/sign/items/u/i.png?token=t";

const sent = (change: Record<string, unknown> = {}) => ({
  id: ID,
  kind: "link",
  status: "ready",
  readFailure: null,
  createdAt: "2026-11-12T14:05:09.000000Z",
  skipAi: false,
  title: "T",
  sharedTitle: null,
  titleChanged: false,
  tagsChanged: false,
  url: "https://example.com/",
  finalUrl: null,
  note: null,
  summary: null,
  tags: ["a"],
  text: { start: "x", more: false },
  tokenLabel: null,
  image: null,
  unreadable: false,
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
  ["fetchItem", "GET", `/api/items/${ID}`, (fetcher: Fetcher, id = ID) => fetchItem(fetcher, id, USER), { item: sent(), owner: USER }],
  ["fetchText", "GET", `/api/items/${ID}/text`, (fetcher: Fetcher, id = ID) => fetchText(fetcher, id, USER), { text: "whole", owner: USER }],
  ["retryItem", "POST", `/api/items/${ID}/retry`, (fetcher: Fetcher, id = ID) => retryItem(fetcher, id, USER), { result: "queued", owner: USER }],
  ["analyzeItem", "POST", `/api/items/${ID}/analyze`, (fetcher: Fetcher, id = ID) => analyzeItem(fetcher, id, USER), { result: "queued", owner: USER }],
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
    expect(await fetchItem(reply({ item: sent({ id: OTHER }), owner: USER }), ID, USER)).toBe("failed");
  });

  it("keeps nothing of an item that can't be read, whatever the reply holds (USE-136)", async () => {
    const carried = sent({ unreadable: true, title: "made-up", sharedTitle: "made-up", titleChanged: true, tagsChanged: true, note: "made-up", summary: "made-up", tags: ["made-up"], text: { start: "made-up", more: true }, finalUrl: "https://made-up.example/", tokenLabel: "made-up", image: { url: ROUTE } });
    const item = await fetchItem(reply({ item: carried, owner: USER }), ID, USER);
    expect(item).toEqual({ ...sent(), title: null, url: null, tags: [], text: null, unreadable: true });
    expect(JSON.stringify(item)).not.toContain("made-up");
  });

  it("returns the item field by field, dropping anything else in the reply", async () => {
    const item = await fetchItem(reply({ item: sent({ extra: "x", file_path: "p", image: { url: ROUTE, path: "p" } }), owner: USER }), ID, USER);
    expect(item).toEqual(sent({ image: { url: ROUTE } }));
  });
});

describe("toDetail", () => {
  it.each([
    ["no id", { id: undefined }],
    ["an id that is not a UUID", { id: "x" }],
    ["an unknown kind", { kind: "video" }],
    ["an unknown status", { status: "uploading" }],
    // USE-172: the statuses that exist only in the browser never come from the server.
    ["a status only the browser has", { status: "saving" }],
    ["a status only the browser has", { status: "not_saved" }],
    ["a time in another form", { createdAt: "yesterday" }],
    ["a title that is not text", { title: { __html: "<b>" } }],
    ["a note that is not text", { note: 7 }],
    ["an address that is not text", { url: ["https://example.com"] }],
    ["an address it led to that is not text", { finalUrl: { href: "https://example.com" } }],
    ["no address it led to", { finalUrl: undefined }],
    ["tags that are not a list", { tags: "a,b" }],
    ["a tag that is not text", { tags: ["a", { b: 1 }] }],
    ["text of the wrong shape", { text: "all of it" }],
    ["text with no start", { text: { more: true } }],
    ["a flag that is not a flag", { skipAi: "no" }],
    ["a token label that is not text", { tokenLabel: 1 }],
    ["a picture that is not an object", { image: SIGNED }],
    ["a shared title that is not text", { sharedTitle: { __html: "<b>" } }],
  ])("refuses a reply with %s", (_what, change) => {
    expect(toDetail(sent(change))).toBeNull();
  });

  it("takes a link's shared title as text, and none from a server before USE-209 or for a note", () => {
    expect(toDetail(sent({ title: null, sharedTitle: "A shared page" }))).toMatchObject({ title: null, sharedTitle: "A shared page" });
    expect(toDetail(sent({ sharedTitle: undefined }))).toMatchObject({ sharedTitle: null });
    expect(toDetail(sent({ kind: "note", sharedTitle: "A shared page" }))).toMatchObject({ sharedTitle: null });
  });

  it("refuses what is not an object", () => {
    for (const value of [null, undefined, "x", 7, []]) expect(toDetail(value)).toBeNull();
  });

  // USE-207: why a failed item couldn't be read.
  it.each(["refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"])("keeps the value %s", (value) => {
    expect(toDetail(sent({ status: "failed", readFailure: value }))?.readFailure).toBe(value);
    expect(toDetail(sent({ status: "failed", readFailure: value, unreadable: true }))?.readFailure).toBe(value);
  });

  // Lenient on purpose: with push-first deploys a later value must not stop
  // the page. It shows the general words and Try again, and the database decides.
  it.each([
    ["none at all, from a server before USE-207", undefined],
    ["a value this page does not know", "made_up_value"],
    ["a code", "http_refused"],
    ["a number", 403],
    ["an object", { value: "refused" }],
  ])("reads %s as none, and never refuses the reply for it", (_what, value) => {
    const item = toDetail(sent({ status: "failed", readFailure: value }));
    expect(item).not.toBeNull();
    expect(item?.readFailure).toBeNull();
    expect(item?.status).toBe("failed");
  });

  it.each([
    "https://evil.example/x.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "/relative",
    SIGNED,
    `/api/items/${OTHER}/image`,
    `${ROUTE}?size=big`,
    `https://tuckaway.example${ROUTE}`,
    7,
    null,
  ])("keeps no picture address but the item's own image route (USE-130): %s", (url) => {
    expect(toDetail(sent({ kind: "image", image: { url } }))?.image).toEqual({ url: null });
  });

  it("keeps the item's own image route", () => {
    expect(toDetail(sent({ kind: "image", image: { url: ROUTE } }))?.image).toEqual({ url: ROUTE });
  });
});

describe("checkImage (USE-130)", () => {
  it("asks the item's image route once, naming the page's account, for a fresh answer, and keeps the picture's bytes so they are not fetched again", async () => {
    const seen: Seen = [];
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const fetcher: Fetcher = async (input, init) => {
      seen.push({ input, init });
      return new Response(bytes, { status: 200, headers: { "content-type": "image/png" } });
    };
    const result = await checkImage(fetcher, ID, USER);
    if (typeof result !== "object" || !("picture" in result)) throw new Error(`no picture: ${JSON.stringify(result)}`);
    expect(result.picture.type).toBe("image/png");
    expect(new Uint8Array(await result.picture.arrayBuffer())).toEqual(bytes);
    expect(seen).toHaveLength(1);
    expect(seen[0].input).toBe(ROUTE);
    expect(seen[0].init.method).toBe("GET");
    expect(seen[0].init.cache).toBe("no-store");
    expect(new Headers(seen[0].init.headers).get("x-tuckaway-account")).toBe(USER);
  });

  it.each([
    ["no type", null],
    ["a page", "text/html"],
    ["JSON", "application/json"],
    ["an SVG", "image/svg+xml"],
  ])("keeps no bytes sent as %s, and lets them go", async (_what, type) => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    const fetcher: Fetcher = async () => new Response(body, { status: 200, headers: type ? { "content-type": type } : {} });
    expect(await checkImage(fetcher, ID, USER)).toBe("failed");
    expect(cancelled).toBe(true);
  });

  it("keeps no empty picture", async () => {
    expect(await checkImage(async () => new Response(new Uint8Array(0), { status: 200, headers: { "content-type": "image/png" } }), ID, USER)).toBe("failed");
  });

  it("tells signed out, not found, another account, the limits and failure apart", async () => {
    expect(await checkImage(reply({ error: "unauthorized" }, 401), ID, USER)).toBe("signed_out");
    expect(await checkImage(reply({ error: "not_found" }, 404), ID, USER)).toBe("not_found");
    // USE-140: the picture's file won't open, so the item can't be read.
    expect(await checkImage(reply({ error: "unreadable", message: "This image can't be read." }, 404), ID, USER)).toBe("unreadable");
    expect(await checkImage(async () => new Response("not json", { status: 404 }), ID, USER)).toBe("not_found");
    expect(await checkImage(reply({ error: "account_changed" }, 409), ID, USER)).toBe("account_changed");
    expect(await checkImage(reply({ error: "something_else" }, 409), ID, USER)).toBe("failed");
    expect(await checkImage(reply({ error: "server_error" }, 500), ID, USER)).toBe("failed");
    expect(await checkImage(reply({ error: "forbidden_origin" }, 403), ID, USER)).toBe("failed");
    const slowed = async () => Response.json({ error: "slow_down", message: "m", retryAfter: 30 }, { status: 429, headers: { "retry-after": "30" } });
    expect(await checkImage(slowed, ID, USER)).toMatchObject({ slowDown: { retryAfter: 30, forTheDay: false } });
    expect(
      await checkImage(async () => {
        throw new TypeError("offline");
      }, ID, USER),
    ).toBe("failed");
  });

  // USE-166: the account's image allowance for the month is reached. Not a request limit.
  it("tells the image allowance apart from the request limits, with when it starts again", async () => {
    const body = { error: "data_budget", message: "This account's image allowance for this month is reached.", resetsAt: "2027-01-24T00:00:00Z" };
    const result = await checkImage(async () => Response.json(body, { status: 429, headers: { "retry-after": "86400" } }), ID, USER);
    expect(result).toEqual({ allowanceResetsAt: "2027-01-24T00:00:00.000Z" });
    expect(isOverAllowance(result)).toBe(true);
    expect(isSlowed(result)).toBe(false);
    // A 429 that says neither, or names no usable time, is no usable answer.
    expect(await checkImage(reply({ error: "data_budget", resetsAt: "soon" }, 429), ID, USER)).toBe("failed");
    expect(await checkImage(reply({ error: "data_budget" }, 429), ID, USER)).toBe("failed");
    expect(await checkImage(reply({ error: "something_else" }, 429), ID, USER)).toBe("failed");
    expect(await checkImage(async () => new Response("not json", { status: 429 }), ID, USER)).toBe("failed");
    // The allowance's body at another status is not the allowance.
    expect(await checkImage(reply(body, 500), ID, USER)).toBe("failed");
  });

  it.each(["", "NOT-AN-ID", ID.toUpperCase(), `${ID}/../x`, "../session"])("never builds an address from an id that is not a UUID: %s", async (id) => {
    const seen: Seen = [];
    expect(await checkImage(reply({}, 200, seen), id, USER)).toBe("not_found");
    expect(seen).toHaveLength(0);
  });
});

describe("fetchText", () => {
  it("fails on a reply with no text", async () => {
    expect(await fetchText(reply({ text: null, owner: USER }), ID, USER)).toBe("failed");
    expect(await fetchText(reply({ owner: USER }), ID, USER)).toBe("failed");
  });
});

describe("deleteItem", () => {
  it("is one DELETE of an empty object to the item's own address, naming the page's account", async () => {
    const seen: Seen = [];
    expect(await deleteItem(reply({ result: "deleted", owner: USER }, 200, seen), ID, USER)).toBe("deleted");
    expect(seen).toHaveLength(1);
    expect(seen[0].input).toBe(`/api/items/${ID}`);
    expect(seen[0].init.method).toBe("DELETE");
    expect(seen[0].init.body).toBe("{}");
    expect(seen[0].init.cache).toBe("no-store");
    expect(new Headers(seen[0].init.headers).get("x-tuckaway-account")).toBe(USER);
    expect(new Headers(seen[0].init.headers).get("content-type")).toBe("application/json");
  });

  it("reads an item already gone as deleted: the page carries its account, so not found is never another account's", async () => {
    expect(await deleteItem(reply({ error: "not_found" }, 404), ID, USER)).toBe("deleted");
  });

  it("tells an account change, a signed-out session, a server error and no usable answer apart", async () => {
    expect(await deleteItem(reply({ error: "account_changed" }, 409), ID, USER)).toBe("account_changed");
    expect(await deleteItem(reply({ error: "unauthorized" }, 401), ID, USER)).toBe("signed_out");
    expect(await deleteItem(reply({ error: "server_error" }, 500), ID, USER)).toBe("server_error");
    expect(await deleteItem(reply("<html>bad gateway</html>", 502), ID, USER)).toBe("server_error");
    expect(await deleteItem(reply({ error: "forbidden_origin" }, 403), ID, USER)).toBe("failed");
    expect(await deleteItem(reply({ error: "something" }, 409), ID, USER)).toBe("failed");
    expect(
      await deleteItem(
        async () => {
          throw new TypeError("offline");
        },
        ID,
        USER,
      ),
    ).toBe("failed");
  });

  it.each([{ result: "gone" }, { result: null }, {}])("fails on a reply that is not deleted: %j", async (body) => {
    expect(await deleteItem(reply({ ...body, owner: USER }), ID, USER)).toBe("failed");
  });

  it("keeps nothing of a reply for another account", async () => {
    expect(await deleteItem(reply({ result: "deleted", owner: OTHER }), ID, USER)).toBe("account_changed");
  });

  it.each(["", "NOT-AN-ID", `${ID}/../x`])("never builds an address from an id that is not a UUID, and sends nothing: %s", async (id) => {
    const seen: Seen = [];
    await deleteItem(reply({ result: "deleted", owner: USER }, 200, seen), id, USER);
    expect(seen).toHaveLength(0);
  });
});

// USE-61.
describe("analyzeItem", () => {
  it("says waiting for an item queued or waiting already, and changed for one that is ready without the mark or failed", async () => {
    expect(await analyzeItem(reply({ result: "queued", owner: USER }), ID, USER)).toBe("waiting");
    expect(await analyzeItem(reply({ result: "already_pending", owner: USER }), ID, USER)).toBe("waiting");
    expect(await analyzeItem(reply({ result: "ready", owner: USER }), ID, USER)).toBe("changed");
    expect(await analyzeItem(reply({ result: "failed", owner: USER }), ID, USER)).toBe("changed");
  });

  it("tells the three analyze refusals apart, by status and code together", async () => {
    expect(await analyzeItem(reply({ error: "setting_on" }, 409), ID, USER)).toBe("setting_on");
    expect(await analyzeItem(reply({ error: "busy" }, 409), ID, USER)).toBe("busy");
    expect(await analyzeItem(reply({ error: "analyze_limit" }, 429), ID, USER)).toBe("analyze_limit");
    expect(await analyzeItem(reply({ error: "account_changed" }, 409), ID, USER)).toBe("account_changed");
    // Retry's codes mean nothing here.
    expect(await analyzeItem(reply({ error: "not_retryable" }, 409), ID, USER)).toBe("failed");
    expect(await analyzeItem(reply({ error: "retry_limit" }, 429), ID, USER)).toBe("failed");
    expect(await analyzeItem(reply("<html>", 429), ID, USER)).toBe("failed");
    expect(await analyzeItem(reply({ error: "not_found" }, 404), ID, USER)).toBe("not_found");
    expect(await analyzeItem(reply({ error: "unauthorized" }, 401), ID, USER)).toBe("signed_out");
    // A server error is no usable answer: the page reads the item before it says "Couldn't start".
    expect(await analyzeItem(reply({ error: "server_error" }, 500), ID, USER)).toBe("failed");
  });

  it.each([{ result: "limit" }, { result: "not_found" }, { result: "setting_on" }, { result: "QUEUED" }, { result: null }, {}])("fails on a reply that is not one of the four answers: %j", async (body) => {
    expect(await analyzeItem(reply({ ...body, owner: USER }), ID, USER)).toBe("failed");
  });

  it("leaves the other item requests as they were: an analyze code is only a failure there", async () => {
    expect(await retryItem(reply({ error: "setting_on" }, 409), ID, USER)).toBe("setting_on");
    expect(await retryItem(reply({ error: "busy" }, 409), ID, USER)).toBe("failed");
    expect(await retryItem(reply({ error: "analyze_limit" }, 429), ID, USER)).toBe("failed");
    expect(await fetchItem(reply({ error: "busy" }, 409), ID, USER)).toBe("failed");
  });
});

describe("retryItem", () => {
  it("is one POST of an empty object to the item's retry address, naming the page's account", async () => {
    const seen: Seen = [];
    expect(await retryItem(reply({ result: "queued", owner: USER }, 200, seen), ID, USER)).toBe("waiting");
    expect(seen).toHaveLength(1);
    expect(seen[0].input).toBe(`/api/items/${ID}/retry`);
    expect(seen[0].init.method).toBe("POST");
    expect(seen[0].init.body).toBe("{}");
    expect(seen[0].init.cache).toBe("no-store");
    expect(new Headers(seen[0].init.headers).get("x-tuckaway-account")).toBe(USER);
    expect(new Headers(seen[0].init.headers).get("content-type")).toBe("application/json");
  });

  it("says waiting for a retry that started or was waiting already, and ready for an item that is ready", async () => {
    expect(await retryItem(reply({ result: "already_pending", owner: USER }), ID, USER)).toBe("waiting");
    expect(await retryItem(reply({ result: "ready", owner: USER }), ID, USER)).toBe("ready");
  });

  it("tells the two retry refusals apart, by status and code together", async () => {
    expect(await retryItem(reply({ error: "not_retryable" }, 409), ID, USER)).toBe("not_retryable");
    expect(await retryItem(reply({ error: "retry_limit" }, 429), ID, USER)).toBe("retry_limit");
    expect(await retryItem(reply({ error: "account_changed" }, 409), ID, USER)).toBe("account_changed");
    expect(await retryItem(reply({ error: "account_changed" }, 429), ID, USER)).toBe("failed");
    expect(await retryItem(reply({ error: "something_else" }, 429), ID, USER)).toBe("failed");
    expect(await retryItem(reply("<html>", 429), ID, USER)).toBe("failed");
    expect(await retryItem(reply({ error: "not_found" }, 404), ID, USER)).toBe("not_found");
    expect(await retryItem(reply({ error: "unauthorized" }, 401), ID, USER)).toBe("signed_out");
    expect(await retryItem(reply({ error: "server_error" }, 500), ID, USER)).toBe("failed");
  });

  it.each([{ result: "limit" }, { result: "not_found" }, { result: "QUEUED" }, { result: null }, {}])("fails on a reply that is not one of the three answers: %j", async (body) => {
    expect(await retryItem(reply({ ...body, owner: USER }), ID, USER)).toBe("failed");
  });

  it("keeps nothing of a reply for another account", async () => {
    expect(await retryItem(reply({ result: "queued", owner: OTHER }), ID, USER)).toBe("account_changed");
  });

  it.each(["", ID.toUpperCase(), `${ID}/../x`, "../session"])("never builds an address from an id that is not a UUID: %s", async (id) => {
    const seen: Seen = [];
    expect(await retryItem(reply({ result: "queued", owner: USER }, 200, seen), id, USER)).toBe("not_found");
    expect(seen).toHaveLength(0);
  });

  it("leaves the other item requests as they were: a retry code is only a failure there", async () => {
    expect(await fetchItem(reply({ error: "retry_limit" }, 429), ID, USER)).toBe("failed");
  });
});

describe("retryItem while the setting is on (USE-54)", () => {
  it("tells setting_on apart, and a server error is still a failure", async () => {
    expect(await retryItem(reply({ error: "setting_on" }, 409), ID, USER)).toBe("setting_on");
    expect(await retryItem(reply({ error: "setting_on" }, 500), ID, USER)).toBe("failed");
  });
});

describe("correctItem (USE-50)", () => {
  const change = { title: "New", tagsAdded: ["b"], tagsRemoved: ["a"] };
  const stored = sent({ title: "New", tags: ["b"], titleChanged: true, tagsChanged: true });

  /** Answers each request in turn; records them. */
  function answers(...replies: (Response | "throws")[]): { fetcher: Fetcher; seen: Seen } {
    const seen: Seen = [];
    const fetcher: Fetcher = async (input, init) => {
      seen.push({ input, init });
      const next = replies.shift() ?? new Response("", { status: 500 });
      if (next === "throws") throw new TypeError("network");
      return next;
    };
    return { fetcher, seen };
  }

  it("is one PATCH of the change to the item's own address, naming the page's account", async () => {
    const { fetcher, seen } = answers(Response.json({ result: "saved", item: stored, owner: USER }));
    expect(await correctItem(fetcher, ID, USER, change)).toMatchObject({ result: "saved", item: { title: "New", tags: ["b"] } });
    expect(seen).toHaveLength(1);
    expect(seen[0].input).toBe(`/api/items/${ID}`);
    expect(seen[0].init.method).toBe("PATCH");
    expect(JSON.parse(String(seen[0].init.body))).toEqual(change);
    expect(new Headers(seen[0].init.headers).get("x-tuckaway-account")).toBe(USER);
    expect(new Headers(seen[0].init.headers).get("content-type")).toBe("application/json");
  });

  it("after no usable answer or a server error, reads the item once and reports a change already stored as saved", async () => {
    for (const first of ["throws" as const, new Response("", { status: 502 }), Response.json({ error: "server_error" }, { status: 500 })]) {
      const { fetcher, seen } = answers(first, Response.json({ item: stored, owner: USER }));
      expect(await correctItem(fetcher, ID, USER, change)).toMatchObject({ result: "saved", item: { title: "New" } });
      expect(seen.map((request) => request.init.method)).toEqual(["PATCH", "GET"]);
    }
  });

  it("keeps the save's own words when the read does not find the change, or fails", async () => {
    const old = sent({ title: "Old", tags: ["a"] });
    const lost = answers("throws", Response.json({ item: old, owner: USER }));
    expect(await correctItem(lost.fetcher, ID, USER, change)).toMatchObject({ result: "failed", item: { title: "Old" } });
    const broken = answers(Response.json({}, { status: 500 }), "throws");
    expect(await correctItem(broken.fetcher, ID, USER, change)).toEqual({ result: "server_error", item: null });
    // The read's own refusal is never shown.
    const ended = answers(Response.json({}, { status: 500 }), new Response("", { status: 401 }));
    expect(await correctItem(ended.fetcher, ID, USER, change)).toEqual({ result: "server_error", item: null });
  });

  it("reads the item again after a refusal, and never calls a refusal saved", async () => {
    for (const status of [400, 403, 413, 415]) {
      const { fetcher, seen } = answers(Response.json({ error: "invalid_correction" }, { status }), Response.json({ item: stored, owner: USER }));
      expect(await correctItem(fetcher, ID, USER, change)).toMatchObject({ result: "refused", item: { title: "New" } });
      expect(seen).toHaveLength(2);
    }
  });

  it("tells signed out, another account and not found apart, and reads nothing after them", async () => {
    const cases: [Response, string][] = [
      [new Response("", { status: 401 }), "signed_out"],
      [Response.json({ error: "account_changed" }, { status: 409 }), "account_changed"],
      [Response.json({ error: "not_found" }, { status: 404 }), "not_found"],
      [Response.json({ result: "saved", item: stored, owner: OTHER }), "account_changed"],
    ];
    for (const [response, result] of cases) {
      const { fetcher, seen } = answers(response);
      expect(await correctItem(fetcher, ID, USER, change)).toEqual({ result });
      expect(seen).toHaveLength(1);
    }
  });

  it("never builds an address from an id that is not a UUID", async () => {
    const { fetcher, seen } = answers();
    expect(await correctItem(fetcher, `${ID}/../x`, USER, change)).toEqual({ result: "not_found" });
    expect(seen).toEqual([]);
  });
});

describe("the item page's data turned away for the account's request limits (USE-116)", () => {
  const slowReply = (wait: number) => async () => Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } });

  it.each([
    ["fetchItem", (fetcher: Fetcher) => fetchItem(fetcher, ID, USER)],
    ["fetchText", (fetcher: Fetcher) => fetchText(fetcher, ID, USER)],
    ["checkImage", (fetcher: Fetcher) => checkImage(fetcher, ID, USER)],
  ] as const)("%s brings back the wait", async (_name, call) => {
    const minute = await call(slowReply(30));
    expect(isSlowed(minute)).toBe(true);
    expect(minute).toMatchObject({ slowDown: { retryAfter: 30, forTheDay: false } });
    expect(await call(slowReply(4000))).toMatchObject({ slowDown: { forTheDay: true } });
  });

  it.each([
    ["retryItem", (fetcher: Fetcher) => retryItem(fetcher, ID, USER)],
    ["analyzeItem", (fetcher: Fetcher) => analyzeItem(fetcher, ID, USER)],
  ] as const)("%s, which is not counted, reads one as no usable answer", async (_name, call) => {
    expect(await call(slowReply(30))).toBe("failed");
  });
});
