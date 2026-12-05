import type { Metadata } from "next";
import Link from "next/link";

import { Button, FOCUS } from "@/components/button";
import { signOut } from "@/lib/auth/actions";

import { Document, documentMetadata } from "../document";
import { TopBarSave } from "./add-control";
import { SaveProvider } from "./save-provider";

export const metadata: Metadata = documentMetadata;

// The top bar's right-hand action, kept as one element so it can be swapped
// for another without touching the bar.
function TopBarAction() {
  return (
    // A form post, not a link: links are prefetched and can be opened from another site.
    <form action={signOut}>
      <Button type="submit" variant="text-muted">
        Sign out
      </Button>
    </form>
  );
}

// Pages for the signed-in owner. This layout does not check the session: a
// layout cannot stop the page inside it from rendering, so the proxy guards
// the route and each page calls requireUser() next to what it reads.
//
// It is a root layout, and the sign-in page has another: going from one to
// the other loads a new document, so nothing held here for one account is
// still in the browser when the next one signs in. See ../document.tsx.
export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Document>
      <SaveProvider>
        <header className="border-b border-border">
          {/* From 768px the bar's content lines up with the 640px content column. */}
          <div className="mx-auto flex min-h-14 w-full items-center justify-between px-4 md:w-[640px] md:px-0">
            <Link href="/" aria-label="Tuckaway, home" className={`flex min-h-11 items-center font-serif text-wordmark font-medium ${FOCUS}`}>
              Tuckaway
            </Link>
            <div className="flex items-center gap-2">
              <TopBarSave />
              <TopBarAction />
            </div>
          </div>
        </header>
        {children}
      </SaveProvider>
    </Document>
  );
}
