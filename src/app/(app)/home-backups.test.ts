import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Home tells its list, and "Couldn't load your items" in its place, whether
// this deployment keeps backups (USE-47), from the two backup settings, so
// the confirmation a row's Delete opens (USE-214) has the backups sentence
// only while both are set, as the item page's has (items/[id]/page.test.ts).
// The sentence itself is in row-delete.page.test.ts.

const OWNER = "5f0c6a8e-2b1d-4c3e-9f4a-7b8c9d0e1f2a";
const read = vi.hoisted(() => ({ page: null as { items: []; nextCursor: null } | null }));
vi.mock("@/lib/items/deps", async (original) => ({
  ...(await original<typeof import("@/lib/items/deps")>()),
  loadFirstPage: async () => ({ owner: OWNER, page: read.page, skipAi: null, importBacklog: null, budget: null, dataBudget: null, playTest: null, reviewAccount: false, loadedAt: 0 }),
}));

const { default: Home } = await import("./page");
const { ItemList, LoadError } = await import("./item-list");

/** The first element of `type` in the page, running only the page file's own components, the one that reads the list among them. */
async function drawn(node: ReactNode, type: unknown): Promise<ReactElement<Record<string, unknown>> | null> {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = await drawn(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === type) return node as ReactElement<Record<string, unknown>>;
  if (typeof node.type === "function" && ["Home", "HomeMain", "SavedItems"].includes(node.type.name)) return drawn(await (node.type as (props: unknown) => ReactNode | Promise<ReactNode>)(node.props), type);
  return drawn(node.props.children, type);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  { shown: "the list", page: { items: [] as [], nextCursor: null }, type: ItemList },
  { shown: "Couldn't load your items", page: null, type: LoadError },
])("home's backups flag, for $shown", ({ page, type }) => {
  it.each([
    { bucket: "tuckaway-backups-test01", recipient: "age1madeuprecipient", kept: true },
    { bucket: "tuckaway-backups-test01", recipient: "", kept: false },
    { bucket: "", recipient: "age1madeuprecipient", kept: false },
    { bucket: "", recipient: "", kept: false },
  ])("is $kept with the bucket \"$bucket\" and the recipient \"$recipient\"", async ({ bucket, recipient, kept }) => {
    vi.stubEnv("BACKUP_B2_BUCKET", bucket);
    vi.stubEnv("BACKUP_AGE_RECIPIENT", recipient);
    read.page = page;
    const screen = await drawn(createElement(Home), type);
    expect(screen, "home drew it").not.toBeNull();
    expect(screen?.props.backups).toBe(kept);
  });
});
