import { BlockList, isIP } from "node:net";

const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["168.63.129.16", 32], // Azure's platform address, reachable only from inside a VM
  ["169.254.0.0", 16], // link-local, includes the 169.254.169.254 metadata address
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, includes broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, "ipv4");
}

/** The eight 16-bit groups of an IPv6 address, or null if it is not one. */
function parseV6(ip: string): number[] | null {
  // A zone ("fe80::1%eth0") names a local interface and is never public.
  if (ip.includes("%") || isIP(ip) !== 6) return null;

  let text = ip;
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    // Dotted IPv4 tail: rewrite it as two hex groups.
    const octets = tail.split(".").map(Number);
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const [head, rest] = text.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const groups =
    rest === undefined
      ? left
      : [...left, ...new Array<string>(8 - left.length - right.length).fill("0"), ...right];
  if (groups.length !== 8) return null;
  return groups.map((group) => parseInt(group, 16));
}

function v4FromGroups(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/** The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d), or null. */
function mappedV4(groups: number[]): string | null {
  if (groups.slice(0, 5).some((group) => group !== 0) || groups[5] !== 0xffff) return null;
  return v4FromGroups(groups[6], groups[7]);
}

function isPublicV6(groups: number[]): boolean {
  const [first, second] = groups;
  // An allow-list: only global unicast (2000::/3). A deny-list would miss
  // forms that embed an IPv4 address, such as NAT64 and ::a.b.c.d.
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && second < 0x0200) return false; // 2001::/23, Teredo and other special use
  if (first === 0x2001 && second === 0x0db8) return false; // 2001:db8::/32, documentation
  if (first === 0x2002) return false; // 2002::/16, 6to4, embeds an IPv4 address
  if (first === 0x3fff && second < 0x1000) return false; // 3fff::/20, documentation
  // ISATAP (...:0:5efe:a.b.c.d or ...:200:5efe:a.b.c.d) tunnels to the IPv4
  // address in its last 32 bits, so that address must be public too.
  if ((groups[4] & 0xfdff) === 0 && groups[5] === 0x5efe) {
    return !blockedV4.check(v4FromGroups(groups[6], groups[7]), "ipv4");
  }
  return true;
}

/**
 * True only for an IP address on the public internet. Anything that is not
 * an IP address at all is refused, so a bad resolver answer cannot pass.
 */
export function isPublicAddress(ip: string): boolean {
  if (typeof ip !== "string") return false;
  if (isIP(ip) === 4) return !blockedV4.check(ip, "ipv4");
  const groups = parseV6(ip);
  if (!groups) return false;
  const mapped = mappedV4(groups);
  if (mapped !== null) return !blockedV4.check(mapped, "ipv4");
  return isPublicV6(groups);
}

/** One spelling per address, so two spellings of the same address compare equal. */
function canonical(ip: string): string | null {
  if (typeof ip !== "string") return null;
  if (isIP(ip) === 4) return ip;
  const groups = parseV6(ip);
  if (!groups) return null;
  return mappedV4(groups) ?? groups.map((group) => group.toString(16)).join(":");
}

export function isSameAddress(a: string, b: string): boolean {
  const left = canonical(a);
  return left !== null && left === canonical(b);
}
