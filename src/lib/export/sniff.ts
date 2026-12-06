// The type of an exported image, from its first bytes (threat 18). Storage
// believes the type a file was labelled with, so the label and the stored
// file name are never used. Only the file's signature is read here: this
// decides an extension, nothing is decoded or sent anywhere. The worker's
// full container check (`checkImage` in src/lib/worker/enrichers/) is not
// used, because it refuses whole pictures above the size sent to a model,
// which the export must still carry as they are.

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
