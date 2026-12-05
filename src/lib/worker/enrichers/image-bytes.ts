// Checks that uploaded bytes really are a JPEG, PNG or WebP, and builds the
// copy that is sent to a model.
//
// Storage believes the type a file was labelled with, so a file called
// image/png can hold anything (threat 18). Nothing here trusts the label or
// the file name: the type is decided from the bytes, and the file's container
// is walked from its first byte to its end marker. A file that stops early, or
// whose structure does not hold together, is refused.
//
// This is a check of the container, not a decode: the compressed pixel data
// is not read. A file with a sound container and garbage pixels passes, and
// the provider then rejects it.
//
// The walk is also where metadata is left out (threat 48). The copy contains
// the parts needed to draw the image and nothing else: no EXIF (camera,
// time, GPS position), no XMP, no IPTC, no comments, no text chunks, and
// nothing that follows the end marker. One value is carried over from a
// JPEG's EXIF block: the orientation, a number from 2 to 8, because without
// it a phone photo reaches the model sideways. The stored file is untouched.

export type ImageMediaType = "image/jpeg" | "image/png" | "image/webp";

export type CheckedImage = {
  mediaType: ImageMediaType;
  /** The image without its metadata. A new array, never the input. */
  data: Uint8Array;
};

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

function startsWith(bytes: Uint8Array, prefix: Uint8Array, at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  for (let index = 0; index < prefix.length; index++) {
    if (bytes[at + index] !== prefix[index]) return false;
  }
  return true;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const u16be = (bytes: Uint8Array, at: number) => (bytes[at] << 8) | bytes[at + 1];
const u32be = (bytes: Uint8Array, at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
const u32le = (bytes: Uint8Array, at: number) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;

// --- JPEG -------------------------------------------------------------------

const JPEG_START = Uint8Array.of(0xff, 0xd8, 0xff);
const JFIF = ascii("JFIF\0");
const JFXX = ascii("JFXX\0");
const EXIF = ascii("Exif\0\0");
const ICC = ascii("ICC_PROFILE\0");
const ADOBE = ascii("Adobe");

/** The orientation (2 to 8) from an EXIF block, or null. Reads that one value and nothing else. */
function exifOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return null;
  const u16 = (at: number) => (little ? tiff[at] | (tiff[at + 1] << 8) : u16be(tiff, at));
  const u32 = (at: number) => (little ? u32le(tiff, at) : u32be(tiff, at));
  if (u16(2) !== 42) return null;
  const directory = u32(4);
  if (directory + 2 > tiff.length) return null;
  const entries = u16(directory);
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > tiff.length) return null;
    // Tag 0x0112, one SHORT.
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3 && u32(entry + 4) === 1) {
      const value = u16(entry + 8);
      return value >= 2 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** An EXIF block that holds the orientation and nothing else. */
function orientationSegment(orientation: number): Uint8Array {
  return Uint8Array.of(
    0xff, 0xe1, 0x00, 0x22, // APP1, 34 bytes including this length
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, directory at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, // no further directory
  );
}

// Start-of-frame markers: C0 to CF without C4 (Huffman tables), C8 (reserved)
// and CC (arithmetic conditioning).
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

function keepJpegSegment(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xfe) return false; // comment
  if (marker < 0xe0 || marker > 0xef) return true; // tables, frames, scans
  if (marker === 0xe0) return startsWith(payload, JFIF) || startsWith(payload, JFXX);
  if (marker === 0xe2) return startsWith(payload, ICC); // colour profile; not the multi-picture index
  if (marker === 0xee) return startsWith(payload, ADOBE); // needed to decode the colours
  return false; // EXIF, XMP, IPTC and every other application block
}

function cleanJpeg(bytes: Uint8Array): Uint8Array | null {
  if (!startsWith(bytes, JPEG_START)) return null;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation: number | null = null;
  let sawFrame = false;
  let sawScan = false;
  let at = 2;

  for (;;) {
    if (at + 2 > bytes.length || bytes[at] !== 0xff) return null;
    // A marker may be preceded by any number of FF fill bytes.
    while (bytes[at + 1] === 0xff) {
      at++;
      if (at + 2 > bytes.length) return null;
    }
    const marker = bytes[at + 1];

    if (marker === 0xd9) {
      // End of image. Whatever follows it is not part of the picture.
      if (!sawScan) return null;
      parts.push(Uint8Array.of(0xff, 0xd9));
      break;
    }
    // Between segments there is no place for stuffed bytes, restart markers
    // or a second start of image.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) return null;

    if (at + 4 > bytes.length) return null;
    const length = u16be(bytes, at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const payload = bytes.subarray(at + 4, end);

    if (isFrame(marker)) {
      // Precision, height, width, component count.
      if (payload.length < 6 || u16be(payload, 1) === 0 || u16be(payload, 3) === 0 || payload[5] === 0) return null;
      sawFrame = true;
    }
    if (marker === 0xe1 && orientation === null && startsWith(payload, EXIF)) {
      orientation = exifOrientation(payload.subarray(EXIF.length));
    }
    if (keepJpegSegment(marker, payload)) parts.push(bytes.subarray(at, end));
    at = end;

    if (marker === 0xda) {
      // Start of scan: compressed data follows, up to the next real marker.
      // Inside it FF is followed by 00 (a stuffed byte) or a restart marker.
      if (!sawFrame) return null;
      sawScan = true;
      const start = at;
      for (;;) {
        const next = bytes.indexOf(0xff, at);
        if (next < 0 || next + 1 >= bytes.length) return null; // ends inside the data
        const after = bytes[next + 1];
        if (after === 0x00 || (after >= 0xd0 && after <= 0xd7)) at = next + 2;
        else if (after === 0xff) at = next + 1;
        else {
          at = next;
          break;
        }
      }
      parts.push(bytes.subarray(start, at));
    }
  }

  if (orientation !== null) {
    // After the JFIF header when there is one, as files that carry both do.
    const afterHeader = parts.length > 1 && parts[1][1] === 0xe0 ? 2 : 1;
    parts.splice(afterHeader, 0, orientationSegment(orientation));
  }
  return concat(parts);
}

// --- PNG --------------------------------------------------------------------

const PNG_START = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

// The chunks that decide how the picture looks. Text (tEXt, zTXt, iTXt), EXIF
// (eXIf), the modification time (tIME), animation and anything unknown are
// left out.
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "pHYs", "cICP"]);

function cleanPng(bytes: Uint8Array): Uint8Array | null {
  if (!startsWith(bytes, PNG_START)) return null;
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  let sawData = false;

  for (let index = 0; ; index++) {
    if (at + 12 > bytes.length) return null;
    const length = u32be(bytes, at);
    const end = at + 12 + length; // length, type, data, checksum
    if (end > bytes.length) return null;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);

    if (index === 0) {
      // The header comes first and gives a size that is not zero.
      if (type !== "IHDR" || length !== 13 || u32be(bytes, at + 8) === 0 || u32be(bytes, at + 12) === 0) return null;
    } else if (type === "IHDR") {
      return null;
    }
    if (type === "IDAT") sawData = true;
    if (PNG_KEEP.has(type)) parts.push(bytes.subarray(at, end));
    at = end;

    if (type === "IEND") {
      // Whatever follows the end chunk is not part of the picture.
      if (!sawData || length !== 0) return null;
      return concat(parts);
    }
  }
}

// --- WebP -------------------------------------------------------------------

const RIFF = ascii("RIFF");
const WEBP = ascii("WEBP");

// Picture data, transparency, animation frames and the colour profile. EXIF,
// XMP and unknown chunks are left out.
const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
const WEBP_PICTURE = new Set(["VP8 ", "VP8L", "ANMF"]);
// In the extended header's first byte: "this file has EXIF" and "has XMP".
const WEBP_METADATA_FLAGS = 0x08 | 0x04;

function cleanWebp(bytes: Uint8Array): Uint8Array | null {
  if (!startsWith(bytes, RIFF) || !startsWith(bytes, WEBP, 8)) return null;
  // The container says how long it is. A shorter file was cut off; anything
  // beyond that length is not part of the picture.
  const end = 8 + u32le(bytes, 4);
  if (end > bytes.length || end < 12) return null;

  const parts: Uint8Array[] = [];
  let at = 12;
  let sawPicture = false;

  for (let index = 0; at < end; index++) {
    if (at + 8 > end) return null;
    const type = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    const size = u32le(bytes, at + 4);
    const dataEnd = at + 8 + size;
    if (dataEnd > end) return null;
    // Chunks are padded to an even length. The last one may lack its padding.
    const next = Math.min(dataEnd + (size % 2), end);

    if (index === 0 && type !== "VP8 " && type !== "VP8L" && type !== "VP8X") return null;
    if (WEBP_PICTURE.has(type)) sawPicture = true;
    if (WEBP_KEEP.has(type)) {
      const chunk = new Uint8Array(8 + size + (size % 2));
      chunk.set(bytes.subarray(at, dataEnd));
      if (type === "VP8X") {
        if (size < 10) return null;
        chunk[8] &= ~WEBP_METADATA_FLAGS;
      }
      parts.push(chunk);
    }
    at = next;
  }
  if (!sawPicture) return null;

  const body = concat(parts);
  const header = new Uint8Array(12);
  header.set(RIFF);
  new DataView(header.buffer).setUint32(4, 4 + body.length, true);
  header.set(WEBP, 8);
  return concat([header, body]);
}

/**
 * Decide from the bytes alone whether this is a whole JPEG, PNG or WebP, and
 * return it without its metadata. Null for anything else: another format, a
 * file that was cut off, or a container that does not hold together.
 */
export function checkImage(bytes: Uint8Array): CheckedImage | null {
  let data: Uint8Array | null;
  if ((data = cleanJpeg(bytes))) return { mediaType: "image/jpeg", data };
  if ((data = cleanPng(bytes))) return { mediaType: "image/png", data };
  if ((data = cleanWebp(bytes))) return { mediaType: "image/webp", data };
  return null;
}
