// The calls that a time limit cut short, for the tests that let a busy
// machine run into the app's own limit on a database call (USE-244). Every
// Data API call on the export page's path carries a 5-second
// `AbortSignal.timeout`. When it runs out before a reply's headers have come,
// `fetch()` rejects with a TimeoutError. Once they have come, `fetch()` has
// already resolved, and it is the read of the reply's body that rejects:
// postgrest-js reads it with `text()`. So both are watched.

/** A reply's body readers. */
const BODY_READS = ["arrayBuffer", "blob", "json", "text"] as const;

function timedOut(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "TimeoutError";
}

/** The URL of a call under `prefix`, or null for any other call. */
function watched(input: RequestInfo | URL, prefix: URL): URL | null {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.origin === prefix.origin && url.pathname.startsWith(prefix.pathname) ? url : null;
  } catch {
    return null;
  }
}

/**
 * Runs `work` with the calls it makes under `prefix` watched, and gives the
 * ones that a time limit cut short, as "GET /rest/v1/items", once each. Only
 * the method and path are kept: a query can name an account. A call that
 * answered in time is not named, even once its limit has run out since, and
 * neither is one that failed for any other reason, or a call outside `prefix`.
 */
export async function watchingLimit<T>(prefix: URL, work: () => Promise<T>): Promise<{ value: T; cut: string[] }> {
  const real = globalThis.fetch;
  const cut: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = watched(input, prefix);
    if (!url) return real(input, init);
    const call = `${init?.method ?? (input instanceof Request ? input.method : "GET")} ${url.pathname}`;
    let named = false;
    const name = (error: unknown) => {
      if (!named && timedOut(error)) {
        named = true;
        cut.push(call);
      }
    };
    let response: Response;
    try {
      response = await real(input, init);
    } catch (error) {
      name(error);
      throw error;
    }
    for (const read of BODY_READS) {
      const original = response[read].bind(response) as () => Promise<unknown>;
      Object.defineProperty(response, read, {
        configurable: true,
        value: async () => {
          try {
            return await original();
          } catch (error) {
            name(error);
            throw error;
          }
        },
      });
    }
    return response;
  }) as typeof fetch;
  try {
    return { value: await work(), cut };
  } finally {
    globalThis.fetch = real;
  }
}
