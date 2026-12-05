import type { Metadata } from "next";
import { Geist, Geist_Mono, Newsreader } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

// The page shell shared by the app's two root layouts: the signed-in area in
// `(app)/layout.tsx` and the sign-in page in `sign-in/layout.tsx`. There is
// deliberately no `layout.tsx` beside this file. Next.js loads a new document
// whenever a navigation crosses from one root layout to another, so signing
// in and signing out both throw away everything the browser held for the
// page before: rows, drafts, signed image links and the router's own cache
// (threat 51). A single layout here would turn both back into in-page
// navigations that keep them.

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// next/font downloads the files at build time and serves them from the app,
// so no page asks another site for a font.
const newsreader = Newsreader({
  variable: "--font-newsreader",
  subsets: ["latin"],
  weight: "500",
});

export const documentMetadata: Metadata = {
  title: "Tuckaway",
  description: "Save it now, find it later.",
};

export function Document({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${newsreader.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
