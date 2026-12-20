export type FetchFailureReason =
  | "invalid_url"
  | "scheme_not_allowed"
  | "credentials_not_allowed"
  | "port_not_allowed"
  | "blocked_address"
  | "dns_failed"
  | "too_many_redirects"
  | "bad_redirect"
  // The fetcher's own deadline. Named apart from the worker's `timeout`
  // since USE-207, so the database can tell a site that never answered from
  // a job that ran out of time on Tuckaway's side.
  | "page_timeout"
  | "connection_failed"
  | "tls_failed"
  // A status the fetcher neither reads nor follows, sorted into four fixed
  // codes (USE-207, decision 185). Until then one code, `http_status`, held
  // them all, so older jobs still carry it.
  | "http_refused"
  | "http_not_found"
  | "http_unavailable"
  | "http_other"
  | "unsupported_content_type"
  | "unsupported_encoding"
  | "aborted";

export type FetchPageSuccess = {
  ok: true;
  /** The address the page was finally read from, after redirects. */
  finalUrl: string;
  kind: "html" | "text";
  title: string | null;
  description: string | null;
  text: string;
  /** The body hit the size cap, or parsing hit a limit, and the page was cut. */
  truncated: boolean;
  redirects: number;
};

/**
 * Carries no URL, host, header or page content, so a caller can log it as is.
 */
export type FetchPageFailure = {
  ok: false;
  reason: FetchFailureReason;
  retryable: boolean;
  /**
   * The status itself, for the four `http_` reasons only, and only for the
   * fetcher's own tests: callers pass on the reason and the flag, never this
   * number, so it never reaches a log line, an error or the database
   * (threat 30).
   */
  httpStatus?: number;
};

export type FetchPageResult = FetchPageSuccess | FetchPageFailure;

export type FetchPageOptions = { signal?: AbortSignal };

export type ResolvedAddress = { address: string; family: number };

export type Resolve = (host: string) => Promise<ResolvedAddress[]>;

export type TransportRequest = {
  url: URL;
  /** The checked address. The transport must connect to this and nothing else. */
  address: string;
  family: 4 | 6;
  signal: AbortSignal;
};

export type TransportResponse = {
  status: number;
  /** Lower-case names, as Node reports them. */
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  /** Close the connection. Safe to call more than once. */
  destroy(): void;
};

export type Request = (request: TransportRequest) => Promise<TransportResponse>;

/** Thrown by a transport so the policy layer can tell TLS faults from the rest. */
export class TransportError extends Error {
  constructor(readonly kind: "connection" | "tls") {
    // No cause and no detail: the original error can name the host.
    super(kind === "tls" ? "TLS failed" : "Connection failed");
    this.name = "TransportError";
  }
}

export type FetchLimits = {
  maxUrlLength: number;
  maxRedirects: number;
  totalTimeoutMs: number;
  maxBodyBytes: number;
  maxWireBytes: number;
  maxTextChars: number;
  maxTitleChars: number;
  maxDescriptionChars: number;
  maxParseNodes: number;
  maxParseMs: number;
};

export const FETCH_LIMITS: Readonly<FetchLimits> = Object.freeze({
  // Matches the check on items.source_url.
  maxUrlLength: 2048,
  maxRedirects: 5,
  // One deadline for the whole chain, DNS included.
  totalTimeoutMs: 10_000,
  maxBodyBytes: 2 * 1024 * 1024,
  maxWireBytes: 2 * 1024 * 1024,
  // These three fit the checks on item_content.
  maxTextChars: 200_000,
  maxTitleChars: 500,
  maxDescriptionChars: 1000,
  // Bounds on HTML parsing, which the deadline alone cannot give: hostile
  // markup can cost far more time and memory than its size suggests.
  maxParseNodes: 100_000,
  maxParseMs: 2000,
});
