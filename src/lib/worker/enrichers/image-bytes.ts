// Checks that uploaded bytes really are a JPEG, PNG or WebP, and builds two
// copies of them: the one sent to a model (`checkImage`), and the clean copy
// that replaces the stored file (`cleanStoredImage`, USE-58).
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
// Both copies are built by allow-list (threat 48), from one walk per format
// with two keep-lists. Only the kinds of segment or chunk a decoder needs are
// carried over, each checked against the length its format fixes, and the two
// that mix needed values with free space (the JFIF and Adobe headers) are
// written anew. Everything else is left out: EXIF, XMP, IPTC, comments,
// thumbnails, text chunks, unknown segments and chunks, and whatever follows
// the end marker. One value is carried over from EXIF: the orientation, a
// number from 2 to 8, because without it a phone photo turns sideways.
//
//   - The model's copy leaves out colour profiles and animation too, and
//     refuses a picture larger than IMAGE_LIMITS. It is unchanged by USE-58.
//   - The stored copy must look the same as the file did in a browser, so it
//     also keeps the colour profile whole, PNG's colour chunks and animation,
//     and reads the header values the way a browser's decoder reads them
//     (see `jpegHeader`). It decodes nothing, so it applies no pixel limit.
//     It is written only after `faithful` has checked it.
//
// What this cannot see: bytes placed inside the compressed data itself, after
// the point where a decoder stops reading (the end of a JPEG scan, of a PNG's
// zlib stream, or of a WebP bitstream), or inside a kept colour profile.
// Finding that point means decoding.
//
// Memory (threat 49): each copy is written into one buffer allocated once, at
// most 64 bytes longer than the input, and nothing else grows with the input.
//
// This module imports nothing: the browser loads it too, for the share page,
// the import and the export.

export type ImageMediaType = "image/jpeg" | "image/png" | "image/webp";

export type ImageCheck =
  | {
      status: "ok";
      mediaType: ImageMediaType;
      /** The copy to send. Its own memory, never the input's. */
      data: Uint8Array;
      width: number;
      height: number;
    }
  /** Another format, a file that was cut off, or a container that does not hold together. */
  | { status: "not_an_image" }
  /** A whole image whose declared size in pixels is beyond `IMAGE_LIMITS`. */
  | { status: "too_many_pixels" };

/**
 * The largest picture that is sent to a model, as the file declares it. A
 * file of a few kilobytes can declare a picture of any size, and whoever
 * decodes it pays for that. These numbers are the team's default; they are
 * not taken from any provider's documentation and no live provider was
 * tested. What passes: a photo from a sensor of up to 108 megapixels (12 000
 * by 9 000), and a screenshot up to 16 384 pixels long. What is refused: a
 * longer scrolling screenshot, and a 200-megapixel photo. A picture that
 * passes here can still be larger than a provider accepts.
 */
export const IMAGE_LIMITS = {
  /** Longest side, in pixels. */
  maxSide: 16_384,
  /** Width times height. */
  maxPixels: 120_000_000,
  /**
   * Segments or chunks in one file, kept or not. A real image has from a
   * handful to a few thousand; the limit bounds the work on a crafted one.
   */
  maxParts: 65_536,
} as const;

const NOT_AN_IMAGE = { status: "not_an_image" } as const;
const TOO_MANY_PIXELS = { status: "too_many_pixels" } as const;
type Refusal = typeof NOT_AN_IMAGE | typeof TOO_MANY_PIXELS;

/** Which copy a walk builds. */
type KeepList = "model" | "stored";

/** What one walk built. `frames`: 1, or the number of animation frames kept. */
type Walked = { status: "ok"; mediaType: ImageMediaType; data: Uint8Array; width: number; height: number; frames: number };

/**
 * Where a walk notes the ranges of its input that the copy holds byte for
 * byte: start, end, start, end, and so on. Only the stored copy's walk keeps
 * them, for `faithful`.
 */
type Parts = number[] | undefined;

const tooBig = (width: number, height: number) =>
  width > IMAGE_LIMITS.maxSide || height > IMAGE_LIMITS.maxSide || width * height > IMAGE_LIMITS.maxPixels;

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

function startsWith(bytes: Uint8Array, prefix: Uint8Array, at = 0, end = bytes.length): boolean {
  if (end < at + prefix.length) return false;
  for (let index = 0; index < prefix.length; index++) {
    if (bytes[at + index] !== prefix[index]) return false;
  }
  return true;
}

const u16be = (bytes: Uint8Array, at: number) => (bytes[at] << 8) | bytes[at + 1];
const u16le = (bytes: Uint8Array, at: number) => bytes[at] | (bytes[at + 1] << 8);
const u24le = (bytes: Uint8Array, at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
const u32be = (bytes: Uint8Array, at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
const u32le = (bytes: Uint8Array, at: number) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;

/** The most the copy can be longer than the input: the orientation block and a rewritten header. */
const HEADROOM = 64;

/**
 * Writes the copy into one buffer. Ranges of the input that follow each other
 * are joined and copied in one go, so a file made of millions of small parts
 * costs no more memory than a file made of one.
 */
class Copy {
  private readonly out: Uint8Array;
  private length = 0;
  private from = 0;
  private to = 0;

  constructor(private readonly input: Uint8Array) {
    this.out = new Uint8Array(input.length + HEADROOM);
  }

  /** Carry over input[from, to). */
  keep(from: number, to: number) {
    if (from === this.to) {
      this.to = to;
      return;
    }
    this.flush();
    this.from = from;
    this.to = to;
  }

  /** Write bytes that are not taken from the input. */
  write(bytes: ArrayLike<number>) {
    this.flush();
    this.out.set(bytes, this.length);
    this.length += bytes.length;
  }

  /** Where the next byte will go. */
  position() {
    this.flush();
    return this.length;
  }

  setU32le(at: number, value: number) {
    this.out[at] = value & 0xff;
    this.out[at + 1] = (value >>> 8) & 0xff;
    this.out[at + 2] = (value >>> 16) & 0xff;
    this.out[at + 3] = value >>> 24;
  }

  setByte(at: number, value: number) {
    this.out[at] = value;
  }

  finish(): Uint8Array {
    this.flush();
    return this.out.subarray(0, this.length);
  }

  private flush() {
    if (this.to > this.from) {
      this.out.set(this.input.subarray(this.from, this.to), this.length);
      this.length += this.to - this.from;
    }
    this.from = this.to = 0;
  }
}

// --- Orientation ------------------------------------------------------------

/**
 * A TIFF block that holds the orientation and nothing else: big-endian, one
 * directory at 8 with one entry (tag 0x0112, one SHORT), no further
 * directory. 26 bytes.
 */
const orientationTiff = (orientation: number) => [
  0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, directory at 8
  0x00, 0x01, // one entry
  0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, // no further directory
];

/**
 * The orientation (2 to 8) from the TIFF data in bytes[start, end), or null.
 * Reads that one value. `longToo`: a LONG is read as well as a SHORT, as some
 * writers store it; the model's copy reads both, so the model sees the photo
 * the right way up. A browser reads a SHORT only (Chrome, through Skia: the
 * first entry of one SHORT from 1 to 8), so the stored copy does the same and
 * shows the photo as it was shown before.
 */
function exifOrientation(bytes: Uint8Array, start: number, end: number, longToo = true): number | null {
  if (end - start < 8) return null;
  const little = bytes[start] === 0x49 && bytes[start + 1] === 0x49;
  if (!little && !(bytes[start] === 0x4d && bytes[start + 1] === 0x4d)) return null;
  const u16 = (at: number) => (little ? u16le(bytes, start + at) : u16be(bytes, start + at));
  const u32 = (at: number) => (little ? u32le(bytes, start + at) : u32be(bytes, start + at));
  if (u16(2) !== 42) return null;
  const directory = u32(4);
  if (start + directory + 2 > end) return null;
  // A directory has at most a few dozen entries; the limit bounds a crafted
  // one. A browser reads every entry that fits in the block.
  const entries = longToo ? Math.min(u16(directory), 512) : u16(directory);
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12;
    if (start + entry + 12 > end) return null;
    const type = u16(entry + 2);
    if (u16(entry) !== 0x0112 || u32(entry + 4) !== 1) continue;
    if (longToo) {
      // Tag 0x0112, one SHORT, or one LONG as some writers store it.
      if (type === 3 || type === 4) {
        const value = type === 3 ? u16(entry + 8) : u32(entry + 8);
        return value >= 2 && value <= 8 ? value : null;
      }
    } else if (type === 3) {
      const value = u16(entry + 8);
      if (value >= 1 && value <= 8) return value === 1 ? null : value;
    }
  }
  return null;
}

/** The checksum every PNG chunk ends with, over the chunk's type and data. */
function crc32(bytes: ArrayLike<number>): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// --- JPEG -------------------------------------------------------------------

const JFIF = ascii("JFIF\0");
const EXIF = ascii("Exif\0\0");
/** How a browser (Chrome, through Skia) knows an EXIF block: these five bytes, then one byte of any value. */
const EXIF_SIGNATURE = ascii("Exif\0");
const ADOBE = ascii("Adobe");
const ICC_PROFILE = ascii("ICC_PROFILE\0");

// A JFIF header with no thumbnail: version 1.01, no unit, density 1 by 1.
// Written in place of the file's own, which may carry a thumbnail.
const PLAIN_JFIF = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];

// The Adobe block says how the colours are stored (0: as they are, 1: YCbCr,
// 2: YCCK). Only that one value is carried over; the rest is written anew.
const adobeSegment = (transform: number) => [0xff, 0xee, 0x00, 0x0e, 0x41, 0x64, 0x6f, 0x62, 0x65, 0x00, 0x64, 0x00, 0x00, 0x00, 0x00, transform];

/** An EXIF block that holds the orientation and nothing else: 36 bytes. */
const orientationSegment = (orientation: number) => [
  0xff, 0xe1, 0x00, 0x22, // APP1, 34 bytes including this length
  0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
  ...orientationTiff(orientation),
];

/**
 * The header values of a JPEG as a browser's decoder reads them, from every
 * block before the first scan, wherever it sits: libjpeg (in Chrome and
 * Firefox) notes a JFIF header of at least 14 bytes and takes the colour
 * transform of the last Adobe block of at least 12; Chrome reads the
 * orientation from the first EXIF block only. For the stored copy, which
 * must be decoded as the original was.
 */
function jpegHeader(bytes: Uint8Array) {
  const header = { jfif: false, orientation: null as number | null, adobeAt: -1, adobeTransform: 0 };
  let sawExif = false;
  let at = 2;
  for (let parts = 0; parts < IMAGE_LIMITS.maxParts; parts++) {
    if (at + 2 > bytes.length || bytes[at] !== 0xff) break;
    while (bytes[at + 1] === 0xff && at + 2 < bytes.length) at++;
    const marker = bytes[at + 1];
    // The first scan, the end, or something the walk refuses: nothing after it is read here.
    if (marker === 0xda || marker === 0xd9 || marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) break;
    if (at + 4 > bytes.length) break;
    const length = u16be(bytes, at + 2);
    const start = at + 4;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) break;
    if (marker === 0xe0 && end - start >= 14 && startsWith(bytes, JFIF, start, end)) header.jfif = true;
    else if (marker === 0xe1 && !sawExif && startsWith(bytes, EXIF_SIGNATURE, start, end)) {
      sawExif = true;
      header.orientation = exifOrientation(bytes, start + EXIF_SIGNATURE.length + 1, end, false);
    } else if (marker === 0xee && end - start >= 12 && startsWith(bytes, ADOBE, start, end)) {
      header.adobeAt = at;
      header.adobeTransform = bytes[start + 11];
    }
    at = end;
  }
  return header;
}

/** Quantisation tables: one or more of [precision and id, 64 values of one or two bytes]. */
function isTables(bytes: Uint8Array, start: number, end: number): boolean {
  let at = start;
  while (at < end) {
    const precision = bytes[at] >> 4;
    if (precision > 1 || (bytes[at] & 0x0f) > 3) return false;
    at += 1 + (precision ? 128 : 64);
  }
  return at === end && end > start;
}

/** Huffman tables: one or more of [class and id, 16 counts, that many symbols]. */
function isHuffman(bytes: Uint8Array, start: number, end: number): boolean {
  let at = start;
  while (at < end) {
    if (at + 17 > end || bytes[at] >> 4 > 1 || (bytes[at] & 0x0f) > 3) return false;
    let symbols = 0;
    for (let index = 1; index <= 16; index++) symbols += bytes[at + index];
    at += 17 + symbols;
  }
  return at === end && end > start;
}

function cleanJpeg(bytes: Uint8Array, list: KeepList = "model", parts?: Parts): Walked | Refusal {
  const stored = list === "stored";
  const copy = new Copy(bytes);
  copy.keep(0, 2);
  const kept = (from: number, to: number) => parts?.push(from, to);
  let at = 2;
  let count = 0;
  let width = 0;
  let height = 0;
  let components = 0;
  let sawScan = false;
  let sawAdobe = false;
  // The JFIF header and the orientation are written just before the first
  // segment that is kept. The model's copy reads them only from blocks that
  // come before it, which is where every camera and encoder puts them; the
  // stored copy reads them as a decoder does, from the whole header.
  const read = stored ? jpegHeader(bytes) : null;
  let headerWritten = false;
  let sawJfif = false;
  let orientation: number | null = null;
  const writeHeader = () => {
    if (headerWritten) return;
    headerWritten = true;
    if (read ? read.jfif : sawJfif) copy.write(PLAIN_JFIF);
    const turned = read ? read.orientation : orientation;
    if (turned !== null) copy.write(orientationSegment(turned));
  };

  for (;;) {
    if (at + 2 > bytes.length || bytes[at] !== 0xff) return NOT_AN_IMAGE;
    // A marker may be preceded by any number of FF fill bytes.
    while (bytes[at + 1] === 0xff) {
      at++;
      if (at + 2 > bytes.length) return NOT_AN_IMAGE;
    }
    const marker = bytes[at + 1];

    if (marker === 0xd9) {
      // End of image. Whatever follows it is not part of the picture.
      if (!sawScan) return NOT_AN_IMAGE;
      copy.write([0xff, 0xd9]);
      break;
    }
    // Between segments there is no place for stuffed bytes, restart markers
    // or a second start of image.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) return NOT_AN_IMAGE;

    if (at + 4 > bytes.length) return NOT_AN_IMAGE;
    const length = u16be(bytes, at + 2);
    const start = at + 4;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return NOT_AN_IMAGE;
    if (++count > IMAGE_LIMITS.maxParts) return NOT_AN_IMAGE;

    switch (marker) {
      case 0xe0:
        // Only noted: the header that is written is PLAIN_JFIF. A JFXX block,
        // which holds nothing but a thumbnail, is left out like any other.
        if (!read && !headerWritten && startsWith(bytes, JFIF, start, end)) sawJfif = true;
        break;
      case 0xe1:
        if (!read && !headerWritten && orientation === null && startsWith(bytes, EXIF, start, end)) {
          orientation = exifOrientation(bytes, start + EXIF.length, end);
        }
        break;
      case 0xe2:
        // The stored copy keeps the colour profile, which may be split over
        // several blocks, each kept whole and in order. A decoder reads it
        // with the header, so only blocks before the first scan count.
        if (read && !sawScan && startsWith(bytes, ICC_PROFILE, start, end)) {
          writeHeader();
          copy.keep(at, end);
          kept(at, end);
        }
        break;
      case 0xee:
        if (read) {
          // The block whose transform the decoder uses, written anew in its place.
          if (at === read.adobeAt) {
            sawAdobe = true;
            writeHeader();
            copy.write(adobeSegment(read.adobeTransform));
          }
        } else if (!sawAdobe && !sawScan && end - start === 12 && startsWith(bytes, ADOBE, start, end) && bytes[end - 1] <= 2) {
          // "Adobe", version, two flag words, the colour transform: 12 bytes.
          sawAdobe = true;
          writeHeader();
          copy.write(adobeSegment(bytes[end - 1]));
        }
        break;
      case 0xdb:
        if (!isTables(bytes, start, end)) return NOT_AN_IMAGE;
        writeHeader();
        copy.keep(at, end);
        kept(at, end);
        break;
      case 0xc4:
        if (!isHuffman(bytes, start, end)) return NOT_AN_IMAGE;
        writeHeader();
        copy.keep(at, end);
        kept(at, end);
        break;
      case 0xdd:
        // Restart interval: one number.
        if (end - start !== 2) return NOT_AN_IMAGE;
        writeHeader();
        copy.keep(at, end);
        kept(at, end);
        break;
      case 0xc0:
      case 0xc1:
      case 0xc2: {
        // Start of frame, Huffman-coded: baseline, extended or progressive.
        // Precision, height, width, component count, three bytes for each.
        if (components !== 0 || end - start < 6) return NOT_AN_IMAGE;
        components = bytes[start + 5];
        height = u16be(bytes, start + 1);
        width = u16be(bytes, start + 3);
        const known = components === 1 || components === 3 || components === 4;
        if (bytes[start] !== 8 || !known || end - start !== 6 + 3 * components || width === 0 || height === 0) return NOT_AN_IMAGE;
        if (!stored && tooBig(width, height)) return TOO_MANY_PIXELS;
        writeHeader();
        copy.keep(at, end);
        kept(at, end);
        break;
      }
      case 0xda: {
        // Start of scan: component count, two bytes for each, three more.
        const inScan = bytes[start];
        if (components === 0 || end - start < 1 || inScan < 1 || inScan > components || end - start !== 4 + 2 * inScan) return NOT_AN_IMAGE;
        sawScan = true;
        // Compressed data follows, up to the next real marker. Inside it FF
        // is followed by 00 (a stuffed byte) or a restart marker.
        let scan = end;
        for (;;) {
          const next = bytes.indexOf(0xff, scan);
          if (next < 0 || next + 1 >= bytes.length) return NOT_AN_IMAGE; // ends inside the data
          const after = bytes[next + 1];
          if (after === 0x00 || (after >= 0xd0 && after <= 0xd7)) scan = next + 2;
          else if (after === 0xff) scan = next + 1;
          else {
            scan = next;
            break;
          }
        }
        copy.keep(at, scan);
        kept(at, scan);
        at = scan;
        continue;
      }
      case 0xc3:
      case 0xc5:
      case 0xc6:
      case 0xc7:
      case 0xc9:
      case 0xca:
      case 0xcb:
      case 0xcd:
      case 0xce:
      case 0xcf:
        // Lossless, hierarchical and arithmetic-coded frames: real JPEGs, but
        // ones no browser or model reads.
        return NOT_AN_IMAGE;
      default:
      // Left out: every other application block (EXIF, XMP, IPTC, the
      // multi-picture index, content credentials; for the model, the colour
      // profile too), comments, and markers this walk does not know.
    }
    at = end;
  }

  return { status: "ok", mediaType: "image/jpeg", data: copy.finish(), width, height, frames: 1 };
}

// --- PNG --------------------------------------------------------------------

const PNG_START = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

// Chunk types as numbers, to compare without building a string per chunk.
const tag = (name: string) => ((name.charCodeAt(0) << 24) | (name.charCodeAt(1) << 16) | (name.charCodeAt(2) << 8) | name.charCodeAt(3)) >>> 0;
const IHDR = tag("IHDR");
const PLTE = tag("PLTE");
const IDAT = tag("IDAT");
const IEND = tag("IEND");
const TRNS = tag("tRNS");
const GAMA = tag("gAMA");
const SRGB = tag("sRGB");
const CICP = tag("cICP");
// Kept in the stored copy only: the colour profile, the colour space's
// primaries, an HDR screen's light levels, and animation.
const ICCP = tag("iCCP");
const CHRM = tag("cHRM");
const MDCV = tag("mDCV");
const CLLI = tag("cLLI");
const ACTL = tag("acTL");
const FCTL = tag("fcTL");
const FDAT = tag("fdAT");
const EXIF_PNG = tag("eXIf");

/** An eXIf chunk that holds the orientation and nothing else: 38 bytes. */
function pngOrientationChunk(orientation: number): number[] {
  const body = [0x65, 0x58, 0x49, 0x66, ...orientationTiff(orientation)]; // "eXIf", 26 bytes of TIFF
  const crc = crc32(body);
  return [0x00, 0x00, 0x00, 0x1a, ...body, crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff];
}

/** A colour profile chunk: a name of 1 to 79 bytes, a zero, compression method 0, then the compressed profile. */
function isProfile(bytes: Uint8Array, data: number, length: number): boolean {
  const name = bytes.subarray(data, data + Math.min(length, 80)).indexOf(0);
  return name >= 1 && length > name + 2 && bytes[data + name + 1] === 0;
}

// Bit depths each colour type allows: grey, RGB, palette, grey with alpha, RGB with alpha.
const PNG_DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

function cleanPng(bytes: Uint8Array, list: KeepList = "model", parts?: Parts): Walked | Refusal {
  const stored = list === "stored";
  const copy = new Copy(bytes);
  copy.keep(0, 8);
  const kept = (from: number, to: number) => parts?.push(from, to);
  let at = 8;
  let width = 0;
  let height = 0;
  let colourType = 0;
  let sawData = false;
  let sawExif = false;
  let frames = 0;
  // Each of these is kept once, and only before the pixel data.
  const seen = new Set<number>();

  for (let index = 0; ; index++) {
    if (at + 12 > bytes.length) return NOT_AN_IMAGE;
    const length = u32be(bytes, at);
    const end = at + 12 + length; // length, type, data, checksum
    if (end > bytes.length) return NOT_AN_IMAGE;
    if (index >= IMAGE_LIMITS.maxParts) return NOT_AN_IMAGE;
    const type = u32be(bytes, at + 4);
    const data = at + 8;

    if (index === 0) {
      // The header comes first: width, height, depth, colour type, and three
      // method bytes of which only the last (interlacing) may be 1.
      if (type !== IHDR || length !== 13) return NOT_AN_IMAGE;
      width = u32be(bytes, data);
      height = u32be(bytes, data + 4);
      colourType = bytes[data + 9];
      const depths = PNG_DEPTHS[colourType];
      if (width === 0 || height === 0 || !depths?.includes(bytes[data + 8])) return NOT_AN_IMAGE;
      if (bytes[data + 10] !== 0 || bytes[data + 11] !== 0 || bytes[data + 12] > 1) return NOT_AN_IMAGE;
      if (!stored && tooBig(width, height)) return TOO_MANY_PIXELS;
      copy.keep(at, end);
      kept(at, end);
    } else if (type === IHDR) {
      return NOT_AN_IMAGE;
    } else if (type === IDAT) {
      sawData = true;
      copy.keep(at, end);
      kept(at, end);
    } else if (type === IEND) {
      // Whatever follows the end chunk is not part of the picture.
      if (!sawData || length !== 0) return NOT_AN_IMAGE;
      copy.keep(at, end);
      kept(at, end);
      return { status: "ok", mediaType: "image/png", data: copy.finish(), width, height, frames: Math.max(frames, 1) };
    } else if (stored && type === EXIF_PNG) {
      // The first EXIF chunk is the one a decoder reads. Of it only the
      // orientation is kept, written anew on the same side of the pixel data.
      if (!sawExif) {
        sawExif = true;
        const turned = exifOrientation(bytes, data, data + length, false);
        if (turned !== null) copy.write(pngOrientationChunk(turned));
      }
    } else if (stored && (type === FCTL || type === FDAT) && sawData) {
      // An animation's frames, after the first picture, in place: a frame's
      // control (26 bytes) and its data (a sequence number, then pixels).
      if (type === FCTL ? length !== 26 : length < 4) return NOT_AN_IMAGE;
      if (type === FCTL) frames++;
      copy.keep(at, end);
      kept(at, end);
    } else if (!sawData && !seen.has(type)) {
      // The chunks a decoder needs besides the pixels, each with the length
      // its definition gives it. A wrong length refuses the file.
      let fits: boolean | null = null;
      if (type === PLTE) fits = colourType !== 0 && colourType !== 4 && length >= 3 && length <= 768 && length % 3 === 0;
      else if (type === TRNS) fits = colourType === 0 ? length === 2 : colourType === 2 ? length === 6 : colourType === 3 && length >= 1 && length <= 256;
      else if (type === GAMA) fits = length === 4;
      else if (type === SRGB) fits = length === 1 && bytes[data] <= 3;
      else if (type === CICP) fits = length === 4;
      else if (stored && type === ICCP) fits = isProfile(bytes, data, length);
      else if (stored && type === CHRM) fits = length === 32;
      else if (stored && type === MDCV) fits = length === 24;
      else if (stored && type === CLLI) fits = length === 8;
      else if (stored && type === ACTL) fits = length === 8;
      else if (stored && type === FCTL) fits = length === 26;
      if (fits === false) return NOT_AN_IMAGE;
      if (fits) {
        seen.add(type);
        if (type === FCTL) frames++;
        copy.keep(at, end);
        kept(at, end);
      }
      // Left out: text (tEXt, zTXt, iTXt), EXIF (eXIf), the time (tIME),
      // the density (pHYs), and every other or unknown chunk; for the model,
      // the colour profile and animation too.
    }
    at = end;
  }
}

// --- WebP -------------------------------------------------------------------

const RIFF = ascii("RIFF");
const WEBP = ascii("WEBP");

const fourcc = (name: string) => (name.charCodeAt(0) | (name.charCodeAt(1) << 8) | (name.charCodeAt(2) << 16) | (name.charCodeAt(3) << 24)) >>> 0;
const VP8 = fourcc("VP8 ");
const VP8L = fourcc("VP8L");
const VP8X = fourcc("VP8X");
const ALPH = fourcc("ALPH");
const ANIM = fourcc("ANIM");
const ANMF = fourcc("ANMF");
const ICCP_WEBP = fourcc("ICCP");
const EXIF_WEBP = fourcc("EXIF");

// In the extended header's first byte: "has transparency" and "is animated".
// The other flags announce a colour profile, EXIF and XMP. The model's copy
// carries none of the three; the stored copy announces the profile and the
// orientation block when it carries them.
const WEBP_KEPT_FLAGS = 0x10 | 0x02;
const WEBP_PROFILE = 0x20;
const WEBP_EXIF = 0x08;

/** An EXIF chunk that holds the orientation and nothing else: 34 bytes. */
const webpOrientationChunk = (orientation: number) => [0x45, 0x58, 0x49, 0x46, 0x1a, 0x00, 0x00, 0x00, ...orientationTiff(orientation)];

/** The size a lossy or lossless bitstream declares, or null when it does not start like one. */
function webpPictureSize(bytes: Uint8Array, type: number, start: number, end: number): { width: number; height: number } | null {
  if (type === VP8) {
    // A key frame: three bytes of frame tag, the start code, two 14-bit sizes.
    if (end - start < 10 || (bytes[start] & 1) !== 0) return null;
    if (bytes[start + 3] !== 0x9d || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a) return null;
    return { width: u16le(bytes, start + 6) & 0x3fff, height: u16le(bytes, start + 8) & 0x3fff };
  }
  // Lossless: a signature byte, then two 14-bit sizes stored minus one.
  if (end - start < 5 || bytes[start] !== 0x2f) return null;
  const bits = u32le(bytes, start + 1);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

function cleanWebp(bytes: Uint8Array, list: KeepList = "model", parts?: Parts): Walked | Refusal {
  const stored = list === "stored";
  // The container says how long it is. A shorter file was cut off; anything
  // beyond that length is not part of the picture.
  const end = 8 + u32le(bytes, 4);
  if (end > bytes.length || end < 12) return NOT_AN_IMAGE;

  const copy = new Copy(bytes);
  copy.keep(0, 12);
  const kept = (from: number, to: number) => parts?.push(from, to);
  let at = 12;
  let count = 0;
  let width = 0;
  let height = 0;
  let extended = false;
  let flags = 0;
  let header = 0;
  let sawPicture = false;
  let sawAlpha = false;
  let sawAnimation = false;
  let frames = 0;
  let sawProfile = false;
  let sawExif = false;
  let orientation: number | null = null;

  /**
   * One chunk header at `from`, inside [from, limit). Returns where its data
   * ends and where the next chunk starts, or null when it does not fit.
   * Chunks are padded to an even length; only the very last may lack it.
   */
  const chunk = (from: number, limit: number, strict: boolean) => {
    if (from + 8 > limit || ++count > IMAGE_LIMITS.maxParts) return null;
    const size = u32le(bytes, from + 4);
    const dataEnd = from + 8 + size;
    if (dataEnd > limit) return null;
    const next = dataEnd + (size % 2);
    if (next > limit && strict) return null;
    return { type: u32le(bytes, from), start: from + 8, dataEnd, next: Math.min(next, limit), padded: next <= limit };
  };
  /** Carry a whole chunk over, adding the padding byte if the file lacked it. */
  const keepChunk = (from: number, part: NonNullable<ReturnType<typeof chunk>>) => {
    copy.keep(from, part.next);
    if (!part.padded) copy.write([0]);
  };

  for (let index = 0; at < end; index++) {
    const part = chunk(at, end, false);
    if (!part) return NOT_AN_IMAGE;
    const { type, start, dataEnd } = part;

    if (index === 0) {
      if (type === VP8X) {
        // Flags, three reserved bytes, width and height minus one in three bytes each.
        if (dataEnd - start !== 10) return NOT_AN_IMAGE;
        extended = true;
        flags = bytes[start];
        width = u24le(bytes, start + 4) + 1;
        height = u24le(bytes, start + 7) + 1;
        if (!stored && tooBig(width, height)) return TOO_MANY_PIXELS;
        header = copy.position();
        keepChunk(at, part);
        copy.position(); // written out, so the bytes below can be changed
        copy.setByte(header + 8, flags & WEBP_KEPT_FLAGS);
        copy.setByte(header + 9, 0);
        copy.setByte(header + 10, 0);
        copy.setByte(header + 11, 0);
      } else if (type !== VP8 && type !== VP8L) {
        return NOT_AN_IMAGE;
      }
    }

    if ((type === VP8 || type === VP8L) && !sawPicture && !sawAnimation) {
      const size = webpPictureSize(bytes, type, start, dataEnd);
      if (!size || size.width === 0 || size.height === 0) return NOT_AN_IMAGE;
      if (!extended) {
        ({ width, height } = size);
        if (!stored && tooBig(width, height)) return TOO_MANY_PIXELS;
      } else if (size.width > width || size.height > height) {
        // The canvas is what was held against the limits, so a picture may
        // not be larger than it.
        return NOT_AN_IMAGE;
      }
      sawPicture = true;
      keepChunk(at, part);
      kept(at, dataEnd);
      // The simple layout is this one chunk; anything after it is left out.
      if (!extended) break;
    } else if (type === ALPH && extended && !sawAlpha && !sawPicture && !sawAnimation) {
      sawAlpha = true;
      keepChunk(at, part);
      kept(at, dataEnd);
    } else if (type === ANIM && extended && !sawAnimation && !sawPicture) {
      // Background colour and loop count.
      if (dataEnd - start !== 6) return NOT_AN_IMAGE;
      sawAnimation = true;
      keepChunk(at, part);
      kept(at, dataEnd);
    } else if (type === ANMF && sawAnimation) {
      // One frame: 16 bytes of position, size, duration and flags, then
      // chunks of its own. Only the frame's picture data is carried over:
      // a chunk of any other name inside a frame is left out.
      if (dataEnd - start < 16) return NOT_AN_IMAGE;
      // Offsets are stored halved, sizes minus one. A frame lies inside the
      // canvas, and its picture inside the frame, so both are within the
      // limits the canvas was held against.
      const frameWidth = u24le(bytes, start + 6) + 1;
      const frameHeight = u24le(bytes, start + 9) + 1;
      if (2 * u24le(bytes, start) + frameWidth > width || 2 * u24le(bytes, start + 3) + frameHeight > height) return NOT_AN_IMAGE;
      const frame = copy.position();
      copy.keep(at, start + 16);
      // Position, size and duration; the length and the flags are written anew.
      kept(start, start + 15);
      let inner = start + 16;
      let framePicture = false;
      let frameAlpha = false;
      while (inner < dataEnd) {
        const sub = chunk(inner, dataEnd, true);
        if (!sub) return NOT_AN_IMAGE;
        if ((sub.type === VP8 || sub.type === VP8L) && !framePicture) {
          const size = webpPictureSize(bytes, sub.type, sub.start, sub.dataEnd);
          if (!size || size.width === 0 || size.height === 0 || size.width > frameWidth || size.height > frameHeight) return NOT_AN_IMAGE;
          framePicture = true;
          copy.keep(inner, sub.next);
          kept(inner, sub.dataEnd);
        } else if (sub.type === ALPH && !frameAlpha && !framePicture) {
          frameAlpha = true;
          copy.keep(inner, sub.next);
          kept(inner, sub.dataEnd);
        }
        inner = sub.next;
      }
      if (!framePicture) return NOT_AN_IMAGE;
      const written = copy.position();
      copy.setU32le(frame + 4, written - frame - 8);
      // Of the frame's flag byte only "blend" and "dispose" mean anything.
      copy.setByte(frame + 8 + 15, bytes[start + 15] & 0x03);
      sawPicture = true;
      frames++;
    } else if (stored && type === ICCP_WEBP && extended && !sawProfile && (flags & WEBP_PROFILE) !== 0) {
      // The colour profile, whole and in place. A decoder reads the first
      // one, and only when the header announces it.
      sawProfile = true;
      keepChunk(at, part);
      kept(at, dataEnd);
    } else if (stored && type === EXIF_WEBP && extended && !sawExif && (flags & WEBP_EXIF) !== 0) {
      // Of the first EXIF chunk only the orientation is kept, written anew after the picture.
      sawExif = true;
      orientation = exifOrientation(bytes, start, dataEnd, false);
    }
    // Left out: XMP and every other or repeated chunk; for the model, the
    // colour profile and EXIF too.
    at = part.next;
  }
  if (!sawPicture) return NOT_AN_IMAGE;

  if (orientation !== null) copy.write(webpOrientationChunk(orientation));
  const total = copy.position();
  if (stored && extended) copy.setByte(header + 8, (flags & WEBP_KEPT_FLAGS) | (sawProfile ? WEBP_PROFILE : 0) | (orientation !== null ? WEBP_EXIF : 0));
  copy.setU32le(4, total - 8);
  return { status: "ok", mediaType: "image/webp", data: copy.finish(), width, height, frames: Math.max(frames, 1) };
}

/** One walk with the given keep-list, chosen by the first bytes. */
function walk(bytes: Uint8Array, list: KeepList, parts?: Parts): Walked | Refusal {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return cleanJpeg(bytes, list, parts);
  if (startsWith(bytes, PNG_START)) return cleanPng(bytes, list, parts);
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return cleanWebp(bytes, list, parts);
  return NOT_AN_IMAGE;
}

/**
 * Decide from the bytes alone whether this is a whole JPEG, PNG or WebP, and
 * return the copy to send. The first bytes choose the format, so one walk
 * and one buffer are used whatever the file holds.
 */
export function checkImage(bytes: Uint8Array): ImageCheck {
  const walked = walk(bytes, "model");
  if (walked.status !== "ok") return walked;
  return { status: "ok", mediaType: walked.mediaType, data: walked.data, width: walked.width, height: walked.height };
}

// --- The stored copy (USE-58) -------------------------------------------------

export type StoredImageClean =
  | {
      status: "ok";
      mediaType: ImageMediaType;
      /** The clean copy: its own memory, never the input's. */
      data: Uint8Array;
      /** False when the file was clean already: the copy is the same bytes. */
      changed: boolean;
    }
  /** Not a whole JPEG, PNG or WebP. Never changed or deleted. */
  | { status: "not_an_image" }
  /** A whole image whose clean copy did not pass the check. Nothing may be written. */
  | { status: "unverified" };

type StoredWalk = Walked & { parts: number[] };

function walkStored(bytes: Uint8Array): StoredWalk | typeof NOT_AN_IMAGE {
  const parts: number[] = [];
  const walked = walk(bytes, "stored", parts);
  return walked.status === "ok" ? { ...walked, parts } : NOT_AN_IMAGE;
}

function sameBytes(a: Uint8Array, aFrom: number, aTo: number, b: Uint8Array, bFrom: number, bTo: number): boolean {
  if (aTo - aFrom !== bTo - bFrom) return false;
  for (let index = 0; index < aTo - aFrom; index++) {
    if (a[aFrom + index] !== b[bFrom + index]) return false;
  }
  return true;
}

const same = (a: Uint8Array, b: Uint8Array) => sameBytes(a, 0, a.length, b, 0, b.length);

/**
 * How many bytes longer than its file a WebP's clean copy may be: a last
 * chunk of odd length whose file lacked its padding byte gains it. A clean
 * JPEG or PNG is never longer than its file. The export allows the same
 * (`downloadImage`), since the worker may clean a file after an export
 * planned its size.
 */
export const WEBP_PADDING = 1;

/**
 * Whether `copy` may replace `input` (threat 134). It must walk again as a
 * whole image of the same type, size and number of frames; hold every part
 * the walk of the input kept byte for byte (compressed data, tables, frame
 * and chunk headers, colour profiles), whole and in the same order; come out
 * of a second cleaning unchanged; and be no longer than the input, but for
 * the one padding byte a WebP may gain.
 */
function faithful(input: Uint8Array, original: StoredWalk, copy: Uint8Array): boolean {
  const again = walkStored(copy);
  if (again.status !== "ok") return false;
  if (again.mediaType !== original.mediaType || again.width !== original.width || again.height !== original.height || again.frames !== original.frames) return false;
  if (again.parts.length !== original.parts.length) return false;
  for (let index = 0; index < original.parts.length; index += 2) {
    if (!sameBytes(input, original.parts[index], original.parts[index + 1], copy, again.parts[index], again.parts[index + 1])) return false;
  }
  if (!same(again.data, copy)) return false;
  return copy.length <= input.length + (original.mediaType === "image/webp" ? WEBP_PADDING : 0);
}

/**
 * Whether `copy` passes the check that every clean copy passes before it is
 * written. Exported for its tests: a copy that drops or moves a part, or
 * changes a byte of one, fails it.
 */
export function verifyStoredCopy(input: Uint8Array, copy: Uint8Array): boolean {
  const original = walkStored(input);
  return original.status === "ok" && faithful(input, original, copy);
}

/**
 * The copy of a stored file to write in its place (USE-58): the same
 * picture, with no location, time, device, comment or thumbnail left in it.
 * The compressed data is copied byte for byte, so nothing is decoded or
 * recompressed. Kept besides the picture: the orientation, the colour
 * profile, PNG's colour chunks and animation. Not limited to the pixels a
 * model is sent. `changed` is false for a file that was clean already, which
 * is then not written.
 */
export function cleanStoredImage(bytes: Uint8Array): StoredImageClean {
  const walked = walkStored(bytes);
  if (walked.status !== "ok") return NOT_AN_IMAGE;
  if (!faithful(bytes, walked, walked.data)) return { status: "unverified" };
  return { status: "ok", mediaType: walked.mediaType, data: walked.data, changed: !same(walked.data, bytes) };
}
