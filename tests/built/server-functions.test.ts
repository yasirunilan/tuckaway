import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// USE-31, threat 145: the sign-in page asks the sign-in service for a code from
// the browser, so the build holds no server function that asks for one. A
// server function in the build can be called by a direct POST even when no
// page uses it. This reads the build's own list (`pnpm build` first).

type ServerFunction = { exportedName?: string; filename?: string; workers?: Record<string, unknown> };

const manifest = JSON.parse(readFileSync(path.join(process.cwd(), ".next/server/server-reference-manifest.json"), "utf8")) as { node?: Record<string, ServerFunction> };
const functions = Object.values(manifest.node ?? {});

describe("the build's server functions", () => {
  it("give the sign-in page exactly one: checking a code", () => {
    const onSignIn = functions.filter((entry) => Object.keys(entry.workers ?? {}).includes("app/sign-in/page"));
    expect(onSignIn.map((entry) => [entry.filename, entry.exportedName])).toEqual([["src/lib/auth/actions.ts", "verifyCode"]]);
  });

  // USE-49: the app-code step checks the code from the authenticator app, and
  // "Use a different account" and "Start again" end what is left of the
  // sign-in. Nothing there asks for a code either.
  it("give the app-code step exactly two: checking an app code, and starting again", () => {
    const onStep = functions.filter((entry) => Object.keys(entry.workers ?? {}).includes("app/sign-in/app-code/page"));
    expect(onStep.map((entry) => [entry.filename, entry.exportedName]).sort()).toEqual([
      ["src/lib/auth/actions.ts", "signInAgain"],
      ["src/lib/auth/actions.ts", "verifyAppCode"],
    ]);
  });

  // USE-106: the create-account step makes the account on the server, and
  // the browser then asks for the code itself, as on sign-in.
  it("give the create-account step exactly two: starting a sign-up, and checking a code", () => {
    const onStep = functions.filter((entry) => Object.keys(entry.workers ?? {}).includes("app/sign-in/create/page"));
    expect(onStep.map((entry) => [entry.filename, entry.exportedName]).sort()).toEqual([
      ["src/lib/auth/actions.ts", "verifyCode"],
      ["src/lib/auth/sign-up-actions.ts", "startSignUp"],
    ]);
  });

  // USE-105: the delete page checks a new code and deletes the account in one
  // server function; the browser asks for the code itself, as on sign-in.
  it("give the delete-account page exactly two: deleting the account with a code, and signing in again", () => {
    const onPage = functions.filter((entry) => Object.keys(entry.workers ?? {}).includes("app/(app)/delete-account/page"));
    expect(onPage.map((entry) => [entry.filename, entry.exportedName]).sort()).toEqual([
      ["src/lib/auth/actions.ts", "deleteAccount"],
      ["src/lib/auth/actions.ts", "signInAgain"],
    ]);
  });

  it("include none that asks for a code", () => {
    // Fails closed: the list is read and has entries.
    expect(functions.length).toBeGreaterThan(0);
    expect(functions.every((entry) => typeof entry.exportedName === "string")).toBe(true);
    expect(functions.map((entry) => entry.exportedName)).not.toContain("requestCode");
  });
});
