import { randomUUID } from "node:crypto";
import { request } from "node:http";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { generateToken, hashToken } from "@/lib/tokens/format";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, PNG } from "../db/helpers";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The import's part of the minute through the real server (USE-194, decision
// 203): the mark reaches the endpoints through the proxy, and at the default
// 60 a minute an import's request is refused once the account's minute holds
// 48 capture requests, while an image from the add sheet, a link and a
// token's note still go in. In the next minute the import goes in again.
// Needs `pnpm build` and the local stack.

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
const MARK = { "x-tuckaway-import": "1" };

let app: BuiltApp;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  user = await signIn(await createUserWithData("built-import-minute"), { secure: true });
  await parkQueuedJobs(user);
}, 90_000);

afterAll(async () => {
  app?.stop();
  if (user) await deleteUser(user);
  await sql.end();
});

const minute = async () => (await sql`select minute_count from private.request_counts where user_id = ${user.id} and kind = 'capture'`)[0]?.minute_count as number | undefined;
const fileExists = async (id: string) => (await sql`select 1 from storage.objects where bucket_id = 'items' and name = ${`${user.id}/${id}.png`}`).length === 1;

describe("the import's part of the minute on the built app", () => {
  it("refuses a marked upload once the minute holds 48, lets the add sheet, a link and a token in, and lets the import in again the next minute", async () => {
    const page = { cookie: cookieHeader(user.jar), origin: app.base, "sec-fetch-site": "same-origin", "x-tuckaway-account": user.id };
    const importId = randomUUID();
    const started = await send(app.base, "/api/imports", json({ id: importId, skipAi: true }), { ...page, "content-type": "application/json" });
    expect(started.status).toBe(201);
    // The day's new items (USE-102) are another limit, kept out of the way: the account's two starting items counted towards it.
    await sql`delete from public.usage where user_id = ${user.id}`;
    // The minute as an import of 24 images leaves it.
    await sql`
      insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)
      values (${user.id}, 'capture', now(), 48, (now() at time zone 'utc')::date, 48)
      on conflict (user_id, kind) do update set minute_start = excluded.minute_start, minute_count = 48, day = excluded.day, day_count = 48`;

    const turnedAway = randomUUID();
    const refused = await send(app.base, `/api/capture/upload?id=${turnedAway}`, PNG, { ...page, ...MARK, "content-type": "image/png" });
    expect(refused.status).toBe(429);
    const wait = Number(refused.headers["retry-after"]);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    expect(JSON.parse(refused.body)).toEqual({ error: "slow_down", message: "Too many requests. Try again after the number of seconds in Retry-After.", retryAfter: wait });
    expect(await fileExists(turnedAway)).toBe(false);
    expect(await minute()).toBe(49);

    // The same image, unmarked, as the add sheet sends it.
    const shared = randomUUID();
    expect((await send(app.base, `/api/capture/upload?id=${shared}`, PNG, { ...page, "content-type": "image/png" })).status).toBe(201);
    expect((await send(app.base, "/api/capture", json({ kind: "image", id: shared, contentType: "image/png", skipAi: true }), { ...page, "content-type": "application/json" })).status).toBe(201);
    expect((await send(app.base, "/api/capture", json({ kind: "link", url: "https://example.com/during-the-import", skipAi: true }), { ...page, "content-type": "application/json" })).status).toBe(201);
    const token = generateToken();
    await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${hashToken(token)}, 'built minute')`;
    const fromToken = await send(app.base, "/api/capture", json({ kind: "note", note: "saved by a token", skipAi: true }), { ...MARK, authorization: `Bearer ${token}`, "content-type": "application/json" });
    expect(fromToken.status).toBe(201);
    expect(await minute()).toBe(53);

    // The next minute.
    await sql`update private.request_counts set minute_start = now() - interval '61 seconds' where user_id = ${user.id} and kind = 'capture'`;
    expect((await send(app.base, `/api/capture/upload?id=${turnedAway}`, PNG, { ...page, ...MARK, "content-type": "image/png" })).status).toBe(201);
    expect((await send(app.base, "/api/capture", json({ kind: "image", id: turnedAway, contentType: "image/png", importId }), { ...page, ...MARK, "content-type": "application/json" })).status).toBe(201);
    expect(await minute()).toBe(2);
  });
});
