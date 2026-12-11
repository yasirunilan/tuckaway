import { useLayoutEffect, useState } from "react";

/**
 * A `blob:` address for bytes the page holds, made only while the page is
 * shown. The router keeps a page that is left, hidden, and React runs effect
 * clean-ups when it hides it and the effects again when it shows it. So the
 * address is let go on leaving, a new one is made from the same bytes on
 * coming back, and none is made for a page that is hidden or gone. A layout
 * effect, so the new address is drawn before the page is painted again and
 * before any press can reach it. Null until the address for these bytes is
 * made.
 *
 * A page keeps the bytes, never the address: an address kept in state is
 * let go when the page is hidden, while what draws it is kept (USE-130 on
 * the item page, USE-149 on the share page).
 */
export function useBlobAddress(bytes: Blob | null): string | null {
  const [made, setMade] = useState<{ bytes: Blob; address: string } | null>(null);
  useLayoutEffect(() => {
    if (!bytes) return;
    const address = URL.createObjectURL(bytes);
    // The address is the browser's, made here and let go below; the state only draws it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMade({ bytes, address });
    return () => URL.revokeObjectURL(address);
  }, [bytes]);
  return made !== null && made.bytes === bytes ? made.address : null;
}
