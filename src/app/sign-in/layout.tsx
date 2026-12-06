import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { Document, documentMetadata, documentViewport } from "../document";
import { SessionSignal } from "../session-signal";

export const metadata: Metadata = documentMetadata;
export const viewport: Viewport = documentViewport;

// A root layout of its own, apart from the signed-in area's. Crossing from
// one to the other makes the browser load a new document; see ../document.tsx.
//
// Rendered for each request, for the content security policy's nonce; see
// ../(app)/layout.tsx.
export const instant = false;

export default async function SignInLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <Document>
      {/* Signing out lands here: tabs still showing items are told to check. */}
      <SessionSignal />
      {children}
    </Document>
  );
}
