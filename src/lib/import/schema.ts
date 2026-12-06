import { z } from "zod";

// The bodies the import endpoints accept (USE-24). Strict: a field that is not
// listed, such as `user_id`, refuses the whole request. The owner comes from
// the session.

export const IMPORT_VALIDATION_MESSAGES = {
  invalid_json: "The request body must be a JSON object.",
  unknown_field: "The request has a field that is not accepted.",
  invalid_id: 'The "id" must be a UUID.',
  invalid_skip_ai: '"skipAi" must be true or false.',
} as const;

export type ImportValidationCode = keyof typeof IMPORT_VALIDATION_MESSAGES;

/**
 * `POST /api/imports`. The id is chosen by the browser, so sending the same
 * request again is harmless. `skipAi` follows USE-25's rule for the add
 * sheet: true when the switch is on, false only when the owner turned it off
 * while their setting is on, and left out otherwise, so the database takes
 * the owner's setting at the moment the import starts.
 */
const createSchema = z.strictObject({
  id: z.uuid({ error: "invalid_id" }).transform((value) => value.toLowerCase()),
  skipAi: z.boolean({ error: "invalid_skip_ai" }).optional(),
});

export type CreateImportInput = z.infer<typeof createSchema>;

export type ParsedImport<T> = { ok: true; value: T } | { ok: false; code: ImportValidationCode };

function isCode(value: string): value is ImportValidationCode {
  return Object.hasOwn(IMPORT_VALIDATION_MESSAGES, value);
}

export function parseCreateImport(body: unknown): ParsedImport<CreateImportInput> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, code: "invalid_json" };
  const result = createSchema.safeParse(body);
  if (result.success) return { ok: true, value: result.data };
  const issues = result.error.issues;
  // A problem with a listed field is reported before an unlisted one.
  const first = issues.find((found) => found.code !== "unrecognized_keys") ?? issues[0];
  if (first.code === "unrecognized_keys") return { ok: false, code: "unknown_field" };
  if (first.path[0] === "id" && first.code === "invalid_type") return { ok: false, code: "invalid_id" };
  // Never pass a message through unless it is one of the fixed codes: zod's
  // own messages can quote the input.
  return { ok: false, code: isCode(first.message) ? first.message : "invalid_json" };
}

/** `POST /api/imports/{id}/check` takes an empty object and nothing else. */
export function parseEmptyBody(body: unknown): ParsedImport<Record<string, never>> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, code: "invalid_json" };
  return Object.keys(body).length === 0 ? { ok: true, value: {} } : { ok: false, code: "unknown_field" };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An import id from the address: a UUID in either case, given back in lower case as the database stores it, or nothing. */
export function importIdFromPath(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}
