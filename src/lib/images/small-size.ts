// The size of a picture's small copy for the home list and search (USE-115,
// decisions 164 to 166, threat 250). Imports nothing, so the browser that
// draws the copy, the endpoint that stores it and the image route that sends
// it all hold the same numbers. The database holds them too:
// attach_small_image and count_small_image_sent take 30 to 61,469 bytes
// (supabase/migrations/20261219120000_small_images.sql).

/** The longest side of a small copy, in pixels. 56 CSS pixels on a 3x screen need 168; 400 keeps a long screenshot sharp in the square crop. */
export const SMALL_IMAGE_MAX_SIDE = 400;

/** The most a small copy may be before it is sealed: 60 KiB. 30 of them come to at most 1,843,200 bytes. */
export const SMALL_IMAGE_MAX_BYTES = 60 * 1024;

// What sealing adds (src/lib/crypto/envelope.ts, ENVELOPE_OVERHEAD; the
// same 29 as SEALED_FILE_OVERHEAD in src/lib/capture/file-size.ts, which a
// test holds equal).
const SEALED_OVERHEAD = 29;

/** The smallest stored small copy: one byte of picture, sealed. */
export const SMALL_IMAGE_STORED_MIN_BYTES = 1 + SEALED_OVERHEAD;

/** The largest stored small copy: 61,440 bytes sealed, 61,469. The route sends nothing larger. */
export const SMALL_IMAGE_STORED_MAX_BYTES = SMALL_IMAGE_MAX_BYTES + SEALED_OVERHEAD;
