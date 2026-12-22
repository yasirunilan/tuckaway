"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/button";
import { holdsUnsaved } from "@/lib/save/state";

import { useSave } from "./save-provider";

/**
 * "Reload" on a page other than home, once the page has found that another
 * account is signed in on this browser. It loads the page again, as a new
 * document, for whoever is signed in now, unless something added on home in
 * this visit isn't saved: a new document would lose it unseen. Then it opens
 * home instead, inside the app, where each comes back in the sheet first and
 * home's own "Reload" waits until none can (USE-172, "Copy first"). The
 * words don't change.
 */
export function ReloadOrHome({ variant, className }: { variant: "outlined" | "primary"; className?: string }) {
  const { state, dispatch } = useSave();
  const router = useRouter();
  const holds = holdsUnsaved(state);

  function press() {
    if (!holds) {
      window.location.reload();
      return;
    }
    // The page that found the other account has said so already. Said again,
    // it changes nothing; unsaid, home would take the list it is sent as the
    // new account's and drop what this one added.
    dispatch({ type: "account_changed" });
    router.push("/");
  }

  return (
    <Button variant={variant} onClick={press} className={className}>
      Reload
    </Button>
  );
}
