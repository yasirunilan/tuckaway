import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { startBuiltApp, type BuiltApp } from "./start-app";

// The links to the privacy policy and the terms (USE-169) in a production
// build, through the proxy. The shared app runs with the committed settings,
// which set neither address; a second app is started with the privacy
// policy's address alone and sign-ups closed, so a link shows whatever
// SIGN_UPS says, and each address on its own. Needs `pnpm build` and the
// local Supabase stack.

const SHARED = inject("builtApp");
const PRIVACY = "https://example.com/privacy";

let privacyOnly: BuiltApp;
let user: SessionUser;

beforeAll(async () => {
  privacyOnly = await startBuiltApp({ PRIVACY_URL: PRIVACY, TERMS_URL: "", SIGN_UPS: "" });
  user = await signIn(await createUserWithData("built-policy-links"), { secure: true });
  await parkQueuedJobs(user);
}, 60_000);

afterAll(async () => {
  privacyOnly?.stop();
  await deleteUser(user);
});

const page = async (base: string, path: string, cookie?: string) => {
  const reply = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
  expect(reply.status).toBe(200);
  return reply.text();
};

describe("the policy links", () => {
  it("are not on sign-in or in Settings while neither address is set", async () => {
    const signInPage = await page(SHARED, "/sign-in");
    expect(signInPage).toContain("Nobody else using Tuckaway can see what you save.");
    expect(signInPage).not.toContain("(opens in a new tab)");
    const settings = await page(SHARED, "/settings", cookieHeader(user.jar));
    expect(settings).toContain("Delete account");
    expect(settings).not.toContain("(opens in a new tab)");
  });

  it("show the privacy policy alone on sign-in, with sign-ups closed, when only its address is set", async () => {
    const signInPage = await page(privacyOnly.base, "/sign-in");
    expect(signInPage).not.toContain("Create an account");
    expect(signInPage).toContain(`<a href="${PRIVACY}" target="_blank" rel="noopener noreferrer"`);
    expect(signInPage).toContain("Privacy policy<span class=\"sr-only\"> (opens in a new tab)</span>");
    expect(signInPage).not.toContain("Terms of use");
  });

  it("show the privacy policy alone at the foot of Settings when only its address is set", async () => {
    const settings = await page(privacyOnly.base, "/settings", cookieHeader(user.jar));
    expect(settings).toContain(`<a href="${PRIVACY}" target="_blank" rel="noopener noreferrer"`);
    expect(settings).not.toContain("Terms of use");
    // After "Delete account".
    expect(settings.lastIndexOf(PRIVACY)).toBeGreaterThan(settings.lastIndexOf("Delete account"));
  });
});
