import { request } from "node:http";

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { clientWithJar, cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { startBuiltApp, type BuiltApp } from "./start-app";

// "Continue with Google", stage 1 (USE-119), in a production build: the two
// steps' replies as the real server sends them, through the proxy, with the
// production cookie names (`__Host-`). The start step talks to nobody; the
// callback's exchange goes to the local sign-in service, which has Google
// off and never reaches Google. The full flow needs Google and is checked
// by hand on the hosted project (README, "After deploying").
// Needs `pnpm build` and the local Supabase stack.

const SHARED = inject("builtApp");
const SUPABASE = inject("supabase").url;
const VERIFIER = "__Host-tuckaway-auth-token-code-verifier";
const AFTER = "__Host-tuckaway-after-sign-in";
const CODE = "2b7f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";

type Reply = { status: number; headers: Map<string, string[]>; body: string };

function send(base: string, pathname: string, cookie?: string, method = "GET"): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = request({ host: url.hostname, port: url.port, path: pathname, method, headers: cookie ? { cookie } : {} }, (res) => {
      const lines = new Map<string, string[]>();
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        lines.set(name, [...(lines.get(name) ?? []), res.rawHeaders[i + 1]]);
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: lines, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

const setCookies = (reply: Reply) => reply.headers.get("set-cookie") ?? [];
const cookieLine = (reply: Reply, name: string) => setCookies(reply).find((line) => line.startsWith(`${name}=`));
const location = (reply: Reply) => reply.headers.get("location")?.[0] ?? "";
/** The redirect's path and query, whether Next.js wrote it with a base or without. */
const target = (reply: Reply) => {
  const url = new URL(location(reply), "http://base.invalid");
  return `${url.pathname}${url.search}`;
};

/** The cookies a browser keeps from a reply: name=value of every one not expired. */
function kept(reply: Reply): string {
  return setCookies(reply)
    .filter((line) => !/Max-Age=0/i.test(line))
    .map((line) => line.slice(0, line.indexOf(";")))
    .join("; ");
}

let google: BuiltApp;
let user: TestUser;
let complete: SessionUser;
let half: SessionUser;

beforeAll(async () => {
  google = await startBuiltApp({ GOOGLE_SIGN_IN: "on" });
  user = await createUserWithData("google-built");
  await parkQueuedJobs(user);
  complete = await signIn(user, { secure: true });
  const service = clientWithJar(complete.jar, complete.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  half = await signIn(user, { secure: true });
}, 90_000);

afterAll(async () => {
  google?.stop();
  await deleteUser(user);
});

describe("with Google on", () => {
  it("shows the button on the sign-in page, as a link with Google's G", async () => {
    const reply = await send(google.base, "/sign-in?next=%2Fsettings");
    expect(reply.status).toBe(200);
    expect(reply.body).toContain('href="/sign-in/google?next=%2Fsettings"');
    expect(reply.body).toContain("Continue with Google");
    expect(reply.body).toMatch(/<img[^>]*src="\/google-g-light\.png"[^>]*alt=""|<img[^>]*alt=""[^>]*src="\/google-g-light\.png"/);
    expect(reply.body).toMatch(/<source media="\(prefers-color-scheme: dark\)" srcset="\/google-g-dark\.png"/i);
  });

  it("sends a signed-out visitor to the local sign-in service's authorize endpoint, with the verifier and next in __Host- cookies", async () => {
    const reply = await send(google.base, "/sign-in/google?next=%2Fsettings");
    expect(reply.status).toBe(303);
    const to = new URL(location(reply));
    expect(to.origin).toBe(new URL(SUPABASE).origin);
    expect(to.pathname).toBe("/auth/v1/authorize");
    expect(to.searchParams.get("redirect_to")).toBe(`${google.base}/sign-in/google/callback`);
    for (const name of [VERIFIER, AFTER]) {
      const line = cookieLine(reply, name) ?? "";
      expect(line, name).toMatch(/; Path=\/(;|$)/);
      expect(line, name).toMatch(/; Max-Age=600(;|$)/);
      expect(line, name).toMatch(/; Secure(;|$)/);
      expect(line, name).toMatch(/; HttpOnly(;|$)/);
      expect(line, name).toMatch(/; SameSite=lax(;|$)/i);
      expect(line, name).not.toMatch(/; Domain=/i);
    }
    // Every reply through the proxy carries the nonce policy and is never cached.
    expect(reply.headers.get("content-security-policy")?.[0]).toMatch(/form-action 'self'$/);
    expect(reply.headers.get("cache-control")?.[0]).toMatch(/no-store/);
  });

  it("exchanges nothing for a code made elsewhere: the local service refuses it, the visitor is told it failed, and the flow's cookies are cleared", async () => {
    const start = await send(google.base, "/sign-in/google?next=%2Fsettings");
    const reply = await send(google.base, `/sign-in/google/callback?code=${CODE}`, kept(start));
    expect(reply.status).toBe(303);
    expect(target(reply)).toBe("/sign-in?next=%2Fsettings&google=failed");
    for (const line of setCookies(reply)) {
      if (!line.includes("code-verifier") && !line.startsWith(`${AFTER}=`)) continue;
      expect(line).toMatch(/Max-Age=0/);
      expect(line).toMatch(/; Path=\/(;|$)/);
      expect(line).toMatch(/; Secure(;|$)/);
    }
    expect(cookieLine(reply, VERIFIER)).toMatch(/Max-Age=0/);
    expect(cookieLine(reply, AFTER)).toMatch(/Max-Age=0/);
    expect(setCookies(reply).some((line) => /^__Host-tuckaway-auth-token(\.\d+)?=/.test(line))).toBe(false);
  });

  it.each([
    ["error=access_denied&error_description=Secret", "cancelled"],
    ["error=server_error&error_code=signup_disabled&error_description=Secret", "no_account"],
    ["error=server_error&error_code=unexpected_failure", "failed"],
    ["code=abc", "failed"],
    ["", "failed"],
  ])("answers ?%s with the %s notice", async (query, notice) => {
    const reply = await send(google.base, `/sign-in/google/callback?${query}`);
    expect(reply.status).toBe(303);
    expect(target(reply)).toBe(`/sign-in?google=${notice}`);
    expect(location(reply)).not.toContain("Secret");
  });

  it("sends a complete session home without starting anything", async () => {
    const reply = await send(google.base, "/sign-in/google", cookieHeader(complete.jar));
    expect(reply.status).toBe(303);
    expect(target(reply)).toBe("/");
    expect(cookieLine(reply, VERIFIER)).toBeUndefined();
  });

  it("lets a session that has given only the email code start Google, without its cookies", async () => {
    const reply = await send(google.base, "/sign-in/google", cookieHeader(half.jar));
    expect(reply.status).toBe(303);
    expect(new URL(location(reply)).pathname).toBe("/auth/v1/authorize");
  });

  it("answers anything but GET with 405", async () => {
    for (const path of ["/sign-in/google", "/sign-in/google/callback"]) expect((await send(google.base, path, undefined, "POST")).status, path).toBe(405);
  });

  it.each(["/sign-in/googlex", "/sign-in/google/x", "/sign-in/google/callback/x", "/sign-in/google%2Fcallback"])("sends a signed-out visitor at the look-alike %s to sign-in", async (path) => {
    const reply = await send(google.base, path);
    expect(reply.status).toBe(307);
    expect(target(reply)).toMatch(/^\/sign-in(\?|$)/);
  });
});

describe("with Google off (the default)", () => {
  it("shows no button and no or line", async () => {
    const reply = await send(SHARED, "/sign-in");
    expect(reply.status).toBe(200);
    expect(reply.body).not.toContain("Continue with Google");
    expect(reply.body).not.toContain("/sign-in/google");
  });

  it("sends both steps back to the plain sign-in page, starting nothing", async () => {
    const start = await send(SHARED, "/sign-in/google?next=%2Fsettings");
    expect(start.status).toBe(303);
    expect(target(start)).toBe("/sign-in?next=%2Fsettings");
    expect(setCookies(start)).toEqual([]);
    const back = await send(SHARED, `/sign-in/google/callback?code=${CODE}`);
    expect(target(back)).toBe("/sign-in");
  });
});

describe("Google's G", () => {
  it.each(["/google-g-light.png", "/google-g-dark.png"])("%s is served signed out, as a PNG, outside the proxy", async (path) => {
    const reply = await send(SHARED, path);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")?.[0]).toBe("image/png");
    expect(reply.headers.get("content-security-policy")?.[0]).toContain("script-src 'none'");
  });

  it.each(["/google-g-blue.png", "/google-g-light.pngx", "/x/google-g-light.png"])("%s, signed out, is sent to sign-in like any address", async (path) => {
    const reply = await send(SHARED, path);
    expect(reply.status).toBe(307);
    expect(target(reply)).toMatch(/^\/sign-in(\?|$)/);
  });
});
