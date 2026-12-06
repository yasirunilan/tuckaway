import type { Metadata } from "next";

import { TEXT_LINK } from "@/components/button";

import { TopBar } from "./top-bar";

export const metadata: Metadata = { title: "Page not found · Tuckaway" };

// Shown inside the signed-in area's layout for an item that is not there for
// this account, whatever the reason, and on the shared shell by
// ../global-not-found.tsx for an address no route answers. It reads nothing
// and shows nothing saved. It is one screen for both. So its top bar is
// the wordmark alone: a "Back" would tell a missing item from a mistyped
// address, and a Save would do nothing here.
export default function NotFound() {
  return (
    <>
      <TopBar />
      <main className="mx-auto w-full px-6 pt-[120px] md:w-[640px] md:px-0">
        <h1 className="font-serif text-heading font-medium">Page not found</h1>
        <p className="mt-3 text-body-sm text-muted">There is nothing at this address.</p>
        {/* A plain link: it loads home as a new document, whoever is signed in now. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className={`mt-4 ${TEXT_LINK}`}>
          Go to your items
        </a>
      </main>
    </>
  );
}
