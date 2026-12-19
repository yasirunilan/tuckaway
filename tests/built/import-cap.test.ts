import { randomUUID } from "node:crypto";
import { request } from "node:http";

import { generateToken, hashToken } from "@/lib/tokens/format";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, PNG } from "../db/helpers";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The import cap through the real server (USE-189): with 39 of the day's new
// items imported, an import's next image is saved and the one after it is
// refused with 429 import_cap, the cap, the reset and Retry-After; a link
// saved by the session and a note saved by a token still go in. The images
// go up and are confirmed as the import page sends them. Needs `pnpm build`
// and the local stack.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

function send(base: string, pathname: string, body: Buffer, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base);
    const req = request({ host: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: "POST", headers: { "content-length": String(body.byteLength), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

let app: BuiltApp;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("built-import-cap"), { secure: true });
  await parkQueuedJobs(user);
}, 90_000);

afterAll(async () => {
  app?.stop();
  if (user) await deleteUser(user);
  await sql.end();
});

describe("the import cap on the built app", () => {
  it("saves an import's 40th image, refuses its 41st with 429 import_cap, and still saves a link and a token's note", async () => {
    const page = { cookie: cookieHeader(user.jar), origin: app.base, "sec-fetch-site": "same-origin", "x-tuckaway-account": user.id };
    const [{ cap, per_day: perDay }] = await sql`select private.import_cap(l.items_per_day) as cap, l.items_per_day as per_day from private.account_limits() l`;
    // In place of the day the account's two starting items began, which the service key's inserts counted.
    await sql`delete from public.usage where user_id = ${user.id}`;
    await sql`insert into public.usage (user_id, day, imported) values (${user.id}, (now() at time zone 'utc')::date, ${cap - 1})`;

    const importId = randomUUID();
    const started = await send(app.base, "/api/imports", json({ id: importId, skipAi: true }), { ...page, "content-type": "application/json" });
    expect(started.status).toBe(201);

    const replies: Reply[] = [];
    for (const id of [randomUUID(), randomUUID()]) {
      const uploaded = await send(app.base, `/api/capture/upload?id=${id}`, PNG, { ...page, "content-type": "image/png" });
      expect(uploaded.status).toBe(201);
      replies.push(await send(app.base, "/api/capture", json({ kind: "image", id, contentType: "image/png", importId }), { ...page, "content-type": "application/json" }));
    }
    const [saved, refused] = replies;
    expect(saved.status).toBe(201);
    expect(refused.status).toBe(429);
    const body = JSON.parse(refused.body);
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    expect(body).toEqual({
      error: "import_cap",
      message: "This import has reached the part of today's new items that imports can use. The rest of the day is kept for other saves. Try again after the time in resetsAt.",
      limit: cap,
      resetsAt: midnight.toISOString(),
    });
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(cap).toBeLessThan(perDay);

    const link = await send(app.base, "/api/capture", json({ kind: "link", url: "https://example.com/after-the-import", skipAi: true }), { ...page, "content-type": "application/json" });
    expect(link.status).toBe(201);
    const token = generateToken();
    await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${hashToken(token)}, 'built cap')`;
    const fromToken = await send(app.base, "/api/capture", json({ kind: "note", note: "saved after the import", skipAi: true }), { authorization: `Bearer ${token}`, "content-type": "application/json" });
    expect(fromToken.status).toBe(201);

    const [day] = await sql`select captures, imported from public.usage where user_id = ${user.id} and day = (now() at time zone 'utc')::date`;
    expect({ ...day }).toEqual({ captures: 2, imported: cap });
  });
});
