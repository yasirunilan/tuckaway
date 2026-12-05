// What a search request may hold: one field, `q`, a short piece of text. The
// query is personal data. Every refusal here is a fixed code with a fixed
// message, so nothing of it can come back in a reply or reach a log.

/** Counted in code points, as the database counts characters. The box stops at 200 UTF-16 units, which is never more. */
export const MAX_QUERY_LENGTH = 200;

export const QUERY_MESSAGES = {
  invalid_json: "The request body must be a JSON object.",
  empty_request: "The request is empty. Send the text to search for.",
  unknown_field: "The request has a field that is not accepted.",
  invalid_query: 'Set "q" to the text to search for.',
  query_too_long: `The search text is longer than ${MAX_QUERY_LENGTH} characters.`,
} as const;

export type QueryCode = keyof typeof QUERY_MESSAGES;

export type ParsedSearch = { ok: true; query: string } | { ok: false; code: QueryCode };

/**
 * The query as it is searched for: line breaks, tabs and other control
 * characters become spaces, and the ends are trimmed. The browser uses the
 * same function to decide whether two things typed are the same search.
 */
export function cleanQuery(text: string): string {
  return text.replace(/\p{Cc}/gu, " ").trim();
}

export function parseSearch(body: unknown): ParsedSearch {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, code: "invalid_json" };
  // No other field is accepted, so none can ever come to name a user, an
  // item or a limit by a later mistake.
  for (const name of Object.keys(body)) {
    if (name !== "q") return { ok: false, code: "unknown_field" };
  }
  const q = (body as { q?: unknown }).q;
  if (typeof q !== "string") return { ok: false, code: "invalid_query" };
  // Every code point is one or two UTF-16 units, so this bounds the work below.
  if (q.length > MAX_QUERY_LENGTH * 2 + 64) return { ok: false, code: "query_too_long" };
  // Postgres cannot take NUL, and half a surrogate pair is not text.
  if (q.includes("\u0000") || !q.isWellFormed()) return { ok: false, code: "invalid_query" };
  const query = cleanQuery(q);
  if (query === "") return { ok: false, code: "invalid_query" };
  if (Array.from(query).length > MAX_QUERY_LENGTH) return { ok: false, code: "query_too_long" };
  return { ok: true, query };
}
