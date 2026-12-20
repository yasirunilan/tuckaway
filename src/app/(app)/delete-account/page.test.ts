import { isValidElement, Suspense, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeleteAccountIntro, DeleteAccountScreen } from "./delete-account-screen";
import DeleteAccountPage from "./page";

// The delete page's loading view (USE-47): it is drawn with the same backups
// flag as the page, so it never says "nobody can bring it back" while
// backups are kept. The words themselves are in
// delete-account-screen.page.test.ts.

// The screen itself is drawn by the page's DeleteAccount, which reads the
// request, the session and the account: those reads are made-up here, for an
// account with a made-up address.
vi.mock("next/headers", async (original) => ({ ...(await original<typeof import("next/headers")>()), headers: async () => new Headers() }));
vi.mock("@/lib/auth/session", async (original) => ({
  ...(await original<typeof import("@/lib/auth/session")>()),
  requireUser: async () => ({ id: "5f0c6a8e-2b1d-4c3e-9f4a-7b8c9d0e1f2a" }),
}));
vi.mock("@/lib/supabase/server", async (original) => ({
  ...(await original<typeof import("@/lib/supabase/server")>()),
  createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { email: "someone@example.com", amr: [] } } }) } }),
}));
vi.mock("@/lib/limits/read", async (original) => ({ ...(await original<typeof import("@/lib/limits/read")>()), readMyLimits: async () => ({ items: 3 }) }));
vi.mock("@/lib/auth/second-step-read", async (original) => ({
  ...(await original<typeof import("@/lib/auth/second-step-read")>()),
  readSecondStepStatus: async () => ({ on: false }),
}));

/** The fallback of the first Suspense boundary in an element tree. */
function loadingView(node: ReactNode): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = loadingView(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode; fallback?: ReactNode }>(node)) return null;
  if (node.type === Suspense) return isValidElement(node.props.fallback) ? node.props.fallback : null;
  return loadingView(node.props.children);
}

/** The first element of `type` in an element tree, as written: no component is run. */
function find(node: ReactNode, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === type) return node as ReactElement<Record<string, unknown>>;
  return find(node.props.children, type);
}

/** The `backups` the page gives the screen it draws for a signed-in request. */
async function screenBackups(): Promise<unknown> {
  const boundary = find(DeleteAccountPage(), Suspense) as ReactElement<{ children: ReactElement }> | null;
  if (!boundary) throw new Error("The page has no Suspense boundary.");
  const drawn = await (boundary.props.children.type as () => Promise<ReactNode>)();
  const screen = find(drawn, DeleteAccountScreen);
  if (!screen) throw new Error("The page drew no delete screen.");
  return screen.props.backups;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the delete page's loading view", () => {
  it("is told whether backups are kept, as the page is", () => {
    vi.stubEnv("BACKUP_B2_BUCKET", "tuckaway-backups-test01");
    vi.stubEnv("BACKUP_AGE_RECIPIENT", "age1madeuprecipient");
    const kept = loadingView(DeleteAccountPage());
    expect(kept?.type).toBe(DeleteAccountIntro);
    expect(kept?.props).toEqual({ backups: true });

    vi.stubEnv("BACKUP_B2_BUCKET", "");
    expect(loadingView(DeleteAccountPage())?.props).toEqual({ backups: false });
  });
});

describe("the delete page's screen", () => {
  it("is told backups are kept only while both settings are set", async () => {
    vi.stubEnv("BACKUP_B2_BUCKET", "tuckaway-backups-test01");
    vi.stubEnv("BACKUP_AGE_RECIPIENT", "age1madeuprecipient");
    expect(await screenBackups()).toBe(true);

    vi.stubEnv("BACKUP_AGE_RECIPIENT", "");
    expect(await screenBackups()).toBe(false);

    vi.stubEnv("BACKUP_AGE_RECIPIENT", "age1madeuprecipient");
    vi.stubEnv("BACKUP_B2_BUCKET", "");
    expect(await screenBackups()).toBe(false);
  });
});
