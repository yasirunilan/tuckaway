import "server-only";

import { getUser } from "@/lib/auth/session";
import { cookieSessionEnded } from "@/lib/auth/session-live";
import { createClient } from "@/lib/supabase/server";

import type { ImportDeps } from "./handlers";

/** What the import routes run with in the app. The user's own client, never the service key. */
export const importDeps: ImportDeps = {
  async authenticate() {
    const user = await getUser();
    if (!user) return null;
    return { userId: user.id, supabase: await createClient() };
  },
  log: (line) => console.log(line),
  now: Date.now,
  // A request that failed because the session ended answers "signed out", not 500.
  sessionEnded: cookieSessionEnded,
};
