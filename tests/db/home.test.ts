import { AsyncLocalStorage } from "node:async_hooks";

import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";
import { WEBP_SAMPLE } from "@/lib/worker/enrichers/image-samples";

import { admin, anon, createUserWithData, deleteUser, sealedContent, sealedItem, withImageReadKey, type TestUser } from "./helpers";
import { SEALED_LABEL, sealSmallImage } from "./sealed-files";

// The home list, read the way the app reads it: the real route handler behind
// the real proxy, and the page's own loader, with real session cookies against
// the local database and storage. The stand-ins are the two things Next.js
// provides only inside a running server: the cookie store, and the request
// scope that `connection()` waits for.
type Jar = Map<string, string>;
const jars = vi.hoisted(() => ({ current: undefined as unknown as AsyncLocalStorage<Map<string, string>> }));
jars.current = new AsyncLocalStorage<Jar>();

vi.mock("next/headers", () => ({
  cookies: async () => {
    const jar = jars.current.getStore() ?? new Map<string, string>();
    return {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => void (value ? jar.set(name, value) : jar.delete(name)),
    };
  },
}));

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const local = inject("supabase");
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
// The list must work with no service key in reach. If a module on this path
// asked for one, these tests would fail here rather than quietly pass.
delete process.env.SUPABASE_SECRET_KEY;

const { proxy } = await import("@/proxy");
const { GET: itemsRoute } = await import("@/app/api/items/route");
const { GET: sessionRoute } = await import("@/app/api/session/route");
const { GET: imageRoute } = await import("@/app/api/items/[id]/image/route");
const { POST: captureRoute } = await import("@/app/api/capture/route");
const { POST: uploadRoute } = await import("@/app/api/capture/upload/route");
const { loadFirstPage } = await import("@/lib/items/deps");
const { listItems, PAGE_SIZE } = await import("@/lib/items/list");
const { decodeCursor, encodeCursor, toCursorTime } = await import("@/lib/items/cursor");
const { ItemList } = await import("@/app/(app)/item-list");
const { SaveProvider } = await import("@/app/(app)/save-provider");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const EXTRA = 37;
const HOSTILE_TITLE = '<script>alert("home")</script><img src=x onerror=alert(1)>';

type User = TestUser & { jar: Jar; ids: string[] };
type Page = { items: { id: string; title: string; kind: string; thumbUrl: string | null; createdAt: string }[]; nextCursor: string | null };

// User A is the attacker in the cross-account tests. User B is the victim.
let a: User;
let b: User;

function clientWithJar(jar: Jar) {
  return createServerClient(local.url, local.anonKey, {
    cookieOptions,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
}

/** Sign an existing user in with an emailed-code session, as the app does, and keep the cookies. */
async function signIn(user: TestUser): Promise<Jar> {
  const account = await admin.auth.admin.getUserById(user.id);
  const email = account.data.user?.email;
  if (!email) throw new Error("sign in: the test user has no email");
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const code = link.data.properties?.email_otp;
  if (!code) throw new Error(`sign in: ${link.error?.message}`);
  const jar: Jar = new Map();
  const { error } = await clientWithJar(jar).auth.verifyOtp({ email, token: code, type: "email" });
  if (error || jar.size === 0) throw new Error(`sign in: ${error?.message ?? "no session cookie"}`);
  return jar;
}

/**
 * Give a user enough items for more than one page. They are marked "don't
 * analyze" so that no job is queued: the local stack is shared, and a worker
 * test elsewhere claims whatever is waiting. Three share one moment, placed
 * across the first page break, so paging has to break the tie by id.
 */
async function seed(name: string): Promise<User> {
  const user = await createUserWithData(name);
  const base = Date.now() - 60 * 60_000;
  // Sealed with the account's key, as the app saves them (USE-143).
  const rows = await Promise.all(
    Array.from({ length: EXTRA }, (_unused, n) =>
      sealedItem({
        user_id: user.id,
        kind: "note",
        user_note: `${name} note ${n}`,
        skip_ai: true,
        created_at: new Date(base - (n >= 26 && n <= 28 ? 27 : n) * 60_000).toISOString(),
      }),
    ),
  );
  const inserted = await admin.from("items").insert(rows).select("id");
  if (inserted.error) throw new Error(`seed: ${inserted.error.message}`);
  const all = await admin.from("items").select("id").eq("user_id", user.id).order("created_at", { ascending: false }).order("id", { ascending: false });
  if (all.error) throw new Error(`seed: ${all.error.message}`);
  return { ...user, jar: await signIn(user), ids: all.data.map((row) => row.id) };
}

type GetOptions = { skipProxy?: boolean; headers?: Record<string, string> };

/** One request the way the app receives it: through the proxy, then the route handler. */
async function get(user: User | null, query = "", options: GetOptions = {}): Promise<Response> {
  const jar = user?.jar ?? new Map<string, string>();
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", ...options.headers });
  if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
  const request = new NextRequest(`${SITE}/api/items${query}`, { method: "GET", headers });
  if (!options.skipProxy) {
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return gate;
  }
  return jars.current.run(jar, () => itemsRoute(request));
}

async function page(user: User, cursor?: string | null): Promise<Page> {
  const response = await get(user, cursor ? `?cursor=${encodeURIComponent(cursor)}` : "");
  expect(response.status).toBe(200);
  return (await response.json()) as Page;
}

async function everyPage(user: User): Promise<Page["items"][]> {
  const pages: Page["items"][] = [];
  let cursor: string | null | undefined;
  do {
    const next = await page(user, cursor);
    pages.push(next.items);
    cursor = next.nextCursor;
    if (pages.length > 10) throw new Error("paging does not end");
  } while (cursor);
  return pages;
}

function expectNothingOf(victim: User, text: string) {
  expect(text).not.toContain(victim.id);
  for (const id of victim.ids) expect(text).not.toContain(id);
  expect(text).not.toContain("bob");
}

beforeAll(async () => {
  a = await seed("alice");
  b = await seed("bob");
  // Enrichment output is written by a model or taken from a page: untrusted.
  const hostile = await admin.from("item_content").update(await sealedContent({ title: HOSTILE_TITLE }, { userId: a.id, itemId: a.itemId })).eq("item_id", a.itemId);
  if (hostile.error) throw new Error(`seed: ${hostile.error.message}`);
});

afterAll(async () => {
  // Deleting a user takes their items, content and jobs with it.
  await deleteUser(a);
  await deleteUser(b);
});

describe("the first page of home", () => {
  it("holds the signed-in user's newest items, newest first, and nothing of anyone else's", async () => {
    const { page: first, loadedAt, owner } = await jars.current.run(a.jar, () => loadFirstPage());
    if (!first) throw new Error("the first page could not be read");
    // The key the browser holds its rows under is the session's own user.
    expect(owner).toBe(a.id);
    expect(first.items.map((item) => item.id)).toEqual(a.ids.slice(0, PAGE_SIZE));
    expect(first.items).toHaveLength(PAGE_SIZE);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(Math.abs(loadedAt - Date.now())).toBeLessThan(60_000);
    expectNothingOf(b, JSON.stringify(first));
  });

  it("shows each user their own, so the test above cannot pass on an empty list", async () => {
    const { page: first, owner } = await jars.current.run(b.jar, () => loadFirstPage());
    if (!first) throw new Error("the first page could not be read");
    expect(owner).toBe(b.id);
    expect(first.items.map((item) => item.id)).toEqual(b.ids.slice(0, PAGE_SIZE));
    expect(JSON.stringify(first)).toContain("bob note 0");
    expect(JSON.stringify(first)).not.toContain("alice");
  });

  it("sends a signed-out visitor to sign-in before reading anything", async () => {
    await expect(loadFirstPage()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;.*\/sign-in;/) });
  });
});

describe("GET /api/items", () => {
  it("pages through everything the user has, in order, once each", async () => {
    const pages = await everyPage(a);
    expect(pages.map((items) => items.length)).toEqual([PAGE_SIZE, a.ids.length - PAGE_SIZE]);
    expect(pages.flat().map((item) => item.id)).toEqual(a.ids);
    expect(a.ids).toHaveLength(EXTRA + 2);
    expectNothingOf(b, JSON.stringify(pages));
  });

  it("orders items saved at the same moment by id, across a page break", async () => {
    const [first, second] = await everyPage(a);
    const tied = [...first.slice(-2), second[0]];
    expect(new Set(tied.map((item) => item.createdAt)).size).toBe(1);
    expect(tied.map((item) => item.id)).toEqual([...tied.map((item) => item.id)].sort().reverse());
  });

  it("gives another user's cursor no power: it only picks a starting time", async () => {
    const victims = await admin.from("items").select("id, created_at").eq("id", b.ids[5]).single();
    if (victims.error) throw new Error(victims.error.message);
    const stolen = encodeCursor({ createdAt: toCursorTime(victims.data.created_at) ?? "", id: victims.data.id });
    expect(decodeCursor(stolen)).not.toBeNull();
    const result = await page(a, stolen);
    expect(result.items.length).toBeGreaterThan(0);
    for (const item of result.items) expect(a.ids).toContain(item.id);
    expectNothingOf(b, JSON.stringify(result));

    // And B's own cursor, replayed by A, as B's client would send it.
    const own = (await page(b)).nextCursor;
    const replayed = await page(a, own);
    for (const item of replayed.items) expect(a.ids).toContain(item.id);
    expectNothingOf(b, JSON.stringify(replayed));
  });

  it.each([
    ["names another user", () => `?user_id=${b.id}`],
    ["names another user in the database API's syntax", () => `?user_id=eq.${b.id}`],
    ["names another user's item", () => `?id=${b.itemId}`],
    ["asks for other columns", () => "?select=*"],
    ["carries a filter in the cursor", () => `?cursor=${encodeURIComponent(`2026-12-05T09:00:00.000000Z~${b.itemId}),user_id.eq.${b.id}`)}`],
    ["carries a short filter in the cursor", () => `?cursor=${encodeURIComponent("2099-01-01T00:00:00.000000Z~0),id.not.is.null")}`],
    ["widens the cursor's filter", () => `?cursor=${encodeURIComponent(`2099-01-01T00:00:00.000000Z",user_id.neq."${a.id}~${b.itemId}`)}`],
  ])("refuses a request that %s, with nothing of that user in the reply", async (_what, query) => {
    const response = await get(a, query());
    expect(response.status).toBe(400);
    const text = await response.text();
    // A fixed message: it quotes nothing from the request and holds no item.
    expect(text).not.toContain("note");
    expectNothingOf(b, text);
  });

  it("answers a signed-out request 401 with no item data, at the proxy and at the handler", async () => {
    for (const options of [{}, { skipProxy: true }]) {
      const response = await get(null, "", options);
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: "unauthorized", message: "Sign in first." });
      expect(text).not.toContain("alice");
      expectNothingOf(b, text);
    }
  });

  it("answers a forged or garbled session cookie 401", async () => {
    const forged = { ...a, jar: new Map([...a.jar].map(([name, value]) => [name, `${value.slice(0, -6)}AAAAAA`])) };
    const response = await get(forged, "", { skipProxy: true });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("alice");
  });

  it("is never cached", async () => {
    expect((await get(a)).headers.get("cache-control")).toBe("private, no-store");
  });

  it("hands out cursors in one form only, and reads them back", async () => {
    const first = await page(a);
    expect(first.nextCursor).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z~[0-9a-f-]{36}$/);
    expect(decodeCursor(first.nextCursor)).not.toBeNull();
    expect((await get(a, `?cursor=${encodeURIComponent(first.nextCursor ?? "")}`)).status).toBe(200);
  });

  // Against the real database, which is what answered these with an error
  // before: each fits a loose timestamp pattern and none is a time it accepts.
  it.each([
    "0000-01-01T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-04-31T13:00:00Z",
    "2027-02-29T13:00:00Z",
    "2026-12-05T13:00:00+23:59",
    "2026-12-05T13:00:00-16:00",
    "0000-01-01T00:00:00.000000Z",
    "2026-02-30T00:00:00.000000Z",
    "2026-04-31T13:00:00.000000Z",
    "2027-02-29T13:00:00.000000Z",
    "2026-12-05T24:00:00.000000Z",
    "2026-12-05T13:00:60.000000Z",
  ])("answers 400, not 500, for a cursor with the impossible time %s", async (time) => {
    const response = await get(a, `?cursor=${encodeURIComponent(`${time}~00000000-0000-4000-8000-000000000000`)}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_cursor" });
  });

  it.each(["1970-01-01T00:00:00.000000Z", "2028-02-29T23:59:59.999999Z", "2999-12-31T23:59:59.999999Z"])(
    "reads a page for the edge of what a cursor may hold: %s",
    async (time) => {
      const response = await get(a, `?cursor=${encodeURIComponent(`${time}~00000000-0000-4000-8000-000000000000`)}`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as Page;
      for (const item of body.items) expect(a.ids).toContain(item.id);
      // A time after every item starts at the top; one before them all has nothing left.
      expect(body.items.length > 0).toBe(!time.startsWith("1970"));
    },
  );
});

describe("the list query itself", () => {
  it("returns nothing when asked for another user's id with the caller's own session", async () => {
    // The user id is never taken from a request. If it ever were, the
    // database's own rule would still answer with no rows.
    const result = await listItems(a.client, b.id, null);
    expect(result).toEqual({ items: [], nextCursor: null });
    const own = await listItems(a.client, a.id, null);
    expect(own.items).toHaveLength(PAGE_SIZE);
  });

  // The second line behind `decodeCursor`: values the database itself will
  // not read are told apart from a database that is failing.
  it.each(["2026-02-30T00:00:00.000000Z", "0000-01-01T00:00:00.000000Z", "2026-12-05T13:00:00+23:59"])(
    "reports a cursor time the database refuses as the cursor's fault: %s",
    async (createdAt) => {
      await expect(listItems(a.client, a.id, { createdAt, id: a.itemId })).rejects.toThrow("items cursor refused");
    },
  );

  it("returns nothing to a client with no session", async () => {
    await expect(listItems(anon, a.id, null)).rejects.toThrow("items backend failed");
  });
});

describe("thumbnails", () => {
  // Since USE-115 a row asks only for its item's small copy, and has no
  // address at all while there is none: never the original's.
  it("come as the image's own small copy's route in the app, which loads with the owner's session only (USE-130, USE-115)", async () => {
    const before = (await everyPage(a)).flat().find((item) => item.id === a.imageItemId);
    expect(before?.kind).toBe("image");
    expect(before!.thumbUrl).toBeNull();
    // A small copy, stored and attached with a's own session, as the endpoint does.
    const smallPath = `${a.id}/${a.imageItemId}.small.webp`;
    const stored = await a.client.storage.from("items").upload(smallPath, await sealSmallImage(a.id, a.imageItemId, WEBP_SAMPLE), { contentType: SEALED_LABEL });
    expect(stored.error).toBeNull();
    expect((await a.client.rpc("attach_small_image", { p_item_id: a.imageItemId, p_extension: "webp" })).data).toBe("attached");

    const pages = await everyPage(a);
    const image = pages.flat().find((item) => item.id === a.imageItemId);
    expect(image!.thumbUrl).toBe(`/api/items/${a.imageItemId}/image?size=small`);
    expect(JSON.stringify(pages)).not.toMatch(/storage\/v1|token=|\.small\./);

    const ask = (user: User | null) =>
      withImageReadKey(() =>
        jars.current.run(user?.jar ?? new Map(), () =>
          imageRoute(new NextRequest(`${SITE}${image!.thumbUrl}`, { headers: { host: HOST, "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" } }), {
            params: Promise.resolve({ id: a.imageItemId }),
          }),
        ),
      );
    // Plain bytes stored round the app under the sealed label (threats 217 and 251) can't be read.
    const plain = await admin.storage.from("items").update(smallPath, WEBP_SAMPLE, { contentType: SEALED_LABEL });
    expect(plain.error).toBeNull();
    expect((await ask(a)).status).toBe(404);
    // Stored sealed, as the app stores it, it loads.
    const sealed = await admin.storage.from("items").update(smallPath, await sealSmallImage(a.id, a.imageItemId, WEBP_SAMPLE), { contentType: SEALED_LABEL });
    expect(sealed.error).toBeNull();
    const loaded = await ask(a);
    expect(loaded.status).toBe(200);
    expect(loaded.headers.get("content-type")).toBe("image/webp");
    expect(Buffer.from(await loaded.arrayBuffer()).equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
    // The session is what opens the file: without it, or with another's, the address gives nothing.
    expect((await ask(null)).status).toBe(401);
    expect((await ask(b)).status).toBe(404);
  });

  it("are given only for images with a small copy, as that item's own route, and never point into another user's folder", async () => {
    const items = (await everyPage(a)).flat();
    const { data: rows, error } = await admin.from("items").select("id, small_file_path").eq("user_id", a.id);
    expect(error).toBeNull();
    const small = new Map((rows ?? []).map((row) => [row.id as string, row.small_file_path as string | null]));
    expect(items.some((item) => item.kind === "image")).toBe(true);
    for (const item of items) {
      if (item.kind !== "image" || !small.get(item.id)) expect(item.thumbUrl).toBeNull();
      else expect(item.thumbUrl).toBe(`/api/items/${item.id}/image?size=small`);
    }
  });
});

describe("hostile content from enrichment", () => {
  it("reaches the browser as text and is drawn as text", async () => {
    const pages = await everyPage(a);
    const item = pages.flat().find((found) => found.id === a.itemId);
    expect(item?.title).toBe(HOSTILE_TITLE);

    const { page: first, owner } = await jars.current.run(a.jar, () => loadFirstPage());
    if (!first) throw new Error("the first page could not be read");
    const all = { items: [...first.items, ...pages[1]] as typeof first.items, nextCursor: null };
    const html = renderToStaticMarkup(
      createElement(SaveProvider, null, createElement(ItemList, { owner, initial: all, serverNow: Date.now() })),
    );
    expect(html).toContain("&lt;script&gt;alert(&quot;home&quot;)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img src=x");
    // Rows are links since the item page exists. Each goes to its own item's
    // page in this app, built from the id, and to nowhere a title could name.
    const links = [...html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)].map(([, href]) => href);
    expect(links).toEqual(all.items.map((found) => `/items/${found.id}`));
    expect(html.match(/<a[\s>]/g)).toHaveLength(all.items.length);
  });
});

// A page is drawn for one account and names it in a header on everything it
// sends. These are the two-tab cases: the page in one tab was drawn for one
// user, and the browser's cookies now belong to the other.
describe("a page drawn for one account, in a browser now signed in as another (threat 53)", () => {
  const ACCOUNT = "x-tuckaway-account";
  const REFUSAL = { error: "account_changed", message: "This page was loaded for a different account. Load it again." };

  /** A request with `cookies`' session, from a page that was drawn for `drawnFor`. */
  async function fromPage(cookies: User | null, drawnFor: string | null, path: string, body?: unknown): Promise<Response> {
    const jar = cookies?.jar ?? new Map<string, string>();
    const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin" });
    if (drawnFor !== null) headers.set(ACCOUNT, drawnFor);
    if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    if (body !== undefined) {
      headers.set("origin", SITE);
      headers.set("content-type", "application/json");
    }
    const request = new NextRequest(`${SITE}${path}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return gate;
    const route = path.startsWith("/api/items") ? itemsRoute : path === "/api/session" ? sessionRoute : path === "/api/capture" ? captureRoute : uploadRoute;
    return jars.current.run(jar, () => route(request));
  }

  async function countItems(user: User): Promise<number> {
    const { count, error } = await admin.from("items").select("id", { count: "exact", head: true }).eq("user_id", user.id);
    if (error) throw new Error(`count: ${error.message}`);
    return count ?? 0;
  }

  async function countFiles(user: User): Promise<number> {
    const { data, error } = await admin.storage.from("items").list(user.id, { limit: 1000 });
    if (error) throw new Error(`files: ${error.message}`);
    return data.length;
  }

  // The positive cases, so the refusals below are not what an endpoint that never answers would also give.
  it("serves a page that names the account it is signed in as, and says whose rows they are", async () => {
    const response = await fromPage(a, a.id, "/api/items");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.owner).toBe(a.id);
    expect(body.items).toHaveLength(PAGE_SIZE);
    for (const item of body.items) expect(a.ids).toContain(item.id);
  });

  it("saves for a page that names the account it is signed in as", async () => {
    const before = await countItems(a);
    const id = crypto.randomUUID();
    const response = await fromPage(a, a.id, "/api/capture", { kind: "note", id, note: "alice from her own tab", skipAi: true });
    expect(response.status).toBe(201);
    expect(await countItems(a)).toBe(before + 1);
    const removed = await admin.from("items").delete().eq("id", id).eq("user_id", a.id);
    if (removed.error) throw new Error(removed.error.message);
  });

  it.each([
    ["A's page, B's cookies", () => [b, a] as const],
    ["B's page, A's cookies", () => [a, b] as const],
  ])("gives no rows to %s", async (_what, who) => {
    const [cookies, page] = who();
    for (const query of ["", `?cursor=${encodeURIComponent("2999-12-31T23:59:59.999999Z~00000000-0000-4000-8000-000000000000")}`]) {
      const response = await fromPage(cookies, page.id, `/api/items${query}`);
      expect(response.status).toBe(409);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(REFUSAL);
      expect(text).not.toContain("note");
      expectNothingOf(a, text);
      expectNothingOf(b, text);
    }
  });

  it.each([
    ["A's page, B's cookies", () => [b, a] as const],
    ["B's page, A's cookies", () => [a, b] as const],
  ])("stores nothing for %s: not a note, not a link, not an upload", async (_what, who) => {
    const [cookies, page] = who();
    const before = [await countItems(a), await countItems(b), await countFiles(a), await countFiles(b)];
    const id = crypto.randomUUID();
    const requests: [string, unknown][] = [
      ["/api/capture", { kind: "note", id, note: "typed in the stale tab", skipAi: true }],
      ["/api/capture", { kind: "link", url: "https://example.com/stale-tab", skipAi: true }],
      ["/api/capture/upload", { id, contentType: "image/png", size: 100 }],
      ["/api/capture", { kind: "image", id, contentType: "image/png", skipAi: true }],
    ];
    for (const [path, body] of requests) {
      const response = await fromPage(cookies, page.id, path, body);
      expect(response.status, path).toBe(409);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(REFUSAL);
      // No upload link, no id, nothing of either user.
      expect(text).not.toContain("upload");
      expect(text).not.toContain(id);
      expectNothingOf(a, text);
      expectNothingOf(b, text);
    }
    expect([await countItems(a), await countItems(b), await countFiles(a), await countFiles(b)]).toEqual(before);
    const stray = await admin.from("items").select("id").eq("id", id);
    expect(stray.data).toEqual([]);
  });

  it("is not a way in: naming another user returns a refusal, never that user's data", async () => {
    for (const path of ["/api/items", "/api/session"]) {
      const response = await fromPage(a, b.id, path);
      expect(response.status).toBe(409);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual(REFUSAL);
      expectNothingOf(b, text);
      expect(text).not.toContain("bob");
    }
  });

  it("still refuses a signed-out request first, whatever account is named", async () => {
    expect((await fromPage(null, a.id, "/api/items")).status).toBe(401);
    expect((await fromPage(null, a.id, "/api/session")).status).toBe(401);
    expect((await fromPage(null, a.id, "/api/capture", { kind: "note", note: "x", skipAi: true })).status).toBe(401);
  });

  it("answers the session check with no data at all", async () => {
    const same = await fromPage(a, a.id, "/api/session");
    expect(same.status).toBe(204);
    expect(await same.text()).toBe("");
    expect(same.headers.get("cache-control")).toBe("private, no-store");
    const unnamed = await fromPage(a, null, "/api/session");
    expect(unnamed.status).toBe(400);
    expect(await unnamed.text()).not.toContain(a.id);
  });
});
