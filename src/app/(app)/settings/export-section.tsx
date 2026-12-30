import Link from "next/link";

import { BesideLine } from "@/components/beside-line";
import { BUTTON_LINK } from "@/components/button";
import { DownloadIcon, WarningIcon } from "@/components/icons";

import { SECTION } from "./section-styles";

// Settings, section "Export" (USE-46): the fourth section, after "Import".
// It reads nothing from the server and shows the same in every state of the
// settings page. The export itself is the page at /export.

export function ExportSection({ headingClassName }: { headingClassName: string }) {
  return (
    <section aria-labelledby="export-heading" className={SECTION}>
      <h2 id="export-heading" className={headingClassName}>
        Export
      </h2>
      <div className="px-4 md:px-0">
        <p className="mt-4 text-body-sm text-muted">Download everything you&apos;ve saved: your items, your links as bookmarks, and every image, as files other apps can open.</p>
        <p className="mt-2 flex items-start gap-2 text-meta text-muted">
          <BesideLine>
            <WarningIcon />
          </BesideLine>
          <span>The files aren&apos;t encrypted.</span>
        </p>
        {/* Not prefetched: the page counts what has been saved as soon as it opens. */}
        <Link href="/export" prefetch={false} className={`mt-4 gap-2 md:w-fit! md:px-5 ${BUTTON_LINK.outlined}`}>
          <DownloadIcon size={20} />
          Download everything
        </Link>
      </div>
    </section>
  );
}
