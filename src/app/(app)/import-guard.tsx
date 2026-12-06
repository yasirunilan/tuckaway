"use client";

import { useEffect } from "react";

import { clearOtherImportRecords } from "@/lib/import/manifest";

/**
 * When a page is drawn for `owner`, this device's import records of every
 * other account are deleted (threat 106): a different account has signed in.
 * The owner's own record stays, so signing in again as the same account can
 * carry an import on.
 */
export function ImportRecordGuard({ owner }: { owner: string }) {
  useEffect(() => {
    void clearOtherImportRecords(owner);
  }, [owner]);
  return null;
}
