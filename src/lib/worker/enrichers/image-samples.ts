import { deflateSync } from "node:zlib";

// Sample images for tests. All of them are synthetic: a 16 by 8 picture of a
// red half and a blue half, built here or converted once from the one built
// here. None is a real screenshot or photo, and none carries metadata unless
// a test adds some with the helpers below.

const bytes = (...parts: (Uint8Array | string | number[])[]): Uint8Array =>
  new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)))));

const fromBase64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

// --- PNG --------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// The checksum every PNG chunk ends with.
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: length, type, data and checksum. */
export function pngChunk(type: string, data: Uint8Array | string = new Uint8Array()): Uint8Array {
  const body = bytes(type, data);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length - 4);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return bytes(head, body, tail);
}

function pngHeader(width: number, height: number): Uint8Array {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bits per channel
  data[9] = 2; // RGB
  return pngChunk("IHDR", data);
}

function pngPixels(width: number, height: number, seed: number): Uint8Array {
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(0);
    for (let x = 0; x < width; x++) rows.push(...(x < width / 2 ? [200, 30 + seed, 30] : [30, 30 + seed, 200]));
  }
  return pngChunk("IDAT", deflateSync(Buffer.from(rows)));
}

/**
 * A whole PNG. `extra` chunks go between the header and the pixels, where
 * text and EXIF chunks usually sit. A different `seed` gives different bytes.
 */
export function makePng({ extra = [], seed = 0 }: { extra?: Uint8Array[]; seed?: number } = {}): Uint8Array {
  return bytes(PNG_SIGNATURE, pngHeader(16, 8), ...extra, pngPixels(16, 8, seed), pngChunk("IEND"));
}

export const PNG_SAMPLE = makePng();

// --- JPEG -------------------------------------------------------------------

/** A baseline JPEG with a JFIF header and no metadata. */
export const JPEG_SAMPLE = fromBase64(
  "/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAIABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAJCQkJCQkQCQkQFhAQEBYeFhYWFh4mHh4eHh4mLiYmJiYmJi4uLi4uLi4uNzc3Nzc3QEBAQEBISEhISEhISEhI/9sAQwELDAwSERIfEREfSzMqM0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tL/90ABAAB/9oADAMBAAIRAxEAPwDlaw63Kw69Th3/AJe/L9T2s+/5d/P9D//Z",
);

/** One JPEG segment: marker, length and payload. */
export function jpegSegment(marker: number, payload: Uint8Array | string): Uint8Array {
  const data = bytes(payload);
  return bytes([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff], data);
}

/**
 * An EXIF block as a camera writes it: the orientation, plus a text field
 * standing in for everything private a real one holds (place, time, device).
 */
export function exifSegment({ orientation, text, littleEndian = true }: { orientation?: number; text: string; littleEndian?: boolean }): Uint8Array {
  const u16 = (value: number) => (littleEndian ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff]);
  const u32 = (value: number) => (littleEndian ? [...u16(value & 0xffff), ...u16(value >>> 16)] : [...u16(value >>> 16), ...u16(value & 0xffff)]);
  const entries: number[][] = [];
  const count = orientation === undefined ? 1 : 2;
  const textOffset = 8 + 2 + count * 12 + 4;
  // Image description (0x010E, ASCII), stored after the directory.
  entries.push([...u16(0x010e), ...u16(2), ...u32(text.length), ...u32(textOffset)]);
  if (orientation !== undefined) entries.push([...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0]);
  const tiff = bytes(littleEndian ? "II" : "MM", u16(42), u32(8), u16(count), ...entries, u32(0), text);
  return jpegSegment(0xe1, bytes("Exif\0\0", tiff));
}

/** The sample JPEG with extra segments right after its first two bytes, where cameras put them. */
export function jpegWith(...segments: Uint8Array[]): Uint8Array {
  return bytes(JPEG_SAMPLE.subarray(0, 2), ...segments, JPEG_SAMPLE.subarray(2));
}

// --- WebP -------------------------------------------------------------------

/** A lossy WebP in the simple layout: one picture chunk. */
export const WEBP_SAMPLE = fromBase64("UklGRjYAAABXRUJQVlA4ICoAAABwAQCdASoQAAgAA4BaJaACdAFAAAD+7rf+wouvX+y3X3dN/8s92/7GZAA=");

/** A lossless WebP. */
export const WEBP_LOSSLESS_SAMPLE = fromBase64("UklGRigAAABXRUJQVlA4TBwAAAAvD8ABAA8wHvdQvRXy/EcLxILJ/KU7U4jof+QA");

/** One WebP chunk: type, length, data and padding to an even length. */
export function webpChunk(type: string, data: Uint8Array | string): Uint8Array {
  const body = bytes(data);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return bytes(type, size, body, body.length % 2 ? [0] : []);
}

function webpFile(...chunks: Uint8Array[]): Uint8Array {
  const body = bytes("WEBP", ...chunks);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return bytes("RIFF", size, body);
}

/**
 * The sample WebP in the extended layout, which is the one that can carry
 * metadata. `flags` is the header's first byte: 0x08 says "has EXIF", 0x04
 * "has XMP".
 */
export function makeExtendedWebp({ flags = 0, extra = [] }: { flags?: number; extra?: Uint8Array[] } = {}): Uint8Array {
  // Flags, three reserved bytes, width minus one and height minus one in three bytes each.
  const header = webpChunk("VP8X", new Uint8Array([flags, 0, 0, 0, 15, 0, 0, 7, 0, 0]));
  return webpFile(header, WEBP_SAMPLE.subarray(12), ...extra);
}

// --- Things that are not images ---------------------------------------------

/** Files that capture stores today when they are labelled image/png. */
export const NOT_IMAGES: Record<string, Uint8Array> = {
  html: bytes("<!doctype html><html><body><script>alert(1)</script></body></html>"),
  svg: bytes('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1" height="1"/></svg>'),
  gif: fromBase64("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
  pdf: bytes("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"),
  text: bytes("just some words"),
  empty: new Uint8Array(),
};
