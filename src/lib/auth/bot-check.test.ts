import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkBotToken, SITEVERIFY_URL, TEST_SECRETS, type BotCheckDeps, type Fetcher } from "./bot-check";

// The security check on account creation (USE-103): each step of the
// architect's order, that nothing goes to Cloudflare when the check refuses
// first, exactly what is sent, and logs that never hold the token, the secret
// or the host name. No test reaches the network: the global fetch throws,
// and every test passes its own fetcher.

// Built from parts, so no secret scanner mistakes them for keys.
const SECRET = ["0x4AAAAAAA", "not-a-real-secret", "z".repeat(8)].join("_");
const TOKEN = ["0.token", "y".repeat(40)].join("-");
const HOST = "app.example.org";
const [PASS_SECRET, FAIL_SECRET, SPENT_SECRET] = TEST_SECRETS;

type Sent = { url: string; init: RequestInit };

function replying(status: number, body: unknown): { fetcher: Fetcher; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetcher: async (url, init) => {
      sent.push({ url, init });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    },
  };
}

const PASS = { success: true, hostname: HOST, action: "sign_up", challenge_ts: "2026-12-17T00:00:00.000Z", "error-codes": [] };

function deps(fetcher: Fetcher, env: Record<string, string | undefined> = { TURNSTILE_SECRET_KEY: SECRET }, extra: Partial<BotCheckDeps> = {}) {
  const logged: string[] = [];
  return { deps: { env, fetcher, log: (line: string) => void logged.push(line), ...extra } satisfies BotCheckDeps, logged };
}

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("a unit test reached the network");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("checkBotToken, before any call", () => {
  it("lets every request through with BOT_CHECK=off, off Vercel production, asking nobody", async () => {
    const { fetcher, sent } = replying(200, PASS);
    for (const vercelEnv of [undefined, "preview", "development"]) {
      const { deps: d, logged } = deps(fetcher, { BOT_CHECK: "off", VERCEL_ENV: vercelEnv });
      expect(await checkBotToken(undefined, HOST, d)).toBe(true);
      expect(logged).toEqual([]);
    }
    expect(sent).toEqual([]);
  });

  it("refuses with BOT_CHECK=off on Vercel production, asking nobody, whatever the keys", async () => {
    const { fetcher, sent } = replying(200, PASS);
    const { deps: d, logged } = deps(fetcher, { BOT_CHECK: "off", VERCEL_ENV: "production", TURNSTILE_SECRET_KEY: SECRET });
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: off_in_production"]);
    expect(sent).toEqual([]);
  });

  it.each(["OFF", "false", "0", "no", " off"])("treats BOT_CHECK=%j as not off", async (value) => {
    const { fetcher, sent } = replying(200, PASS);
    const { deps: d } = deps(fetcher, { BOT_CHECK: value, TURNSTILE_SECRET_KEY: SECRET });
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it.each([undefined, "", "   "])("refuses without a secret (%j), asking nobody", async (secret) => {
    const { fetcher, sent } = replying(200, PASS);
    const { deps: d, logged } = deps(fetcher, { TURNSTILE_SECRET_KEY: secret });
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: no_secret"]);
    expect(sent).toEqual([]);
  });

  it.each([
    ["no token", undefined],
    ["an empty token", ""],
    ["a token too long", "x".repeat(2049)],
    ["a number", 42],
    ["a file", new Blob(["x"])],
  ])("refuses %s, asking nobody", async (_name, token) => {
    const { fetcher, sent } = replying(200, PASS);
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(token, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: token_shape"]);
    expect(sent).toEqual([]);
  });

  it("takes a token of 2,048 characters, Cloudflare's longest", async () => {
    const { fetcher, sent } = replying(200, PASS);
    expect(await checkBotToken("x".repeat(2048), HOST, deps(fetcher).deps)).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it.each(TEST_SECRETS)("refuses Cloudflare's test secret %s on Vercel production, asking nobody", async (secret) => {
    const { fetcher, sent } = replying(200, PASS);
    const { deps: d, logged } = deps(fetcher, { TURNSTILE_SECRET_KEY: secret, VERCEL_ENV: "production" });
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: test_key_in_production"]);
    expect(sent).toEqual([]);
  });

  it("checks the secret before the token, and the token before the test key", async () => {
    const { fetcher } = replying(200, PASS);
    const first = deps(fetcher, { VERCEL_ENV: "production" });
    await checkBotToken(undefined, HOST, first.deps);
    const second = deps(fetcher, { TURNSTILE_SECRET_KEY: PASS_SECRET, VERCEL_ENV: "production" });
    await checkBotToken(undefined, HOST, second.deps);
    expect([...first.logged, ...second.logged]).toEqual(["bot check refused: no_secret", "bot check refused: token_shape"]);
  });
});

describe("checkBotToken, the call", () => {
  it("posts exactly the secret and the token, form-encoded, to siteverify, with no credentials", async () => {
    const { fetcher, sent } = replying(200, PASS);
    expect(await checkBotToken(TOKEN, HOST, deps(fetcher).deps)).toBe(true);
    expect(sent).toHaveLength(1);
    const [{ url, init }] = sent;
    expect(url).toBe(SITEVERIFY_URL);
    expect(SITEVERIFY_URL).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(URLSearchParams);
    expect([...(init.body as URLSearchParams).entries()]).toEqual([
      ["secret", SECRET],
      ["response", TOKEN],
    ]);
    expect(init.headers).toBeUndefined();
    expect(init.credentials).toBe("omit");
    expect(init.cache).toBe("no-store");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks once and never again, whatever the answer", async () => {
    const { fetcher, sent } = replying(200, { success: false, "error-codes": ["timeout-or-duplicate"] });
    expect(await checkBotToken(TOKEN, HOST, deps(fetcher).deps)).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("refuses when Cloudflare does not answer within 5 seconds, and calls the request off", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hanging: Fetcher = (_url, init) => {
      signal = init.signal ?? undefined;
      return new Promise(() => {});
    };
    const { deps: d, logged } = deps(hanging);
    const answer = checkBotToken(TOKEN, HOST, d);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(logged).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBe(false);
    expect(logged).toEqual(["bot check refused: timeout"]);
    expect(signal?.aborted).toBe(true);
  });

  it("refuses when the request fails", async () => {
    const { deps: d, logged } = deps(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: network"]);
  });

  it.each([201, 400, 403, 429, 500, 502])("refuses an answer with status %i, even one that says success", async (status) => {
    const { fetcher } = replying(status, PASS);
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: status"]);
  });

  it.each(["not json", "", "null", "[true]", '"success"', "true"])("refuses a body it can't read as an object (%j)", async (body) => {
    const { fetcher } = replying(200, body);
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^bot check refused: (unparsed|not_success)$/);
  });
});

describe("checkBotToken, the answer", () => {
  it("passes a success for this host and the sign-up action", async () => {
    const { fetcher } = replying(200, PASS);
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(true);
    expect(logged).toEqual([]);
  });

  it.each([
    ["success as text", { ...PASS, success: "true" }],
    ["success as 1", { ...PASS, success: 1 }],
    ["no success", { hostname: HOST, action: "sign_up" }],
    ["a failure", { success: false, "error-codes": ["invalid-input-response"] }],
    ["a spent token", { success: false, "error-codes": ["timeout-or-duplicate"] }],
    ["a failure with no codes", { success: false }],
  ])("refuses %s", async (_name, body) => {
    const { fetcher } = replying(200, body);
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: not_success"]);
  });

  it.each(["missing-input-secret", "invalid-input-secret"])("names a wrong secret (%s) so the owner can spot it", async (code) => {
    const { fetcher } = replying(200, { success: false, "error-codes": [code] });
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: secret_rejected"]);
  });

  it("passes a host name in another case, and ignores a port on the request's", async () => {
    const { fetcher } = replying(200, { ...PASS, hostname: "App.Example.ORG" });
    expect(await checkBotToken(TOKEN, "APP.example.org", deps(fetcher).deps)).toBe(true);
    expect(await checkBotToken(TOKEN, "app.example.org:3000", deps(fetcher).deps)).toBe(true);
  });

  it.each([
    ["another host", "evil.example"],
    ["a host under this one", "x.app.example.org"],
    ["this host under another", "app.example.org.evil.example"],
    ["no host", undefined],
    ["a host that isn't text", 7],
  ])("refuses a pass for %s", async (_name, hostname) => {
    const { fetcher } = replying(200, { ...PASS, hostname });
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: hostname"]);
  });

  it.each([
    ["no action", undefined],
    ["the sign-in action", "sign_in"],
    ["the delete action", "delete_account"],
    ["the action in capitals", "SIGN_UP"],
  ])("refuses a pass with %s", async (_name, action) => {
    const { fetcher } = replying(200, { ...PASS, action });
    const { deps: d, logged } = deps(fetcher);
    expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
    expect(logged).toEqual(["bot check refused: action"]);
  });

  // Cloudflare's test answers always say example.com and carry no action.
  describe("with a test secret, outside production", () => {
    const TEST_PASS = { success: true, hostname: "example.com", challenge_ts: "2026-12-17T00:00:00.000Z", "error-codes": [] };

    it("passes Cloudflare's test answer, whatever the request's host", async () => {
      const { fetcher } = replying(200, TEST_PASS);
      for (const vercelEnv of [undefined, "preview"]) {
        expect(await checkBotToken("XXXX.DUMMY.TOKEN.XXXX", HOST, deps(fetcher, { TURNSTILE_SECRET_KEY: PASS_SECRET, VERCEL_ENV: vercelEnv }).deps)).toBe(true);
      }
    });

    it("still refuses a test answer for another host", async () => {
      const { fetcher } = replying(200, { ...TEST_PASS, hostname: HOST });
      const { deps: d, logged } = deps(fetcher, { TURNSTILE_SECRET_KEY: PASS_SECRET });
      expect(await checkBotToken("XXXX.DUMMY.TOKEN.XXXX", HOST, d)).toBe(false);
      expect(logged).toEqual(["bot check refused: hostname"]);
    });

    it.each([FAIL_SECRET, SPENT_SECRET])("refuses the failing test secrets' answers (%s)", async (secret) => {
      const { fetcher } = replying(200, { success: false, "error-codes": ["invalid-input-response"] });
      expect(await checkBotToken("XXXX.DUMMY.TOKEN.XXXX", HOST, deps(fetcher, { TURNSTILE_SECRET_KEY: secret }).deps)).toBe(false);
    });

    it("does not take example.com for a real secret", async () => {
      const { fetcher } = replying(200, { ...TEST_PASS, action: "sign_up" });
      const { deps: d, logged } = deps(fetcher);
      expect(await checkBotToken(TOKEN, HOST, d)).toBe(false);
      expect(logged).toEqual(["bot check refused: hostname"]);
    });
  });
});

describe("checkBotToken, what it logs", () => {
  it("never logs the token, the secret, the host name or anything from Cloudflare's reply", async () => {
    const lines: string[] = [];
    const cases: [unknown, Record<string, string | undefined>, Fetcher][] = [
      [TOKEN, { TURNSTILE_SECRET_KEY: SECRET }, replying(200, { ...PASS, hostname: `${TOKEN}.evil.example` }).fetcher],
      [TOKEN, { TURNSTILE_SECRET_KEY: SECRET }, replying(200, { ...PASS, action: SECRET }).fetcher],
      [TOKEN, { TURNSTILE_SECRET_KEY: SECRET }, replying(200, { success: false, "error-codes": [TOKEN, SECRET, HOST] }).fetcher],
      [TOKEN, { TURNSTILE_SECRET_KEY: SECRET }, replying(500, { message: `${SECRET} ${HOST}` }).fetcher],
      [
        TOKEN,
        { TURNSTILE_SECRET_KEY: SECRET },
        async () => {
          throw new Error(`${SECRET} ${TOKEN} ${HOST}`);
        },
      ],
      [`${HOST}${"x".repeat(2100)}`, { TURNSTILE_SECRET_KEY: SECRET }, replying(200, PASS).fetcher],
      [TOKEN, { TURNSTILE_SECRET_KEY: PASS_SECRET, VERCEL_ENV: "production" }, replying(200, PASS).fetcher],
    ];
    for (const [token, env, fetcher] of cases) {
      const { deps: d, logged } = deps(fetcher, env);
      expect(await checkBotToken(token, HOST, d)).toBe(false);
      lines.push(...logged);
    }
    expect(lines).toHaveLength(cases.length);
    for (const line of lines) {
      expect(line).toMatch(/^bot check refused: [a-z_]+$/);
      for (const value of [SECRET, PASS_SECRET, TOKEN, HOST, "example"]) expect(line).not.toContain(value);
    }
  });
});
