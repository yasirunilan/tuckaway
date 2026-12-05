import "server-only";

import { getUser, requireUser } from "@/lib/auth/session";
import { supabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import type { ItemsDeps } from "./handlers";
import { ItemsBackendError, listItems } from "./list";
import type { ItemsPage } from "./summary";

/** What the items route runs with in the app. The user's own client, never the service key. */
export const itemsDeps: ItemsDeps = {
  async authenticate() {
    const user = await getUser();
    if (!user) return null;
    return { userId: user.id, supabase: await createClient() };
  },
  storageBase: () => supabaseEnv().url,
  log: (line) => console.log(line),
};

export type FirstPage = {
  /** Whose list this is. The browser keys everything it holds to it, so one account's rows cannot be drawn under another's. */
  owner: string;
  /** Null when the list could not be read. */
  page: ItemsPage | null;
  loadedAt: number;
};

/**
 * The first page of the home list, and when it was read: the list shows times
 * such as "5 minutes ago" and the browser's first render must repeat the
 * server's. Checks the session itself, next to the read: a signed-out caller
 * is sent to sign-in before any query is made.
 */
export async function loadFirstPage(): Promise<FirstPage> {
  const user = await requireUser();
  let page: ItemsPage | null = null;
  try {
    page = await listItems(await createClient(), user.id, null, supabaseEnv().url);
  } catch (error) {
    // Only a failed read becomes the error screen. The framework's own
    // signals must pass through.
    if (!(error instanceof ItemsBackendError)) throw error;
  }
  return { owner: user.id, page, loadedAt: Date.now() };
}
