import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { generateToken, hashToken } from "@/lib/tokens/format";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, PNG } from "../db/helpers";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Line 1 of USE-172: a save answers as soon as the item is stored, whatever
// the AI provider is doing. Here the built app's AI is a stand-in on this
// computer that keeps every request waiting for 30 seconds, as a slow
// provider would. A note, a link, a picture's confirm and a capture token's
// note all still answer within a few seconds, while the worker run that a
// new item starts after its reply (src/lib/worker/after-reply.ts) is still
// waiting on the stand-in.
//
// Runs alone (tests/db/stack-alone.json): the app's worker runs claim from
// both queues. Needs `pnpm build` and the local Supabase stack.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const HOLD_MS = 30_000;
// Far under the stand-in's 30 seconds, and far over a save's own time on a busy machine.
const ANSWERS_WITHIN_MS = 5_000;

let standIn: Server;
/** When each request reached the stand-in, and its path. */
const asked: { at: number; path: string }[] = [];
let app: BuiltApp;
let user: SessionUser;

beforeAll(async () => {
  standIn = createServer((incoming: IncomingMessage) => {
    asked.push({ at: Date.now(), path: incoming.url ?? "" });
    incoming.resume();
    // No answer for 30 seconds; the connection is closed when the test ends.
  });
  await new Promise<void>((resolve) => standIn.listen(0, "127.0.0.1", resolve));
  const standInBase = `http://127.0.0.1:${(standIn.address() as AddressInfo).port}/v1`;
  app = await startBuiltApp({
    CONTENT_KEY: process.env.CONTENT_KEY!,
    CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!,
    SUPABASE_SECRET_KEY: local.serviceRoleKey,
    AI_DESCRIBE_PROVIDER: "openai-compatible",
    AI_DESCRIBE_MODEL: "made-up-slow-model",
    AI_DESCRIBE_BASE_URL: standInBase,
    AI_DESCRIBE_API_KEY: "",
    // A model of an openai-compatible endpoint has no price of its own.
    AI_DESCRIBE_INPUT_PRICE_PER_MTOK: "0.1",
    AI_DESCRIBE_OUTPUT_PRICE_PER_MTOK: "0.1",
    AI_EMBED_PROVIDER: "fake",
    AI_EMBED_MODEL: "",
  });
  user = await signIn(await createUserWithData("built-slow-ai"), { secure: true });
}, 90_000);

afterAll(async () => {
  app?.stop();
  standIn?.closeAllConnections();
  await new Promise((resolve) => (standIn ? standIn.close(resolve) : resolve(undefined)));
  if (user) await deleteUser(user);
  await sql.end();
});

/** Sends a request to the app and gives its status and how long its reply took. */
async function timed(pathname: string, body: string, headers: Record<string, string>): Promise<{ status: number; ms: number }> {
  const start = performance.now();
  const reply = await fetch(new URL(pathname, app.base), { method: "POST", redirect: "manual", headers, body });
  await reply.arrayBuffer();
  return { status: reply.status, ms: performance.now() - start };
}

describe("a save while the AI provider is slow (USE-172, line 1)", () => {
  it("answers a note, a link, a picture's confirm and a token's note at once, while the worker run waits on the provider", async () => {
    const page = { cookie: cookieHeader(user.jar), origin: app.base, "sec-fetch-site": "same-origin", "x-tuckaway-account": user.id };
    const json = { ...page, "content-type": "application/json" };

    const note = await timed("/api/capture", JSON.stringify({ kind: "note", id: randomUUID(), note: "a made-up note to describe" }), json);
    expect(note.status).toBe(201);

    // The note's run has asked the provider for its description, and waits.
    const deadline = Date.now() + 15_000;
    while (asked.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked.length, "the worker run never reached the provider").toBeGreaterThan(0);
    const firstAsked = asked[0].at;

    // Loopback: the worker's reading of the page refuses it without reaching the network.
    const link = await timed("/api/capture", JSON.stringify({ kind: "link", id: randomUUID(), url: "http://127.0.0.1:9/made-up-page" }), json);
    expect(link.status).toBe(201);

    const id = randomUUID();
    const uploaded = await fetch(new URL(`/api/capture/upload?id=${id}`, app.base), { method: "POST", redirect: "manual", headers: { ...page, "content-type": "image/png" }, body: PNG });
    expect(uploaded.status).toBe(201);
    const confirm = await timed("/api/capture", JSON.stringify({ kind: "image", id, contentType: "image/png" }), json);
    expect(confirm.status).toBe(201);

    const token = generateToken();
    await sql`insert into public.capture_tokens (user_id, token_hash, label) values (${user.id}, ${hashToken(token)}, 'built slow AI')`;
    const fromToken = await timed("/api/capture", JSON.stringify({ kind: "note", note: "a made-up note from a token" }), { authorization: `Bearer ${token}`, "content-type": "application/json" });
    expect(fromToken.status).toBe(201);

    for (const [what, reply] of Object.entries({ note, link, confirm, fromToken })) {
      expect(reply.ms, `${what} took ${Math.round(reply.ms)} ms`).toBeLessThan(ANSWERS_WITHIN_MS);
    }
    // Every reply came while the provider was still holding the note's request.
    expect(Date.now() - firstAsked).toBeLessThan(HOLD_MS);
  });
});
