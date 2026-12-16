// The type of an image, from its first bytes (threats 18 and 208). Storage
// believes the type a file was labelled with, and since USE-140 every file is
// labelled application/octet-stream, so the label is never used. Only the
// signature is read here: nothing is decoded. Three callers:
// - the upload route (src/lib/capture/handlers.ts), on the image as it came,
//   before it is sealed: it must be the type it was sent as;
// - the export, on the clean copy it writes (`cleanStoredImage`, USE-58),
//   which is always a whole JPEG, PNG or WebP; a file that is not one is left
//   out;
// - the image route (src/lib/items/image-handler.ts), on the opened file; a
//   file that is not one of the three, or not the one its path names, is
//   never sent. Needs at least SNIFF_BYTES bytes.

/** The bytes `sniffImage` needs to tell all three types apart. */
export const SNIFF_BYTES = 12;

export type Sniffed = { extension: "jpg" | "png" | "webp" | "bin"; type: "image/jpeg" | "image/png" | "image/webp" | "application/octet-stream" };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function at(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (bytes.length < offset + expected.length) return false;
  return expected.every((value, index) => bytes[offset + index] === value);
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

export function sniffImage(bytes: Uint8Array): Sniffed {
  if (at(bytes, 0, [0xff, 0xd8, 0xff])) return { extension: "jpg", type: "image/jpeg" };
  if (at(bytes, 0, PNG)) return { extension: "png", type: "image/png" };
  if (at(bytes, 0, ascii("RIFF")) && at(bytes, 8, ascii("WEBP"))) return { extension: "webp", type: "image/webp" };
  return { extension: "bin", type: "application/octet-stream" };
}
