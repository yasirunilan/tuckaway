import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRedirectUrl } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { codeSchema } from "@/lib/auth/sign-in-state";
import { cookieOptions } from "@/lib/supabase/cookie-options";

import { admin, createAccount, createUserWithData, deleteUser, type TestUser } from "./helpers";
import { codeIn, copiedCodeIn, mailAfter, waitForMail, type Mail } from "./mail";

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const run = promisify(execFile);

// The proxy reads the same two settings the app does.
process.env.NEXT_PUBLIC_SUPABASE_URL = local.url;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.anonKey;
const { proxy } = await import("@/proxy");

// Any address will do: the proxy only looks at the path and the cookies.
const SITE = "https://tuckaway.example";
const created: string[] = [];

/** A visitor who has not signed in and keeps nothing between calls. */
function visitor(): SupabaseClient {
  return createClient(local.url, local.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

function address(name: string): string {
  return `${name}-${randomUUID()}@example.test`;
}

/** An account made the way the operator script makes it: confirmed, with no password. */
async function createOwner(name: string): Promise<{ id: string; email: string }> {
  const email = address(name);
  const id = await createAccount(email);
  created.push(id);
  return { id, email };
}

/** The owner, signed in through the code flow, on a client that keeps the session for later calls. */
async function signedInClient(email: string): Promise<SupabaseClient> {
  const client = visitor();
  const { data, error } = await client.auth.verifyOtp({ email, token: await codeFor(email), type: "email" });
  if (error || !data.session) throw new Error(`sign in with code: ${error?.message}`);
  await client.auth.setSession(data.session);
  return client;
}

async function storedAccount(id: string) {
  const rows = await sql`
    select email, coalesce(encrypted_password, '') as password from auth.users where id = ${id}`;
  return rows[0] as { email: string; password: string };
}

/** Nothing in the message can be typed in or clicked to get anywhere. */
function expectNoCodeAndNoLink(mail: Mail) {
  for (const body of [mail.text, mail.html]) {
    expect(body).not.toMatch(/\d{6,}/);
    expect(body).not.toMatch(/https?:|href|token/i);
  }
}

/**
 * The designed email that carries a code (docs/DESIGN.md, "5. Sign-in email"
 * and "6. Reset email"), as plain text and as HTML with its spacing collapsed.
 */
function codeEmail(code: string, middle: string[], last: string): { text: string; html: string } {
  const style = "font-family: Menlo, Consolas, 'Courier New', monospace; font-size: 28px; line-height: 1.2; letter-spacing: 0.12em; word-break: break-all;";
  // The digits one at a time, with a zero-width non-joiner between each two:
  // the template's entity in the HTML, the character in the text (USE-170).
  // Rendered, not the service's default, which carries a link.
  const digits = code.split("");
  // The warning directly under the code, its first sentence bold (USE-165).
  const warning = ["Don't give this code to anyone, even if they say they're from Tuckaway.", "Anyone who has it can sign in to your account."];
  const expiry = "It works once and expires 10 minutes after it was sent. A new code replaces the one before it, so if you have more than one code, try the newest first, then any that arrived at the same time.";
  const after = [expiry, ...middle, last];
  return {
    // The service sends HTML only. The text is the mail catcher's rendering of
    // it, which marks bold with asterisks; it is not a part of the email.
    text: ["Your Tuckaway sign-in code is", digits.join("\u200C"), `*${warning[0]}* ${warning[1]}`, ...after].join("\n\n"),
    html: [
      "<p>Your Tuckaway sign-in code is</p>",
      `<p style="${style}">${digits.join("&zwnj;")}</p>`,
      `<p><strong>${warning[0]}</strong> ${warning[1]}</p>`,
      ...after.map((words) => `<p>${words}</p>`),
    ].join(" "),
  };
}

/** A sign-in code for an existing account, without sending mail. */
async function codeFor(email: string): Promise<string> {
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error || !data.properties?.email_otp) throw new Error(`generate code: ${error?.message}`);
  return data.properties.email_otp;
}

async function accountsWith(email: string): Promise<number> {
  const rows = await sql`select count(*)::int as n from auth.users where email = ${email}`;
  return rows[0].n;
}

type Jar = Map<string, string>;

// How the sign-in service refuses each request. Pinned so that a refusal
// that changes kind, for example to a server error, fails a test.
// Up to 72 characters a password is too short; past 72 it is too long.
const PASSWORD_REFUSAL = { status: 422, code: "weak_password" };
const LONG_PASSWORD_REFUSAL = { status: 400, code: "validation_failed" };
const PHONE_SIGN_IN_REFUSAL = "phone_provider_disabled";
// The Send SMS hook's fixed answer (supabase/migrations/20261206150000_no_passwords_no_phones.sql).
const SMS_REFUSAL = "Tuckaway accounts do not use phone numbers.";

/** The app's server client, with a Map standing in for the browser's cookies. */
function clientWithJar(jar: Jar) {
  return createServerClient(local.url, local.anonKey, {
    cookieOptions,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
  });
}

/** Sign in through the code flow, the way the verifyCode action does, and return the cookies. */
async function signedInJar(email: string): Promise<Jar> {
  const jar: Jar = new Map();
  const { data, error } = await clientWithJar(jar).auth.verifyOtp({ email, token: await codeFor(email), type: "email" });
  if (error || !data.session) throw new Error(`sign in with code: ${error?.message}`);
  if (jar.size === 0) throw new Error("sign in with code: no session cookie was written");
  return jar;
}

function request(path: string, jar: Jar = new Map()): NextRequest {
  const headers = new Headers();
  if (jar.size > 0) headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
  return new NextRequest(`${SITE}${path}`, { headers });
}

function passedThrough(response: Response): boolean {
  return response.headers.get("x-middleware-next") === "1";
}

type StoredSession = { access_token: string; refresh_token: string; expires_at: number };

/** Read the session out of the cookies, change it, and write it back as one cookie. */
function rewriteSession(jar: Jar, change: (session: StoredSession) => void): Jar {
  const names = [...jar.keys()].filter((name) => /-auth-token(\.\d+)?$/.test(name)).sort();
  if (names.length === 0) throw new Error("no session cookie to rewrite");
  const encoded = names.map((name) => jar.get(name)).join("");
  if (!encoded.startsWith("base64-")) throw new Error("unexpected session cookie encoding");
  const session = JSON.parse(Buffer.from(encoded.slice("base64-".length), "base64url").toString("utf8")) as StoredSession;
  change(session);
  const rewritten: Jar = new Map();
  rewritten.set(names[0].replace(/\.\d+$/, ""), `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`);
  return rewritten;
}

afterAll(async () => {
  await Promise.all(created.map((id) => admin.auth.admin.deleteUser(id)));
  await sql.end();
});

describe("an address with no account", () => {
  it("gets no account and no email when it asks for a code", async () => {
    const email = address("stranger");
    const { error } = await visitor().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
    expect(error).not.toBeNull();
    expect(await accountsWith(email)).toBe(0);
    expect(await mailAfter(email, 1000)).toEqual([]);
  });

  it("cannot make an account by calling the sign-in service directly", async () => {
    const email = address("attacker");

    const byCode = await visitor().auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    expect(byCode.error).not.toBeNull();

    const byPassword = await visitor().auth.signUp({ email, password: randomUUID() });
    expect(byPassword.error).not.toBeNull();
    expect(byPassword.data.user).toBeNull();
    expect(byPassword.data.session).toBeNull();

    expect(await accountsWith(email)).toBe(0);
  });

  it("cannot sign in anonymously", async () => {
    const before = await sql`select count(*)::int as n from auth.users where is_anonymous`;
    const { data, error } = await visitor().auth.signInAnonymously();
    expect(error).not.toBeNull();
    expect(data.session).toBeNull();
    const after = await sql`select count(*)::int as n from auth.users where is_anonymous`;
    expect(after[0].n).toBe(before[0].n);
  });
});

describe("the owner, whose account has no password", () => {
  it("receives one email with a 10-digit code and no link, and signs in with it", async () => {
    const owner = await createOwner("owner");

    const asked = await visitor().auth.signInWithOtp({ email: owner.email, options: { shouldCreateUser: false } });
    expect(asked.error).toBeNull();

    const mail = await waitForMail(owner.email);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("Your Tuckaway sign-in code");
    const code = codeIn(mail[0]);
    for (const body of [mail[0].text, mail[0].html]) {
      expect(body).not.toMatch(/https?:|href|token_hash|\/verify/i);
    }

    // Verified by a different client than the one that asked, as two separate requests would be.
    const jar: Jar = new Map();
    const signedIn = await clientWithJar(jar).auth.verifyOtp({ email: owner.email, token: code, type: "email" });
    expect(signedIn.error).toBeNull();
    expect(signedIn.data.session?.user.id).toBe(owner.id);
    expect(jar.size).toBeGreaterThan(0);

    const stored = await sql`select coalesce(encrypted_password, '') as password from auth.users where id = ${owner.id}`;
    expect(stored).toHaveLength(1);
    expect(stored[0].password).toBe("");
  });

  it("cannot sign in with a password, because there is none", async () => {
    const owner = await createOwner("owner");
    for (const password of ["", "password", owner.email]) {
      const { data, error } = await visitor().auth.signInWithPassword({ email: owner.email, password });
      expect(error).not.toBeNull();
      expect(data.session).toBeNull();
    }
  });

  it("can use a code only once", async () => {
    const owner = await createOwner("owner");
    const token = await codeFor(owner.email);

    const first = await visitor().auth.verifyOtp({ email: owner.email, token, type: "email" });
    expect(first.error).toBeNull();
    expect(first.data.session).not.toBeNull();

    const second = await visitor().auth.verifyOtp({ email: owner.email, token, type: "email" });
    expect(second.error).not.toBeNull();
    expect(second.data.session).toBeNull();
  });

  it("is refused with a wrong code, and the right one still works afterwards", async () => {
    const owner = await createOwner("owner");
    const token = await codeFor(owner.email);
    const wrong = token === "0000000000" ? "0000000001" : "0000000000";

    const refused = await visitor().auth.verifyOtp({ email: owner.email, token: wrong, type: "email" });
    expect(refused.error).not.toBeNull();
    expect(refused.data.session).toBeNull();

    const accepted = await visitor().auth.verifyOtp({ email: owner.email, token, type: "email" });
    expect(accepted.data.session?.user.id).toBe(owner.id);
  });

  it("cannot be signed in to with a code issued to someone else", async () => {
    const [a, b] = await Promise.all([createOwner("alice"), createOwner("bob")]);
    const tokenForA = await codeFor(a.email);

    const stolen = await visitor().auth.verifyOtp({ email: b.email, token: tokenForA, type: "email" });
    expect(stolen.error).not.toBeNull();
    expect(stolen.data.session).toBeNull();

    // Positive case: the code is good, for the account it was issued to.
    const own = await visitor().auth.verifyOtp({ email: a.email, token: tokenForA, type: "email" });
    expect(own.data.session?.user.id).toBe(a.id);
  });

  // The designer's words (docs/DESIGN.md, "5. Sign-in email"): the plain text
  // is what a mail app that shows text only displays.
  it("gets a sign-in email that is paragraphs of text and nothing else, with the code on its own line", async () => {
    const owner = await createOwner("owner");
    await visitor().auth.signInWithOtp({ email: owner.email, options: { shouldCreateUser: false } });
    const [mail] = await waitForMail(owner.email);
    const designed = codeEmail(codeIn(mail), [], "If you didn't ask for it, you can ignore this email. Nobody can sign in without this code.");
    expect(mail.text.trim()).toBe(designed.text);
    expect(mail.html.replace(/\s+/g, " ").trim()).toBe(designed.html);
  });

  // USE-170: a copy of the code holds the invisible separators between its
  // digits. The code step's rule drops them, and the code signs in first time.
  it("signs in with the code as copied from the email, separators and all", async () => {
    const owner = await createOwner("owner");
    await visitor().auth.signInWithOtp({ email: owner.email, options: { shouldCreateUser: false } });
    const [mail] = await waitForMail(owner.email);
    const copied = copiedCodeIn(mail);
    expect(copied).toHaveLength(19);
    expect(copied).toMatch(/^(\d\u200C){9}\d$/u);

    const entered = codeSchema.safeParse(copied);
    expect(entered.success).toBe(true);
    const jar: Jar = new Map();
    const signedIn = await clientWithJar(jar).auth.verifyOtp({ email: owner.email, token: entered.data!, type: "email" });
    expect(signedIn.error).toBeNull();
    expect(signedIn.data.session?.user.id).toBe(owner.id);
  });

  it("has the old refresh token rejected after signing out", async () => {
    const owner = await createOwner("owner");
    const client = visitor();
    const signedIn = await client.auth.verifyOtp({ email: owner.email, token: await codeFor(owner.email), type: "email" });
    const session = signedIn.data.session!;
    await client.auth.setSession(session);

    // Positive case: before signing out the refresh token works.
    const before = await visitor().auth.refreshSession({ refresh_token: session.refresh_token });
    expect(before.error).toBeNull();
    const current = before.data.session!;

    await client.auth.setSession(current);
    const out = await client.auth.signOut({ scope: "local" });
    expect(out.error).toBeNull();

    const after = await visitor().auth.refreshSession({ refresh_token: current.refresh_token });
    expect(after.error).not.toBeNull();
    expect(after.data.session).toBeNull();
  });
});

describe("a session obtained with a code", () => {
  let a: TestUser;
  let b: TestUser;
  let asA: SupabaseClient;

  beforeAll(async () => {
    [a, b] = await Promise.all([createUserWithData("alice"), createUserWithData("bob")]);
    const { data } = await admin.auth.admin.getUserById(a.id);
    const email = data.user!.email!;
    asA = visitor();
    const signedIn = await asA.auth.verifyOtp({ email, token: await codeFor(email), type: "email" });
    if (signedIn.error || !signedIn.data.session) throw new Error(`sign in with code: ${signedIn.error?.message}`);
    await asA.auth.setSession(signedIn.data.session);
  });

  afterAll(async () => {
    await Promise.all([deleteUser(a), deleteUser(b)]);
  });

  // Without these, every "cannot" below would pass for a client that is not signed in at all.
  it("reads its own items, token and file", async () => {
    const items = await asA.from("items").select("id, user_id");
    expect(items.error).toBeNull();
    expect(items.data).toHaveLength(2);
    expect(items.data!.every((row) => row.user_id === a.id)).toBe(true);

    const tokens = await asA.from("capture_tokens").select("id").eq("id", a.tokenId);
    expect(tokens.data).toHaveLength(1);

    // A look-up: no session downloads a file straight from storage since USE-133.
    const file = await asA.storage.from("items").info(a.filePath);
    expect(file.error).toBeNull();
    expect(file.data!.size).toBeGreaterThan(0);
  });

  it("gets nothing for another user's item", async () => {
    const items = await asA.from("items").select("id").eq("id", b.itemId);
    expect(items.error).toBeNull();
    expect(items.data).toEqual([]);
    const content = await asA.from("item_content").select("item_id").eq("item_id", b.itemId);
    expect(content.data).toEqual([]);
    const all = await asA.from("items").select("id").eq("user_id", b.id);
    expect(all.data).toEqual([]);
  });

  it("gets nothing for another user's capture token", async () => {
    const tokens = await asA.from("capture_tokens").select("id").eq("id", b.tokenId);
    expect(tokens.error).toBeNull();
    expect(tokens.data).toEqual([]);
  });

  it("cannot download another user's file, nor look it up", async () => {
    const file = await asA.storage.from("items").download(b.filePath);
    expect(file.error).not.toBeNull();
    expect(file.data).toBeNull();
    // Every session's download is refused since USE-133; the look-up is what the folder rule still decides.
    expect((await asA.storage.from("items").info(b.filePath)).error).not.toBeNull();
  });
});

describe("the request proxy", () => {
  let owner: { id: string; email: string };
  let jar: Jar;

  beforeAll(async () => {
    owner = await createOwner("owner");
    jar = await signedInJar(owner.email);
  });

  it.each(["/", "/items/1", "/no-such-page", "/logo.png"])("sends a visitor with no cookies from %s to sign-in", async (path) => {
    const response = await proxy(request(path));
    const target = new URL(getRedirectUrl(response)!);
    expect(target.origin).toBe(SITE);
    expect(target.pathname).toBe("/sign-in");
    expect(passedThrough(response)).toBe(false);
  });

  it("remembers the page the visitor asked for", async () => {
    const response = await proxy(request("/items/1?x=1"));
    expect(new URL(getRedirectUrl(response)!).searchParams.get("next")).toBe("/items/1?x=1");
  });

  it("answers a signed-out endpoint call with 401", async () => {
    const response = await proxy(request("/api/items"));
    expect(response.status).toBe(401);
    // A code in `error`, like every other refusal an endpoint sends.
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
    expect(getRedirectUrl(response)).toBeNull();
    expect(passedThrough(response)).toBe(false);
  });

  it("marks the reply to every form post as private and not to be stored", async () => {
    const post = (path: string, cookies: Jar = new Map()) => {
      const headers = new Headers({ "next-action": "x" });
      if (cookies.size > 0) headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
      return new NextRequest(`${SITE}${path}`, { method: "POST", headers });
    };
    // Sign-out is a post to an app page by a signed-in owner; sign-in is a post to /sign-in by a visitor.
    const signOutReply = await proxy(post("/", jar));
    expect(passedThrough(signOutReply)).toBe(true);
    expect(signOutReply.headers.get("cache-control")).toBe("private, no-store");
    const signInReply = await proxy(post("/sign-in"));
    expect(passedThrough(signInReply)).toBe(true);
    expect(signInReply.headers.get("cache-control")).toBe("private, no-store");
    // A signed-out post to an app page is turned away, and that reply is not stored either.
    const refused = await proxy(post("/"));
    expect(new URL(getRedirectUrl(refused)!).pathname).toBe("/sign-in");
    expect(refused.headers.get("cache-control")).toBe("private, no-store");
  });

  it("lets a visitor with no cookies open the sign-in page", async () => {
    const response = await proxy(request("/sign-in"));
    expect(passedThrough(response)).toBe(true);
  });

  it("lets the owner through with the cookies from the code flow", async () => {
    const response = await proxy(request("/", jar));
    expect(passedThrough(response)).toBe(true);
    expect(getRedirectUrl(response)).toBeNull();
  });

  it("sends the signed-in owner away from the sign-in page", async () => {
    const response = await proxy(request("/sign-in", jar));
    expect(new URL(getRedirectUrl(response)!).pathname).toBe("/");
  });

  it("turns away a garbage session cookie", async () => {
    const name = [...jar.keys()][0];
    for (const value of ["garbage", "base64-garbage", `base64-${Buffer.from("{}").toString("base64url")}`]) {
      const response = await proxy(request("/", new Map([[name, value]])));
      expect(new URL(getRedirectUrl(response)!).pathname).toBe("/sign-in");
    }
  });

  it("turns away a session whose token was edited to name another user", async () => {
    const victim = await createOwner("victim");
    const forged = rewriteSession(jar, (session) => {
      const [header, payload, signature] = session.access_token.split(".");
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      claims.sub = victim.id;
      session.access_token = [header, Buffer.from(JSON.stringify(claims)).toString("base64url"), signature].join(".");
    });
    const response = await proxy(request("/", forged));
    expect(new URL(getRedirectUrl(response)!).pathname).toBe("/sign-in");
    expect(passedThrough(response)).toBe(false);
  });

  it("refreshes an expired session and hands back new cookies that page scripts cannot read", async () => {
    // Its own session: refreshing uses up the refresh token, which the other tests still need.
    const fresh = await signedInJar(owner.email);
    let oldAccessToken = "";
    const expired = rewriteSession(fresh, (session) => {
      oldAccessToken = session.access_token;
      session.expires_at = Math.floor(Date.now() / 1000) - 60;
    });

    const response = await proxy(request("/", expired));
    expect(passedThrough(response)).toBe(true);

    const setCookies = response.headers.getSetCookie().filter((cookie) => /-auth-token(\.\d+)?=/.test(cookie));
    expect(setCookies.length).toBeGreaterThan(0);
    for (const cookie of setCookies) {
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      expect(cookie).toMatch(/;\s*SameSite=lax/i);
      expect(cookie).toMatch(/;\s*Path=\//i);
      // Long-lived, so the owner stays signed in after closing the browser.
      expect(Number(cookie.match(/Max-Age=(\d+)/i)?.[1])).toBeGreaterThan(60 * 60 * 24 * 30);
    }
    expect(response.headers.get("cache-control")).toContain("no-store");

    // The new cookies are a working session, and not the old one.
    const renewed: Jar = new Map(response.cookies.getAll().map((cookie) => [cookie.name, cookie.value]));
    const again = await proxy(request("/", renewed));
    expect(passedThrough(again)).toBe(true);
    let newAccessToken = "";
    rewriteSession(renewed, (session) => {
      newAccessToken = session.access_token;
    });
    expect(newAccessToken).not.toBe("");
    expect(newAccessToken).not.toBe(oldAccessToken);
  });

  it("turns away an expired session whose refresh token is no good", async () => {
    const dead = rewriteSession(jar, (session) => {
      session.expires_at = Math.floor(Date.now() / 1000) - 60;
      session.refresh_token = "not-a-refresh-token";
    });
    const response = await proxy(request("/", dead));
    expect(new URL(getRedirectUrl(response)!).pathname).toBe("/sign-in");
  });

  it("turns the owner away after sign-out", async () => {
    const session = await signedInJar(owner.email);
    expect(passedThrough(await proxy(request("/", session)))).toBe(true);

    const before = new Map(session);
    const out = await clientWithJar(session).auth.signOut({ scope: "local" });
    expect(out.error).toBeNull();
    expect([...session.keys()].filter((name) => name.endsWith("-auth-token"))).toEqual([]);

    // The browser no longer holds the cookies.
    expect(new URL(getRedirectUrl(await proxy(request("/", session)))!).pathname).toBe("/sign-in");
    // A copy of the old cookies taken before sign-out cannot be renewed once its access token runs out.
    const copy = rewriteSession(before, (stored) => {
      stored.expires_at = Math.floor(Date.now() / 1000) - 60;
    });
    expect(new URL(getRedirectUrl(await proxy(request("/", copy)))!).pathname).toBe("/sign-in");
  });
});

// The sign-in service has password, recovery and change-of-address calls that
// the app never uses but that anyone can reach with the public key. These
// tests pin down what each of them can still do.
describe("the sign-in service, called directly", () => {
  // USE-31. A reset makes the same code as a sign-in request, so a stranger's
  // reset request puts a working code in the owner's inbox, and nothing else:
  // no link, and no password can be set (threat 12).
  it("answers a stranger's password-reset request with the sign-in code and no link, and sets no password", async () => {
    const owner = await createOwner("owner");

    const asked = await visitor().auth.resetPasswordForEmail(owner.email);
    expect(asked.error).toBeNull();

    const mail = await waitForMail(owner.email);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("Your Tuckaway sign-in code");
    for (const body of [mail[0].text, mail[0].html]) {
      expect(body).not.toMatch(/https?:|href|token_hash|\/verify/i);
    }
    // The designer's words (docs/DESIGN.md, "6. Reset email"). They name nobody.
    // The HTML too, whole, so nothing that loads or tracks can ride along.
    const code = codeIn(mail[0]);
    const designed = codeEmail(
      code,
      ["This code was sent because a password reset was asked for. Tuckaway has no passwords, so there is nothing to reset."],
      "If you didn't ask for this, you can ignore this email. Nobody can sign in without this code.",
    );
    expect(mail[0].text.trim()).toBe(designed.text);
    expect(mail[0].html.replace(/\s+/g, " ").trim()).toBe(designed.html);

    // It signs in on the sign-in screen, which checks a code as type "email".
    const signedIn = await visitor().auth.verifyOtp({ email: owner.email, token: code, type: "email" });
    expect(signedIn.data.session?.user.id).toBe(owner.id);
    expect((await storedAccount(owner.id)).password).toBe("");
  });

  it("does not move the account to a new address when a session asks for it", async () => {
    const owner = await createOwner("owner");
    const newAddress = address("thief");
    const client = await signedInClient(owner.email);

    await client.auth.updateUser({ email: newAddress });

    expect((await storedAccount(owner.id)).email).toBe(owner.email);
    expect(await accountsWith(newAddress)).toBe(0);
    // Both addresses are told, and neither email holds what would complete the change.
    const [toOld, toNew] = await Promise.all([waitForMail(owner.email), waitForMail(newAddress)]);
    expect(toOld[0].subject).toBe("Your Tuckaway email address was not changed");
    for (const mail of [...toOld, ...toNew]) expectNoCodeAndNoLink(mail);

    // The new address cannot ask for a code, and the old one still can.
    const asNew = await visitor().auth.signInWithOtp({ email: newAddress, options: { shouldCreateUser: false } });
    expect(asNew.error).not.toBeNull();
    const again = await visitor().auth.verifyOtp({ email: owner.email, token: await codeFor(owner.email), type: "email" });
    expect(again.data.session?.user.id).toBe(owner.id);
  });

  // The length check comes before the check of the session's age, so an old
  // session gets the same refusal as a new one. The reauthentication email
  // can still be asked for, and must still carry no code.
  it("refuses to set a password for a session more than a day old, and emails no code to get around that", async () => {
    const owner = await createOwner("owner");
    const client = await signedInClient(owner.email);
    await sql`update auth.sessions set created_at = now() - interval '25 hours' where user_id = ${owner.id}`;
    await sql`update auth.users set last_sign_in_at = now() - interval '25 hours' where id = ${owner.id}`;

    const refused = await client.auth.updateUser({ password: randomUUID() });
    expect(refused.error?.code).toBe(PASSWORD_REFUSAL.code);
    expect((await storedAccount(owner.id)).password).toBe("");

    // The way round the refusal is a code sent by email. The email carries none.
    const asked = await client.auth.reauthenticate();
    expect(asked.error).toBeNull();
    const mail = await waitForMail(owner.email);
    expect(mail[0].subject).toBe("Your Tuckaway account was not changed");
    expectNoCodeAndNoLink(mail[0]);
    expect((await storedAccount(owner.id)).password).toBe("");
  });

  // Threat 12. No password meets the minimum length, which is above the
  // longest password the service accepts, so the service refuses the call
  // before it writes anything or sends the "a password was set" notice. A
  // session less than a day old could set a password before this was built.
  it.each([6, 36, 72, 73])("refuses a %i-character password from a session less than a day old, and sends no notice", async (length) => {
    const owner = await createOwner("owner");
    const client = await signedInClient(owner.email);
    // Positive case: the session is good enough to change the account's own profile data.
    expect((await client.auth.updateUser({ data: { probe: true } })).error).toBeNull();
    const password = "p".repeat(length);

    const refused = await client.auth.updateUser({ password });
    const expected = length > 72 ? LONG_PASSWORD_REFUSAL : PASSWORD_REFUSAL;
    expect(refused.error?.status).toBe(expected.status);
    expect(refused.error?.code).toBe(expected.code);

    expect((await storedAccount(owner.id)).password).toBe("");
    const byPassword = await visitor().auth.signInWithPassword({ email: owner.email, password });
    expect(byPassword.error).not.toBeNull();
    expect(byPassword.data.session).toBeNull();
    expect(await mailAfter(owner.email, 1500)).toEqual([]);
  });

  it("does not attach a phone number to the account when a session asks for it, and refuses it by design", async () => {
    const owner = await createOwner("owner");
    const client = await signedInClient(owner.email);
    expect((await client.auth.updateUser({ data: { probe: true } })).error).toBeNull();
    const phone = "+15005550006";

    const refused = await client.auth.updateUser({ phone });
    // The Send SMS hook's answer, not the server error of a missing provider.
    expect(refused.error?.status).toBe(422);
    expect(refused.error?.message).toBe(SMS_REFUSAL);

    const rows = await sql`
      select coalesce(phone, '') as phone, coalesce(phone_change, '') as pending, phone_confirmed_at
      from auth.users where id = ${owner.id}`;
    expect(rows[0]).toMatchObject({ phone: "", pending: "", phone_confirmed_at: null });
    expect(await mailAfter(owner.email, 1500)).toEqual([]);
  });

  it("does not let a phone number sign anyone in or make an account", async () => {
    const phone = "+15005550007";
    const byPhone = await visitor().auth.signInWithOtp({ phone });
    expect(byPhone.error?.code).toBe(PHONE_SIGN_IN_REFUSAL);
    expect(byPhone.data.session).toBeNull();
    // The service stores a number without its "+".
    const rows = await sql`select count(*)::int as n from auth.users where phone in (${phone}, ${phone.slice(1)})`;
    expect(rows[0].n).toBe(0);
  });

  // This request used to fail with a server error and still send the owner a
  // false "a password was set" notice.
  it("refuses a phone number and a password sent together, stores neither and sends no notice", async () => {
    const owner = await createOwner("owner");
    const client = await signedInClient(owner.email);
    const password = randomUUID();

    const refused = await client.auth.updateUser({ phone: "+15005550006", password });
    expect(refused.error?.status).toBe(PASSWORD_REFUSAL.status);
    expect(refused.error?.code).toBe(PASSWORD_REFUSAL.code);

    const rows = await sql`
      select coalesce(encrypted_password, '') as password, coalesce(phone, '') as phone, coalesce(phone_change, '') as pending
      from auth.users where id = ${owner.id}`;
    expect(rows[0]).toMatchObject({ password: "", phone: "", pending: "" });
    const byPassword = await visitor().auth.signInWithPassword({ email: owner.email, password });
    expect(byPassword.data.session).toBeNull();
    expect(await mailAfter(owner.email, 1500)).toEqual([]);
  });
});

// The app never asks for these two emails, but the sign-in service can still
// send them. Neither may hold anything to type in or click.
describe("the emails the app never asks for", () => {
  it("sends a notice with no code and no link when a stranger asks for the confirmation email again", async () => {
    // An account is unconfirmed only between the two steps of the owner script.
    const email = address("unconfirmed");
    const invited = await admin.auth.admin.generateLink({ type: "invite", email });
    if (!invited.data.user) throw new Error(`invite: ${invited.error?.message}`);
    created.push(invited.data.user.id);
    // The service spaces out the emails it sends to one address.
    await sql`update auth.users set confirmation_sent_at = null, invited_at = now() - interval '5 minutes' where id = ${invited.data.user.id}`;

    const asked = await visitor().auth.resend({ type: "signup", email });
    expect(asked.error).toBeNull();

    // Positive case: the email does arrive.
    const mail = await waitForMail(email);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("Nothing to confirm for Tuckaway");
    expectNoCodeAndNoLink(mail[0]);
    const rows = await sql`select email_confirmed_at from auth.users where id = ${invited.data.user.id}`;
    expect(rows[0].email_confirmed_at).toBeNull();
  });

  it("sends an invitation with no code and no link", async () => {
    const email = address("invited");
    const invited = await admin.auth.admin.inviteUserByEmail(email);
    if (!invited.data.user) throw new Error(`invite: ${invited.error?.message}`);
    created.push(invited.data.user.id);

    const mail = await waitForMail(email);
    expect(mail).toHaveLength(1);
    expect(mail[0].subject).toBe("About your Tuckaway account");
    expectNoCodeAndNoLink(mail[0]);
  });
});

describe("the owner-creation script", () => {
  const script = "scripts/create-owner.mjs";
  // A bare environment, so nothing from the developer's shell or .env.local leaks in.
  const bare = { PATH: process.env.PATH, NODE_ENV: "test", NEXT_PUBLIC_SUPABASE_URL: local.url } as const;
  const env = { ...bare, SUPABASE_SECRET_KEY: local.serviceRoleKey };

  it("creates one account with no password and does not print the key", async () => {
    const email = address("scripted");
    const first = await run("node", [script, email], { env });
    const output = first.stdout + first.stderr;
    expect(output).not.toContain(local.serviceRoleKey);
    expect(output).not.toContain(email);

    const rows = await sql`select id, coalesce(encrypted_password, '') as password, email_confirmed_at from auth.users where email = ${email}`;
    expect(rows).toHaveLength(1);
    created.push(rows[0].id);
    expect(rows[0].password).toBe("");
    expect(rows[0].email_confirmed_at).not.toBeNull();
    expect(first.stdout).toContain(rows[0].id);

    // Running it again changes nothing and is not an error.
    const second = await run("node", [script, email], { env });
    expect(second.stdout).toContain("already exists");
    expect(await accountsWith(email)).toBe(1);
  });

  it("refuses to run without exactly one valid address", async () => {
    const one = address("one");
    const two = address("two");
    await expect(run("node", [script], { env })).rejects.toMatchObject({ code: 1 });
    await expect(run("node", [script, one, two], { env })).rejects.toMatchObject({ code: 1 });
    await expect(run("node", [script, "not-an-address"], { env })).rejects.toMatchObject({ code: 1 });
    expect(await accountsWith(one)).toBe(0);
    expect(await accountsWith(two)).toBe(0);
  });

  it("refuses to run without the key in the environment", async () => {
    const email = address("nokey");
    const failed = run("node", [script, email], { env: bare });
    await expect(failed).rejects.toMatchObject({ code: 1 });
    expect(await accountsWith(email)).toBe(0);
  });
});
