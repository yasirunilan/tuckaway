import "server-only";

import { z } from "zod";

// This Tuckaway's contact address (USE-221): where "Lost your authenticator
// app?" tells someone to write (docs/DESIGN.md, "5. A lost phone"). A
// deployment setting, not secret, because the panel shows it to anyone at the
// app-code step. Never in the code: another deployment has its own. Read
// once per page, and logged nowhere, like the policy links (USE-169): a panel
// without an address is the whole answer to a missing or wrong setting.

export const CONTACT_EMAIL_SETTING = "CONTACT_EMAIL";

/**
 * One plain address in ASCII, as the panel can show it and link to it whole:
 * one "@" with a dot-atom on each side, that is, parts joined by single dots,
 * with no dot at the start or end. A part before the "@" holds letters,
 * digits, `_`, `+` and `-`; a part after it letters, digits and `-`, so a
 * domain in other letters is set in its `xn--` form. At most 254 characters.
 *
 * Only these characters, so nothing else gets through: no white space, no
 * control characters, and no invisible or direction characters such as U+200B
 * or U+202E, which would hide characters or reorder the line the panel shows
 * (QA of PR #191). None of `,` `;` `?` `&` `#` `%` `:` `/` `\` `<` `>` or
 * quotes either, which would make a list, a name around the address,
 * `mailto:`, a path, or a second part of the link.
 */
const plainAddress = z
  .string()
  .max(254)
  .regex(/^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/);

/** The contact address, or null when it is unset or not one plain address. Reads only the environment. */
export function readContactEmail(env: Record<string, string | undefined> = process.env): string | null {
  const parsed = plainAddress.safeParse(env[CONTACT_EMAIL_SETTING]);
  return parsed.success ? parsed.data : null;
}
