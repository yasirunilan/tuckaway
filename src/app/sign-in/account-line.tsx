import Link from "next/link";

import { TEXT_LINK } from "@/components/button";

// The one-line way between sign-in and the create-account step (USE-106,
// docs/DESIGN.md "Create an account", section 1). A link underlined because
// it sits in a line of text. It never carries an address: `href` holds `next`
// at most.
export function AccountLine({ words, link, href }: { words: string; link: string; href: string }) {
  return (
    <p className="mt-6 flex flex-wrap items-center gap-x-1 text-body-sm text-muted">
      <span>{words}</span>
      <Link href={href} className={`${TEXT_LINK} underline underline-offset-2`}>
        {link}
      </Link>
    </p>
  );
}
