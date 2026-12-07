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

function pngPixels(width: number, height: number, seed: Uint8Array): Uint8Array {
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(0);
    for (let x = 0; x < width; x++) rows.push(...(x < width / 2 ? [200, 30, 30] : [30, 30, 200]));
  }
  // The seed becomes the colours of the first pixels.
  seed.forEach((value, index) => (rows[1 + index] = value));
  return pngChunk("IDAT", deflateSync(Buffer.from(rows)));
}

/**
 * A whole PNG. `extra` chunks go between the header and the pixels, where
 * text and EXIF chunks usually sit. A different `seed` (up to 48 bytes) gives
 * a picture with different pixels, and so different bytes.
 */
export function makePng({ extra = [], seed = new Uint8Array() }: { extra?: Uint8Array[]; seed?: Uint8Array } = {}): Uint8Array {
  return bytes(PNG_SIGNATURE, pngHeader(16, 8), ...extra, pngPixels(16, 8, seed), pngChunk("IEND"));
}

/** Only a PNG header chunk, for files that claim a size they do not have. */
export const pngHeaderChunk = pngHeader;

export const PNG_SAMPLE = makePng();

// --- JPEG -------------------------------------------------------------------

/**
 * A baseline JPEG with no metadata. Its JFIF header is the plain one the
 * worker writes (version 1.01, no unit, density 1 by 1), so the worker's copy
 * of this file is the file itself.
 */
export const JPEG_SAMPLE = withPlainHeader(fromBase64(
  "/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAIABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAJCQkJCQkQCQkQFhAQEBYeFhYWFh4mHh4eHh4mLiYmJiYmJi4uLi4uLi4uNzc3Nzc3QEBAQEBISEhISEhISEhI/9sAQwELDAwSERIfEREfSzMqM0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tL/90ABAAB/9oADAMBAAIRAxEAPwDlaw63Kw69Th3/AJe/L9T2s+/5d/P9D//Z",
));

function withPlainHeader(jpeg: Uint8Array): Uint8Array {
  // Version, unit, horizontal and vertical density, thumbnail width and height.
  jpeg.set([1, 1, 0, 0, 1, 0, 1, 0, 0], 11);
  return jpeg;
}

/**
 * The sample JPEG with other quantisation values, taken from `seed` (up to 64
 * bytes or characters). Still a whole JPEG of the same size, with different
 * bytes that are part of the picture data and so reach the model.
 */
export function makeJpeg(seed: Uint8Array | string): Uint8Array {
  const jpeg = Uint8Array.from(JPEG_SAMPLE);
  const table = Buffer.from(jpeg).indexOf(Buffer.from([0xff, 0xdb]));
  // Marker, length, table id, then 64 values, none of which may be zero.
  bytes(seed).subarray(0, 64).forEach((value, index) => (jpeg[table + 5 + index] = value || 1));
  return jpeg;
}

/** The start of a JPEG and its JFIF header: 20 bytes. */
export const JPEG_HEADER_BYTES = 20;

/** One JPEG segment: marker, length and payload. */
export function jpegSegment(marker: number, payload: Uint8Array | string): Uint8Array {
  const data = bytes(payload);
  return bytes([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff], data);
}

/**
 * An EXIF block as a camera writes it: the orientation, plus a text field
 * standing in for everything private a real one holds (place, time, device).
 */
export function exifSegment({ orientation, text, littleEndian = true, asLong = false }: { orientation?: number; text: string; littleEndian?: boolean; asLong?: boolean }): Uint8Array {
  const u16 = (value: number) => (littleEndian ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff]);
  const u32 = (value: number) => (littleEndian ? [...u16(value & 0xffff), ...u16(value >>> 16)] : [...u16(value >>> 16), ...u16(value & 0xffff)]);
  const entries: number[][] = [];
  const count = orientation === undefined ? 1 : 2;
  const textOffset = 8 + 2 + count * 12 + 4;
  // Image description (0x010E, ASCII), stored after the directory.
  entries.push([...u16(0x010e), ...u16(2), ...u32(text.length), ...u32(textOffset)]);
  if (orientation !== undefined) entries.push([...u16(0x0112), ...u16(asLong ? 4 : 3), ...u32(1), ...(asLong ? u32(orientation) : [...u16(orientation), 0, 0])]);
  const tiff = bytes(littleEndian ? "II" : "MM", u16(42), u32(8), u16(count), ...entries, u32(0), text);
  return jpegSegment(0xe1, bytes("Exif\0\0", tiff));
}

/** The sample JPEG with extra segments right after its first two bytes, where cameras put them. */
export function jpegWith(...segments: Uint8Array[]): Uint8Array {
  return bytes(JPEG_SAMPLE.subarray(0, 2), ...segments, JPEG_SAMPLE.subarray(2));
}

/** The sample JPEG with extra segments after its JFIF header, before its tables. */
export function jpegWithAfterHeader(...segments: Uint8Array[]): Uint8Array {
  return bytes(JPEG_SAMPLE.subarray(0, JPEG_HEADER_BYTES), ...segments, JPEG_SAMPLE.subarray(JPEG_HEADER_BYTES));
}

/** The sample JPEG with its own JFIF header replaced by other segments. */
export function jpegWithHeader(...segments: Uint8Array[]): Uint8Array {
  return bytes(JPEG_SAMPLE.subarray(0, 2), ...segments, JPEG_SAMPLE.subarray(JPEG_HEADER_BYTES));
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

/** A WebP file around the given chunks. */
export function webpFile(...chunks: Uint8Array[]): Uint8Array {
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
export function makeExtendedWebp({ flags = 0, extra = [], width = 16, height = 8 }: { flags?: number; extra?: Uint8Array[]; width?: number; height?: number } = {}): Uint8Array {
  return webpFile(webpExtendedHeader(flags, width, height), WEBP_SAMPLE.subarray(12), ...extra);
}

const u24 = (value: number) => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff];

/** The extended header chunk: flags, three reserved bytes, width and height minus one. */
export function webpExtendedHeader(flags: number, width: number, height: number): Uint8Array {
  return webpChunk("VP8X", new Uint8Array([flags, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)]));
}

/**
 * An animated WebP of `frames` frames, each showing the sample picture.
 * `inFrame` chunks are put inside every frame, after its picture.
 */
export function makeAnimatedWebp({
  frames = 2,
  inFrame = [],
  extra = [],
  frameSize = [16, 8],
  frameAt = [0, 0],
  picture = WEBP_SAMPLE.subarray(12),
}: { frames?: number; inFrame?: Uint8Array[]; extra?: Uint8Array[]; frameSize?: [number, number]; frameAt?: [number, number]; picture?: Uint8Array } = {}): Uint8Array {
  // Position (halved), width and height minus one, duration, flags; then the frame's own chunks.
  const head = [...u24(frameAt[0] / 2), ...u24(frameAt[1] / 2), ...u24(frameSize[0] - 1), ...u24(frameSize[1] - 1), 100, 0, 0, 0];
  const frame = webpChunk("ANMF", bytes(head, picture, ...inFrame));
  const animation = webpChunk("ANIM", new Uint8Array([255, 255, 255, 255, 0, 0]));
  return webpFile(webpExtendedHeader(0x02, 16, 8), animation, ...Array.from({ length: frames }, () => frame), ...extra);
}

// --- Photos that carry every kind of detail (USE-58) -------------------------
//
// Made-up metadata in the places cameras, phones and editors put it, each
// holding `marker` so a test can tell that none of it is left. Never a real
// photo, place or device.

/** The three times a camera records, as EXIF writes them. Made up. */
export const CAMERA_TIMES = ["2019:07:04 13:37:42", "2019:07:04 13:37:43", "2019:07:04 13:37:44"] as const;

/** A latitude of 51 degrees, 30 minutes and 26.17 seconds, as three big-endian RATIONALs. Made up. */
export const CAMERA_LATITUDE = Uint8Array.of(0, 0, 0, 51, 0, 0, 0, 1, 0, 0, 0, 30, 0, 0, 0, 1, 0, 0, 0x0a, 0x39, 0, 0, 0, 0x64);

type TiffValue = { ascii: string } | { short: number } | { long: number } | { raw: Uint8Array; type: number; count: number };
type TiffEntry = [tag: number, value: TiffValue];

/** One directory at `at`, its values that do not fit in an entry right after it. */
function tiffDirectory(entries: TiffEntry[], at: number, next: number, little: boolean): number[] {
  const u16 = (value: number) => (little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff]);
  const u32 = (value: number) => (little ? [...u16(value & 0xffff), ...u16(value >>> 16)] : [...u16(value >>> 16), ...u16(value & 0xffff)]);
  const sorted = [...entries].sort((x, y) => x[0] - y[0]);
  const head: number[] = [...u16(sorted.length)];
  const tail: number[] = [];
  let dataAt = at + 2 + sorted.length * 12 + 4;
  const outOfLine = (bytes: number[]) => {
    head.push(...u32(dataAt));
    tail.push(...bytes, ...(bytes.length % 2 ? [0] : []));
    dataAt += bytes.length + (bytes.length % 2);
  };
  for (const [tagId, value] of sorted) {
    head.push(...u16(tagId));
    if ("ascii" in value) {
      const text = [...Buffer.from(`${value.ascii}\0`, "latin1")];
      head.push(...u16(2), ...u32(text.length));
      if (text.length <= 4) head.push(...text, ...new Array(4 - text.length).fill(0));
      else outOfLine(text);
    } else if ("short" in value) {
      head.push(...u16(3), ...u32(1), ...u16(value.short), 0, 0);
    } else if ("long" in value) {
      head.push(...u16(4), ...u32(1), ...u32(value.long));
    } else {
      head.push(...u16(value.type), ...u32(value.count));
      outOfLine([...value.raw]);
    }
  }
  head.push(...u32(next));
  return [...head, ...tail];
}

/**
 * A TIFF block as a camera writes one: make, model, the time and the
 * orientation in the main directory; the times the photo was taken and
 * digitised and the body's serial number in the EXIF directory; a latitude
 * and a map datum in the GPS directory; and a second directory pointing at a
 * thumbnail, a JPEG of its own. Each text holds `marker`.
 */
export function cameraTiff({ marker, orientation, littleEndian = false }: { marker: string; orientation?: number; littleEndian?: boolean }): Uint8Array {
  const thumbnail = jpegWith(jpegSegment(0xfe, `THUMBNAIL ${marker}`));
  // Stored as written, whatever the byte order: a test looks for these bytes, and nothing here reads them.
  const latitude = CAMERA_LATITUDE;
  const build = (exifAt: number, gpsAt: number, nextAt: number, thumbAt: number) => {
    const main: TiffEntry[] = [
      [0x010f, { ascii: `Make ${marker}` }],
      [0x0110, { ascii: `Model ${marker}` }],
      [0x0132, { ascii: CAMERA_TIMES[0] }],
      [0x8769, { long: exifAt }],
      [0x8825, { long: gpsAt }],
      ...(orientation === undefined ? [] : [[0x0112, { short: orientation }] as TiffEntry]),
    ];
    const ifd0 = tiffDirectory(main, 8, nextAt, littleEndian);
    const exif = tiffDirectory([[0x9003, { ascii: CAMERA_TIMES[1] }], [0x9004, { ascii: CAMERA_TIMES[2] }], [0xa431, { ascii: `Serial ${marker}` }]], exifAt, 0, littleEndian);
    const gps = tiffDirectory([[0x0001, { ascii: "N" }], [0x0002, { raw: latitude, type: 5, count: 3 }], [0x0012, { ascii: `Datum ${marker}` }]], gpsAt, 0, littleEndian);
    const ifd1 = tiffDirectory([[0x0201, { long: thumbAt }], [0x0202, { long: thumbnail.length }]], nextAt, 0, littleEndian);
    return [ifd0, exif, gps, ifd1];
  };
  // Measured once with any offsets: the sizes do not depend on them.
  const [ifd0, exif, gps, ifd1] = build(0, 0, 0, 0).map((part) => part.length);
  const exifAt = 8 + ifd0;
  const gpsAt = exifAt + exif;
  const nextAt = gpsAt + gps;
  const thumbAt = nextAt + ifd1;
  const header = littleEndian ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0] : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8];
  return bytes(header, ...build(exifAt, gpsAt, nextAt, thumbAt).map((part) => Uint8Array.from(part)), thumbnail);
}

/** A colour profile split into ICC_PROFILE blocks of at most `size` bytes, numbered 1 of n, 2 of n and so on. */
export function iccSegments(profile: Uint8Array, size = 65_519): Uint8Array[] {
  const count = Math.ceil(profile.length / size);
  return Array.from({ length: count }, (_, index) => jpegSegment(0xe2, bytes("ICC_PROFILE\0", [index + 1, count], profile.subarray(index * size, (index + 1) * size))));
}

/** A made-up colour profile of `length` bytes that names `name`. */
export function fakeProfile(name: string, length = 600): Uint8Array {
  const profile = new Uint8Array(length);
  for (let index = 0; index < length; index++) profile[index] = (index * 7 + 3) & 0xff;
  profile.set(Buffer.from(`desc ${name}`, "latin1"), 32);
  return profile;
}

/**
 * The sample JPEG as a phone or camera would save it, with `marker` in every
 * kind of detail: EXIF (with the orientation), XMP and extended XMP, IPTC, a
 * comment, a JFXX thumbnail, a multi-picture index with a second picture after
 * the end of the first, and more bytes after that (`trailing: false` leaves
 * those two out). Plus a colour profile, in `profileParts` blocks, which a
 * clean copy keeps.
 */
export function cameraJpeg({
  marker,
  orientation = 6,
  profile = fakeProfile("Display P3"),
  profileParts = 1,
  trailing = true,
}: { marker: string; orientation?: number; profile?: Uint8Array; profileParts?: number; trailing?: boolean }): Uint8Array {
  const second = trailing ? jpegWith(jpegSegment(0xfe, `SECOND PICTURE ${marker}`)) : new Uint8Array();
  return bytes(
    JPEG_SAMPLE.subarray(0, JPEG_HEADER_BYTES),
    jpegSegment(0xe0, bytes("JFXX\0", [0x10], jpegWith(jpegSegment(0xfe, `JFXX THUMBNAIL ${marker}`)))),
    jpegSegment(0xe1, bytes("Exif\0\0", cameraTiff({ marker, orientation }))),
    jpegSegment(0xe1, `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:Description exif:GPSLatitude="51,30.43N" photoshop:DateCreated="2019-07-04">${marker}</rdf:Description></x:xmpmeta>`),
    jpegSegment(0xe1, bytes("http://ns.adobe.com/xmp/extension/\0", "0123456789ABCDEF0123456789ABCDEF", [0, 0, 0, 40, 0, 0, 0, 0], `<rdf:li>extended ${marker}</rdf:li>`)),
    ...iccSegments(profile, Math.ceil(profile.length / profileParts)),
    jpegSegment(0xe2, bytes("MPF\0", "MM\0*", [0, 0, 0, 8], `index of the second picture ${marker}`)),
    jpegSegment(0xed, bytes("Photoshop 3.0\0", "8BIM", [0x04, 0x04, 0, 0, 0, 0, 0, 20], `IPTC caption ${marker}`)),
    jpegSegment(0xeb, `JP\0\0content credentials ${marker}`),
    jpegSegment(0xfe, `comment ${marker}`),
    JPEG_SAMPLE.subarray(JPEG_HEADER_BYTES),
    second,
    trailing ? `MotionPhoto_Data trailing video ${marker}` : "",
  );
}

/** A PNG chunk whose data is deflated, as zTXt and iCCP hold theirs. */
const deflated = (text: string | Uint8Array) => new Uint8Array(deflateSync(typeof text === "string" ? Buffer.from(text, "latin1") : Buffer.from(text)));

/**
 * A PNG with `marker` in every kind of detail a PNG carries: text, compressed
 * text, international text holding XMP, the time, an EXIF chunk with a place
 * and the orientation, the density and a private chunk. Plus a colour profile
 * and the colour space's primaries, which a clean copy keeps.
 */
export function cameraPng({ marker, orientation = 6, profile = fakeProfile("Display P3"), seed }: { marker: string; orientation?: number; profile?: Uint8Array; seed?: Uint8Array }): Uint8Array {
  return makePng({
    seed,
    extra: [
      pngChunk("iCCP", bytes("Display P3\0", [0], deflated(profile))),
      pngChunk("cHRM", new Uint8Array([0, 0, 0x7a, 0x26, 0, 0, 0x80, 0x84, 0, 0, 0xfa, 0, 0, 0, 0x80, 0xe8, 0, 0, 0x75, 0x30, 0, 0, 0xea, 0x60, 0, 0, 0x3a, 0x98, 0, 0, 0x17, 0x6f])),
      pngChunk("tEXt", `Comment\0${marker}`),
      pngChunk("zTXt", bytes("Author\0", [0], deflated(`compressed ${marker}`))),
      pngChunk("iTXt", `XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta><rdf:Description exif:GPSLatitude="51,30.43N">${marker}</rdf:Description></x:xmpmeta>`),
      pngChunk("tIME", new Uint8Array([0x07, 0xe3, 7, 4, 13, 37, 42])),
      pngChunk("eXIf", cameraTiff({ marker, orientation })),
      pngChunk("pHYs", new Uint8Array([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])),
      pngChunk("prVt", `private ${marker}`),
    ],
  });
}

/**
 * The sample WebP in the extended layout with `marker` in EXIF (with the
 * orientation), XMP, an unknown chunk and bytes after the file's end
 * (`trailing: false` leaves those out). Plus a colour profile, which a clean
 * copy keeps.
 */
export function cameraWebp({ marker, orientation = 6, profile = fakeProfile("Display P3"), trailing = true }: { marker: string; orientation?: number; profile?: Uint8Array; trailing?: boolean }): Uint8Array {
  const file = webpFile(
    webpExtendedHeader(0x20 | 0x08 | 0x04, 16, 8),
    webpChunk("ICCP", profile),
    WEBP_SAMPLE.subarray(12),
    webpChunk("EXIF", cameraTiff({ marker, orientation })),
    webpChunk("XMP ", `<x:xmpmeta><rdf:Description exif:GPSLatitude="51,30.43N">${marker}</rdf:Description></x:xmpmeta>`),
    webpChunk("UNKN", `unknown ${marker}`),
  );
  return trailing ? bytes(file, `trailing ${marker}`) : file;
}

/** A WebP as the app's own pages save one: drawn again by the browser, with only the browser's colour profile. */
export function redrawnWebp(profile = fakeProfile("sRGB IEC61966-2.1")): Uint8Array {
  return webpFile(webpExtendedHeader(0x20, 16, 8), webpChunk("ICCP", profile), WEBP_SAMPLE.subarray(12));
}

/**
 * An animated PNG of `frames` frames: the sample picture is the first, and
 * each further frame holds the same pixels again. `extra` chunks go before
 * the animation control.
 */
export function makeAnimatedPng({ frames = 2, extra = [] }: { frames?: number; extra?: Uint8Array[] } = {}): Uint8Array {
  const png = makePng();
  const header = png.subarray(8, 33);
  const pixels = png.subarray(33, png.length - 12);
  const idat = Buffer.from(pixels).subarray(8, pixels.length - 4); // the pixel chunk's data
  let sequence = 0;
  const control = () => {
    const data = Buffer.alloc(26);
    data.writeUInt32BE(sequence++, 0);
    data.writeUInt32BE(16, 4);
    data.writeUInt32BE(8, 8);
    data.writeUInt16BE(1, 20); // a delay of 1/10 s
    data.writeUInt16BE(10, 22);
    return pngChunk("fcTL", data);
  };
  const animation = Buffer.alloc(8);
  animation.writeUInt32BE(frames, 0);
  const first = control();
  const rest: Uint8Array[] = [];
  for (let frame = 1; frame < frames; frame++) {
    rest.push(control());
    const head = Buffer.alloc(4);
    head.writeUInt32BE(sequence++, 0);
    rest.push(pngChunk("fdAT", bytes(head, idat)));
  }
  return bytes(PNG_SIGNATURE, header, ...extra, pngChunk("acTL", animation), first, pixels, ...rest, pngChunk("IEND"));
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
