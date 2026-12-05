import Link from "next/link";
import type { ReactNode } from "react";

import { Button, FOCUS } from "@/components/button";
import { signOut } from "@/lib/auth/actions";

import { TopBarSave } from "./add-control";
import { BackAction, WhenCurrent } from "./top-bar-actions";

/**
 * The top bar: the wordmark, and on the right whatever the page puts there.
 * Each page draws its own, because what belongs on the right differs by page
 * and a control that does nothing on a page is not shown on it (see "Top bar
 * per page" in docs/DESIGN.md). With no children it is the wordmark alone.
 */
export function TopBar({ children }: { children?: ReactNode }) {
  return (
    <header className="border-b border-border">
      {/* From 768px the bar's content lines up with the 640px content column. */}
      <div className="mx-auto flex min-h-14 w-full items-center justify-between px-4 md:w-[640px] md:px-0">
        <Link href="/" aria-label="Tuckaway, home" className={`flex min-h-11 items-center font-serif text-wordmark font-medium ${FOCUS}`}>
          Tuckaway
        </Link>
        {/* Taken away with everything else when the tab is out of date. */}
        {children ? <WhenCurrent>{children}</WhenCurrent> : null}
      </div>
    </header>
  );
}

/** Home: Save, on desktop, then "Sign out". */
export function HomeTopBar() {
  return (
    <TopBar>
      <div className="flex items-center gap-2">
        <TopBarSave />
        {/* A form post, not a link: links are prefetched and can be opened from another site. */}
        <form action={signOut}>
          <Button type="submit" variant="text-muted">
            Sign out
          </Button>
        </form>
      </div>
    </TopBar>
  );
}

/** An item, in every state: "Back" and nothing else. */
export function ItemTopBar() {
  return (
    <TopBar>
      <BackAction />
    </TopBar>
  );
}
