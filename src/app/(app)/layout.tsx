import type { Metadata, Viewport } from "next";
import { connection } from "next/server";

import { getUser } from "@/lib/auth/session";

import { Document, documentMetadata, documentViewport } from "../document";
import { AnswerWatch } from "./answer-watch";
import { KeptGuard } from "./kept-guard";
import { SaveProvider } from "./save-provider";
import { SessionWatch } from "./session-watch";

export const metadata: Metadata = documentMetadata;
export const viewport: Viewport = documentViewport;

// Pages for the signed-in owner. This layout does not check the session: a
// layout cannot stop the page inside it from rendering, so the proxy guards
// the route and each page calls requireUser() next to what it reads.
//
// It is a root layout, and the sign-in page has another: going from one to
// the other loads a new document, so nothing held here for one account is
// still in the browser when the next one signs in. See ../document.tsx.
//
// The top bar is drawn by each page, not here: what sits on its right differs
// by page. See ./top-bar.tsx.
//
// Rendered for each request, with no prerendered shell: the content security
// policy's nonce is made per request, and a shell built ahead of time could
// carry none. `instant = false` lets the build accept a root layout that waits.
// See src/lib/security/headers.ts.
export const instant = false;

export default async function AppLayout({ children }: LayoutProps<"/">) {
  await connection();
  // Not awaited: it only tells the browser whose page this is (USE-389), and
  // the page is drawn without it. It stops nobody: each page does (above).
  const account = getUser().then(
    (user) => user?.id ?? null,
    () => null,
  );
  return (
    <Document>
      <KeptGuard account={account} />
      {/* Loads the page again if the session stops being this account's. */}
      <SessionWatch account={account} />
      <SaveProvider>
        <AnswerWatch />
        {children}
      </SaveProvider>
    </Document>
  );
}
