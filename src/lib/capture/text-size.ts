// How long what is saved may be. The limits match the database checks on
// `items` (supabase/migrations/20261204170000_initial_schema.sql). The
// database enforces them again; these copies exist so a bad request gets a
// clear reason instead of a database error.
//
// Apart from ./schema.ts, as the image size is, because the share worker needs
// them to tell what a share is, and nothing of the schemas (USE-404).

export const MAX_URL_LENGTH = 2048;
export const MAX_NOTE_LENGTH = 10_000;
/**
 * The longest title a sharing app's title may be when it is sent, in UTF-16
 * units (USE-209). The share page sends it cleaned, at most 200 characters;
 * this bounds what the server cleans again. No column holds it readable.
 */
export const MAX_SHARED_TITLE_LENGTH = 1000;
