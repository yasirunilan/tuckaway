import { createPageFetcher, TransportError, type FetchLimits, type FetchPage } from "./index";

// A pretend web for tests: the real fetcher, with every rule and the real
// extraction, wired to a resolver and a transport that live in memory. No
// test that uses it opens a connection.

export type FakePage = {
  status?: number;
  /** Defaults to `text/html; charset=utf-8`. */
  contentType?: string;
  /** Extra response headers, lower-case, such as `location`. */
  headers?: Record<string, string>;
  body?: string;
  /** The server accepts the request and never answers. */
  hang?: boolean;
  /** The connection fails. */
  fail?: "connection" | "tls";
};

export type FakeWeb = {
  fetchPage: FetchPage;
  /** Every address the transport was asked for, in order. */
  requested: string[];
  /** Every host name that was looked up, in order. */
  lookedUp: string[];
};

const PUBLIC_ADDRESS = "93.184.216.34";

/**
 * `pages` maps an address without its query (`https://site.test/a`) to what
 * the server answers; anything else on a known host is a 404. Every host in
 * `pages` resolves to a public address unless `dns` says otherwise; a host
 * in neither does not resolve.
 */
export function createFakeWeb(
  pages: Record<string, FakePage>,
  options: { dns?: Record<string, string[]>; limits?: Partial<FetchLimits> } = {},
): FakeWeb {
  const requested: string[] = [];
  const lookedUp: string[] = [];
  const hosts = new Set(Object.keys(pages).map((address) => new URL(address).hostname));

  const fetchPage = createPageFetcher({
    limits: options.limits,
    resolve: async (host) => {
      lookedUp.push(host);
      const answers = options.dns?.[host] ?? (hosts.has(host) ? [PUBLIC_ADDRESS] : undefined);
      if (!answers) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      return answers.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    request: async ({ url }) => {
      requested.push(url.href);
      const page = pages[`${url.origin}${url.pathname}`] ?? { status: 404, body: "Not found" };
      if (page.fail) throw new TransportError(page.fail);
      if (page.hang) return new Promise<never>(() => {});
      const bytes = Buffer.from(page.body ?? "");
      return {
        status: page.status ?? 200,
        headers: { "content-type": page.contentType ?? "text/html; charset=utf-8", ...page.headers },
        body: (async function* () {
          for (let offset = 0; offset < bytes.length; offset += 16_384) yield bytes.subarray(offset, offset + 16_384);
        })(),
        destroy() {},
      };
    },
  });

  return { fetchPage, requested, lookedUp };
}
