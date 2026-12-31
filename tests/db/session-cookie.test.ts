import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isSessionCookie, sessionCookieOptions } from "@/lib/supabase/cookie-options";

import { BEFORE, clientWithJar, signIn, type SessionUser } from "./app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "./helpers";

// The session cookie as the installed sign-in library really writes it, with
// real code sign-ins (USE-70, threat 185). A production build writes
// `__Host-tuckaway-auth-token`, Secure, HttpOnly, Path=/ and no Domain. Tests
// and `next dev` write `tuckaway-auth-token` without Secure. A session written
// in one mode is not read in the other, so a planted cookie of the other name
// is no session.
//
// Since USE-409 the cookie holds none of the account's stored details, so one
// is enough. Before, a session of more than about 3 KB was split into `.0`,
// `.1`…, every chunk prefixed, and browsers still hold those. Needs the local
// Supabase stack.

const PRODUCTION = sessionCookieOptions(true);
const LOCAL = sessionCookieOptions(false);

let plain: TestUser;
let padded: TestUser;

beforeAll(async () => {
  plain = await createUserWithData("cookie-plain");
  padded = await createUserWithData("cookie-large");
  await parkQueuedJobs(plain, padded);
  // About 6 KB of the account's own details, with which a session was split before USE-409.
  const { error } = await admin.auth.admin.updateUserById(padded.id, { user_metadata: { padding: "p".repeat(6_000) } });
  if (error) throw new Error(`pad the profile: ${error.message}`);
});

afterAll(async () => {
  await deleteUser(plain);
  await deleteUser(padded);
});

/** Whose session the jar holds, read by a client in this mode, or null for none. */
async function whoseSession(session: SessionUser, options = session.cookieOptions): Promise<string | null> {
  const { data, error } = await clientWithJar(new Map(session.jar), options).auth.getClaims();
  return error ? null : ((data?.claims.sub as string | undefined) ?? null);
}

function expectWrittenIn(session: SessionUser, options: typeof PRODUCTION) {
  // A positive case first: the sign-in wrote something, so the checks below are not vacuous.
  expect(session.writes.length).toBeGreaterThan(0);
  for (const { name, value, options: written } of session.writes) {
    expect(isSessionCookie(name, options), name).toBe(true);
    expect(value.length, name).toBeGreaterThan(0);
    expect(written, name).toMatchObject({ secure: options.secure, httpOnly: true, path: "/", sameSite: "lax" });
    expect(written, name).not.toHaveProperty("domain");
    expect(written, name).not.toHaveProperty("name");
  }
  for (const name of session.jar.keys()) expect(isSessionCookie(name, options), name).toBe(true);
}

describe("a sign-in as a production build makes it", () => {
  it("writes only __Host-tuckaway-auth-token, Secure, HttpOnly, Path=/ and no Domain, and the session is the user's", async () => {
    const session = await signIn(plain, { secure: true });
    expect([...session.jar.keys()]).toEqual(["__Host-tuckaway-auth-token"]);
    expectWrittenIn(session, PRODUCTION);
    expect(await whoseSession(session)).toBe(plain.id);
  });

  it("writes one cookie, no longer for an account with many details than for one with none", async () => {
    const [none, many] = [await signIn(plain, { secure: true }), await signIn(padded, { secure: true })];
    expect([...many.jar.keys()]).toEqual(["__Host-tuckaway-auth-token"]);
    expectWrittenIn(many, PRODUCTION);
    expect(await whoseSession(many)).toBe(padded.id);
    // The two addresses are of one length.
    const [short, long] = [none, many].map((session) => session.jar.get("__Host-tuckaway-auth-token")!.length);
    expect(long).toBe(short);
  });

  it("reads a session from before USE-409 back from its prefixed chunks as the user's", async () => {
    const session = await signIn(padded, { secure: true, encode: BEFORE });
    const names = [...session.jar.keys()].sort();
    expect(names.length).toBeGreaterThanOrEqual(2);
    expect(names.slice(0, 2)).toEqual(["__Host-tuckaway-auth-token.0", "__Host-tuckaway-auth-token.1"]);
    for (const name of names) expect(name.startsWith("__Host-tuckaway-auth-token.")).toBe(true);
    expectWrittenIn(session, PRODUCTION);
    expect(await whoseSession(session)).toBe(padded.id);
  });

  it("is no session to a client of the development mode", async () => {
    const session = await signIn(plain, { secure: true });
    expect(await whoseSession(session, LOCAL)).toBeNull();
  });
});

describe("a sign-in under tests and next dev", () => {
  it("writes tuckaway-auth-token without Secure, and the session is the user's", async () => {
    const session = await signIn(plain);
    expect(session.cookieOptions).toEqual(LOCAL);
    expect([...session.jar.keys()]).toEqual(["tuckaway-auth-token"]);
    expectWrittenIn(session, LOCAL);
    expect(await whoseSession(session)).toBe(plain.id);
  });

  it("reads a session from before USE-409 back from its unprefixed chunks", async () => {
    const session = await signIn(padded, { encode: BEFORE });
    const names = [...session.jar.keys()].sort();
    expect(names.slice(0, 2)).toEqual(["tuckaway-auth-token.0", "tuckaway-auth-token.1"]);
    expectWrittenIn(session, LOCAL);
    expect(await whoseSession(session)).toBe(padded.id);
  });

  it("is no session to a client of the production mode: a planted unprefixed cookie is not read there", async () => {
    const session = await signIn(plain);
    expect(await whoseSession(session, PRODUCTION)).toBeNull();
  });
});
