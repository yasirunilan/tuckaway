import "server-only";

import { getUser } from "@/lib/auth/session";
import { cookieSessionEnded } from "@/lib/auth/session-live";
import { createClient } from "@/lib/supabase/server";

import { authenticate } from "./authenticate";
import { sessionContext, type CaptureContext } from "./context";
import type { CaptureDeps } from "./handlers";
import { createCaptureLogger } from "./log";
import { openTokenContext } from "./token-context";

/**
 * Who is asking, from the session cookies. The handler calls this itself and
 * does not rely on the proxy having turned signed-out requests away.
 */
async function session(): Promise<CaptureContext | null> {
  const user = await getUser();
  if (!user) return null;
  // The user's own client, never the service key: the database rules apply to
  // everything a signed-in capture does.
  return sessionContext(user.id, await createClient());
}

/** What the capture routes run with in the app. Tests pass their own. */
export const captureDeps: CaptureDeps = {
  authenticate: (request) => authenticate(request, { session, token: (tokenHash) => openTokenContext(tokenHash) }),
  log: createCaptureLogger(),
  now: Date.now,
  // A session save that failed because the session ended answers "signed out", not 500.
  sessionEnded: cookieSessionEnded,
};
