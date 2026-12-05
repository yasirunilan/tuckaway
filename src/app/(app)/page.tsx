import { Suspense } from "react";

import { requireUser } from "@/lib/auth/session";

export default function Home() {
  return (
    <main className="px-6 pt-[120px]">
      {/* Reading the session needs the request, so it sits inside a boundary. */}
      <Suspense fallback={null}>
        <SavedItems />
      </Suspense>
    </main>
  );
}

// Where saved items will be listed. The session check stays with it.
async function SavedItems() {
  await requireUser();
  return <h1 className="font-serif text-heading font-medium">Nothing saved yet</h1>;
}
