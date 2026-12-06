"use client";

import { Button } from "@/components/button";

import { Document } from "./document";

// Shown when rendering fails above every error boundary, in place of the root
// layout. Next.js's own version styles itself with a style element and
// style attributes, which the content security policy refuses
// (src/lib/security/headers.ts), so this one uses the app's stylesheet. It
// shows nothing about the error: its message could hold saved content.
export default function GlobalError() {
  return (
    <Document>
      <title>Something went wrong · Tuckaway</title>
      <main className="mx-auto w-full px-6 pt-24 md:w-[400px] md:px-0 md:pt-[20vh]">
        <p className="font-serif text-display font-medium">Tuckaway</p>
        <h1 className="mt-10 font-serif text-heading font-medium">Couldn’t load this page</h1>
        <p className="mt-3 text-body-sm text-muted">Something went wrong on our side. Try again.</p>
        {/* A full load, not a retry in place: the page starts again from the server. */}
        <Button variant="outlined" className="mt-6" onClick={() => window.location.reload()}>
          Try again
        </Button>
      </main>
    </Document>
  );
}
