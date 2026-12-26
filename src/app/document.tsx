import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Newsreader } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

import { MessageFade } from "./message-fade";
import { ShareWorker } from "./share-worker";

// The page shell shared by the app's two root layouts: the signed-in area in
// `(app)/layout.tsx` and the sign-in page in `sign-in/layout.tsx`. There is
// deliberately no `layout.tsx` beside this file. Next.js loads a new document
// whenever a navigation crosses from one root layout to another, so signing
// in and signing out both throw away everything the browser held for the
// page before: rows, drafts and the router's own cache
// (threat 53). A single layout here would turn both back into in-page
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
  // A static file outside the proxy: the browser fetches it without cookies.
  // See public/manifest.webmanifest and src/proxy.ts.
  manifest: "/manifest.webmanifest",
};

// The browser's own bars, in the page's background colour for each theme.
// `colorScheme` is the `color-scheme` meta tag, which the browser reads before
// any stylesheet: in dark, the page's canvas is dark from its first frame,
// with no white flash while globals.css loads (USE-310).
export const documentViewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAF7F2" },
    { media: "(prefers-color-scheme: dark)", color: "#1A1714" },
  ],
};

export function Document({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${newsreader.variable} h-full antialiased`}
    >
      {/* A column at least as tall as the visible screen (dvh), whether or
          not Android's address bar shows: a short page fills the screen and
          never scrolls. A page's <main> takes what the top bar leaves, so the
          page arriving in a change covers the whole screen below the bar
          (USE-310, globals.css). */}
      <body className="min-h-dvh flex flex-col">
        <ShareWorker />
        <MessageFade />
        {children}
      </body>
    </html>
  );
}
