import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Document, documentMetadata } from "../document";

export const metadata: Metadata = documentMetadata;

// A root layout of its own, apart from the signed-in area's. Crossing from
// one to the other makes the browser load a new document; see ../document.tsx.
export default function SignInLayout({ children }: { children: ReactNode }) {
  return <Document>{children}</Document>;
}
