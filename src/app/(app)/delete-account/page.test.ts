import { isValidElement, Suspense, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeleteAccountIntro } from "./delete-account-screen";
import DeleteAccountPage from "./page";

// The delete page's loading view (USE-47): it is drawn with the same backups
// flag as the page, so it never says "nobody can bring it back" while
// backups are kept. The words themselves are in
// delete-account-screen.page.test.ts.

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
