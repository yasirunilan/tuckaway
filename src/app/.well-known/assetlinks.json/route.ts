import { connection } from "next/server";

import { androidApp, assetLinks } from "@/lib/android/asset-links";
import { NOT_FOUND_BODY } from "@/lib/auth/routes";

// Android asks for this file with no cookie and follows no redirect, so the
// proxy skips this one address (src/proxy.ts) and the reply carries the fixed
// policy from next.config.ts. It reads no session and no data: only the two
// deployment settings, which next.config.ts has already checked at build and
// at start (USE-74, threat 193).
export async function GET(): Promise<Response> {
  // Read for each request rather than fixed at build, so the built app's
  // tests can start one build with and without the settings.
  await connection();
  const app = androidApp(process.env);
  // A deployment with no Android app: there is nothing to vouch for.
  if (app === null) return Response.json(NOT_FOUND_BODY, { status: 404 });
  return Response.json(assetLinks(app));
}
