"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { BUTTON_LINK } from "@/components/button";
import { ImagesIcon } from "@/components/icons";
import { browserRecordStore, entriesOf, readUnfinished } from "@/lib/import/manifest";
import { sendingOf } from "@/lib/import/sending";
import { countsOf } from "@/lib/import/state";

import { SECTION } from "./section-styles";

// Settings, section "Import" (USE-24): the third section, after "Save from
// other apps". It offers "Continue import" when this device holds an
// unfinished import of the signed-in account. The device's record is read in
// the browser, so the first render is the plain one.

const n = (value: number) => value.toLocaleString("en-GB");

/** `elsewhere`: another tab sends it now, so the section doesn't call it unfinished (USE-155). */
export type UnfinishedImport = { saved: number; total: number; elsewhere?: boolean };

/**
 * This device's unfinished import of `owner`, read in the browser; null
 * until then, when there is none, or when the record cannot be read. The
 * settings page reads it and gives it to the import section and to "Sign
 * out everywhere", which says the import stops. It is read again each time
 * the page is shown: the router keeps a page that is left, hidden, and the
 * import may have been carried on, finished or discarded meanwhile (USE-149).
 * And each time the browser's tab comes to the front, because another tab may
 * have done so while this page stayed on screen (USE-155).
 */
export function useUnfinishedImport(owner: string | null): UnfinishedImport | null {
  const [unfinished, setUnfinished] = useState<UnfinishedImport | null>(null);

  useEffect(() => {
    if (!owner) return;
    let live = true;
    let looks = 0;
    const store = browserRecordStore();
    if (!store) return;
    // A record that can't be read is left for the import page, which deletes it and says why it can't be carried on (USE-149).
    const read = async (): Promise<UnfinishedImport | null> => {
      // Before the record: a tab lets the lock go only after its last write.
      const elsewhere = await sendingOf(owner).elsewhere();
      const { record } = await readUnfinished(store, owner, Date.now(), { keepUnreadable: true });
      if (!record) return null;
      const counts = countsOf(entriesOf(record));
      return { saved: counts.saved, total: counts.total, elsewhere };
    };
    const look = async () => {
      const mine = ++looks;
      const found = await read().catch(() => null);
      // One that began later knows better.
      if (!live || mine !== looks) return;
      // The same answer keeps the object on screen, so nothing is drawn again for it.
      setUnfinished((before) => (found && before && found.saved === before.saved && found.total === before.total && found.elsewhere === before.elsewhere ? before : found));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void look();
    };
    void look();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [owner]);

  return unfinished;
}

export function ImportSection({ unfinished: found, headingClassName }: { unfinished: UnfinishedImport | null; headingClassName: string }) {
  const unfinished = found?.elsewhere ? null : found;
  return (
    <section aria-labelledby="import-heading" className={SECTION}>
      <h2 id="import-heading" className={headingClassName}>
        Import
      </h2>
      <div className="px-4 md:px-0">
        <p className="mt-4 text-body-sm text-muted">
          {unfinished ? `Your last import didn't finish: ${n(unfinished.saved)} of ${n(unfinished.total)} saved.` : "Bring in screenshots you already have, hundreds at a time."}
        </p>
        {/* Not prefetched: the page reads the setting and the import's progress. */}
        <Link href="/import" prefetch={false} className={`mt-4 gap-2 md:w-fit! md:px-5 ${BUTTON_LINK.outlined}`}>
          <ImagesIcon size={20} />
          {unfinished ? "Continue import" : "Import screenshots"}
        </Link>
      </div>
    </section>
  );
}
