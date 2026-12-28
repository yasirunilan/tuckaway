// The visitor's network address, for the refresh guard's per-address budget
// (USE-225, ./refresh-guard.ts).
//
// It is the first entry of `x-forwarded-for`. Vercel overwrites that header on
// every request with the address the request came from, so a visitor can't
// choose it there (Vercel docs, "Request headers"). Vercel doesn't document the
// same for `x-real-ip`, so that header is not read. Another host must name its
// own trusted header here, in this one function. `next start` sets the header
// only when a request has none, so a local test can send it per address.
//
// With no header, as in local and unit-test runs, or one that is not an
// address, there is no per-address budget.

/** At most this long: an address with a zone or anything more is not read. */
const LONGEST = 45;

function ipv4(text: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return parts.every((part) => part <= 255) ? parts : null;
}

/** An IPv6 address's eight 16-bit groups, an IPv4 address written at its end included. */
function ipv6(text: string): number[] | null {
  let body = text;
  const tail: number[] = [];
  if (body.includes(".")) {
    const at = body.lastIndexOf(":");
    const four = at < 0 ? null : ipv4(body.slice(at + 1));
    if (!four) return null;
    tail.push((four[0] << 8) | four[1], (four[2] << 8) | four[3]);
    // "::ffff:1.2.3.4" leaves "::ffff", "a::1.2.3.4" leaves "a::".
    body = body.slice(0, at + 1);
    if (!body.endsWith("::")) body = body.slice(0, -1);
  }
  const halves = body.split("::");
  if (halves.length > 2) return null;
  const group = (part: string) => (/^[0-9a-f]{1,4}$/i.test(part) ? parseInt(part, 16) : Number.NaN);
  const read = (half: string) => (half === "" ? [] : half.split(":").map(group));
  const head = read(halves[0]);
  const end = halves.length === 2 ? read(halves[1]) : [];
  if ([...head, ...end].some(Number.isNaN)) return null;
  const known = head.length + end.length + tail.length;
  if (halves.length === 1) return known === 8 ? [...head, ...tail] : null;
  if (known > 7) return null;
  return [...head, ...Array<number>(8 - known).fill(0), ...end, ...tail];
}

/**
 * The budget's key for one address: an IPv4 address as written, or an IPv6
 * address's /64, since one home or phone is given a whole /64. An IPv4
 * address written as IPv6 (`::ffff:a.b.c.d`) is the IPv4 address. Null for
 * anything that is not an address.
 */
export function addressKey(text: string): string | null {
  if (text.length === 0 || text.length > LONGEST) return null;
  const four = ipv4(text);
  if (four) return four.join(".");
  const groups = ipv6(text);
  if (!groups) return null;
  if (groups.slice(0, 5).every((part) => part === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((part) => part.toString(16))
    .join(":")}::/64`;
}

/** The budget's key for the address a request came from, or null when there is none to read. */
export function clientAddress(headers: Pick<Headers, "get">): string | null {
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first ? addressKey(first) : null;
}
