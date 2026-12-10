import { request } from "node:http";

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, PNG } from "../db/helpers";

// The image route through the real server (USE-130, threat 208). The proxy
// sets its own policy, with a nonce, and `private, no-store` on every reply
// it handles; a handler that sets its own header is meant to keep it. Only
// the built app combines the two, so this is where a picture's reply is
// checked: it must carry the route's sandboxing policy and its day of
// private caching, not the page policy and no-store. And the sign-in page,
// signed out, must clear the browser's cache of this site.
// Needs `pnpm build` (against the local stack) and the local Supabase stack.

const BASE = inject("builtApp");
const IMAGE_POLICY = "default-src 'none'; img-src 'self'; sandbox";

type Reply = { status: number; headers: Map<string, string[]>; body: Buffer };

/** One request, no redirects followed, every header line kept so a repeat is seen. */
function send(pathname: string, options: { method?: string; cookie?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    const base = new URL(BASE);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers }, (res) => {
      const lines = new Map<string, string[]>();
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        lines.set(name, [...(lines.get(name) ?? []), res.rawHeaders[i + 1]]);
      }
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: lines, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

const one = (reply: Reply, name: string) => {
  const values = reply.headers.get(name) ?? [];
  expect(values, name).toHaveLength(1);
  return values[0];
};

let owner: SessionUser;
let other: SessionUser;

beforeAll(async () => {
  owner = await signIn(await createUserWithData("built-picture-owner"), { secure: true });
  other = await signIn(await createUserWithData("built-picture-other"), { secure: true });
  await parkQueuedJobs(owner, other);
});

afterAll(async () => {
  await deleteUser(owner);
  await deleteUser(other);
});

const AS_IMAGE = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "image" };

describe("GET /api/items/[id]/image on the built app", () => {
  it("sends the owner's picture with its own headers, each once: the sandboxing policy, a day of private caching, nosniff and same-origin CORP", async () => {
    const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(reply.status).toBe(200);
    expect(reply.body.equals(PNG)).toBe(true);
    expect(one(reply, "content-type")).toBe("image/png");
    expect(one(reply, "content-security-policy")).toBe(IMAGE_POLICY);
    expect(one(reply, "cache-control")).toBe("private, max-age=86400");
    expect(one(reply, "x-content-type-options")).toBe("nosniff");
    expect(one(reply, "cross-origin-resource-policy")).toBe("same-origin");
    expect(one(reply, "etag")).toMatch(/^"[^"]+"$/);
    // The route streams the body and sets Content-Length; `next start` sends
    // a streamed body chunked and drops that header. The body is still never
    // longer than storage's declared length (src/lib/items/image-handler.test.ts).
    expect(reply.body.byteLength).toBe(PNG.byteLength);
    // The framing rule from next.config.ts is still there.
    expect(one(reply, "x-frame-options")).toBe("DENY");
  });

  it("answers the browser's copy 304, with the same caching and policy and no body", async () => {
    const first = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    const etag = one(first, "etag");
    const again = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: { ...AS_IMAGE, "if-none-match": etag } });
    expect(again.status).toBe(304);
    expect(again.body.byteLength).toBe(0);
    expect(one(again, "etag")).toBe(etag);
    expect(one(again, "cache-control")).toBe("private, max-age=86400");
    expect(one(again, "content-security-policy")).toBe(IMAGE_POLICY);
  });

  it("answers the other account, and a signed-out visitor, with JSON that is never cached and no bytes", async () => {
    for (const [cookie, status] of [
      [cookieHeader(other.jar), 404],
      [undefined, 401],
    ] as const) {
      const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie, headers: AS_IMAGE });
      expect(reply.status).toBe(status);
      expect(one(reply, "content-type")).toMatch(/^application\/json/);
      expect(one(reply, "cache-control")).toBe("private, no-store");
      expect(reply.body.includes(PNG)).toBe(false);
    }
  });

  it("answers HEAD 405, signed in, so no file is read to send none of it; and signed out, the proxy's 401", async () => {
    const signedIn = await send(`/api/items/${owner.imageItemId}/image`, { method: "HEAD", cookie: cookieHeader(owner.jar), headers: AS_IMAGE });
    expect(signedIn.status).toBe(405);
    expect(one(signedIn, "allow")).toBe("GET");
    expect((await send(`/api/items/${owner.imageItemId}/image`, { method: "HEAD" })).status).toBe(401);
  });

  it("refuses a request made for a page", async () => {
    const reply = await send(`/api/items/${owner.imageItemId}/image`, { cookie: cookieHeader(owner.jar), headers: { "sec-fetch-site": "same-origin", "sec-fetch-dest": "document" } });
    expect(reply.status).toBe(403);
    expect(reply.body.includes(PNG)).toBe(false);
  });
});

describe("the sign-in page and the browser's cache (threat 208)", () => {
  it("clears the cache of this site for a signed-out visitor", async () => {
    const reply = await send("/sign-in");
    expect(reply.status).toBe(200);
    expect(one(reply, "clear-site-data")).toBe('"cache"');
  });

  it("does not for a signed-in visitor, who is sent on", async () => {
    const reply = await send("/sign-in", { cookie: cookieHeader(owner.jar) });
    expect(reply.status).toBeGreaterThanOrEqual(300);
    expect(reply.status).toBeLessThan(400);
    expect(reply.headers.get("clear-site-data")).toBeUndefined();
  });
});
