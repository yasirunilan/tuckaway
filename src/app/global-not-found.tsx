import type { Metadata } from "next";
import { connection } from "next/server";

import NotFound from "./(app)/not-found";
import { Document } from "./document";

export const metadata: Metadata = { title: "Page not found · Tuckaway" };

// The page for every address no route has. Next.js sends it with status 404
// and without rendering either root layout, so it reads nothing, shows
// nothing saved, and is the same whoever asks; the proxy has already sent a
// signed-out visitor to sign-in. It is the signed-in area's not-found screen
// on the shared shell, so a mistyped address and a missing item look the
// same (docs/DESIGN.md, "Top bar per page"), with the language, the fonts and
// the styles. It needs no script: the whole page is in the HTML and its links
// are plain ones. It needs `experimental.globalNotFound` in next.config.ts
// when webpack builds the app (Turbopack uses it either way); a unit test
// fails if the setting goes, and the test against the built app fails if an
// unknown address stops getting this page.
//
// Rendered for each request, so that its scripts carry the reply's nonce. A
// copy built ahead of time would carry none. See ./(app)/layout.tsx.
export const instant = false;

export default async function GlobalNotFound() {
  await connection();
  return (
    <Document>
      <NotFound />
    </Document>
  );
}
