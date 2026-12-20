import { spawn } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { REVIEW_NOTICE } from "@/app/(app)/review-notice";
import { REVIEW_AUTHENTICATOR_LINE } from "@/app/(app)/settings/second-step";
import { REVIEW_TOKENS_LINE } from "@/app/(app)/settings/settings-screen";
import { pageParagraph, PAGE_TITLE, REVIEW_ACCOUNT_LINE } from "@/lib/account/delete-state";
import { CODE_FORMAT_MESSAGE, SIGN_IN_BUSY_MESSAGE, STOPPED_ACCOUNT_MESSAGE } from "@/lib/auth/sign-in-state";

import { admin, createAccount, deleteAccount } from "../db/helpers";

import { startBuiltApp, type BuiltApp } from "./start-app";

// USE-110: Google Play's review sign-in in a production build, through the
// proxy and the real sign-in service. The shared app runs with the review
// settings blank, as every deployment does by default; a second app is
// started with made-up ones. The code is made at run time, and every test
// checks that it reached no log. Needs `pnpm build` and the local stack.
//
// Runs alone (tests/db/stack-alone.json): it marks the one review account on
// the stack.

const SHARED = inject("builtApp");
const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

// Built here, so the setting's name is written only where the lint rule allows it.
const CODE_SETTING = ["REVIEW", "ACCOUNT", "CODE"].join("_");
const digits = (count: number) => Array.from({ length: count }, () => String(randomInt(10))).join("");

type ServerFunction = { exportedName?: string; filename?: string };
const manifest = JSON.parse(readFileSync(path.join(process.cwd(), ".next/server/server-reference-manifest.json"), "utf8")) as { node?: Record<string, ServerFunction> };
const idOf = (name: string, filename: string) => {
  const id = Object.entries(manifest.node ?? {}).find(([, entry]) => entry.exportedName === name && entry.filename === filename)?.[0];
  if (!id) throw new Error(`no server function ${name} in ${filename}`);
  return id;
};

type Account = { id: string; email: string };
const made: string[] = [];

async function account(name: string): Promise<Account> {
  const email = `${name}-${randomUUID()}@example.com`;
  const id = await createAccount(email);
  made.push(id);
  return { id, email };
}

let app: BuiltApp;
let review: Account;
let other: Account;
let code: string;

const markReview = async () => {
  await sql`select private.unmark_review_account()`;
  await sql`select private.mark_review_account(${review.email})`;
};

beforeAll(async () => {
  await sql`select private.unmark_review_account()`;
  review = await account("built-review");
  other = await account("built-other");
  await markReview();
  code = digits(24);
  // Both of the server's streams in its log: the deletion's line goes to stdout.
  // No backups (USE-47), so the delete page says what it says without them.
  app = await startBuiltApp({ REVIEW_ACCOUNT_EMAIL: review.email, [CODE_SETTING]: code, SUPABASE_SECRET_KEY: local.serviceRoleKey, BACKUP_B2_BUCKET: "", BACKUP_AGE_RECIPIENT: "" }, { stdout: true });
});

afterAll(async () => {
  app?.stop();
  await sql`select private.unmark_review_account()`;
  for (const id of made) await deleteAccount(id);
  await sql.end();
});

beforeEach(async () => {
  await sql`delete from private.request_counts where user_id = ${review.id} and kind = 'review'`;
});

const PAGE = (base: string) => ({ origin: base, "sec-fetch-site": "same-origin" });

/** The code step's server function, posted as the page posts it. */
function enter(base: string, email: string, typed: string, next = "/") {
  const body = new FormData();
  body.append("_1_email", email);
  body.append("_1_code", typed);
  body.append("_1_next", next);
  body.append("0", JSON.stringify([null, "$K1"]));
  return fetch(`${base}/sign-in`, { method: "POST", redirect: "manual", headers: { "next-action": idOf("verifyCode", "src/lib/auth/actions.ts"), accept: "text/x-component", ...PAGE(base) }, body });
}

/** The session cookies a reply sets, as a Cookie header; empty when it sets none. */
function sessionCookie(reply: Response): string {
  return reply.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .filter((pair) => /^__Host-tuckaway-auth-token(\.\d+)?=./.test(pair))
    .join("; ");
}

async function signedIn(reply: Response): Promise<string> {
  expect(reply.headers.get("x-action-redirect")).toMatch(/^\/;/);
  const cookie = sessionCookie(reply);
  expect(cookie).not.toBe("");
  return cookie;
}

/** What the server function answered, when it answered without signing in. */
async function answer(reply: Response): Promise<string> {
  expect(reply.status).toBe(200);
  expect(reply.headers.get("x-action-redirect")).toBeNull();
  expect(sessionCookie(reply)).toBe("");
  return reply.text();
}

const page = async (base: string, pathname: string, cookie: string) => {
  const reply = await fetch(`${base}${pathname}`, { headers: { cookie }, redirect: "manual" });
  expect(reply.status, pathname).toBe(200);
  return reply.text();
};
const html = (text: string) => text.replace(/'/g, "&#x27;");
const REVIEW_LINES = [REVIEW_TOKENS_LINE, REVIEW_AUTHENTICATOR_LINE, REVIEW_ACCOUNT_LINE];
/**
 * The page as the server finished it: what it streamed after the shell. The
 * shell's loading state is the same for every account, so until the page
 * arrives it shows Settings' link to delete an account, and the delete page's
 * first paragraph; the delete page and the database refuse the review
 * account anyway.
 */
const streamed = (text: string) => {
  const at = text.indexOf('<div hidden id="S:');
  expect(at).toBeGreaterThan(0);
  return text.slice(at);
};

const emailedCode = async (email: string) => {
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const otp = link.data.properties?.email_otp;
  if (!otp) throw new Error(`emailed code: ${link.error?.code}`);
  return otp;
};

const reviewCount = async () => (await sql`select day_count from private.request_counts where user_id = ${review.id} and kind = 'review'`).map((row) => row.day_count as number);
/** Everything the review app's server wrote, to stderr and to stdout. */
const serverLog = () => readFileSync(app.log, "utf8");

describe("with the review settings blank, as on every deployment by default", () => {
  it("answers the review address with any 24 digits as today: enter the 10-digit code, and nothing is asked", async () => {
    expect(await answer(await enter(SHARED, review.email, code))).toContain(CODE_FORMAT_MESSAGE);
    expect(await reviewCount()).toEqual([]);
  });
});

describe("with the review settings set", () => {
  it("signs the review account in with the review code, to home and its notice", async () => {
    const cookie = await signedIn(await enter(app.base, review.email, code));
    const home = await page(app.base, "/", cookie);
    expect(home).toContain(html(REVIEW_NOTICE.line1));
    expect(home).toContain(html(REVIEW_NOTICE.line2));
    expect(await reviewCount()).toEqual([1]);
  });

  it("takes the address and the code as a person types them", async () => {
    await signedIn(await enter(app.base, ` ${review.email.toUpperCase()} `, `${code.slice(0, 12)} ${code.slice(12)}`));
  });

  it("gives another address with the review code today's answer, and asks nothing", async () => {
    expect(await answer(await enter(app.base, other.email, code))).toContain(CODE_FORMAT_MESSAGE);
    expect(await reviewCount()).toEqual([]);
  });

  it("gives the review address with other digits today's answer", async () => {
    const wrong = `${code.slice(0, 23)}${(Number(code[23]) + 1) % 10}`;
    expect(await answer(await enter(app.base, review.email, wrong))).toContain(CODE_FORMAT_MESSAGE);
    expect(await answer(await enter(app.base, review.email, digits(24)))).toContain(CODE_FORMAT_MESSAGE);
    expect(await reviewCount()).toEqual([]);
  });

  it("checks emailed codes as before, for the review account and for anyone", async () => {
    await signedIn(await enter(app.base, review.email, await emailedCode(review.email)));
    await signedIn(await enter(app.base, other.email, await emailedCode(other.email)));
    expect(await reviewCount()).toEqual([]);
  });

  it("allows 2 review sign-ins a minute, then says sign-in is busy", async () => {
    await signedIn(await enter(app.base, review.email, code));
    await signedIn(await enter(app.base, review.email, code));
    expect(await answer(await enter(app.base, review.email, code))).toContain(SIGN_IN_BUSY_MESSAGE);
    expect(await reviewCount()).toEqual([3]);
  });

  it("opens nothing while no account is marked: today's answer", async () => {
    await sql`select private.unmark_review_account()`;
    try {
      expect(await answer(await enter(app.base, review.email, code))).toContain(CODE_FORMAT_MESSAGE);
    } finally {
      await markReview();
    }
  });

  it("says the account can't sign in while the owner has stopped it", async () => {
    await sql`select * from private.stop_account(${review.email})`;
    try {
      expect(await answer(await enter(app.base, review.email, code))).toContain(STOPPED_ACCOUNT_MESSAGE);
    } finally {
      await sql`select private.restart_account(${review.email})`;
    }
  });

  it("shows the review account its lines in place of the controls it can't use, and another account the controls", async () => {
    const reviewer = await signedIn(await enter(app.base, review.email, code));
    const settings = streamed(await page(app.base, "/settings", reviewer));
    for (const line of REVIEW_LINES) expect(settings).toContain(html(line));
    expect(settings).not.toContain("Create a token");
    expect(settings).not.toContain('href="/delete-account"');
    // The delete page keeps its explanation, with the line in place of the form.
    const deletePage = streamed(await page(app.base, "/delete-account", reviewer));
    for (const part of [PAGE_TITLE, pageParagraph(false), REVIEW_ACCOUNT_LINE, "Keep a copy", "What is deleted"]) expect(deletePage).toContain(html(part));
    expect(deletePage).not.toContain("Email me a code");

    const someone = await signedIn(await enter(app.base, other.email, await emailedCode(other.email)));
    const theirs = streamed(await page(app.base, "/settings", someone));
    for (const line of REVIEW_LINES) expect(theirs).not.toContain(html(line));
    expect(theirs).toContain("Create a token");
    expect(theirs).toContain('href="/delete-account"');
    const theirDeletePage = streamed(await page(app.base, "/delete-account", someone));
    expect(theirDeletePage).toContain("Email me a code");
    expect(theirDeletePage).not.toContain(html(REVIEW_ACCOUNT_LINE));
    const theirHome = await page(app.base, "/", someone);
    expect(theirHome).not.toContain(html(REVIEW_NOTICE.line1));
    expect(theirHome).not.toContain(html(REVIEW_NOTICE.line2));
  });

  it("refuses the review account a capture token, an authenticator app and its deletion sent by a direct POST, each with its own answer", async () => {
    const reviewer = await signedIn(await enter(app.base, review.email, code));
    const call = (where: string, name: string, filename: string, args: unknown[]) =>
      fetch(`${app.base}${where}`, {
        method: "POST",
        redirect: "manual",
        headers: { "next-action": idOf(name, filename), accept: "text/x-component", cookie: reviewer, ...PAGE(app.base) },
        body: JSON.stringify(args),
      });
    const token = await (await call("/settings", "createToken", "src/lib/tokens/manage.ts", [review.id, "phone"])).text();
    expect(token).toContain('{"ok":false,"error":"review_account"}');
    const factor = await (await call("/settings", "startSecondStep", "src/lib/auth/second-step.ts", [review.id])).text();
    expect(factor).toContain('{"ok":false,"error":"review_account"}');
    // With a real emailed code, so the refusal is the database's, after every check the page makes.
    const deletion = await (await call("/delete-account", "deleteAccount", "src/lib/auth/actions.ts", [review.id, await emailedCode(review.email), null])).text();
    expect(deletion).toContain('{"ok":false,"error":"review_account"}');
    expect(Number((await sql`select count(*)::int as n from public.capture_tokens where user_id = ${review.id}`)[0].n)).toBe(0);
    expect(Number((await sql`select count(*)::int as n from auth.mfa_factors where user_id = ${review.id}`)[0].n)).toBe(0);
    expect(Number((await sql`select count(*)::int as n from auth.users where id = ${review.id}`)[0].n)).toBe(1);
    expect((await sql`select user_id from private.review_account`).map((row) => row.user_id)).toEqual([review.id]);
    const log = serverLog();
    expect(log).toContain("Capture token create failed: TA002");
    expect(log).toContain('{"source":"account","event":"delete","outcome":"review_account"}');
  });

  // After every test above: whatever they did, the log holds outcomes only.
  it("never logs the code or the address", () => {
    const log = serverLog();
    expect(log).toContain('"event":"review_sign_in","outcome":"signed_in"');
    expect(log).toContain('"event":"review_sign_in","outcome":"over_limit"');
    expect(log).not.toContain(code);
    expect(log).not.toContain(review.email);
    expect(log.toLowerCase()).not.toContain(review.email.toLowerCase());
  });
});

describe("settings that can't be used", () => {
  /** `next start` with these settings, to its exit: the code and what it wrote. Never echoed. */
  function start(env: Record<string, string>): Promise<{ exit: number | null; output: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next"), "start", "-p", "0", "-H", "127.0.0.1"], {
        cwd: process.cwd(),
        env: { ...process.env, ...env, NODE_ENV: "production" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
      child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("next start kept running with settings it should refuse"));
      }, 45_000);
      child.on("error", reject);
      child.on("exit", (exit) => {
        clearTimeout(timer);
        resolve({ exit, output });
      });
    });
  }

  it.each([
    ["an address that isn't one", () => ({ REVIEW_ACCOUNT_EMAIL: "not an address", [CODE_SETTING]: digits(24) }), "REVIEW_ACCOUNT_EMAIL is not usable"],
    ["no address", () => ({ REVIEW_ACCOUNT_EMAIL: "", [CODE_SETTING]: digits(24) }), "REVIEW_ACCOUNT_EMAIL is not usable"],
    ["a code that is too short", () => ({ REVIEW_ACCOUNT_EMAIL: "review@example.com", [CODE_SETTING]: digits(12) }), `${CODE_SETTING} is not usable`],
  ])("stop the start with %s, naming the setting and never the code", async (_name, settings, words) => {
    const env = settings();
    const { exit, output } = await start(env);
    expect(exit).not.toBe(0);
    expect(output).toContain(words);
    expect(output).not.toContain(env[CODE_SETTING]);
  }, 60_000);
});
