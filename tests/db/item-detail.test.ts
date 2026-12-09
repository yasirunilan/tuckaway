import { AsyncLocalStorage } from "node:async_hooks";

import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

import { cookieOptions } from "@/lib/supabase/cookie-options";

import { admin, anon, createUserWithData, deleteUser, PNG, type TestUser } from "./helpers";

// The item page's three endpoints and its loader, read the way the app reads
// them: the real route handlers behind the real proxy, with real session
// cookies against the local database and storage. The stand-ins are the two
// things Next.js provides only inside a running server: the cookie store, and
// the request scope that `connection()` waits for.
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
// The item page must work with no service key in reach. If a module on this
// path asked for one, these tests would fail here rather than quietly pass.
delete process.env.SUPABASE_SECRET_KEY;

const { proxy } = await import("@/proxy");
const { GET: detailRoute } = await import("@/app/api/items/[id]/route");
const { GET: textRoute } = await import("@/app/api/items/[id]/text/route");
const { POST: imageLinkRoute } = await import("@/app/api/items/[id]/image-link/route");
const { loadItemPage } = await import("@/lib/items/deps");
const { IMAGE_LINK_SECONDS, loadItem, signImageLink } = await import("@/lib/items/detail");

const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const ACCOUNT = "x-tuckaway-account";
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";
const NOT_FOUND = { error: "not_found", message: "There is nothing at this address." };
const LONG = 5000;

type User = TestUser & { jar: Jar; name: string };
type RouteName = "detail" | "text" | "image-link";
const ROUTES: RouteName[] = ["detail", "text", "image-link"];

// User A is the attacker in the cross-account tests. User B is the victim.
let a: User;
let b: User;
let deletedId: string;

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
 * A user with a described link and a described image. The content is written
 * here, not by the worker: the local stack is shared, so the jobs the helper's
 * inserts queued are deleted at once and nothing is left for a worker to claim.
 */
async function seed(name: string): Promise<User> {
  const user = await createUserWithData(name);
  const jobs = await admin.from("jobs").delete().eq("user_id", user.id);
  if (jobs.error) throw new Error(`seed: ${jobs.error.message}`);
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", user.id);
  if (ready.error) throw new Error(`seed: ${ready.error.message}`);
  const text = await admin.from("item_content").update({ extracted_text: `${name} secret text ${"x".repeat(LONG)}` }).eq("item_id", user.itemId).eq("user_id", user.id);
  if (text.error) throw new Error(`seed: ${text.error.message}`);
  const image = await admin.from("item_content").insert({ item_id: user.imageItemId, user_id: user.id, title: `${name} picture`, summary: `${name} picture summary`, tags: [], extracted_text: `${name} text in picture` });
  if (image.error) throw new Error(`seed: ${image.error.message}`);
  // Where the link led when it was read (USE-57).
  const final = await admin.from("items").update({ final_url: `https://${name}-landed.example/final` }).eq("id", user.itemId).eq("user_id", user.id);
  if (final.error) throw new Error(`seed: ${final.error.message}`);
  return { ...user, jar: await signIn(user), name };
}

type AskOptions = { skipProxy?: boolean; headers?: Record<string, string>; query?: string; body?: string };

/** One request the way the app receives it: through the proxy, then the route handler. */
async function ask(route: RouteName, user: User | null, id: string, options: AskOptions = {}): Promise<Response> {
  const jar = user?.jar ?? new Map<string, string>();
  const post = route === "image-link";
  const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", ...(post ? { origin: SITE, "content-type": "application/json" } : {}), ...options.headers });
  if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
  const suffix = route === "detail" ? "" : `/${route}`;
  const request = new NextRequest(`${SITE}/api/items/${encodeURIComponent(id)}${suffix}${options.query ?? ""}`, { method: post ? "POST" : "GET", headers, body: post ? (options.body ?? "{}") : undefined });
  if (!options.skipProxy) {
    const gate = await proxy(request);
    if (gate.headers.get("x-middleware-next") !== "1") return gate;
  }
  const context = { params: Promise.resolve({ id }) };
  const handler = route === "detail" ? detailRoute : route === "text" ? textRoute : imageLinkRoute;
  return jars.current.run(jar, () => handler(request, context));
}

/**
 * Status, body and every header: all a caller could tell two replies apart by.
 * The content security policy's nonce is new on every reply by design, so it
 * is masked; the rest of the policy is compared.
 */
async function whole(response: Response) {
  const masked = (value: string) => value.replace(/'nonce-[^']+'/g, "'nonce-…'");
  return { status: response.status, body: await response.text(), headers: [...response.headers].map(([name, value]) => [name, masked(value)]).sort() };
}

function expectNothingOf(victim: User, text: string) {
  expect(text).not.toContain(victim.id);
  expect(text).not.toContain(victim.itemId);
  expect(text).not.toContain(victim.imageItemId);
  expect(text).not.toContain(victim.name);
  expect(text).not.toContain("token=");
}

/** The id each route can answer for: the image link needs an image. */
const itemFor = (route: RouteName, user: User) => (route === "image-link" ? user.imageItemId : user.itemId);

beforeAll(async () => {
  a = await seed("alice");
  b = await seed("bob");
  // An item of A's own that is deleted again: its id once existed.
  const gone = await admin.from("items").insert({ user_id: a.id, kind: "note", user_note: "alice deleted note", skip_ai: true }).select("id").single();
  if (gone.error) throw new Error(`seed: ${gone.error.message}`);
  deletedId = gone.data.id;
  const removed = await admin.from("items").delete().eq("id", deletedId).eq("user_id", a.id);
  if (removed.error) throw new Error(`seed: ${removed.error.message}`);
});

afterAll(async () => {
  // Deleting a user takes their items, content and jobs with it.
  await deleteUser(a);
  await deleteUser(b);
});

describe("GET /api/items/[id]", () => {
  it("gives the signed-in user their own item, and nothing of anyone else's", async () => {
    const response = await ask("detail", a, a.itemId, { headers: { [ACCOUNT]: a.id } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    const body = JSON.parse(text);
    expect(body.owner).toBe(a.id);
    expect(body.item).toMatchObject({ id: a.itemId, kind: "link", status: "ready", title: "alice title", summary: "s", tags: ["private"], note: "alice secret note", url: "https://example.com/alice", tokenLabel: null, image: null });
    // The start of the read text only.
    expect(Array.from(body.item.text.start as string)).toHaveLength(1200);
    expect(body.item.text.more).toBe(true);
    expectNothingOf(b, text);
  });

  it("gives the address a link led to to its owner only (USE-57)", async () => {
    const mine = await (await ask("detail", a, a.itemId)).json();
    expect(mine.item).toMatchObject({ url: "https://example.com/alice", finalUrl: "https://alice-landed.example/final" });
    const theirs = await (await ask("detail", b, b.itemId)).json();
    expect(theirs.item.finalUrl).toBe("https://bob-landed.example/final");
    // Asked by A for B's link: the same answer as for an item that does not exist.
    const asked = await ask("detail", a, b.itemId);
    expect(asked.status).toBe(404);
    expect(await asked.text()).not.toContain("bob-landed");
    expect(JSON.stringify(mine)).not.toContain("bob-landed");
  });

  it("gives each user their own, so the test above cannot pass on an empty database", async () => {
    const body = await (await ask("detail", b, b.itemId)).json();
    expect(body.item).toMatchObject({ id: b.itemId, title: "bob title", note: "bob secret note" });
    expect(JSON.stringify(body)).not.toContain("alice");
  });

  it("gives an image item a link to its own picture that works without the session", async () => {
    const text = await (await ask("detail", a, a.imageItemId)).text();
    const body = JSON.parse(text);
    expect(body.item).toMatchObject({ id: a.imageItemId, kind: "image", title: "alice picture", url: null });
    expect(text).not.toContain("file_path");
    const picture = await fetch(body.item.image.url);
    expect(picture.status).toBe(200);
    expect(Buffer.from(await picture.arrayBuffer()).equals(PNG)).toBe(true);
    expect(new URL(body.item.image.url).origin).toBe(new URL(local.url).origin);
    expect(new URL(body.item.image.url).pathname).toContain(`/${a.id}/`);
  });
});

describe("GET /api/items/[id]/text", () => {
  it("gives the whole read text of the user's own item and nothing else of it", async () => {
    const response = await ask("text", a, a.itemId, { headers: { [ACCOUNT]: a.id } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body).toEqual({ text: `alice secret text ${"x".repeat(LONG)}`, owner: a.id });
  });

  it("gives null for an item whose description is hidden by don't analyze", async () => {
    const hidden = await admin.from("items").update({ skip_ai: true }).eq("id", a.itemId).eq("user_id", a.id);
    expect(hidden.error).toBeNull();
    try {
      expect((await (await ask("text", a, a.itemId)).json()).text).toBeNull();
      const detail = (await (await ask("detail", a, a.itemId)).json()).item;
      expect(detail).toMatchObject({ skipAi: true, title: null, summary: null, tags: [], text: null, note: "alice secret note" });
    } finally {
      await admin.from("items").update({ skip_ai: false }).eq("id", a.itemId).eq("user_id", a.id);
    }
  });
});

describe("POST /api/items/[id]/image-link", () => {
  it("gives a link to the item's own picture, and to nothing else", async () => {
    const response = await ask("image-link", a, a.imageItemId, { headers: { [ACCOUNT]: a.id } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["owner", "url"]);
    expect(new URL(body.url).pathname).toBe(`/storage/v1/object/sign/items/${a.filePath}`);
    const picture = await fetch(body.url);
    expect(picture.status).toBe(200);
    expect(Buffer.from(await picture.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("answers an item that is not an image exactly as one that does not exist", async () => {
    const reference = await whole(await ask("image-link", a, UNKNOWN));
    expect(await whole(await ask("image-link", a, a.itemId))).toEqual(reference);
  });

  it.each([
    ["a path", () => JSON.stringify({ path: "../x.png" })],
    ["another user", () => JSON.stringify({ u: b.id })],
    ["a lifetime", () => JSON.stringify({ expiresIn: 31536000 })],
  ])("refuses a body that names %s", async (_what, body) => {
    const response = await ask("image-link", a, a.imageItemId, { body: body() });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toContain("token=");
    expectNothingOf(b, text);
  });

  it("refuses a request from another site, and one with no Origin", async () => {
    expect((await ask("image-link", a, a.imageItemId, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await ask("image-link", a, a.imageItemId, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const headers = new Headers({ host: HOST, "content-type": "application/json", cookie: [...a.jar].map(([name, value]) => `${name}=${value}`).join("; ") });
    const request = new NextRequest(`${SITE}/api/items/${a.imageItemId}/image-link`, { method: "POST", headers, body: "{}" });
    const response = await jars.current.run(a.jar, () => imageLinkRoute(request, { params: Promise.resolve({ id: a.imageItemId }) }));
    expect(response.status).toBe(403);
  });

  it("makes links that stop working: one signed for two seconds is refused after three", async () => {
    expect(IMAGE_LINK_SECONDS).toBeGreaterThan(0);
    expect(IMAGE_LINK_SECONDS).toBeLessThanOrEqual(300);
    const link = await signImageLink(a.client, a.id, { kind: "image", file_path: a.filePath }, local.url, 2);
    if (!link) throw new Error("no link was signed");
    expect((await fetch(link)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const late = await fetch(link);
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect(Buffer.from(await late.arrayBuffer()).equals(PNG)).toBe(false);
  }, 15_000);
});

describe.each(ROUTES)("another account's item, at the %s endpoint", (route) => {
  it("is answered exactly as an id that never existed: the same status, body and headers", async () => {
    const reference = await whole(await ask(route, a, UNKNOWN));
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.body)).toEqual(NOT_FOUND);
    expect(reference.headers).toContainEqual(["cache-control", "private, no-store"]);

    for (const id of [itemFor(route, b), b.itemId, b.imageItemId, deletedId, b.id, "NOT-AN-ID", itemFor(route, b).toUpperCase(), `${itemFor(route, b)} `, `eq.${itemFor(route, b)}`]) {
      const reply = await whole(await ask(route, a, id));
      expect(reply, id).toEqual(reference);
      expectNothingOf(b, reply.body);
    }
    // And B is answered for it, so the id above is a real one.
    expect((await ask(route, b, itemFor(route, b))).status).toBe(200);
  });

  it.each([
    ["names the other user", () => `?user_id=${b.id}`],
    ["names the other user in the database API's syntax", () => `?user_id=eq.${b.id}`],
    ["names the other user's item", () => `?id=${itemFor(route, b)}`],
    ["names the other user's file", () => `?path=${encodeURIComponent(b.filePath)}`],
    ["asks for other columns", () => "?select=*"],
  ])("is not reached by a request for A's own item that %s", async (_what, query) => {
    const response = await ask(route, a, itemFor(route, a), { query: query() });
    expect(response.status).toBe(400);
    expectNothingOf(b, await response.text());
  });

  it("is not reached by naming the other account in the page's account header", async () => {
    for (const id of [itemFor(route, a), itemFor(route, b)]) {
      const response = await ask(route, a, id, { headers: { [ACCOUNT]: b.id } });
      expect(response.status).toBe(409);
      const text = await response.text();
      expect(JSON.parse(text).error).toBe("account_changed");
      expectNothingOf(b, text);
      expect(text).not.toContain("alice");
    }
  });

  it("answers a signed-out request 401 with no item data, at the proxy and at the handler", async () => {
    for (const options of [{}, { skipProxy: true }]) {
      for (const id of [itemFor(route, a), UNKNOWN]) {
        const response = await ask(route, null, id, options);
        expect(response.status).toBe(401);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error: "unauthorized", message: "Sign in first." });
        expect(text).not.toContain("alice");
        // Whichever of the two sent it, and for GET as for POST.
        expect(response.headers.get("cache-control")).toBe("private, no-store");
      }
    }
  });

  it("answers a forged session cookie 401", async () => {
    const forged = { ...a, jar: new Map([...a.jar].map(([name, value]) => [name, `${value.slice(0, -6)}AAAAAA`])) };
    expect((await ask(route, forged, itemFor(route, a), { skipProxy: true })).status).toBe(401);
  });
});

// "Added with <label>": which capture token saved an item. The column is
// written here with the service key, standing in for the database function
// that saves with a token; it is read with the owner's own session.
describe("the label of the token that added an item", () => {
  const HOSTILE_LABEL = '<img src=x onerror=alert(1)>"><script>alert(2)</script>';
  let tokenId: string;

  const labelSeenBy = async (user: User, id: string) => (await (await ask("detail", user, id)).json()).item?.tokenLabel;

  beforeAll(async () => {
    for (const user of [a, b]) {
      const set = await admin.from("items").update({ capture_token_id: user.tokenId }).eq("id", user.itemId).eq("user_id", user.id);
      if (set.error) throw new Error(`seed: ${set.error.message}`);
    }
    tokenId = a.tokenId;
  });

  it("is sent with the owner's own item, and is null for an item a session saved", async () => {
    expect(await labelSeenBy(a, a.itemId)).toBe("alice phone");
    expect(await labelSeenBy(a, a.imageItemId)).toBeNull();
    // And each user sees their own, so the next test cannot pass on an empty table.
    expect(await labelSeenBy(b, b.itemId)).toBe("bob phone");
  });

  it("never reaches another account, by any id", async () => {
    for (const route of ROUTES) {
      for (const id of [b.itemId, b.imageItemId, b.tokenId, b.id]) {
        const text = await (await ask(route, a, id)).text();
        expect(text).not.toContain("bob phone");
        expect(text).not.toContain(b.tokenId);
      }
    }
    for (const id of [a.itemId, a.imageItemId]) {
      const text = await (await ask("detail", a, id)).text();
      expect(text).not.toContain("bob");
      // The token's id, its hash and its times are not sent, even the caller's own.
      expect(text).not.toContain(a.tokenId);
      expect(text).not.toMatch(/token_hash|revoked|last_used|capture_token/);
    }
    // A's own session cannot read B's token row, with or without the item.
    const direct = await a.client.from("capture_tokens").select("label").eq("id", b.tokenId);
    expect(direct.data ?? []).toEqual([]);
    const joined = await a.client.from("items").select("id, capture_tokens(label)").eq("id", b.itemId);
    expect(joined.data ?? []).toEqual([]);
  });

  it("cannot be made to name another account's token: the database refuses, also for the service key", async () => {
    const crossed = await admin.from("items").update({ capture_token_id: b.tokenId }).eq("id", a.imageItemId).eq("user_id", a.id);
    expect(crossed.error).not.toBeNull();
    const own = await a.client.from("items").update({ capture_token_id: b.tokenId }).eq("id", a.imageItemId).select("id");
    expect(own.data ?? []).toEqual([]);
    expect(await labelSeenBy(a, a.imageItemId)).toBeNull();
  });

  it("cannot be read with the token's hash: that column is not granted to a session", async () => {
    const hash = await a.client.from("items").select("id, capture_tokens(token_hash)").eq("id", a.itemId);
    expect(hash.error).not.toBeNull();
    expect(JSON.stringify(hash.data ?? null)).not.toMatch(/[0-9a-f]{64}/);
  });

  it("is sent as the text it is when it holds markup", async () => {
    const renamed = await admin.from("capture_tokens").update({ label: HOSTILE_LABEL }).eq("id", tokenId).eq("user_id", a.id);
    expect(renamed.error).toBeNull();
    try {
      const response = await ask("detail", a, a.itemId);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect((await response.json()).item.tokenLabel).toBe(HOSTILE_LABEL);
    } finally {
      await admin.from("capture_tokens").update({ label: "alice phone" }).eq("id", tokenId).eq("user_id", a.id);
    }
  });

  it("is still sent after the token is revoked, and is gone once the token is deleted", async () => {
    const revoked = await a.client.from("capture_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", tokenId).select("revoked_at");
    expect(revoked.data?.[0]?.revoked_at).toEqual(expect.any(String));
    expect(await labelSeenBy(a, a.itemId)).toBe("alice phone");

    const deleted = await a.client.from("capture_tokens").delete().eq("id", tokenId).select("id");
    expect(deleted.data).toEqual([{ id: tokenId }]);
    const response = await ask("detail", a, a.itemId);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text).item.tokenLabel).toBeNull();
    expect(text).not.toContain("alice phone");
    // B's is untouched.
    expect(await labelSeenBy(b, b.itemId)).toBe("bob phone");
  });
});

describe("the item page's loader", () => {
  it("loads the signed-in user's own item, with its owner", async () => {
    const page = await jars.current.run(a.jar, () => loadItemPage(a.itemId));
    expect(page.owner).toBe(a.id);
    expect(page.result).toMatchObject({ id: a.itemId, title: "alice title" });
    const image = await jars.current.run(a.jar, () => loadItemPage(a.imageItemId));
    expect(image.result).toMatchObject({ kind: "image", image: { url: expect.stringContaining(`/${a.id}/`) } });
  });

  it("finds nothing for another account's item, an unknown id, a deleted one or a malformed one: one answer", async () => {
    for (const id of [b.itemId, b.imageItemId, UNKNOWN, deletedId, "NOT-AN-ID", b.itemId.toUpperCase(), "", undefined, ["x"]]) {
      const page = await jars.current.run(a.jar, () => loadItemPage(id));
      // retryPaused is the caller's own setting: nothing of the other account's.
      expect(page).toEqual({ owner: a.id, result: "not_found", retryPaused: false, budget: null, loadedAt: expect.any(Number) });
    }
  });

  it("sends a signed-out visitor to sign-in before reading anything", async () => {
    await expect(loadItemPage(a.itemId)).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;.*\/sign-in;/) });
  });
});

describe("the item read itself", () => {
  it("returns nothing for another user's item, whichever user id it is asked with", async () => {
    // The user id is never taken from a request. If it ever were, the
    // database's own rule would still answer with no rows.
    expect(await loadItem(a.client, a.id, b.itemId)).toBeNull();
    expect(await loadItem(a.client, b.id, b.itemId)).toBeNull();
    expect(await loadItem(a.client, b.id, a.itemId)).toBeNull();
    expect((await loadItem(a.client, a.id, a.itemId))?.id).toBe(a.itemId);
    expect((await loadItem(b.client, b.id, b.itemId))?.id).toBe(b.itemId);
  });

  it("returns nothing to a client with no session", async () => {
    await expect(loadItem(anon, a.id, a.itemId)).rejects.toThrow();
  });

  it("cannot sign another user's file: the code refuses the path, and storage refuses it too", async () => {
    // Asked as A for B's path: refused before storage is asked.
    expect(await signImageLink(a.client, a.id, { kind: "image", file_path: b.filePath }, local.url)).toBeNull();
    // And if the code's own rule were gone, storage's rule would still refuse A's session.
    const direct = await a.client.storage.from("items").createSignedUrl(b.filePath, 60);
    expect(direct.data?.signedUrl ?? null).toBeNull();
    expect(direct.error).not.toBeNull();
    // B can, so the path is a real one.
    expect(await signImageLink(b.client, b.id, { kind: "image", file_path: b.filePath }, local.url)).not.toBeNull();
  });

  it("cannot be pointed at another user's file through the item: the database refuses the path", async () => {
    const moved = await admin.from("items").update({ file_path: b.filePath }).eq("id", a.imageItemId).eq("user_id", a.id);
    expect(moved.error?.message).toContain("items_file_in_own_folder");
    const own = await a.client.from("items").update({ file_path: b.filePath }).eq("id", a.imageItemId).select("id");
    expect(own.data ?? []).toEqual([]);
  });
});

describe("an image whose file is not in storage", () => {
  let c: User;

  beforeAll(async () => {
    c = await seed("carol");
    const removed = await admin.storage.from("items").remove([c.filePath]);
    if (removed.error || removed.data.length !== 1) throw new Error("seed: the file was not removed");
  });

  afterAll(async () => {
    await deleteUser(c);
  });

  it("is answered as an item that is not there, on every ask, while a picture that exists still gets its link", async () => {
    const reference = await whole(await ask("image-link", c, UNKNOWN));
    expect(reference.status).toBe(404);
    for (let asked = 0; asked < 2; asked += 1) expect(await whole(await ask("image-link", c, c.imageItemId))).toEqual(reference);
    // The positive case: the same endpoint, the same moment, a file that is there.
    expect((await ask("image-link", a, a.imageItemId)).status).toBe(200);
  });

  it("still has its page, with no link", async () => {
    const response = await ask("detail", c, c.imageItemId);
    expect(response.status).toBe(200);
    expect((await response.json()).item.image).toEqual({ url: null });
  });
});

describe("an id with a percent escape that cannot be decoded", () => {
  const BROKEN = ["%zz", "%", "%ff%fe", "%c0%ae%c0%ae"];
  const cases = ROUTES.flatMap((route) => BROKEN.map((id) => [route, id] as const));

  /** As `ask`, with the id written into the address as it is: the proxy's reply, or null if it passed the request on. */
  async function gate(route: RouteName, user: User | null, id: string): Promise<Response | null> {
    const jar = user?.jar ?? new Map<string, string>();
    const post = route === "image-link";
    const headers = new Headers({ host: HOST, "sec-fetch-site": "same-origin", ...(post ? { origin: SITE, "content-type": "application/json" } : {}) });
    if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    const request = new NextRequest(`${SITE}/api/items/${id}${route === "detail" ? "" : `/${route}`}`, { method: post ? "POST" : "GET", headers, body: post ? "{}" : undefined });
    const reply = await proxy(request);
    return reply.headers.get("x-middleware-next") === "1" ? null : reply;
  }

  it.each(cases)("%s %s: signed in, the proxy answers it as an item that is not there", async (route, id) => {
    const reference = await ask(route, a, UNKNOWN);
    const reply = await gate(route, a, id);
    expect(reply?.status).toBe(404);
    expect(reply?.headers.get("cache-control")).toBe("private, no-store");
    expect(await reply?.text()).toBe(await reference.text());
  });

  it.each(cases)("%s %s: signed out, it is answered as any other address", async (route, id) => {
    const reference = await whole(await ask(route, null, UNKNOWN));
    const reply = await gate(route, null, id);
    expect(reply).not.toBeNull();
    expect(await whole(reply as Response)).toEqual(reference);
    expect(reference.status).toBe(401);
  });

  it("passes an id that can be decoded on to the handler", async () => {
    expect(await gate("detail", a, a.itemId)).toBeNull();
    expect(await gate("detail", a, "%41")).toBeNull();
  });
});
