import "server-only";

import { getUser } from "@/lib/auth/session";
import { cookieSessionEnded } from "@/lib/auth/session-live";
import { takeSessionRequest } from "@/lib/limits/requests";
import { supabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import { readWeeklyImageCap } from "./config";
import type { ExportDeps } from "./handlers";

/** What the export routes run with in the app. The user's own client, never the service key. */
export const exportDeps: ExportDeps = {
  async authenticate() {
    const user = await getUser();
    if (!user) return null;
    return { userId: user.id, supabase: await createClient() };
  },
  takeRequest: takeSessionRequest,
  storageBase: () => supabaseEnv().url,
  weeklyImageCap: () => readWeeklyImageCap(),
  log: (line) => console.log(line),
  now: Date.now,
  sessionEnded: cookieSessionEnded,
};
