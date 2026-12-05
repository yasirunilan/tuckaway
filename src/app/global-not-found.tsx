import type { Metadata } from "next";

import { TEXT_LINK } from "@/components/button";

import { Document } from "./document";

export const metadata: Metadata = { title: "Page not found · Tuckaway" };

// For an address that reaches neither root layout. The catch-all route in the
// signed-in area answers nearly every unknown address first; this is what is
// left, and it still gets the language, the fonts and the styles through the
// shared shell. It shows nothing saved and does not know who is signed in.
export default function GlobalNotFound() {
  return (
    <Document>
      <main className="mx-auto w-full px-6 pt-24 md:w-[400px] md:px-0 md:pt-[20vh]">
        <p className="font-serif text-display font-medium">Tuckaway</p>
        <h1 className="mt-10 font-serif text-heading font-medium">Page not found</h1>
        <p className="mt-3 text-body-sm text-muted">There is nothing at this address.</p>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className={`mt-4 ${TEXT_LINK}`}>
          Go to Tuckaway
        </a>
      </main>
    </Document>
  );
}
