import type { Metadata } from "next";
import { Suspense } from "react";

import { requireUser } from "@/lib/auth/session";
import { signInIfEnded } from "@/lib/auth/session-live";
import { readSkipAiByDefault } from "@/lib/settings/read";
import { createClient } from "@/lib/supabase/server";

import { TopBar } from "../top-bar";
import { ShareScreen } from "./share-screen";

// Never anything shared in the title.
export const metadata: Metadata = { title: "Save · Tuckaway" };

// Where the service worker sends a share (src/lib/share/worker/). What was
// shared is on this device, in the browser's Cache Storage, under the id in
// the address; the server never sees it until the page saves it through the
// capture endpoints, as the add sheet does. Signed out, the proxy sends the
// visitor to sign-in first with the id kept, so nothing is saved to any
// account before then.
export default function SharePage({ searchParams }: PageProps<"/share">) {
  return (
    <>
      {/* The wordmark alone: a Save or a Settings link would only lead away from the answer. */}
      <TopBar />
      <main className="mx-auto w-full px-6 pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:w-[640px] md:px-0">
        {/* Reading the session needs the request, so the page sits inside a boundary. */}
        <Suspense fallback={null}>
          <Share searchParams={searchParams} />
        </Suspense>
      </main>
    </>
  );
}

async function Share({ searchParams }: Pick<PageProps<"/share">, "searchParams">) {
  // Checks the session itself; the page names this account in every save.
  const user = await requireUser();
  const [{ id, missed }, setting] = await Promise.all([searchParams, createClient().then((supabase) => readSkipAiByDefault(supabase, user.id))]);
  const shareId = typeof id === "string" ? id : null;
  // A read that failed because the session ended goes to sign-in on the way
  // back to this share, as the proxy sends a signed-out share there.
  if (setting === null) await signInIfEnded(shareId === null ? "/share" : `/share?id=${encodeURIComponent(shareId)}`);
  // Keyed by the account and the share: either changing is a new screen, never this one updated.
  return <ShareScreen key={`${user.id}:${shareId}`} owner={user.id} shareId={shareId} missed={missed === "1"} skipAiByDefault={setting?.skipAiByDefault ?? null} />;
}
