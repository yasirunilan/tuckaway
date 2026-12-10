import type { RequestKind, RequestVerdict, TakeRequest } from "./requests";

// Stand-ins for the request count (USE-116) in the endpoints' unit tests.

/** Lets every request in, as an account far from its limits. */
export const allowEveryRequest: TakeRequest = async () => ({ outcome: "allowed" });

/**
 * A count that answers with `verdict` and records each kind it was asked
 * for, in order. `events`, when given, gets "take_request" pushed, so a test
 * can see what the endpoint did before and after it.
 */
export function recordRequests(verdict: RequestVerdict = { outcome: "allowed" }, events?: string[]): { take: TakeRequest; kinds: RequestKind[] } {
  const kinds: RequestKind[] = [];
  return {
    kinds,
    take: async (_supabase, kind) => {
      kinds.push(kind);
      events?.push("take_request");
      return verdict;
    },
  };
}
