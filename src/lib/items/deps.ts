import "server-only";

import { getUser, requireUser } from "@/lib/auth/session";
import { supabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import type { ItemsDeps } from "./handlers";
import { listItems } from "./list";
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

/**
 * The first page of the home list, and when it was read: the list shows times
 * such as "5 minutes ago" and the browser's first render must repeat the
 * server's. Checks the session itself, next to the read: a signed-out caller
 * is sent to sign-in before any query is made.
 */
export async function loadFirstPage(): Promise<{ page: ItemsPage; loadedAt: number }> {
  const user = await requireUser();
  const page = await listItems(await createClient(), user.id, null, supabaseEnv().url);
  return { page, loadedAt: Date.now() };
}
