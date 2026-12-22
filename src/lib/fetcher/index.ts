import { isIP } from "node:net";

import { isPublicAddress } from "./address";
import { BodyDecodeError, charsetOf, decodeBody, pickEncoding, readBody } from "./body";
import { extractPage } from "./extract";
import { pinnedRequest, systemResolve } from "./transport";
import {
  FETCH_LIMITS,
  TransportError,
  type FetchFailureReason,
  type FetchLimits,
  type FetchPageFailure,
  type FetchPageOptions,
  type FetchPageResult,
  type Request,
  type Resolve,
  type TransportResponse,
} from "./types";
import { checkUrl } from "./url";

// `checkUrl` is pure and asks no DNS. The link enricher uses it as a second
// check of the final address the fetcher returns.
export { checkUrl, FETCH_LIMITS, TransportError };
export type {
  FetchFailureReason,
  FetchLimits,
  FetchPageFailure,
  FetchPageOptions,
  FetchPageResult,
  FetchPageSuccess,
  Request,
  ResolvedAddress,
  Resolve,
  TransportRequest,
  TransportResponse,
} from "./types";

export type PageFetcherDeps = {
  resolve: Resolve;
  request: Request;
  limits?: Partial<FetchLimits>;
};

export type FetchPage = (url: string, options?: FetchPageOptions) => Promise<FetchPageResult>;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const RETRYABLE_REASONS = new Set<FetchFailureReason>(["page_timeout", "aborted", "connection_failed", "dns_failed", "http_unavailable"]);
// A status the fetcher neither reads nor follows, sorted by what another try
// could change (USE-207, decision 185). The site said no, or that nothing is
// there: final. It was busy or failed itself: worth the queue's later tries.
// Anything else, from 400 to 999, is final too: most are a site turning
// readers away, and none says to come back.
const REFUSED_STATUSES = new Set([401, 403, 407, 451]);
const NOT_FOUND_STATUSES = new Set([404, 410]);
const UNAVAILABLE_STATUSES = new Set([408, 425, 429]);
const KIND_BY_TYPE: Record<string, "html" | "text"> = {
  "text/html": "html",
  "application/xhtml+xml": "html",
  "text/plain": "text",
};

function fail(reason: FetchFailureReason): FetchPageFailure {
  return { ok: false, reason, retryable: RETRYABLE_REASONS.has(reason) };
}

function statusReason(status: number): FetchFailureReason {
  if (REFUSED_STATUSES.has(status)) return "http_refused";
  if (NOT_FOUND_STATUSES.has(status)) return "http_not_found";
  if (UNAVAILABLE_STATUSES.has(status) || (status >= 500 && status <= 599)) return "http_unavailable";
  return "http_other";
}

/** A status answer: its fixed reason, and the number for the fetcher's own tests only. */
function failStatus(status: number): FetchPageFailure {
  return { ...fail(statusReason(status)), httpStatus: status };
}

function header(response: TransportResponse, name: string): string | undefined {
  const value = response.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Build a fetcher from a resolver and a transport. The rules live here; the
 * parts that touch the network are passed in, so every rule can be tested
 * with no network.
 */
export function createPageFetcher(deps: PageFetcherDeps): FetchPage {
  const limits: FetchLimits = { ...FETCH_LIMITS, ...deps.limits };

  return async function fetchPage(raw, options = {}) {
    const caller = options.signal;
    if (caller?.aborted) return fail("aborted");

    // One stop for the whole chain. Whichever comes first, the deadline or
    // the caller, decides the reason that is reported.
    const stop = new AbortController();
    const state: { cause: "page_timeout" | "aborted" | null } = { cause: null };
    const halt = (cause: "page_timeout" | "aborted") => {
      if (state.cause !== null) return;
      state.cause = cause;
      stop.abort();
    };
    const halted = new Promise<never>((_, reject) => {
      stop.signal.addEventListener("abort", () => reject(new Error("halted")), { once: true });
    });
    halted.catch(() => {});
    const timer = setTimeout(() => halt("page_timeout"), limits.totalTimeoutMs);
    const onCallerAbort = () => halt("aborted");
    caller?.addEventListener("abort", onCallerAbort, { once: true });

    try {
      let current = raw;
      let redirects = 0;

      for (;;) {
        if (state.cause) return fail(state.cause);

        const checked = checkUrl(current, limits.maxUrlLength);
        if (!checked.ok) {
          return fail(redirects > 0 && checked.reason === "invalid_url" ? "bad_redirect" : checked.reason);
        }

        let target = checked.literal;
        if (target === null) {
          // One lookup per hop. The lookup cannot be cancelled, so it is
          // raced and a late answer is ignored.
          let answers;
          try {
            answers = await Promise.race([Promise.resolve().then(() => deps.resolve(checked.host)), halted]);
          } catch {
            return fail(state.cause ?? "dns_failed");
          }
          if (!Array.isArray(answers) || answers.length === 0) return fail("dns_failed");
          // Any internal answer refuses the hop. A name that mixes public
          // and internal records is hostile, so they are not filtered out.
          if (!answers.every((answer) => isPublicAddress(answer?.address))) return fail("blocked_address");
          const pick = answers.find((answer) => isIP(answer.address) === 4) ?? answers[0];
          target = { address: pick.address, family: isIP(pick.address) as 4 | 6 };
        }

        const pending = Promise.resolve().then(() =>
          deps.request({ url: checked.url, address: target.address, family: target.family, signal: stop.signal }),
        );
        let response: TransportResponse;
        try {
          response = await Promise.race([pending, halted]);
        } catch (error) {
          // If the transport answers after the stop, close what it opened.
          pending.then(
            (late) => late.destroy(),
            () => {},
          );
          if (state.cause) return fail(state.cause);
          return fail(error instanceof TransportError && error.kind === "tls" ? "tls_failed" : "connection_failed");
        }

        try {
          if (REDIRECT_STATUSES.has(response.status)) {
            if (redirects >= limits.maxRedirects) return fail("too_many_redirects");
            const location = header(response, "location");
            if (!location) return fail("bad_redirect");
            let next: URL;
            try {
              next = new URL(location, checked.url);
            } catch {
              return fail("bad_redirect");
            }
            redirects += 1;
            // The target goes back to the top and gets every check again.
            current = next.href;
            continue;
          }

          if (response.status < 200 || response.status > 299) return failStatus(response.status);

          // Decided on the header alone, before any of the body is read.
          const contentType = header(response, "content-type");
          const kind = KIND_BY_TYPE[(contentType ?? "").split(";")[0].trim().toLowerCase()];
          if (kind === undefined) return fail("unsupported_content_type");
          const encoding = pickEncoding(header(response, "content-encoding"));
          if (encoding === null) return fail("unsupported_encoding");

          let body;
          try {
            body = await readBody({
              body: response.body,
              encoding,
              halted,
              maxBodyBytes: limits.maxBodyBytes,
              maxWireBytes: limits.maxWireBytes,
            });
          } catch (error) {
            if (state.cause) return fail(state.cause);
            return fail(error instanceof BodyDecodeError ? "unsupported_encoding" : "connection_failed");
          }
          // Nothing partial is returned once the fetch has been stopped.
          if (state.cause) return fail(state.cause);

          const decoded = decodeBody(body.bytes, { charset: charsetOf(contentType), sniffMeta: kind === "html" });
          const page = await extractPage(kind, decoded, limits, { shouldStop: () => state.cause !== null });
          if (state.cause) return fail(state.cause);
          return {
            ok: true,
            finalUrl: checked.url.href,
            kind,
            title: page.title,
            description: page.description,
            text: page.text,
            truncated: body.truncated || page.truncated,
            redirects,
          };
        } finally {
          response.destroy();
        }
      }
    } finally {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onCallerAbort);
    }
  };
}

/**
 * Fetch a public web page and return its title and readable text.
 *
 * This is the only code in the project allowed to call an address that a user
 * or a page chose. It never throws for a bad address or a bad response: it
 * returns a result whose `reason` is safe to log. The returned text is
 * untrusted input.
 */
export const fetchPage: FetchPage = createPageFetcher({ resolve: systemResolve, request: pinnedRequest });
