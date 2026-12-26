import { randomUUID } from "node:crypto";
import { request } from "node:http";

import { combineChunks, createChunks, isChunkLike, stringFromBase64URL, stringToBase64URL } from "@supabase/ssr";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { generateToken, hashToken } from "@/lib/tokens/format";
import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { signIn, type Jar, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { claimsFor, madeUpToken, part, storedSession } from "../made-up-signing-keys";
import { startBuiltApp, type BuiltApp, type SignInGate } from "./start-app";

// The refresh guard (USE-225, the plan's test 11) on the built app and the
// local stack: a script's hand-made session cookies, from one network address
// and from many, and the people signed in at other addresses. The file starts
// its own server with the sign-in gate in it (sign-in-gate.mjs), which plays
// the hosted service's refresh allowance for the server's address (30 at
// once, then one every 2 seconds) and counts the calls the guard must not
// cause. `next start` keeps an `x-forwarded-for` the test sends, so each
// request names its own address, as Vercel's would.
//
// The guard reads the signing mode from the local key set. These cases are
// for a sign-in service that publishes its keys, as the hosted project does;
// the first check says so if the local one doesn't.

const local = inject("supabase");
const SESSION = sessionCookieOptions(true).name!;
const MARKER = "__Host-tuckaway-session-ended";

let app: BuiltApp & { gate: SignInGate };
let localKey: { alg: string; kid: string };
let person: SessionUser;
let other: SessionUser;
let token: string;

type Reply = { status: number; headers: Map<string, string[]>; body: string };

/** One request, no redirects followed, every header line kept. */
function send(pathname: string, options: { method?: string; cookie?: string; from?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.cookie) headers.cookie = options.cookie;
    if (options.from) headers["x-forwarded-for"] = options.from;
    const base = new URL(app.base);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers }, (res) => {
      const lines = new Map<string, string[]>();
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        lines.set(name, [...(lines.get(name) ?? []), res.rawHeaders[i + 1]]);
      }
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: lines, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

/** `count` requests, `at once` at a time. */
async function sendAll(count: number, atOnce: number, one: (i: number) => Promise<Reply>): Promise<Reply[]> {
  const replies: Reply[] = [];
  for (let start = 0; start < count; start += atOnce) {
    replies.push(...(await Promise.all(Array.from({ length: Math.min(atOnce, count - start) }, (_, offset) => one(start + offset)))));
  }
  return replies;
}

const header = (reply: Reply, name: string) => reply.headers.get(name) ?? [];
const cookieLine = (jar: Jar) => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
const clearsSession = (reply: Reply) => header(reply, "set-cookie").some((line) => line.startsWith(`${SESSION}=;`));
const marker = (reply: Reply) => header(reply, "set-cookie").find((line) => line.startsWith(`${MARKER}=`))?.split(";")[0].slice(MARKER.length + 1) ?? null;
const isBusy = (reply: Reply) => reply.status === 503 && header(reply, "x-tuckaway-busy")[0] === "1" && header(reply, "retry-after")[0] === "60";

/** The jar after the reply's Set-Cookie lines, as a browser keeps them. */
function applied(jar: Jar, reply: Reply): Jar {
  const next = new Map(jar);
  for (const line of header(reply, "set-cookie")) {
    const [pair, ...attributes] = line.split(";");
    const name = pair.slice(0, pair.indexOf("="));
    const value = pair.slice(pair.indexOf("=") + 1);
    if (value === "" || attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))) next.delete(name);
    else next.set(name, value);
  }
  return next;
}

/** The session stored in `jar`, whole or in chunks. */
async function stored(jar: Jar): Promise<{ access_token: string; refresh_token: string; expires_at: number }> {
  const value = await combineChunks(SESSION, (name) => jar.get(name));
  if (!value?.startsWith("base64-")) throw new Error("no session cookie");
  return JSON.parse(stringFromBase64URL(value.slice("base64-".length)));
}

/** `jar` with its session changed by `change`, written back as @supabase/ssr writes it. */
async function rewritten(jar: Jar, change: (session: Record<string, unknown>) => void): Promise<Jar> {
  const session = (await stored(jar)) as unknown as Record<string, unknown>;
  change(session);
  const next = new Map([...jar].filter(([name]) => !isChunkLike(name, SESSION)));
  for (const chunk of createChunks(SESSION, `base64-${stringToBase64URL(JSON.stringify(session))}`)) next.set(chunk.name, chunk.value);
  return next;
}

/** Ten minutes ago: the proxy must refresh it. */
const ranOut = () => Math.floor(Date.now() / 1000) - 600;

/** A session cookie that never existed: a token with `header` and a signature nobody made, claiming to have run out. */
const handMade = (header: Record<string, unknown>, expiresAt = ranOut()) =>
  `${SESSION}=base64-${part(storedSession(madeUpToken({ ...header, typ: "JWT" }, claimsFor(randomUUID(), randomUUID(), expiresAt)), `made-up-${randomUUID()}`, expiresAt))}`;

/** What the gate saw during `step`: the refreshes, and the other calls by name. */
async function seen<T>(step: () => Promise<T>): Promise<{ result: T; refreshes: string[]; others: string[] }> {
  const refreshesFrom = app.gate.calls().length;
  const othersFrom = app.gate.others().length;
  const result = await step();
  return { result, refreshes: app.gate.calls().slice(refreshesFrom), others: app.gate.others().slice(othersFrom) };
}

beforeAll(async () => {
  // The busy cause's line goes to stdout. The run's own content key and the
  // secret key, so a capture with a token saves here.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey }, { stdout: true, signInGate: true });
  const keySet = (await (await fetch(`${local.url}/auth/v1/.well-known/jwks.json`, { headers: { apikey: local.anonKey } })).json()) as { keys?: Array<{ alg?: string; kid?: string }> };
  const published = keySet.keys?.find((key) => key.kid && key.alg);
  localKey = { alg: published?.alg ?? "", kid: published?.kid ?? "" };
  person = await signIn(await createUserWithData("built-guard-person"), { secure: true });
  other = await signIn(await createUserWithData("built-guard-other"), { secure: true });
  await parkQueuedJobs(person);
  token = generateToken();
  const { error } = await admin.from("capture_tokens").insert({ user_id: person.id, token_hash: hashToken(token), label: "built guard phone" });
  if (error) throw new Error(`token: ${error.message}`);
}, 90_000);

afterAll(async () => {
  app?.stop();
  await deleteUser(person);
  await deleteUser(other);
});

describe("the refresh guard on the built app", () => {
  it("finds the local sign-in service publishing an asymmetric signing key, and its own sessions signed with it", async () => {
    expect(["ES256", "RS256", "ES384", "ES512"], "the local sign-in service publishes no asymmetric signing key").toContain(localKey.alg);
    const header = JSON.parse(stringFromBase64URL((await stored(person.jar)).access_token.split(".")[0])) as { alg: string; kid: string };
    expect(header).toMatchObject(localKey);
  });

  it("makes no call for 1,000 made-up signatures on the local key id from one address, and 1,000 from 50", { timeout: 120_000 }, async () => {
    app.gate.bucket();
    const { result: replies, refreshes, others } = await seen(async () => [
      ...(await sendAll(1000, 25, () => send("/api/items", { cookie: handMade(localKey), from: "203.0.113.1" }))),
      ...(await sendAll(1000, 25, (i) => send("/api/items", { cookie: handMade(localKey), from: `203.0.113.${10 + (i % 50)}` }))),
    ]);
    for (const reply of replies) {
      expect(reply.status).toBe(401);
      expect(clearsSession(reply)).toBe(true);
      expect(marker(reply)).toBeNull();
    }
    expect(refreshes).toEqual([]);
    expect(others.filter((name) => name !== "keys")).toEqual([]);
    expect(others.length).toBeLessThanOrEqual(1);
  });

  it("lets made-up key ids and HS256 tokens from 1,000 addresses reach the refresh only through the shared allowance, never /user, and a person signed in elsewhere still refreshes", { timeout: 120_000 }, async () => {
    app.gate.bucket();
    const started = Date.now();
    const { result: replies, refreshes, others } = await seen(() =>
      sendAll(1000, 25, (i) => send("/api/items", { cookie: handMade(i % 2 ? { alg: "HS256" } : { alg: localKey.alg, kid: `made-up-${i}` }), from: `198.18.${i >> 8}.${i & 255}` })),
    );
    const minutes = Math.floor((Date.now() - started) / 60_000);
    // Each one sent was refused by the service: not a session.
    expect(refreshes.length).toBeGreaterThan(0);
    expect(refreshes.length).toBeLessThanOrEqual(6 + minutes);
    expect(refreshes).toEqual(refreshes.map(() => "400"));
    expect(others.filter((name) => name === "user" || name === "logout")).toEqual([]);
    for (const reply of replies) {
      expect(marker(reply)).toBeNull();
      if (reply.status === 401) expect(clearsSession(reply)).toBe(true);
      else {
        expect(isBusy(reply)).toBe(true);
        expect(header(reply, "set-cookie")).toEqual([]);
      }
    }
    expect(replies.filter((reply) => reply.status === 401)).toHaveLength(refreshes.length);

    // Someone signed in, at another address, whose token has just run out.
    const due = await rewritten(person.jar, (session) => (session.expires_at = ranOut()));
    const { result: reply, refreshes: theirs } = await seen(() => send("/api/items", { cookie: cookieLine(due), from: "192.0.2.10" }));
    expect(reply.status).toBe(200);
    expect(theirs).toEqual(["200"]);
    person = { ...person, jar: applied(due, reply) };
  });

  it("gives one real access token with made-up refresh tokens only its session's 12, and leaves another account's session alone", { timeout: 60_000 }, async () => {
    app.gate.bucket();
    const accessToken = (await stored(other.jar)).access_token;
    const { result: replies, refreshes } = await seen(() =>
      sendAll(20, 5, (i) => send("/api/items", { cookie: `${SESSION}=base64-${part(storedSession(accessToken, `made-up-${i}`, ranOut()))}`, from: `203.0.113.${100 + i}` })),
    );
    expect(refreshes).toEqual(Array(12).fill("400"));
    expect(replies.filter(isBusy)).toHaveLength(8);

    const due = await rewritten(person.jar, (session) => (session.expires_at = ranOut()));
    const { result: reply, refreshes: theirs } = await seen(() => send("/api/items", { cookie: cookieLine(due), from: "203.0.113.200" }));
    expect(reply.status).toBe(200);
    expect(theirs).toEqual(["200"]);
    person = { ...person, jar: applied(due, reply) };
  });

  it("finds no session to end when Sign out is posted with a hand-made cookie: no logout, refresh or /user call, and the cookies cleared", async () => {
    const own = { "sec-fetch-site": "same-origin", origin: app.base, host: new URL(app.base).host };
    for (const cookie of [`${SESSION}=base64-${part({ access_token: "made.up", expires_at: ranOut() })}`, handMade(localKey, ranOut() + 4200)]) {
      const { result: reply, refreshes, others } = await seen(() => send("/api/sign-out", { method: "POST", cookie, headers: own, from: "203.0.113.250" }));
      expect(reply.status).toBe(303);
      expect(header(reply, "location")).toEqual(["/sign-in"]);
      expect(clearsSession(reply)).toBe(true);
      expect(marker(reply)).toBe("out");
      expect(refreshes).toEqual([]);
      expect(others.filter((name) => name !== "keys")).toEqual([]);
    }
  });

  it("saves a capture with a token whose cookie is over a budget", { timeout: 60_000 }, async () => {
    app.gate.bucket();
    const from = "198.51.100.9";
    let busy: Reply | null = null;
    for (let i = 0; i < 20 && busy === null; i += 1) {
      const reply = await send("/api/items", { cookie: handMade({ alg: "HS256" }), from });
      if (reply.status === 503) busy = reply;
    }
    expect(busy && isBusy(busy), "the guard never held the cookie back").toBe(true);

    const reply = await send("/api/capture", {
      method: "POST",
      cookie: handMade({ alg: "HS256" }),
      from,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "note", note: "over the budget" }),
    });
    expect(reply.status).toBe(201);
    const { id } = JSON.parse(reply.body) as { id: string };
    const { data } = await admin.from("items").select("user_id").eq("id", id).single();
    expect(data).toEqual({ user_id: person.id });
    expect(header(reply, "set-cookie")).toEqual([]);
  });
});
