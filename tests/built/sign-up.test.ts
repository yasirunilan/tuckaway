import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { NO_EMAIL_SHARE, readEmailShare, setEmailShare, type EmailShare } from "../db/email-share";
import { deleteAccount } from "../db/helpers";

import { startBuiltApp, type BuiltApp } from "./start-app";

// The create-account step (USE-106) in a production build, through the
// proxy: the pages as the real server draws them, and its one server
// function called by a direct POST, as anyone can. The shared app runs with
// the committed settings, so sign-ups are closed there; a second app is
// started with them open. Needs `pnpm build` and the local Supabase stack.

const SHARED = inject("builtApp");
const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const OPEN_SETTINGS = {
  SIGN_UPS: "open",
  TERMS_URL: "https://example.com/terms",
  PRIVACY_URL: "https://example.com/privacy",
  TERMS_VERSION: "2026-12-01",
  SUPABASE_SECRET_KEY: local.serviceRoleKey,
  // The security check off, as off-host (USE-103): no test reaches Cloudflare.
  // The check's own refusals are tested below, each on a server of its own.
  BOT_CHECK: "off",
  TURNSTILE_SECRET_KEY: "",
  VERCEL_ENV: "",
};

type ServerFunction = { exportedName?: string; filename?: string; workers?: Record<string, unknown> };
const manifest = JSON.parse(readFileSync(path.join(process.cwd(), ".next/server/server-reference-manifest.json"), "utf8")) as { node?: Record<string, ServerFunction> };
const startSignUpId = Object.entries(manifest.node ?? {}).find(([, entry]) => entry.exportedName === "startSignUp")?.[0];

const made: string[] = [];
let open: BuiltApp;
let emailShare: EmailShare | undefined;

beforeAll(async () => {
  open = await startBuiltApp(OPEN_SETTINGS);
  // Room for the accounts these tests make, whatever the stack holds.
  const [row] = await sql`select private.counted_accounts() as counted, accounts_max from private.account_limits()`;
  expect(Number(row.counted) + 3).toBeLessThanOrEqual(row.accounts_max);
  // New accounts' share of the sign-in emails (USE-104), out of the way: the
  // database tests' own sign-ins count against it.
  emailShare = await readEmailShare(sql);
  await setEmailShare(sql, NO_EMAIL_SHARE);
});

afterAll(async () => {
  open?.stop();
  if (emailShare) await setEmailShare(sql, emailShare);
  for (const id of made) await deleteAccount(id);
  await sql.end();
});

/**
 * "Send code" as the page sends it: the function's id in `Next-Action`, and
 * its two arguments (null, the form) encoded as React encodes a reply.
 */
function post(base: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  const body = new FormData();
  // The form's fields first, the arguments last, as React sends them.
  for (const [name, value] of Object.entries(fields)) body.append(`_1_${name}`, value);
  body.append("0", JSON.stringify([null, "$K1"]));
  return fetch(`${base}/sign-in/create`, {
    method: "POST",
    redirect: "manual",
    headers: { "next-action": startSignUpId!, accept: "text/x-component", origin: base, ...headers },
    body,
  });
}

const accountFor = async (email: string) => {
  const [row] = await sql`select id from auth.users where email = ${email}`;
  if (row) made.push(row.id);
  return row?.id ?? null;
};

const form = (email: string, extra: Record<string, string> = {}) => ({ email, agree: "yes", terms: "2026-12-01", ...extra });

describe("the create-account pages", () => {
  it("are closed by default: no way in on sign-in, and the create step says sign-ups are closed", async () => {
    const signIn = await (await fetch(`${SHARED}/sign-in`)).text();
    expect(signIn).not.toContain("Create an account");
    expect(signIn).toContain("Nobody else using Tuckaway can see what you save.");
    const create = await fetch(`${SHARED}/sign-in/create?next=%2Fsettings`, { redirect: "manual" });
    expect(create.status).toBe(200);
    const page = await create.text();
    expect(page).toContain("Sign-ups are closed");
    expect(page).toContain("<title>Create an account · Tuckaway</title>");
    expect(page).toContain('href="/sign-in?next=%2Fsettings"');
    expect(page).not.toContain('type="checkbox"');
  });

  it("with sign-ups open: a link on sign-in, and the step with its box and links", async () => {
    const signIn = await (await fetch(`${open.base}/sign-in`)).text();
    expect(signIn).toContain('href="/sign-in/create"');
    const page = await (await fetch(`${open.base}/sign-in/create`)).text();
    expect(page).toContain("<h1");
    expect(page).toContain('type="checkbox"');
    // Never ticked for the person.
    const box = page.match(/<input id="agree"[^>]*>/)?.[0];
    expect(box).toContain('type="checkbox"');
    expect(box).not.toMatch(/\schecked(=|\s|\/|>)/);
    expect(page).toContain('href="https://example.com/terms"');
    expect(page).toContain('href="https://example.com/privacy"');
  });
});

describe("the create-account step's server function, called directly", () => {
  it("is in the build, on the create step only", () => {
    expect(startSignUpId).toBeDefined();
    const entry = manifest.node![startSignUpId!];
    expect(entry.filename).toBe("src/lib/auth/sign-up-actions.ts");
    expect(Object.keys(entry.workers ?? {})).toEqual(["app/sign-in/create/page"]);
  });

  it("answers closed on the shared app, whose sign-ups are closed, and makes nothing", async () => {
    const email = `built-closed-${randomUUID()}@example.com`;
    const reply = await post(SHARED, form(email));
    expect(reply.status).toBe(200);
    expect(await reply.text()).toContain('"step":"refused","reason":"closed"');
    expect(await accountFor(email)).toBeNull();
  });

  it("makes the account for a request from the app's own page, while sign-ups are open", async () => {
    const email = `built-open-${randomUUID()}@example.com`;
    const reply = await post(open.base, form(email));
    expect(reply.status).toBe(200);
    expect(await reply.text()).toContain(`"step":"code","email":"${email}"`);
    expect(await accountFor(email)).not.toBeNull();
  });

  it.each([
    ["a Bearer header", { authorization: "Bearer tuckaway_x" }],
    ["a cross-site fetch", { "sec-fetch-site": "cross-site" }],
  ])("refuses %s, and makes nothing", async (_name, headers) => {
    const email = `built-refused-${randomUUID()}@example.com`;
    const reply = await post(open.base, form(email), headers);
    const text = await reply.text();
    expect(text).not.toContain('"step":"code"');
    expect(text).toContain('"step":"failed"');
    expect(await accountFor(email)).toBeNull();
  });

  it("refuses another site's Origin, and makes nothing", async () => {
    const email = `built-origin-${randomUUID()}@example.com`;
    const reply = await post(open.base, form(email), { origin: "https://evil.example" });
    expect(await reply.text()).not.toContain('"step":"code"');
    expect(await accountFor(email)).toBeNull();
  });
});

// USE-103: the security check on a server that would make the account. Each
// refuses before Cloudflare is asked (so no test reaches it), answers
// "later" (`refused`, `later`), makes no account, and gives a new address and
// an existing one the same answer (threat 37). These are the cross-account
// cases: an existing account is never touched either.
describe("the create-account step's security check, on a built server", () => {
  const CHECKED = [
    ["no secret set", { BOT_CHECK: "", TURNSTILE_SECRET_KEY: "", VERCEL_ENV: "" }, "no_secret"],
    ["BOT_CHECK=off on Vercel production", { BOT_CHECK: "off", TURNSTILE_SECRET_KEY: "", VERCEL_ENV: "production" }, "off_in_production"],
    ["Cloudflare's test secret on Vercel production", { BOT_CHECK: "", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA", VERCEL_ENV: "production" }, "test_key_in_production"],
  ] as const;
  const apps = new Map<string, BuiltApp>();
  let existing: string;

  beforeAll(async () => {
    for (const [name, settings] of CHECKED) apps.set(name, await startBuiltApp({ ...OPEN_SETTINGS, ...settings }));
    // An account that already exists, made through the open server whose check is off.
    existing = `built-existing-${randomUUID()}@example.com`;
    const made = await post(open.base, form(existing));
    expect(await made.text()).toContain('"step":"code"');
    expect(await accountFor(existing)).not.toBeNull();
  }, 180_000);

  afterAll(() => {
    for (const app of apps.values()) app.stop();
  });

  it.each(CHECKED)("with %s, answers later and makes nothing, the same for a new address and an existing one", async (name, _settings, code) => {
    const app = apps.get(name)!;
    const [before] = await sql`select updated_at, raw_app_meta_data from auth.users where email = ${existing}`;
    const fresh = `built-checked-${randomUUID()}@example.com`;
    const answers: string[] = [];
    for (const email of [fresh, existing]) {
      const reply = await post(app.base, form(email, { bot_token: "XXXX.DUMMY.TOKEN.XXXX" }));
      expect(reply.status).toBe(200);
      const text = await reply.text();
      expect(text).toContain('"step":"refused","reason":"later"');
      expect(text).not.toContain(email);
      answers.push(text);
    }
    expect(answers[1]).toBe(answers[0]);
    expect(await accountFor(fresh)).toBeNull();
    const [after] = await sql`select updated_at, raw_app_meta_data from auth.users where email = ${existing}`;
    expect(after).toEqual(before);
    // One fixed line, naming neither address nor the token.
    const log = readFileSync(app.log, "utf8");
    expect(log).toContain(`bot check refused: ${code}`);
    for (const value of [fresh, existing, "XXXX.DUMMY.TOKEN.XXXX"]) expect(log).not.toContain(value);
  });
});
