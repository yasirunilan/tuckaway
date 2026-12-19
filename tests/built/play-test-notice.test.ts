import { readFileSync } from "node:fs";
import { request } from "node:http";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The invitation to the Play test (USE-174) through the real server: home
// drawn for an Android browser and for a computer, and the close endpoint
// behind the real proxy, across accounts. Each part starts its own server
// with the settings it needs, all made up. Needs `pnpm build` (against the
// local stack) and the local Supabase stack.

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const PACKAGE = "com.example.tuckaway";
const FINGERPRINT = Array.from({ length: 32 }, (_, n) => (n * 7).toString(16).padStart(2, "0").toUpperCase()).join(":");
const OPT_IN = `https://play.google.com/apps/testing/${PACKAGE}`;
const GROUP = "https://groups.google.com/g/tuckaway-testers";
const HEADING = "Help bring Tuckaway to Google Play";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const COMPUTER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
/** The server opens the accounts' items with the run's own made-up main key, which planted their account keys. */
const KEY = () => ({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
const ANDROID_APP = { ANDROID_APP_PACKAGE: PACKAGE, ANDROID_APP_SHA256: FINGERPRINT };

type Reply = { status: number; body: string };

function send(app: BuiltApp, pathname: string, options: { method?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const base = new URL(app.base);
    const req = request({ host: base.hostname, port: base.port, path: pathname, method: options.method ?? "GET", headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

/** Home as this browser loads it. */
const home = (app: BuiltApp, user: SessionUser, userAgent: string) => send(app, "/", { headers: { cookie: cookieHeader(user.jar), "user-agent": userAgent } });

/** The close, as the app's own page sends it unless `headers` say otherwise. */
const close = (app: BuiltApp, user: SessionUser, page: string, headers: Record<string, string> = {}) =>
  send(app, "/api/play-test-notice/close", {
    method: "POST",
    headers: { cookie: cookieHeader(user.jar), origin: app.base, "sec-fetch-site": "same-origin", "x-tuckaway-account": page, "user-agent": ANDROID, ...headers },
  });

/** The `<a>` tag that links to `href` in the page, or null. */
const linkTo = (html: string, href: string) => html.match(new RegExp(`<a [^>]*href="${href.replace(/[.]/g, "\\.")}"[^>]*>`))?.[0] ?? null;

async function closed(user: SessionUser): Promise<boolean[]> {
  const rows = await sql`select play_test_notice_closed from public.user_settings where user_id = ${user.id}`;
  return rows.map((row) => row.play_test_notice_closed as boolean);
}

let a: SessionUser;
let b: SessionUser;

beforeAll(async () => {
  const [alice, bob] = await Promise.all([createUserWithData("built-play-test-a"), createUserWithData("built-play-test-b")]);
  await parkQueuedJobs(alice, bob);
  [a, b] = await Promise.all([signIn(alice, { secure: true }), signIn(bob, { secure: true })]);
}, 60_000);

afterAll(async () => {
  await sql`delete from public.user_settings where user_id in (${a.id}, ${b.id})`;
  await Promise.all([deleteUser(a), deleteUser(b)]);
  await sql.end();
});

describe("with both links set", () => {
  let app: BuiltApp;

  beforeAll(async () => {
    app = await startBuiltApp({ ...KEY(), ...ANDROID_APP, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: GROUP });
  }, 60_000);

  afterAll(() => app?.stop());

  it("draws it on home for an Android browser, the group's link first, each in a new tab, and never for a computer or an iPhone", async () => {
    const android = await home(app, a, ANDROID);
    expect(android.status).toBe(200);
    expect(android.body).toContain(HEADING);
    const group = linkTo(android.body, GROUP);
    const optIn = linkTo(android.body, OPT_IN);
    for (const tag of [group, optIn]) {
      expect(tag).toContain('target="_blank"');
      expect(tag).toContain('rel="noopener noreferrer"');
    }
    expect(android.body.indexOf(group!)).toBeLessThan(android.body.indexOf(optIn!));
    for (const userAgent of [COMPUTER, IPHONE]) {
      const other = await home(app, a, userAgent);
      expect(other.status).toBe(200);
      expect(other.body).not.toContain(HEADING);
      expect(other.body).not.toContain(GROUP);
      expect(other.body).not.toContain(OPT_IN);
    }
  });

  it("refuses B's session for A's page with 409 and changes nothing; B's own close sets B's record only, and home stops drawing it for B", async () => {
    const crossed = await close(app, b, a.id);
    expect(crossed.status).toBe(409);
    expect(JSON.parse(crossed.body)).toMatchObject({ error: "account_changed" });
    expect(await closed(a)).toEqual([]);
    expect(await closed(b)).toEqual([]);

    const own = await close(app, b, b.id);
    expect({ status: own.status, body: JSON.parse(own.body) }).toEqual({ status: 200, body: { closed: true } });
    expect(await closed(b)).toEqual([true]);
    expect(await closed(a)).toEqual([]);
    expect((await home(app, b, ANDROID)).body).not.toContain(HEADING);
    expect((await home(app, a, ANDROID)).body).toContain(HEADING);
  });

  it("refuses a close from another site, and one that carries a capture token, with 403, and writes nothing", async () => {
    const foreign = await close(app, a, a.id, { origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    expect(foreign.status).toBe(403);
    const token = await close(app, a, a.id, { authorization: "Bearer tk_not_a_real_token" });
    expect(token.status).toBe(403);
    expect(await closed(a)).toEqual([]);
  });

  it("logs nothing about the settings while they are right", () => {
    expect(readFileSync(app.log, "utf8")).not.toMatch(/PLAY_TEST_/);
  });
});

describe("with the links blank", () => {
  let app: BuiltApp;

  beforeAll(async () => {
    app = await startBuiltApp({ ...KEY(), ...ANDROID_APP, PLAY_TEST_OPT_IN_URL: "", PLAY_TEST_GROUP_URL: "" });
  }, 60_000);

  afterAll(() => app?.stop());

  it("draws it for nobody, answers a close 404 and writes no row, and logs nothing about it", async () => {
    expect((await home(app, a, ANDROID)).body).not.toContain(HEADING);
    const reply = await close(app, a, a.id);
    expect({ status: reply.status, body: JSON.parse(reply.body) }).toEqual({ status: 404, body: { error: "not_found", message: "There is nothing at this address." } });
    expect(await closed(a)).toEqual([]);
    expect(readFileSync(app.log, "utf8")).not.toMatch(/PLAY_TEST_/);
  });
});

describe("with a group address that is not a Google Group", () => {
  const WRONG = "https://groups.google.com.evil.example/g/tuckaway-testers";
  let app: BuiltApp;

  beforeAll(async () => {
    app = await startBuiltApp({ ...KEY(), ...ANDROID_APP, PLAY_TEST_OPT_IN_URL: OPT_IN, PLAY_TEST_GROUP_URL: WRONG });
  }, 60_000);

  afterAll(() => app?.stop());

  it("draws it for nobody, answers a close 404, and the server log names the setting once, never its value", async () => {
    for (let i = 0; i < 2; i += 1) expect((await home(app, a, ANDROID)).body).not.toContain(HEADING);
    expect((await close(app, a, a.id)).status).toBe(404);
    expect(await closed(a)).toEqual([]);
    const log = readFileSync(app.log, "utf8");
    expect(log.match(/PLAY_TEST_[A-Z_]+[^\n]*/g)).toEqual(["PLAY_TEST_GROUP_URL is blank or not a Google Group address; the Play test invitation is off. See .env.example."]);
    expect(log).not.toContain("evil.example");
  });
});
