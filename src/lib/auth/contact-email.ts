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
 * One plain address, as the panel can show it and link to it whole: exactly
 * one "@" with something on each side, at most 254 characters, no white
 * space and no `mailto:`. None of `,` `;` `?` `&` `<` `>` or quotes, which
 * would make a list, a name around the address, or a second part of the link.
 * No `#` or `%` either, which a mail app would read as the end of the address
 * or as an escape in the link.
 */
const plainAddress = z
  .string()
  .max(254)
  .regex(/^[^\s@,;?&<>"'#%]+@[^\s@,;?&<>"'#%]+$/)
  .refine((value) => !/^mailto:/i.test(value));

/** The contact address, or null when it is unset or not one plain address. Reads only the environment. */
export function readContactEmail(env: Record<string, string | undefined> = process.env): string | null {
  const parsed = plainAddress.safeParse(env[CONTACT_EMAIL_SETTING]);
  return parsed.success ? parsed.data : null;
}
