import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clientWithJar, cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { startBuiltApp, type BuiltApp } from "./start-app";

// "Lost your authenticator app?" (USE-221) in a production build: the
// contact address is the server's setting, read with each request, so a
// server started with `CONTACT_EMAIL` shows it on both pages that draw the
// panel without a new build. A server whose setting tries to add a subject
// and a body to the link shows "whoever runs this Tuckaway" and none of it,
// and neither server writes the address to its log. Needs `pnpm build` and
// the local Supabase stack.

const ADDRESS = "help@example.com";
const LINK = `<a href="mailto:${ADDRESS}?subject=Remove%20the%20authenticator%20app%20from%20my%20Tuckaway%20account" translate="no" class="`;
const LINK_TEXT = "help@<wbr/>example<wbr/>.com</a>";
// Link parts of its own: not one plain address, so it counts as unset.
const INJECTED = `${ADDRESS}?subject=Locked&body=Reply%20with%20your%20sign-in%20code`;
const NOBODY = "If not, email whoever runs this Tuckaway from the address your account uses, and ask for the authenticator app to be removed. There are no backup codes.";

let withAddress: BuiltApp;
let notAnAddress: BuiltApp;
let owner: TestUser;
let complete: SessionUser;
let emailCodeOnly: SessionUser;

beforeAll(async () => {
  [withAddress, notAnAddress] = await Promise.all([
    startBuiltApp({ CONTACT_EMAIL: ADDRESS }, { stdout: true }),
    startBuiltApp({ CONTACT_EMAIL: INJECTED }, { stdout: true }),
  ]);
  owner = await createUserWithData("built-lost-app");
  await parkQueuedJobs(owner);
  complete = await signIn(owner, { secure: true });
  // The owner turns the authenticator app on, as in prerender.test.ts.
  const service = clientWithJar(complete.jar, complete.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  // A new sign-in, stopped after the email code: the app-code step.
  emailCodeOnly = await signIn(owner, { secure: true });
}, 90_000);

afterAll(async () => {
  withAddress?.stop();
  notAnAddress?.stop();
  if (owner) await deleteUser(owner);
});

const page = async (app: BuiltApp, path: string, who: SessionUser) => {
  const reply = await fetch(`${app.base}${path}`, { redirect: "manual", headers: { cookie: cookieHeader(who.jar) } });
  expect(reply.status, path).toBe(200);
  return reply.text();
};

const pages = (app: BuiltApp) => Promise.all([page(app, "/sign-in/app-code?next=%2Fsettings", emailCodeOnly), page(app, "/settings", complete)]);

describe("Lost your authenticator app?", () => {
  it("links to the contact address that the server was started with, on the app-code step and in Settings", async () => {
    for (const html of await pages(withAddress)) {
      expect(html).toContain("Lost your authenticator app?");
      expect(html).toContain(LINK);
      expect(html).toContain(LINK_TEXT);
      expect(html).not.toContain(NOBODY);
      expect(html).not.toContain("README");
    }
  });

  it("names whoever runs this Tuckaway, with no link, when the setting tries to add a subject and a body", async () => {
    for (const html of await pages(notAnAddress)) {
      expect(html).toContain("Lost your authenticator app?");
      expect(html).toContain(NOBODY);
      expect(html).not.toContain("mailto:");
      expect(html).not.toContain(ADDRESS);
      expect(html).not.toMatch(/subject=Locked|Reply%20with|Reply with your sign-in code/);
    }
  });

  it("writes the address to neither server's log", async () => {
    await pages(withAddress);
    await pages(notAnAddress);
    expect(readFileSync(withAddress.log, "utf8")).not.toContain(ADDRESS);
    expect(readFileSync(notAnAddress.log, "utf8")).not.toContain(ADDRESS);
  });
});
