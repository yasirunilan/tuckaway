import { isValidElement, Suspense, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The item page tells its screen whether this deployment keeps backups
// (USE-47), from the two backup settings, so the delete confirmation's
// backups sentence shows only while both are set. The sentence itself is in
// delete-item.test.ts and item-view.page.test.ts.

const OWNER = "5f0c6a8e-2b1d-4c3e-9f4a-7b8c9d0e1f2a";
const ID = "0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11";
vi.mock("@/lib/items/deps", () => ({
  loadItemPage: async () => ({ owner: OWNER, result: { id: ID }, retryPaused: null, budget: null, dataBudget: null, loadedAt: 0 }),
}));

const { default: ItemPage } = await import("./page");
const { ItemScreen } = await import("./item-view");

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

/** The `backups` the page gives the item's screen, for one request. */
async function backupsGiven(): Promise<unknown> {
  const page = ItemPage({ params: Promise.resolve({ id: ID }) } as Parameters<typeof ItemPage>[0]);
  const boundary = find(page, Suspense) as ReactElement<{ children: Promise<ReactElement<{ id: string }>> }> | null;
  if (!boundary) throw new Error("The page has no Suspense boundary.");
  const saved = await boundary.props.children;
  const drawn = await (saved.type as (props: { id: string }) => Promise<ReactNode>)(saved.props);
  const screen = find(drawn, ItemScreen);
  if (!screen) throw new Error("The page drew no item screen.");
  return screen.props.backups;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the item page's backups flag", () => {
  it("is true only while both backup settings are set", async () => {
    vi.stubEnv("BACKUP_B2_BUCKET", "tuckaway-backups-test01");
    vi.stubEnv("BACKUP_AGE_RECIPIENT", "age1madeuprecipient");
    expect(await backupsGiven()).toBe(true);

    vi.stubEnv("BACKUP_AGE_RECIPIENT", "");
    expect(await backupsGiven()).toBe(false);

    vi.stubEnv("BACKUP_AGE_RECIPIENT", "age1madeuprecipient");
    vi.stubEnv("BACKUP_B2_BUCKET", "");
    expect(await backupsGiven()).toBe(false);

    vi.stubEnv("BACKUP_AGE_RECIPIENT", "");
    expect(await backupsGiven()).toBe(false);
  });
});
