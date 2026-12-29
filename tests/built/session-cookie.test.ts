import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { legacySessionCookieName, sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { clientWithJar, cookieHeader, signIn, type Jar, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { startBuiltApp, type BuiltApp } from "./start-app";

// The session cookie of a production build (USE-70, threat 185). The build
// reads only `__Host-tuckaway-auth-token`. The same session sent under the
// unprefixed name or the name of earlier versions (`sb-<ref>-auth-token`),
// which a page on another subdomain or a plain-http reply could plant, is no
// session; the earlier versions' cookie is deleted; and every cookie the
// build writes is Secure, Path=/ and has no Domain. These requests are sent
// from Node over plain http, which applies no browser cookie rules, so they
// show what the server accepts, not what a browser would store. They are sent
// to a server of this file's own, with this run's made-up main key, so the
// owner's items are its saved items, not items that can't be read (USE-274).
// Needs `pnpm build` and the local Supabase stack.

let app: BuiltApp;
let BASE: string;
const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });
const PRODUCTION = sessionCookieOptions(true);
const SESSION = PRODUCTION.name!;
const UNPREFIXED = sessionCookieOptions(false).name!;
const OLD = legacySessionCookieName(inject("supabase").url);
const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };

let owner: TestUser;
let other: TestUser;
let ownerSession: SessionUser;
/** The other account with the authenticator app on: its full session, and one stopped after the email code. */
let otherComplete: SessionUser;
let otherHalf: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  BASE = app.base;
  owner = await createUserWithData("cookie-owner");
  other = await createUserWithData("cookie-other");
  await parkQueuedJobs(owner, other);
  ownerSession = await signIn(owner, { secure: true });
  otherComplete = await signIn(other, { secure: true });
  const service = clientWithJar(otherComplete.jar, otherComplete.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  otherHalf = await signIn(other, { secure: true });
}, 60_000);

afterAll(async () => {
  app?.stop();
  await deleteUser(owner);
  await deleteUser(other);
  await sql.end();
});

/** The session the jar holds, as one value, its chunks joined in order. */
function sessionValue(jar: Jar): string {
  const names = [...jar.keys()].filter((name) => name === SESSION || name.startsWith(`${SESSION}.`));
  const index = (name: string) => (name === SESSION ? -1 : Number(name.slice(SESSION.length + 1)));
  return names
    .sort((x, y) => index(x) - index(y))
    .map((name) => jar.get(name))
    .join("");
}

/** That session as a cookie header under another name, whole or split in two as the library splits. */
function plantedAs(jar: Jar, name: string, chunked: boolean): string {
  const value = sessionValue(jar);
  if (!chunked) return `${name}=${value}`;
  const half = Math.floor(value.length / 2);
  return `${name}.0=${value.slice(0, half)}; ${name}.1=${value.slice(half)}`;
}

function get(path: string, cookie: string | undefined, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(new URL(path, BASE), { redirect: "manual", headers: { ...headers, ...(cookie ? { cookie } : {}) } });
}

/** The Set-Cookie lines of a reply, each as its name and its lowercased attributes. */
function setCookies(reply: Response): { name: string; value: string; attributes: string[] }[] {
  return reply.headers.getSetCookie().map((line) => {
    const [pair, ...rest] = line.split(/;\s*/);
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), attributes: rest.map((part) => part.toLowerCase()) };
  });
}

/** Every cookie the build writes: Secure, Path=/, and no Domain. */
function expectHostOnlySecure(reply: Response) {
  for (const { name, attributes } of setCookies(reply)) {
    expect(attributes, name).toEqual(expect.arrayContaining(["secure", "path=/"]));
    expect(attributes.some((part) => part.startsWith("domain")), name).toBe(false);
  }
}

const signInPath = (reply: Response) => new URL(reply.headers.get("location") ?? "", BASE).pathname;

describe("the owner's own __Host- session (the positive case)", () => {
  it("is served: the home page, the owner's items, and the session check", async () => {
    const cookie = cookieHeader(ownerSession.jar);
    expect(Object.keys(Object.fromEntries(ownerSession.jar)).every((name) => name.startsWith("__Host-"))).toBe(true);
    expect((await get("/", cookie)).status).toBe(200);
    const items = await get("/api/items", cookie, SAME_ORIGIN);
    expect(items.status).toBe(200);
    expect(((await items.json()) as { owner: string }).owner).toBe(owner.id);
    expect((await get("/api/session", cookie, { ...SAME_ORIGIN, "x-tuckaway-account": owner.id })).status).toBe(204);
  });
});

describe.each([
  ["the unprefixed name", UNPREFIXED],
  ["the name of earlier versions", OLD],
])("the owner's session under %s", (_what, name) => {
  it.each([false, true])("is no session (chunked: %s): sign-in for a page, 401 for an endpoint", async (chunked) => {
    const cookie = plantedAs(ownerSession.jar, name, chunked);
    const home = await get("/", cookie);
    expect(home.status).toBe(307);
    expect(signInPath(home)).toBe("/sign-in");
    expectHostOnlySecure(home);
    for (const path of ["/api/items", "/api/session"]) {
      const reply = await get(path, cookie, { ...SAME_ORIGIN, "x-tuckaway-account": owner.id });
      expect(reply.status, path).toBe(401);
      expectHostOnlySecure(reply);
    }
  });
});

describe("the cookie of earlier versions", () => {
  it.each([false, true])("is deleted from the browser at the first request (chunked: %s), Secure, HttpOnly, Path=/, no Domain, with no ended marker", async (chunked) => {
    const cookie = `${plantedAs(ownerSession.jar, OLD, chunked)}; theme=dark`;
    for (const path of ["/", "/api/items"]) {
      const reply = await get(path, cookie, SAME_ORIGIN);
      const lines = setCookies(reply);
      const sent = chunked ? [`${OLD}.0`, `${OLD}.1`] : [OLD];
      for (const name of sent) {
        const deletions = lines.filter((line) => line.name === name);
        expect(deletions, `${path} ${name}`).toHaveLength(1);
        expect(deletions[0].value).toBe("");
        expect(deletions[0].attributes).toEqual(expect.arrayContaining(["path=/", "max-age=0", "secure", "httponly", "samesite=lax"]));
        expect(deletions[0].attributes.some((part) => part.startsWith("domain"))).toBe(false);
      }
      // Nothing else is written: no ended marker, and the other cookie is not touched.
      expect(lines.map((line) => line.name).sort(), path).toEqual([...sent].sort());
    }
  });

  it("is not deleted when it is not there", async () => {
    const reply = await get("/", cookieHeader(ownerSession.jar));
    expect(setCookies(reply).filter((line) => line.name.startsWith("sb-"))).toEqual([]);
  });
});

describe("a session ended on the server", () => {
  it("is cleared under the __Host- name and leaves a __Host- ended marker, all Secure, Path=/ and no Domain", async () => {
    const ending = await signIn(owner, { secure: true });
    const { access_token: token } = JSON.parse(Buffer.from(sessionValue(ending.jar).slice("base64-".length), "base64url").toString("utf8")) as { access_token: string };
    const { error } = await admin.auth.admin.signOut(token, "local");
    expect(error).toBeNull();

    const reply = await get("/", cookieHeader(ending.jar));
    expect(reply.status).toBe(307);
    expect(signInPath(reply)).toBe("/sign-in");
    const lines = setCookies(reply);
    // A positive case: the reply writes cookies, so the checks below are not vacuous.
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const line of lines) expect(line.name.startsWith("__Host-"), line.name).toBe(true);
    expectHostOnlySecure(reply);
    const cleared = lines.filter((line) => line.name === SESSION || line.name.startsWith(`${SESSION}.`));
    expect(cleared.length).toBeGreaterThan(0);
    for (const line of cleared) expect(line.value, line.name).toBe("");
    expect(lines.find((line) => line.name === "__Host-tuckaway-session-ended")?.value).toBe("1");
  });
});

// USE-265: a session of a stopped account, in a production build. The account
// is one of its own, stopped directly without ending the session, and the
// stop is lifted afterwards.
describe("a session of a stopped account", () => {
  it("is cleared under the __Host- name at its next page, with the __Host- marker's stopped value, all Secure, Path=/ and no Domain", async () => {
    const stopped = await createUserWithData("cookie-stopped");
    try {
      await parkQueuedJobs(stopped);
      const session = await signIn(stopped, { secure: true });
      // The positive case: before the stop, the same cookies are served.
      expect((await get("/", cookieHeader(session.jar))).status).toBe(200);
      await sql`update auth.users set banned_until = now() + interval '100 years' where id = ${stopped.id}`;
      try {
        const reply = await get("/", cookieHeader(session.jar));
        expect(reply.status).toBe(307);
        expect(signInPath(reply)).toBe("/sign-in");
        const lines = setCookies(reply);
        expect(lines.length).toBeGreaterThanOrEqual(2);
        for (const line of lines) expect(line.name.startsWith("__Host-"), line.name).toBe(true);
        expectHostOnlySecure(reply);
        const cleared = lines.filter((line) => line.name === SESSION || line.name.startsWith(`${SESSION}.`));
        expect(cleared.length).toBeGreaterThan(0);
        for (const line of cleared) expect(line.value, line.name).toBe("");
        const marker = lines.find((line) => line.name === "__Host-tuckaway-session-ended");
        expect(marker?.value).toBe("stopped");
        expect(marker?.attributes).toEqual(expect.arrayContaining(["max-age=600", "path=/", "secure", "samesite=lax"]));
      } finally {
        await sql`update auth.users set banned_until = null where id = ${stopped.id}`;
      }
    } finally {
      await deleteUser(stopped);
    }
  });
});

// Cross-account: another account's session planted beside the owner's never
// changes whose data is served, and alone it is no session at all.
describe("another account's session planted beside the owner's", () => {
  const plantedOther = () => [plantedAs(otherComplete.jar, UNPREFIXED, false), plantedAs(otherComplete.jar, OLD, true)].join("; ");

  it("is the other account's own session under its __Host- name (the positive case)", async () => {
    const reply = await get("/api/items", cookieHeader(otherComplete.jar), SAME_ORIGIN);
    expect(reply.status).toBe(200);
    expect(((await reply.json()) as { owner: string }).owner).toBe(other.id);
  });

  it.each([
    ["after", (planted: string) => `${cookieHeader(ownerSession.jar)}; ${planted}`],
    ["before", (planted: string) => `${planted}; ${cookieHeader(ownerSession.jar)}`],
  ])("placed %s it, leaves the owner's items only, and the page check names the owner", async (_where, header) => {
    const cookie = header(plantedOther());
    const items = await get("/api/items", cookie, SAME_ORIGIN);
    expect(items.status).toBe(200);
    const body = (await items.json()) as { owner: string; items: { id: string }[] };
    expect(body.owner).toBe(owner.id);
    const ids = body.items.map((item) => item.id);
    expect(ids).toContain(owner.itemId);
    expect(ids).not.toContain(other.itemId);
    expect((await get("/api/items", cookie, { ...SAME_ORIGIN, "x-tuckaway-account": owner.id })).status).toBe(200);
    expect((await get("/api/items", cookie, { ...SAME_ORIGIN, "x-tuckaway-account": other.id })).status).toBe(409);
    expect((await get("/api/session", cookie, { ...SAME_ORIGIN, "x-tuckaway-account": owner.id })).status).toBe(204);
  });

  it("alone, is no session: 401 for every endpoint", async () => {
    const cookie = plantedOther();
    for (const path of ["/api/items", "/api/session", `/api/items/${other.itemId}`]) {
      expect((await get(path, cookie, { ...SAME_ORIGIN, "x-tuckaway-account": other.id })).status, path).toBe(401);
    }
  });
});

// Threat 150: a half-finished sign-in planted into the owner's browser.
describe("another account's half-finished sign-in (email code only)", () => {
  it("under its __Host- name reaches the app-code step (the positive case)", async () => {
    expect((await get("/sign-in/app-code", cookieHeader(otherHalf.jar))).status).toBe(200);
  });

  it.each([
    ["the unprefixed name", UNPREFIXED],
    ["the name of earlier versions", OLD],
  ])("under %s reaches neither the app-code step nor any endpoint as a session", async (_what, name) => {
    for (const chunked of [false, true]) {
      const cookie = plantedAs(otherHalf.jar, name, chunked);
      const step = await get("/sign-in/app-code", cookie);
      expect(step.status).toBe(307);
      expect(signInPath(step)).toBe("/sign-in");
      for (const path of ["/api/items", "/api/session"]) {
        expect((await get(path, cookie, { ...SAME_ORIGIN, "x-tuckaway-account": other.id })).status, path).toBe(401);
      }
    }
  });
});
