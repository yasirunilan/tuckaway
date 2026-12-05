import "server-only";

import { getUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

import { sessionContext, type CaptureContext } from "./context";
import type { CaptureDeps } from "./handlers";
import { createCaptureLogger } from "./log";

/**
 * Who is asking, from the session cookies. The handler calls this itself and
 * does not rely on the proxy having turned signed-out requests away.
 */
async function authenticate(): Promise<CaptureContext | null> {
  const user = await getUser();
  if (!user) return null;
  // The user's own client, never the service key: the database rules apply to
  // everything capture does.
  return sessionContext(user.id, await createClient());
}

/** What the capture routes run with in the app. Tests pass their own. */
export const captureDeps: CaptureDeps = { authenticate, log: createCaptureLogger(), now: Date.now };
