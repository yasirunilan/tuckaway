import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { requireUser } from "@/lib/auth/session";
import { namesBearerScheme } from "@/lib/tokens/format";

import { PageChange } from "../page-change";
import { ExportTopBar } from "../top-bar";
import { ExportIntro, ExportScreen } from "./export-screen";

export const metadata: Metadata = { title: "Export · Tuckaway" };

export default function ExportPage() {
  return (
    <>
      <ExportTopBar />
      <PageChange>
        <main className="mx-auto w-full grow md:w-[640px]">
          {/* Reading the session needs the request, so the page sits inside a boundary. */}
          <Suspense fallback={<ExportIntro counting />}>
            <Export />
          </Suspense>
        </main>
      </PageChange>
    </>
  );
}

// The export is built in the browser (USE-46). The server only says whose
// page this is; the plan is asked for once the page is drawn.
async function Export() {
  // A capture token never reaches a session's page, even beside a cookie.
  if (namesBearerScheme((await headers()).get("authorization"))) redirect(SIGN_IN_PATH);
  // Checks the session itself before anything is read.
  const user = await requireUser();
  // Keyed by the account: another account's export is a new screen, never this one updated.
  return <ExportScreen key={user.id} owner={user.id} />;
}
