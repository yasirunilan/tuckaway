import { z } from "zod";

import { MAX_FILE_BYTES, MAX_FILE_MB } from "./file-size";

// The limits match the database checks on `items` (supabase/migrations/
// 20261204170000_initial_schema.sql). The database enforces them again; these
// copies exist so a bad request gets a clear reason instead of a database
// error. The image size is the app's own cap (./file-size.ts), held by the
// upload route; the bucket's own limit is larger.
export const MAX_URL_LENGTH = 2048;
export const MAX_NOTE_LENGTH = 10_000;
/**
 * The longest title a sharing app's title may be when it is sent, in UTF-16
 * units (USE-209). The share page sends it cleaned, at most 200 characters;
 * this bounds what the server cleans again. No column holds it readable.
 */
export const MAX_SHARED_TITLE_LENGTH = 1000;
export { MAX_FILE_BYTES };

/** The file extension for each accepted image type. The client never names a file. */
export const IMAGE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const;

export type ImageType = keyof typeof IMAGE_TYPES;

/** Why a request was refused. Each code has one fixed message; neither ever holds request content. */
export const VALIDATION_MESSAGES = {
  invalid_json: "The request body must be a JSON object.",
  empty_request: "The request is empty. Send a link, a note or an image.",
  unknown_field: "The request has a field that is not accepted.",
  invalid_kind: 'Set "kind" to "link", "note" or "image".',
  invalid_id: 'The "id" must be a UUID.',
  invalid_url: "The link is missing or is not a valid web address.",
  unsupported_url_scheme: "Only http and https links can be saved.",
  url_too_long: `The link is longer than ${MAX_URL_LENGTH} characters.`,
  url_has_credentials: "The link contains a username or password. Remove it and try again.",
  empty_note: "The note is empty.",
  note_too_long: `The note is longer than ${MAX_NOTE_LENGTH} characters.`,
  invalid_note: "The note must be text without invalid characters.",
  invalid_skip_ai: '"skipAi" must be true or false.',
  unsupported_file_type: "Only JPEG, PNG and WebP images can be saved.",
  file_too_large: `The image is larger than ${MAX_FILE_MB}.`,
  incomplete_body: "The image did not arrive whole. Send it again.",
  invalid_import: '"importId" must be a UUID, and is sent without "skipAi": an imported image follows its import.',
  invalid_title: `"sharedTitle" must be text of at most ${MAX_SHARED_TITLE_LENGTH.toLocaleString("en-US")} characters.`,
} as const;

export type ValidationCode = keyof typeof VALIDATION_MESSAGES;

// Each rule reports its code as the issue message, and parse() reads it back.
const issue = (code: ValidationCode) => ({ error: code });

function fail(context: { issues: unknown[]; value: unknown }, code: ValidationCode): void {
  context.issues.push({ code: "custom", message: code, input: context.value });
}

/** Count characters the way Postgres `char_length` does: by code point. */
function codePoints(text: string): number {
  return Array.from(text).length;
}

/** The first rule a note breaks, or null. Blank notes are the caller's business. */
function noteProblem(text: string): ValidationCode | null {
  // Every code point is one or two UTF-16 units, so this bounds the work below.
  if (text.length > MAX_NOTE_LENGTH * 2) return "note_too_long";
  // Postgres cannot store NUL, and a lone surrogate is not valid text. Either
  // would come back from the database as a server error.
  if (text.includes("\u0000") || !text.isWellFormed()) return "invalid_note";
  if (codePoints(text) > MAX_NOTE_LENGTH) return "note_too_long";
  return null;
}

// Lower case, because the id becomes part of the file path and Postgres prints
// uuids in lower case. The same id must give the same path at every step.
const id = z
  .uuid(issue("invalid_id"))
  .transform((value) => value.toLowerCase())
  .optional();

// "Don't analyze". What it means depends on who sends it:
//
//   sent    session (add sheet, share page)   capture token
//   true    don't analyze                     don't analyze
//   absent  follow the owner's setting        follow the owner's setting
//   false   analyze this one                  follow the owner's setting
//
// A token cannot ask for analysis: `capture_with_token` turns false into
// absent, and the items insert trigger fills an absent value from the
// owner's "Don't analyze new items" setting.
const skipAi = z.boolean(issue("invalid_skip_ai")).optional();

/** The import an image belongs to. Lower case, as item ids, so it matches the stored uuid. */
const importId = z
  .uuid(issue("invalid_import"))
  .transform((value) => value.toLowerCase())
  .optional();

/** A note saved on its own: it must say something. */
const requiredNote = z
  .string({ error: (found) => (found.input === undefined ? "empty_note" : "invalid_note") satisfies ValidationCode })
  .check((context) => {
    const problem = noteProblem(context.value);
    if (problem) fail(context, problem);
    else if (context.value.trim().length === 0) fail(context, "empty_note");
  });

/** A note attached to a link or an image. A blank one is treated as absent. */
const optionalNote = z
  .string(issue("invalid_note"))
  .check((context) => {
    const problem = noteProblem(context.value);
    if (problem) fail(context, problem);
  })
  .transform((value) => (value.trim().length === 0 ? undefined : value))
  .optional();

/**
 * The title a sharing app sent with a link (USE-209). Only its type and size
 * are checked here: `captureItem` cleans it, and a title that cleans to
 * nothing is dropped, not refused, so a title never costs a save. The size
 * is in UTF-16 units, not zod's characters, so it bounds the request's bytes
 * (MAX_BODY_BYTES) and the work of cleaning.
 */
const sharedTitle = z
  .string(issue("invalid_title"))
  .check((context) => {
    if (context.value.length > MAX_SHARED_TITLE_LENGTH) fail(context, "invalid_title");
  })
  .optional();

/**
 * A link is stored in the form the URL parser prints it, so what is saved is
 * what was checked. The parser also drops tabs and line breaks.
 */
const link = z
  .string(issue("invalid_url"))
  .transform((value, context) => {
    const refuse = (code: ValidationCode) => {
      context.issues.push({ code: "custom", message: code, input: value });
      return z.NEVER;
    };
    if (value.length > MAX_URL_LENGTH) return refuse("url_too_long");
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return refuse("invalid_url");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return refuse("unsupported_url_scheme");
    // Credentials in a link would be stored, shown and later sent by the fetcher.
    if (parsed.username !== "" || parsed.password !== "") return refuse("url_has_credentials");
    if (parsed.hostname === "") return refuse("invalid_url");
    // Encoding can make the printed form longer than what was typed.
    if (parsed.href.length > MAX_URL_LENGTH) return refuse("url_too_long");
    return parsed.href;
  });

const contentType = z.enum(Object.keys(IMAGE_TYPES) as [ImageType, ...ImageType[]], issue("unsupported_file_type"));

// Strict objects: a field that is not listed, such as `user_id`, `status` or
// `file_path`, refuses the whole request. The owner comes from the session,
// the status from the database, and the file path is built by the server.
const linkFields = { kind: z.literal("link"), id, url: link, note: optionalNote, skipAi };

const noteSchema = z.strictObject({ kind: z.literal("note"), id, note: requiredNote, skipAi });

// The second step of saving an image: the id names the upload to confirm.
// `importId` names the batch it comes in with (USE-24). The batch holds its
// own "don't analyze", which the database applies, so a request that names a
// batch may not also say what to do.
const imageSchema = z
  .strictObject({
    kind: z.literal("image"),
    id: z.uuid(issue("invalid_id")).transform((value) => value.toLowerCase()),
    contentType,
    note: optionalNote,
    skipAi,
    importId,
  })
  .check((context) => {
    if (context.value.importId !== undefined && context.value.skipAi !== undefined) fail(context, "invalid_import");
  });

// A session's link may carry the title its sharing app sent (USE-209).
const captureSchema = z.discriminatedUnion("kind", [z.strictObject({ ...linkFields, sharedTitle }), noteSchema, imageSchema], issue("invalid_kind"));

// A capture token's link may not: its schema is the one before USE-209, so a
// token request that names `sharedTitle` is refused as any unlisted field is
// (`unknown_field`), whatever its value, and after any problem with a listed
// field, exactly as before.
const tokenCaptureSchema = z.discriminatedUnion("kind", [z.strictObject(linkFields), noteSchema, imageSchema], issue("invalid_kind"));

export type CaptureInput = z.infer<typeof captureSchema>;

/**
 * An image's upload (USE-101): its bytes are the request's body, its type the
 * `Content-Type`, and the item id, when the client chose one, the query's
 * only parameter, `id`. `bytes` is filled in by the handler once the body is
 * read within MAX_FILE_BYTES.
 */
export type UploadInput = { id?: string; contentType: ImageType; bytes: Uint8Array };

const uploadId = z.uuid(issue("invalid_id")).transform((value) => value.toLowerCase());

/**
 * The upload's id and type from its address and its `Content-Type` header.
 * Any query parameter but one `id` is refused, as an unlisted field is in a
 * JSON request. A type that is not one of the three images is refused: an
 * HTML form cannot send one of them, which is half of the cross-site defence.
 */
export function parseUploadTarget(url: URL, contentTypeHeader: string | null): Parsed<Omit<UploadInput, "bytes">> {
  const type = (contentTypeHeader ?? "").split(";")[0].trim().toLowerCase();
  const parsedType = contentType.safeParse(type);
  if (!parsedType.success) return { ok: false, code: "unsupported_file_type" };
  const names = [...url.searchParams.keys()];
  if (names.some((name) => name !== "id") || names.length > 1) return { ok: false, code: "unknown_field" };
  const raw = url.searchParams.get("id");
  if (raw === null) return { ok: true, value: { contentType: parsedType.data } };
  const parsedId = uploadId.safeParse(raw);
  return parsedId.success ? { ok: true, value: { id: parsedId.data, contentType: parsedType.data } } : { ok: false, code: "invalid_id" };
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; code: ValidationCode };

function isCode(value: string): value is ValidationCode {
  return Object.hasOwn(VALIDATION_MESSAGES, value);
}

function parse<T>(schema: z.ZodType<T>, body: unknown): Parsed<T> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { ok: false, code: "invalid_json" };
  if (Object.keys(body).length === 0) return { ok: false, code: "empty_request" };

  const result = schema.safeParse(body);
  if (result.success) return { ok: true, value: result.data };

  // A problem with a listed field is reported before an unlisted one, so a
  // request with a bad link and a stray field is told about the link.
  const issues = result.error.issues;
  const first = issues.find((found) => found.code !== "unrecognized_keys") ?? issues[0];
  if (first.code === "unrecognized_keys") return { ok: false, code: "unknown_field" };
  // Never pass a message through unless it is one of the fixed codes: zod's
  // own messages can quote the input.
  return { ok: false, code: isCode(first.message) ? first.message : "invalid_json" };
}

/** A capture request's body, by who sent it: only a session may send a link's `sharedTitle` (USE-209). */
export function parseCapture(body: unknown, auth: "session" | "token" = "session"): Parsed<CaptureInput> {
  return parse<CaptureInput>(auth === "session" ? captureSchema : tokenCaptureSchema, body);
}

