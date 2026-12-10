import { beforeEach, describe, expect, it } from "vitest";

import { newWrappedCandidate, openAccountKey } from "@/lib/crypto";
import { generateToken, hashToken } from "@/lib/tokens/format";

import { authenticate, type Authenticators } from "./authenticate";
import type { CaptureContext } from "./context";

const context = (auth: CaptureContext["auth"], userId: string): CaptureContext => ({
  auth,
  userId,
  takeRequest: async () => ({ outcome: "allowed" }),
  accountKey: async () => openAccountKey(userId, newWrappedCandidate(userId)),
  insertItem: async () => ({ outcome: "created", skipAi: null }),
  storeFile: async () => "exists",
  idDeleted: async () => false,
  fileInfo: async () => null,
  fileSpace: async () => null,
});

const SESSION_USER = "11111111-1111-4111-8111-111111111111";
const TOKEN_USER = "22222222-2222-4222-8222-222222222222";
const TOKEN = generateToken();

let sessionCalls: number;
let tokenCalls: string[];
let signedIn: boolean;
let by: Authenticators;

beforeEach(() => {
  sessionCalls = 0;
  tokenCalls = [];
  signedIn = true;
  by = {
    async session() {
      sessionCalls += 1;
      return signedIn ? context("session", SESSION_USER) : null;
    },
    async token(tokenHash) {
      tokenCalls.push(tokenHash);
      return tokenHash === hashToken(TOKEN) ? context("token", TOKEN_USER) : null;
    },
  };
});

function request(headers: Record<string, string> = {}, url = "https://tuckaway.example/api/capture"): Request {
  return new Request(url, { method: "POST", headers, body: "{}" });
}

describe("authenticate", () => {
  it("uses the session when there is no Authorization header", async () => {
    expect(await authenticate(request(), by)).toMatchObject({ auth: "session", userId: SESSION_USER });
    expect(tokenCalls).toEqual([]);
  });

  it("refuses a request with neither a token nor a session", async () => {
    signedIn = false;
    expect(await authenticate(request(), by)).toBeNull();
    expect(sessionCalls).toBe(1);
  });

  it("uses the token when one is sent, looks it up by hash, and never looks at the session", async () => {
    const who = await authenticate(request({ authorization: `Bearer ${TOKEN}`, cookie: "sb-session=anything" }), by);
    expect(who).toMatchObject({ auth: "token", userId: TOKEN_USER });
    expect(tokenCalls).toEqual([hashToken(TOKEN)]);
    expect(sessionCalls).toBe(0);
  });

  it.each(["bearer", "BEARER", "Bearer"])("accepts the scheme written as %s", async (scheme) => {
    expect(await authenticate(request({ authorization: `${scheme} ${TOKEN}` }), by)).toMatchObject({ auth: "token" });
  });

  it("refuses a well-formed token that was never issued, without falling back to the session", async () => {
    const other = generateToken();
    expect(await authenticate(request({ authorization: `Bearer ${other}` }), by)).toBeNull();
    expect(tokenCalls).toEqual([hashToken(other)]);
    expect(sessionCalls).toBe(0);
  });

  // Anything that names the Bearer scheme is a token request, whatever follows.
  it.each([
    ["the scheme alone", "Bearer"],
    ["the scheme in small letters alone", "bearer"],
    ["the scheme and a space", "Bearer "],
    ["the scheme and a comma", `Bearer,${TOKEN}`],
    ["the scheme and a tab", `Bearer\t${TOKEN}`],
    ["the scheme and two spaces", `Bearer  ${TOKEN}`],
    ["a token one character short", `Bearer ${TOKEN.slice(0, -1)}`],
    ["a token one character long", `Bearer ${TOKEN}A`],
    ["a token without its prefix", `Bearer ${TOKEN.slice(4)}`],
    ["two tokens", `Bearer ${TOKEN} ${TOKEN}`],
    // Not what the server passes on for a request with two header lines: it
    // keeps the first and drops the rest (tested against a real server in
    // tests/db/token-capture.test.ts). This is what a client or a proxy
    // sends if it joins two values into one line itself.
    ["two values joined into one line", `Bearer ${TOKEN}, Bearer ${TOKEN}`],
    ["a good value joined with a bad one", `Bearer ${TOKEN}, Bearer nope`],
    ["a Bearer value joined with a Basic one", `Bearer ${TOKEN}, Basic abc`],
    ["a stored hash instead of a token", `Bearer ${hashToken(TOKEN)}`],
    ["a session token", "Bearer eyJhbGciOiJIUzI1NiJ9.e30.x"],
  ])("refuses %s before the database is asked, even from a signed-in browser", async (_name, value) => {
    expect(await authenticate(request({ authorization: value, cookie: "sb-session=anything" }), by)).toBeNull();
    expect(tokenCalls).toEqual([]);
    expect(sessionCalls).toBe(0);
  });

  // A header that is not ours. A reverse proxy may add one to every request.
  const NOT_BEARER: [string, string][] = [
    ["HTTP Basic credentials", "Basic dXNlcjpwYXNz"],
    ["Basic with a token as its value", `Basic ${TOKEN}`],
    ["a Digest header", 'Digest username="u", realm="r"'],
    ["a scheme that only starts with the word", `Bearerx ${TOKEN}`],
    ["a scheme that only starts with the word and a dash", `Bearer-ish ${TOKEN}`],
    ["a Basic value joined with a Bearer one", `Basic abc, Bearer ${TOKEN}`],
    ["a token with no scheme", TOKEN],
    ["an empty header", ""],
  ];

  it.each(NOT_BEARER)("ignores %s and uses the session", async (_name, value) => {
    expect(await authenticate(request({ authorization: value }), by)).toMatchObject({ auth: "session", userId: SESSION_USER });
    expect(tokenCalls).toEqual([]);
    expect(sessionCalls).toBe(1);
  });

  it.each(NOT_BEARER)("gives %s nothing without a session: the header is never a credential", async (_name, value) => {
    signedIn = false;
    expect(await authenticate(request({ authorization: value }), by)).toBeNull();
    expect(tokenCalls).toEqual([]);
  });

  it("does not accept a token in the address", async () => {
    signedIn = false;
    const url = `https://tuckaway.example/api/capture?token=${TOKEN}&access_token=${TOKEN}&authorization=Bearer%20${TOKEN}`;
    expect(await authenticate(request({}, url), by)).toBeNull();
    expect(tokenCalls).toEqual([]);
  });

  it.each(["x-api-key", "x-capture-token", "apikey", "proxy-authorization"])("does not accept a token in the %s header", async (name) => {
    signedIn = false;
    expect(await authenticate(request({ [name]: `Bearer ${TOKEN}` }), by)).toBeNull();
    expect(tokenCalls).toEqual([]);
  });
});
