import "server-only";

import { after } from "next/server";

import { getUser } from "@/lib/auth/session";
import { takeSessionRequest } from "@/lib/limits/requests";
import { cookieSessionEnded } from "@/lib/auth/session-live";
import { supabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import type { SearchDeps } from "./handlers";
import { createSearchLogger } from "./log";
import { meaningFromEnv } from "./meaning";

/** What the search route runs with in the app. The user's own client, never the service key. */
export const searchDeps: SearchDeps = {
  async authenticate() {
    const user = await getUser();
    if (!user) return null;
    return { userId: user.id, supabase: await createClient() };
  },
  takeRequest: takeSessionRequest,
  meaning: () => meaningFromEnv(),
  storageBase: () => supabaseEnv().url,
  log: createSearchLogger(),
  now: Date.now,
  // A request that failed because the session ended answers "signed out", not 500.
  sessionEnded: cookieSessionEnded,
  // `after` keeps a serverless function open until the task settles, within
  // the route's maxDuration.
  defer: (task) => after(task),
};
