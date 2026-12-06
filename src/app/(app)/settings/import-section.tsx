"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { BUTTON_LINK } from "@/components/button";
import { ImagesIcon } from "@/components/icons";
import { browserRecordStore, entriesOf, readUnfinished } from "@/lib/import/manifest";
import { countsOf } from "@/lib/import/state";

// Settings, section "Import" (USE-24): the third section, after "Save from
// other apps". It offers "Continue import" when this device holds an
// unfinished import of the signed-in account. The device's record is read in
// the browser, so the first render is the plain one.

const n = (value: number) => value.toLocaleString("en-GB");

export function ImportSection({ owner, headingClassName }: { owner: string | null; headingClassName: string }) {
  const [unfinished, setUnfinished] = useState<{ saved: number; total: number } | null>(null);

  useEffect(() => {
    if (!owner) return;
    let live = true;
    const store = browserRecordStore();
    if (!store) return;
    readUnfinished(store, owner, Date.now())
      .then(({ record }) => {
        // An unreadable record is reported on the import page, which says why it cannot be carried on.
        if (!live || !record) return;
        const counts = countsOf(entriesOf(record));
        setUnfinished({ saved: counts.saved, total: counts.total });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [owner]);

  return (
    <section aria-labelledby="import-heading" className="mt-10">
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
