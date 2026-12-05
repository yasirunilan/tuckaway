import { isIP } from "node:net";

import { isPublicAddress } from "./address";
import { FETCH_LIMITS, type FetchFailureReason } from "./types";

export type CheckedUrl =
  | {
      ok: true;
      url: URL;
      /** Lower-case host with no trailing dot and no brackets. */
      host: string;
      /** Set when the host is an IP literal. It has already passed the address check. */
      literal: { address: string; family: 4 | 6 } | null;
    }
  | { ok: false; reason: FetchFailureReason };

// Names that only mean something inside a private network or on this machine.
const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

function refuse(reason: FetchFailureReason): CheckedUrl {
  return { ok: false, reason };
}

/**
 * Decide whether an address may be fetched at all, before any DNS query.
 * Applied to the first URL and again to every redirect target.
 */
export function checkUrl(raw: string, maxLength: number = FETCH_LIMITS.maxUrlLength): CheckedUrl {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > maxLength) {
    return refuse("invalid_url");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse("invalid_url");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return refuse("scheme_not_allowed");
  if (url.username !== "" || url.password !== "") return refuse("credentials_not_allowed");
  // The parser drops a default port, so anything left is a non-default one.
  // Refusing those stops the fetcher being used to probe ports.
  if (url.port !== "") return refuse("port_not_allowed");

  // Only the parsed host is used. The parser has already turned forms like
  // 0x7f.1, 2130706433 and 127.1 into 127.0.0.1.
  const hostname = url.hostname.toLowerCase();
  if (hostname === "") return refuse("invalid_url");

  const unbracketed = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  const family = isIP(unbracketed);
  if (family !== 0) {
    // Node connects straight to a literal without calling the lookup hook,
    // so this is the only check a literal gets.
    if (!isPublicAddress(unbracketed)) return refuse("blocked_address");
    return { ok: true, url, host: unbracketed, literal: { address: unbracketed, family: family as 4 | 6 } };
  }

  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (host === "" || host.endsWith(".")) return refuse("invalid_url");
  if (
    host === "localhost" ||
    !host.includes(".") ||
    INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return refuse("blocked_address");
  }

  return { ok: true, url, host, literal: null };
}
