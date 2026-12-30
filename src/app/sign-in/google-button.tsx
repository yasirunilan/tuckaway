import { Google_Sans } from "next/font/google";
import type { MouseEvent, Ref } from "react";

import { FOCUS, PRESS } from "@/components/button";
import { googleStartPath } from "@/lib/auth/google";

// "Continue with Google" (USE-119), as docs/DESIGN.md "Continue with Google"
// specifies from Google's branding guidelines: Google's colours, label, font
// and G inside the button; the app's height, focus ring and spacing around it.

// Downloaded at build time and served by the app, like the other fonts, and
// loaded on this page only. Next.js has no metrics to size a fallback for
// Google Sans, so none is made; the label falls back to Geist (globals.css).
const googleSans = Google_Sans({
  variable: "--font-google-sans",
  subsets: ["latin"],
  weight: "500",
  adjustFontFallback: false,
});

// Google's Light and Dark themes. The 8% overlay of the label's colour is
// drawn over the whole button, the G included, on hover and press. Google's
// 12px before the G and after the label count from the outer edge, and the
// 1px border sits inside them, so the padding is 11px. The press of look A
// (USE-309) adds only the shrink: its fill is the button's own, so Google's
// overlay stays the pressed colour.
const LOOK =
  `${PRESS} [--press-fill:#FFFFFF] dark:[--press-fill:#131314] ` +
  "relative inline-flex min-h-[3.25rem] max-w-full items-center gap-2.5 rounded-[4px] border py-1 pr-[11px] pl-[11px] text-left " +
  "border-[#747775] bg-[#FFFFFF] text-[#1F1F1F] dark:border-[#8E918F] dark:bg-[#131314] dark:text-[#E3E3E3] " +
  "after:pointer-events-none after:absolute after:-inset-px after:rounded-[4px] " +
  "hover:after:bg-[#1F1F1F]/8 active:after:bg-[#1F1F1F]/8 dark:hover:after:bg-[#E3E3E3]/8 dark:active:after:bg-[#E3E3E3]/8";

/**
 * A plain link, never a form: a link and two redirects need nothing from
 * the content security policy (src/app/sign-in/google/route.ts). `next` is
 * the page's own, checked again by the start step. `again`: the start step
 * sent a press back to this page once, and the link says so, so that the next
 * press goes through (USE-389).
 */
export function GoogleButton({ next, again = false, onClick, ref }: { next: string; again?: boolean; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void; ref?: Ref<HTMLAnchorElement> }) {
  return (
    <a ref={ref} href={googleStartPath(next, again)} onClick={onClick} className={`${LOOK} ${googleSans.variable} ${FOCUS}`}>
      {/* Google's own G from its asset bundle, one file per theme, 20px at every text size. */}
      <picture className="shrink-0">
        <source media="(prefers-color-scheme: dark)" srcSet="/google-g-dark.png" />
        <img src="/google-g-light.png" alt="" width={20} height={20} className="block h-[20px] w-[20px]" />
      </picture>
      <span className="font-google text-[0.875rem] leading-[1.25rem] font-medium">Continue with Google</span>
    </a>
  );
}
