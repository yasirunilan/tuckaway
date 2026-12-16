// The largest image the app takes, in bytes, after the device has made it
// smaller. Imports nothing, so the browser's shrink step, the share page's
// words and the server's upload route all hold the same number.
//
// Since USE-101 (round 3, the owner's decision of 9 December 2026) an image's
// bytes come to the app's own upload route in one request, and Vercel's
// functions take a request body of at most 4.5 MB. 4 MiB = 4,194,304 bytes is
// 4 MB in the app's own unit (the owner's 25 MB is 25 x 1024 x 1024 bytes) and
// leaves at least 305 KB below that limit even if Vercel counts 4.5 MB as
// 4,500,000 bytes; the body is the image itself, so only the headers come on
// top. A screenshot made smaller by the app is usually 60 to 180 KB (see
// TYPICAL_IMPORT_BYTES); a 2,000-pixel photo rarely passes 1.5 MB.
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

/** The cap as the words say it: "4 MB". */
export const MAX_FILE_MB = `${MAX_FILE_BYTES / (1024 * 1024)} MB`;

// What sealing adds to each stored image (USE-140): the sealed format's
// version byte, IV and tag (src/lib/crypto/envelope.ts, ENVELOPE_OVERHEAD,
// which a test holds equal). Written here as a number because the browser's
// export code needs it and may not import the crypto module. The 4 MB cap
// above is the image itself; storage holds it 29 bytes longer.
export const SEALED_FILE_OVERHEAD = 29;
