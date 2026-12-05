import type { Metadata } from "next";

import { Document, documentMetadata } from "../document";
import { SaveProvider } from "./save-provider";

export const metadata: Metadata = documentMetadata;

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
export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Document>
      <SaveProvider>{children}</SaveProvider>
    </Document>
  );
}
