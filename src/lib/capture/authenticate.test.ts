import { beforeEach, describe, expect, it } from "vitest";

import { generateToken, hashToken } from "@/lib/tokens/format";

import { authenticate, type Authenticators } from "./authenticate";
import type { CaptureContext } from "./context";

const context = (auth: CaptureContext["auth"], userId: string): CaptureContext => ({
  auth,
  userId,
  insertItem: async () => "created",
  createUploadUrl: async () => "exists",
  fileInfo: async () => null,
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

  it.each([
    ["an empty header", ""],
    ["the scheme alone", "Bearer"],
    ["the scheme and a space", "Bearer "],
    ["no scheme", TOKEN],
    ["another scheme", `Basic ${TOKEN}`],
    ["a token one character short", `Bearer ${TOKEN.slice(0, -1)}`],
    ["a token one character long", `Bearer ${TOKEN}A`],
    ["a token without its prefix", `Bearer ${TOKEN.slice(4)}`],
    ["two tokens", `Bearer ${TOKEN} ${TOKEN}`],
    ["two header values joined", `Bearer ${TOKEN}, Bearer ${TOKEN}`],
    ["a stored hash instead of a token", `Bearer ${hashToken(TOKEN)}`],
    ["a session token", "Bearer eyJhbGciOiJIUzI1NiJ9.e30.x"],
  ])("refuses %s before the database is asked, even from a signed-in browser", async (_name, value) => {
    expect(await authenticate(request({ authorization: value }), by)).toBeNull();
    expect(tokenCalls).toEqual([]);
    expect(sessionCalls).toBe(0);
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
