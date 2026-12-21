import Link from "next/link";

import { BUTTON_LINK } from "@/components/button";
import { TrashIcon } from "@/components/icons";
import { DELETE_ACCOUNT_PATH, REVIEW_ACCOUNT_LINE } from "@/lib/account/delete-state";

import { ReviewAccountLine } from "../review-account-line";

// "Delete account", last on the settings page, after "Sign out everywhere"
// (USE-105, docs/DESIGN.md "Delete your account", section 1). A link to the
// page that offers the export, says what goes and asks for a code; it reads
// nothing, so it shows the same in every state of the settings page. The
// shared review account (USE-110), which the database refuses its own
// deletion, has a line in place of the paragraph and the link, 32px below
// "Sign out everywhere".

export function DeleteAccountBlock({ reviewAccount = false }: { reviewAccount?: boolean }) {
  if (reviewAccount) return <ReviewAccountLine text={REVIEW_ACCOUNT_LINE} className="mt-8 px-4 md:px-0" />;
  return (
    <>
      <p className="mt-8 px-4 text-body-sm text-muted md:px-0">Delete your account and everything in it. You can download a copy first.</p>
      <div className="mt-3 px-4 md:px-0">
        {/* Not prefetched: the page reads the account as soon as it opens. */}
        <Link href={DELETE_ACCOUNT_PATH} prefetch={false} className={`w-fit ${BUTTON_LINK["outlined-danger"]}`}>
          <TrashIcon size={20} />
          Delete account
        </Link>
      </div>
    </>
  );
}
