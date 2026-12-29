import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clientWithJar, cookieHeader, signIn, type Jar, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { startBuiltApp, type BuiltApp } from "./start-app";

// Every page of the build, opened by each kind of visitor, renders without
// Next.js logging a prerender error. Such an error does not stop the page,
// so only the server's log shows it: the app-code step logged one on every
// load (USE-49), from a clock read that came before `await io()`.
// The visitors: signed out; an account without the authenticator app; the
// owner signed in with both codes; and the owner signed in with the email
// code only, for whom only the app-code step is drawn.
// Sessions are signed in with a production build's cookie names (`__Host-`,
// USE-70): under the unprefixed name the build would see no session.
// The pages are drawn by a server of this file's own, with this run's made-up
// main key, so the owner's items are drawn as saved items, not as items that
// can't be read (USE-274). Needs `pnpm build` and the local Supabase stack.

let app: BuiltApp;
let BASE: string;
let LOG: string;
const ROOT = process.cwd();
// What Next.js writes for an unstable value (the clock, randomness) read
// while prerendering, with the route, and the pages of its docs its other
// prerender errors point to.
const PRERENDER_ERROR = /Route "[^"]*": Next\.js encountered the unstable value[^\n]*|nextjs\.org\/docs\/messages\/(?:blocking-prerender|next-prerender)-[a-z-]+/g;

/** The pages of the build, from its own manifest, so a new page is covered without being listed. */
function builtPages(): string[] {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, ".next", "app-path-routes-manifest.json"), "utf8")) as Record<string, string>;
  return Object.entries(manifest)
    .filter(([file, route]) => file.endsWith("/page") && !route.startsWith("/_"))
    .map(([, route]) => route)
    .sort();
}

const PAGES = builtPages();
const APP_CODE = "/sign-in/app-code?next=%2Fsettings";
const VISITORS = ["signed out", "without the authenticator app", "with both codes", "with the email code only"] as const;
type Visitor = (typeof VISITORS)[number];

let other: TestUser;
let owner: TestUser;
let sessions: Record<Exclude<Visitor, "signed out">, SessionUser>;
let logStart = 0;
const replies = new Map<string, { status: number; location: string | null; body: string }>();

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  BASE = app.base;
  LOG = app.log;
  other = await createUserWithData("render-other");
  owner = await createUserWithData("render-owner");
  await parkQueuedJobs(other, owner);
  const complete = await signIn(owner, { secure: true });
  // The owner turns the authenticator app on from this sign-in, through the
  // sign-in service itself; the raised session lands in its jar.
  const service = clientWithJar(complete.jar, complete.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  sessions = {
    "without the authenticator app": await signIn(other, { secure: true }),
    "with both codes": complete,
    // A new sign-in after the authenticator app is on, stopped after the email code.
    "with the email code only": await signIn(owner, { secure: true }),
  };

  logStart = statSync(LOG).size;
  for (const who of VISITORS) {
    const jar: Jar | undefined = who === "signed out" ? undefined : sessions[who].jar;
    for (const page of [...PAGES, APP_CODE, "/no/such/page"]) {
      const address = page.replace("[id]", owner.itemId);
      const reply = await fetch(new URL(address, BASE), { redirect: "manual", headers: jar ? { cookie: cookieHeader(jar) } : {} });
      replies.set(`${who} ${page}`, { status: reply.status, location: reply.headers.get("location"), body: await reply.text() });
    }
  }
}, 120_000);

afterAll(async () => {
  app?.stop();
  await deleteUser(owner);
  await deleteUser(other);
});

/** The log once the server has written nothing more for half a second (at most 5 seconds). */
async function settledLog(): Promise<string> {
  let size = -1;
  for (let waited = 0; waited < 5_000 && statSync(LOG).size !== size; waited += 500) {
    size = statSync(LOG).size;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return readFileSync(LOG).subarray(logStart).toString("utf8");
}

describe("every page, for every kind of visitor", () => {
  it("covers the pages of the build, the app-code step among them", () => {
    expect(PAGES).toEqual(expect.arrayContaining(["/", "/settings", "/delete-account", "/guide", "/items/[id]", "/sign-in", "/sign-in/app-code"]));
  });

  it("draws what each visitor may see, so the pages that read the clock were rendered", () => {
    const reply = (who: Visitor, page: string) => replies.get(`${who} ${page}`)!;
    expect(reply("signed out", "/sign-in").status).toBe(200);
    expect(reply("signed out", "/settings").status).toBe(307);
    for (const who of ["without the authenticator app", "with both codes"] as const) {
      expect(reply(who, "/settings").status, who).toBe(200);
      expect(reply(who, "/settings").body, who).toContain("Authenticator app");
    }
    expect(reply("with both codes", "/items/[id]").status).toBe(200);
    // The app-code step, drawn with its form, for the sign-in it is for.
    for (const page of [APP_CODE, "/sign-in/app-code"]) {
      expect(reply("with the email code only", page).status, page).toBe(200);
      expect(reply("with the email code only", page).body, page).toContain("Check your authenticator app");
    }
    expect(new URL(reply("with the email code only", "/settings").location ?? "", BASE).pathname).toBe("/sign-in/app-code");
    // USE-105: the delete page, drawn for a signed-in account, and sign-in first for anyone else.
    for (const who of ["without the authenticator app", "with both codes"] as const) {
      expect(reply(who, "/delete-account").status, who).toBe(200);
      expect(reply(who, "/delete-account").body, who).toContain("Email me a code");
    }
    const signedOut = new URL(reply("signed out", "/delete-account").location ?? "", BASE);
    expect([signedOut.pathname, signedOut.searchParams.get("next")]).toEqual(["/sign-in", "/delete-account"]);
    // USE-107: the guide again, drawn for a signed-in account with its AI note, and sign-in first for anyone else.
    for (const who of ["without the authenticator app", "with both codes"] as const) {
      expect(reply(who, "/guide").status, who).toBe(200);
      expect(reply(who, "/guide").body, who).toContain("What&#x27;s sent to an AI provider");
      expect(reply(who, "/guide").body, who).toContain("<title>Ways to save · Tuckaway</title>");
    }
    const guideSignedOut = new URL(reply("signed out", "/guide").location ?? "", BASE);
    expect([guideSignedOut.pathname, guideSignedOut.searchParams.get("next")]).toEqual(["/sign-in", "/guide"]);
  });

  it("logs no prerender error", async () => {
    const found = (await settledLog()).match(PRERENDER_ERROR) ?? [];
    expect(found).toEqual([]);
  });
});
