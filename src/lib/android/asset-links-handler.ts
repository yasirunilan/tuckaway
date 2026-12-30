import { connection } from "next/server";

import { NOT_FOUND_BODY } from "@/lib/auth/routes";

import { androidApp, assetLinks } from "./asset-links";

// `GET /.well-known/assetlinks.json`. The code is here and not in the route's
// own file, because GitHub's code scanning reads no app code in a folder whose
// name starts with a dot (USE-408, threat 23).
//
// Android asks for this file with no cookie and follows no redirect, so the
// proxy skips this one address (src/proxy.ts) and the reply carries the fixed
// policy from next.config.ts. It reads no session and no data: only the two
// deployment settings, which next.config.ts has already checked at build and
// at start (USE-74, threat 193).
export async function handleAssetLinks(): Promise<Response> {
  // Read for each request rather than fixed at build, so the built app's
  // tests can start one build with and without the settings.
  await connection();
  const app = androidApp(process.env);
  // A deployment with no Android app: there is nothing to vouch for.
  if (app === null) return Response.json(NOT_FOUND_BODY, { status: 404 });
  return Response.json(assetLinks(app));
}
