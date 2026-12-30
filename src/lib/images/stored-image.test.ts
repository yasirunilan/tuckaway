import { describe, expect, it } from "vitest";

import { leastCpuMs, SIXTEENFOLD_LIMIT } from "../../../tests/cpu-time";
import { checkImage, cleanStoredImage, IMAGE_LIMITS, verifyStoredCopy, type StoredImageClean } from "./image-bytes";
import {
  CAMERA_LATITUDE,
  CAMERA_TIMES,
  cameraJpeg,
  cameraPng,
  cameraTiff,
  cameraWebp,
  exifSegment,
  fakeProfile,
  iccSegments,
  JPEG_HEADER_BYTES,
  JPEG_SAMPLE,
  jpegSegment,
  jpegWith,
  jpegWithAfterHeader,
  jpegWithHeader,
  makeAnimatedPng,
  makeAnimatedWebp,
  makeExtendedWebp,
  makePng,
  NOT_IMAGES,
  PNG_SAMPLE,
  pngChunk,
  pngHeaderChunk,
  redrawnWebp,
  WEBP_LOSSLESS_SAMPLE,
  WEBP_SAMPLE,
  webpChunk,
  webpExtendedHeader,
  webpFile,
} from "@/lib/worker/enrichers/image-samples";

// The clean copy that replaces a stored file (USE-58). The copy sent to a
// model has its own tests, in image-bytes.test.ts, which this change leaves
// as they were.

const MARKER = "PRIVATE-MARKER-51.5072N-0.1276W";
const latin1 = (data: Uint8Array) => Buffer.from(data).toString("latin1");
const join = (...parts: (Uint8Array | string | number[])[]) =>
  new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)))));
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
const hex = (data: Uint8Array) => Buffer.from(data).toString("hex");

/** The clean copy of a file that must clean. */
function cleaned(bytes: Uint8Array): Extract<StoredImageClean, { status: "ok" }> {
  const result = cleanStoredImage(bytes);
  if (result.status !== "ok") throw new Error(`not cleaned: ${result.status}`);
  return result;
}
const copyOf = (bytes: Uint8Array) => cleaned(bytes).data;
const modelCopy = (bytes: Uint8Array) => {
  const checked = checkImage(bytes);
  if (checked.status !== "ok") throw new Error(`refused: ${checked.status}`);
  return checked.data;
};

/** Everything a test could find of the made-up details, in any form. */
function leaks(data: Uint8Array): string[] {
  const text = latin1(data);
  const found = [MARKER, ...CAMERA_TIMES, "THUMBNAIL", "SECOND PICTURE", "MotionPhoto", "ns.adobe.com", "Photoshop", "8BIM", "MPF\0", "JFXX", "XML:com", "Comment"].filter((needle) => text.includes(needle));
  if (Buffer.from(data).includes(Buffer.from(CAMERA_LATITUDE))) found.push("latitude");
  return found;
}

/** The 26-byte TIFF block a clean copy carries the orientation in. */
const orientationTiff = (orientation: number) => Uint8Array.from(Buffer.from(`4d4d002a0000000800010112000300000001000${orientation}000000000000`, "hex"));
const jpegOrientation = (orientation: number) => jpegSegment(0xe1, join("Exif\0\0", orientationTiff(orientation)));
const pngOrientation = (orientation: number) => pngChunk("eXIf", orientationTiff(orientation));
const webpOrientation = (orientation: number) => webpChunk("EXIF", orientationTiff(orientation));

/** A JPEG's segments up to its first scan, as marker and whole segment. */
function jpegHead(data: Uint8Array): [marker: number, segment: string][] {
  const out: [number, string][] = [];
  for (let at = 2; data[at + 1] !== 0xda; ) {
    const length = (data[at + 2] << 8) | data[at + 3];
    out.push([data[at + 1], hex(data.subarray(at, at + 2 + length))]);
    at += 2 + length;
  }
  return out;
}

/** The sample JPEG with the orientation block after its plain JFIF header, where a clean copy writes it. */
const sampleTurned = (orientation: number) => join(JPEG_SAMPLE.subarray(0, JPEG_HEADER_BYTES), jpegOrientation(orientation), JPEG_SAMPLE.subarray(JPEG_HEADER_BYTES));

/** A PNG's chunks, as type and data. */
function pngChunks(data: Uint8Array): [type: string, data: Uint8Array][] {
  const out: [string, Uint8Array][] = [];
  for (let at = 8; at < data.length; ) {
    const length = Buffer.from(data).readUInt32BE(at);
    out.push([latin1(data.subarray(at + 4, at + 8)), data.subarray(at + 8, at + 8 + length)]);
    at += 12 + length;
  }
  return out;
}

/** A WebP's chunks, as type and data. */
function webpChunks(data: Uint8Array): [type: string, data: Uint8Array][] {
  const out: [string, Uint8Array][] = [];
  for (let at = 12; at < data.length; ) {
    const size = Buffer.from(data).readUInt32LE(at + 4);
    out.push([latin1(data.subarray(at, at + 4)), data.subarray(at + 8, at + 8 + size)]);
    at += 8 + size + (size % 2);
  }
  return out;
}

describe("a photo from a camera or phone, as JPEG", () => {
  const profile = fakeProfile("Display P3");
  const original = cameraJpeg({ marker: MARKER, orientation: 6, profile });

  it("loses every detail: EXIF, XMP, IPTC, comments, thumbnails, the picture index and everything after the picture", () => {
    expect(leaks(original).length).toBeGreaterThan(10);
    const result = cleaned(original);
    expect(result).toMatchObject({ status: "ok", mediaType: "image/jpeg", changed: true });
    expect(leaks(result.data)).toEqual([]);
  });

  it("keeps the picture and the colour profile byte for byte, and of EXIF only the orientation", () => {
    // The sample's own start and plain JFIF header, the orientation, the profile, then the sample's tables, frame and scan.
    const expected = join(JPEG_SAMPLE.subarray(0, JPEG_HEADER_BYTES), jpegOrientation(6), ...iccSegments(profile), JPEG_SAMPLE.subarray(JPEG_HEADER_BYTES));
    expect(hex(copyOf(original))).toBe(hex(expected));
  });

  it("keeps a profile split over several blocks, every block in order", () => {
    const large = fakeProfile("Wide Gamut", 150_000);
    const copy = copyOf(cameraJpeg({ marker: MARKER, profile: large, profileParts: 3 }));
    const blocks = jpegHead(copy).filter(([marker]) => marker === 0xe2);
    expect(blocks.map(([, segment]) => segment)).toEqual(iccSegments(large, 50_000).map(hex));
    expect(blocks).toHaveLength(3);
  });

  it("drops a profile block that comes after the first scan, which a browser does not read", () => {
    const body = JPEG_SAMPLE.subarray(0, JPEG_SAMPLE.length - 2);
    const late = join(body, iccSegments(profile)[0], [0xff, 0xd9]);
    expect(same(copyOf(late), JPEG_SAMPLE)).toBe(true);
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("carries orientation %i, in both byte orders, in a block that holds nothing else", (orientation) => {
    for (const littleEndian of [true, false]) {
      const copy = copyOf(jpegWith(exifSegment({ orientation, text: MARKER, littleEndian })));
      expect(latin1(copy)).not.toContain(MARKER);
      expect(hex(copy)).toBe(hex(sampleTurned(orientation)));
    }
  });

  it.each([0, 1, 9, 255])("carries nothing for orientation %i, which is upright or not a real value", (orientation) => {
    expect(same(copyOf(jpegWith(exifSegment({ orientation, text: MARKER }))), JPEG_SAMPLE)).toBe(true);
  });

  it("reads the orientation as a browser does: a SHORT only, from the first EXIF block", () => {
    // A LONG is shown upright by Chrome and Firefox, so the clean copy carries nothing; the model's copy does read it.
    const long = jpegWith(exifSegment({ orientation: 6, text: MARKER, asLong: true }));
    expect(same(copyOf(long), JPEG_SAMPLE)).toBe(true);
    expect(modelCopy(long).length).toBe(JPEG_SAMPLE.length + 36);
    // The first EXIF block is the one read, even when it holds no orientation.
    const second = jpegWith(exifSegment({ text: MARKER }), exifSegment({ orientation: 6, text: MARKER }));
    expect(same(copyOf(second), JPEG_SAMPLE)).toBe(true);
    // A first block whose value is upright wins over a later one.
    expect(same(copyOf(jpegWith(exifSegment({ orientation: 1, text: MARKER }), exifSegment({ orientation: 6, text: MARKER }))), JPEG_SAMPLE)).toBe(true);
    // After "Exif\0" the byte that follows can be anything.
    const padded = jpegWith(jpegSegment(0xe1, join("Exif\0\x01", cameraTiff({ marker: MARKER, orientation: 8 }))));
    expect(hex(copyOf(padded))).toBe(hex(sampleTurned(8)));
  });

  it("reads the orientation and the JFIF header wherever they sit before the first scan", () => {
    // After the frame and the Huffman tables, where the model's copy no longer looks.
    const bare = jpegWithHeader();
    const at = Buffer.from(bare).indexOf(Buffer.from([0xff, 0xdb]));
    expect(at).toBeGreaterThan(Buffer.from(bare).indexOf(Buffer.from([0xff, 0xc0])));
    const scattered = join(bare.subarray(0, at), jpegSegment(0xe0, "JFIF\0\x01\x02\x01\0\x48\0\x48\0\0"), exifSegment({ orientation: 3, text: MARKER }), bare.subarray(at));
    // Written at the start, before every kept block.
    expect(hex(copyOf(scattered))).toBe(hex(sampleTurned(3)));
  });

  it("writes a JFIF header only for a block a decoder takes for one: at least 14 bytes", () => {
    const short = jpegWithHeader(jpegSegment(0xe0, `JFIF\0${MARKER}`.slice(0, 9)));
    expect(latin1(copyOf(short))).not.toContain("JFIF");
    const thumbnail = jpegWithHeader(jpegSegment(0xe0, join("JFIF\0", [1, 2, 0, 0, 72, 0, 72, 2, 2], "THUMBNAIL".padEnd(12, "!"))));
    expect(same(copyOf(thumbnail), JPEG_SAMPLE)).toBe(true);
  });

  it("carries the colour transform of the last Adobe block, padded or not, as a decoder reads it", () => {
    const adobe = (transform: number, filler = "\0d\x80\0\0\0", tail = "") => jpegSegment(0xee, join("Adobe", filler, [transform], tail));
    const fixed = (transform: number) => join([0xff, 0xee, 0, 14], "Adobe", [0, 100, 0, 0, 0, 0, transform]);
    expect(same(copyOf(jpegWithAfterHeader(adobe(2, "MARKER"))), jpegWithAfterHeader(fixed(2)))).toBe(true);
    // Padded: a decoder still reads it, so the copy carries it.
    expect(same(copyOf(jpegWithAfterHeader(adobe(1, undefined, MARKER))), jpegWithAfterHeader(fixed(1)))).toBe(true);
    // Two: the last one's transform, written where it was.
    expect(same(copyOf(jpegWithAfterHeader(adobe(1), adobe(2))), jpegWithAfterHeader(fixed(2)))).toBe(true);
  });
});

describe("a picture as PNG", () => {
  const profile = fakeProfile("Display P3");
  const original = cameraPng({ marker: MARKER, orientation: 6, profile });

  it("loses text, XMP, the time, EXIF, the density and private chunks", () => {
    expect(leaks(original).length).toBeGreaterThan(5);
    const result = cleaned(original);
    expect(result).toMatchObject({ status: "ok", mediaType: "image/png", changed: true });
    expect(leaks(result.data)).toEqual([]);
    const types = pngChunks(result.data).map(([type]) => type);
    expect(types).toEqual(["IHDR", "iCCP", "cHRM", "eXIf", "IDAT", "IEND"]);
  });

  it("keeps the colour profile and primaries byte for byte, and of EXIF only the orientation, in its place", () => {
    const chunks = pngChunks(original);
    const kept = (type: string) => pngChunk(type, chunks.find(([name]) => name === type)![1]);
    const expected = makePng({ extra: [kept("iCCP"), kept("cHRM"), pngOrientation(6)] });
    expect(hex(copyOf(original))).toBe(hex(expected));
  });

  it("keeps an EXIF block that follows the pixel data after it", () => {
    const end = PNG_SAMPLE.length - 12;
    const late = join(PNG_SAMPLE.subarray(0, end), pngChunk("eXIf", cameraTiff({ marker: MARKER, orientation: 5 })), PNG_SAMPLE.subarray(end));
    expect(hex(copyOf(late))).toBe(hex(join(PNG_SAMPLE.subarray(0, end), pngOrientation(5), PNG_SAMPLE.subarray(end))));
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("carries orientation %i in a minimal EXIF chunk, in both byte orders", (orientation) => {
    for (const littleEndian of [true, false]) {
      const copy = copyOf(makePng({ extra: [pngChunk("eXIf", cameraTiff({ marker: MARKER, orientation, littleEndian }))] }));
      expect(hex(copy)).toBe(hex(makePng({ extra: [pngOrientation(orientation)] })));
    }
  });

  it("carries nothing from an EXIF chunk without an orientation, and reads only the first EXIF chunk", () => {
    expect(same(copyOf(makePng({ extra: [pngChunk("eXIf", cameraTiff({ marker: MARKER }))] })), PNG_SAMPLE)).toBe(true);
    const two = makePng({ extra: [pngChunk("eXIf", cameraTiff({ marker: MARKER })), pngChunk("eXIf", cameraTiff({ marker: MARKER, orientation: 6 }))] });
    expect(same(copyOf(two), PNG_SAMPLE)).toBe(true);
  });

  it("keeps an HDR screen's light levels, each colour chunk once and only before the pixels", () => {
    const light = [pngChunk("mDCV", new Uint8Array(24).fill(1)), pngChunk("cLLI", new Uint8Array(8).fill(2))];
    const withLight = makePng({ extra: light });
    expect(same(copyOf(withLight), withLight)).toBe(true);
    expect(same(copyOf(makePng({ extra: [...light, pngChunk("cLLI", MARKER.slice(0, 8))] })), withLight)).toBe(true);
    const end = PNG_SAMPLE.length - 12;
    expect(same(copyOf(join(PNG_SAMPLE.subarray(0, end), pngChunk("iCCP", "late\0\0xx"), PNG_SAMPLE.subarray(end))), PNG_SAMPLE)).toBe(true);
  });

  it.each([
    ["primaries of 31 bytes", pngChunk("cHRM", new Uint8Array(31))],
    ["light levels of 9 bytes", pngChunk("cLLI", new Uint8Array(9))],
    ["display colours of 23 bytes", pngChunk("mDCV", new Uint8Array(23))],
    ["a profile with no name", pngChunk("iCCP", "\0\0profile")],
    ["a profile with no end to its name", pngChunk("iCCP", "x".repeat(90))],
    ["a profile compressed another way", pngChunk("iCCP", "name\0\x01data")],
    ["an animation control of 9 bytes", pngChunk("acTL", new Uint8Array(9))],
  ])("refuses a file with a malformed kept chunk: %s", (_name, chunk) => {
    expect(cleanStoredImage(makePng({ extra: [chunk] })).status).toBe("not_an_image");
  });

  it("keeps every frame of an animated PNG", () => {
    const animated = makeAnimatedPng({ frames: 3 });
    expect(same(copyOf(animated), animated)).toBe(true);
    const withText = makeAnimatedPng({ frames: 3, extra: [pngChunk("tEXt", `Comment\0${MARKER}`)] });
    const copy = copyOf(withText);
    expect(same(copy, animated)).toBe(true);
    expect(pngChunks(copy).map(([type]) => type)).toEqual(["IHDR", "acTL", "fcTL", "IDAT", "fcTL", "fdAT", "fcTL", "fdAT", "IEND"]);
  });
});

describe("a picture as WebP", () => {
  const profile = fakeProfile("Display P3");
  const original = cameraWebp({ marker: MARKER, orientation: 6, profile });

  it("loses EXIF, XMP, unknown chunks and whatever follows the file, and keeps the profile and the orientation", () => {
    expect(leaks(original).length).toBeGreaterThan(5);
    const result = cleaned(original);
    expect(result).toMatchObject({ status: "ok", mediaType: "image/webp", changed: true });
    expect(leaks(result.data)).toEqual([]);
    const expected = webpFile(webpExtendedHeader(0x20 | 0x08, 16, 8), webpChunk("ICCP", profile), WEBP_SAMPLE.subarray(12), webpOrientation(6));
    expect(hex(result.data)).toBe(hex(expected));
    expect(Buffer.from(result.data).readUInt32LE(4)).toBe(result.data.length - 8);
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("carries orientation %i in a minimal EXIF chunk after the picture, in both byte orders", (orientation) => {
    for (const littleEndian of [true, false]) {
      const withExif = webpFile(webpExtendedHeader(0x08, 16, 8), WEBP_SAMPLE.subarray(12), webpChunk("EXIF", cameraTiff({ marker: MARKER, orientation, littleEndian })));
      expect(hex(copyOf(withExif))).toBe(hex(webpFile(webpExtendedHeader(0x08, 16, 8), WEBP_SAMPLE.subarray(12), webpOrientation(orientation))));
    }
    // Upright: nothing is carried, and the header no longer announces EXIF.
    expect(hex(copyOf(webpFile(webpExtendedHeader(0x08, 16, 8), WEBP_SAMPLE.subarray(12), webpChunk("EXIF", cameraTiff({ marker: MARKER, orientation: 1 })))))).toBe(hex(makeExtendedWebp()));
  });

  it("announces the profile only when it keeps one, and EXIF only when it writes the orientation", () => {
    const flagsOf = (data: Uint8Array) => data[20];
    expect(flagsOf(copyOf(cameraWebp({ marker: MARKER, orientation: 1 })))).toBe(0x20);
    const noProfile = webpFile(webpExtendedHeader(0x08 | 0x04, 16, 8), WEBP_SAMPLE.subarray(12), webpChunk("EXIF", cameraTiff({ marker: MARKER, orientation: 7 })));
    expect(hex(copyOf(noProfile))).toBe(hex(webpFile(webpExtendedHeader(0x08, 16, 8), WEBP_SAMPLE.subarray(12), webpOrientation(7))));
  });

  it("keeps no profile and reads no EXIF that the header does not announce, as a decoder ignores them", () => {
    const unannounced = webpFile(webpExtendedHeader(0, 16, 8), webpChunk("ICCP", profile), WEBP_SAMPLE.subarray(12), webpChunk("EXIF", cameraTiff({ marker: MARKER, orientation: 6 })));
    expect(same(copyOf(unannounced), makeExtendedWebp())).toBe(true);
  });

  it("keeps every frame of an animated WebP, and nothing else inside them", () => {
    const animated = makeAnimatedWebp({ frames: 3 });
    expect(same(copyOf(animated), animated)).toBe(true);
    const hidden = makeAnimatedWebp({ frames: 3, inFrame: [webpChunk("EXIF", MARKER), webpChunk("XMP ", MARKER)], extra: [webpChunk("XMP ", MARKER)] });
    expect(same(copyOf(hidden), animated)).toBe(true);
  });

  it("finds a picture drawn again by the app's own pages already clean, so it is not written", () => {
    const redrawn = redrawnWebp();
    const result = cleaned(redrawn);
    expect(result.changed).toBe(false);
    expect(same(result.data, redrawn)).toBe(true);
    expect(webpChunks(result.data).map(([type]) => type)).toEqual(["VP8X", "ICCP", "VP8 "]);
  });

  it("is clean already when it carries nothing to leave out, in every format", () => {
    for (const sample of [JPEG_SAMPLE, PNG_SAMPLE, WEBP_SAMPLE, WEBP_LOSSLESS_SAMPLE, makeExtendedWebp(), makeAnimatedWebp(), makeAnimatedPng()]) {
      const result = cleaned(sample);
      expect(result.changed).toBe(false);
      expect(result.data).not.toBe(sample);
    }
  });
});

const SAMPLES: [name: string, bytes: Uint8Array][] = [
  ["camera JPEG", cameraJpeg({ marker: MARKER })],
  ["camera JPEG, profile in three blocks", cameraJpeg({ marker: MARKER, profile: fakeProfile("P3", 3000), profileParts: 3 })],
  ["camera PNG", cameraPng({ marker: MARKER })],
  ["camera WebP", cameraWebp({ marker: MARKER })],
  ["animated PNG", makeAnimatedPng({ frames: 3, extra: [pngChunk("tEXt", `a\0${MARKER}`)] })],
  ["animated WebP", makeAnimatedWebp({ frames: 3, inFrame: [webpChunk("EXIF", MARKER)] })],
  ["lossless WebP", WEBP_LOSSLESS_SAMPLE],
  ["redrawn WebP", redrawnWebp()],
];

describe("the check every clean copy passes before it is written", () => {
  it.each(SAMPLES)("%s: cleaning the clean copy again changes nothing", (_name, bytes) => {
    const copy = copyOf(bytes);
    const again = cleaned(copy);
    expect(again.changed).toBe(false);
    expect(same(again.data, copy)).toBe(true);
  });

  it.each(SAMPLES)("%s: the clean copy is never longer than the file", (_name, bytes) => {
    expect(copyOf(bytes).length).toBeLessThanOrEqual(bytes.length);
  });

  it.each(SAMPLES)("%s: the model is sent the same copy of the clean file as of the original", (_name, bytes) => {
    expect(hex(modelCopy(copyOf(bytes)))).toBe(hex(modelCopy(bytes)));
  });

  it("a WebP whose last chunk lacked its padding byte gains that byte and nothing more", () => {
    const odd = webpFile(webpChunk("VP8L", WEBP_LOSSLESS_SAMPLE.subarray(20, 47)));
    const unpadded = Uint8Array.from(odd.subarray(0, odd.length - 1));
    Buffer.from(unpadded.buffer).writeUInt32LE(unpadded.length - 8, 4);
    expect(copyOf(unpadded).length).toBe(unpadded.length + 1);
  });

  it("cleans a picture larger than any sent to a model", () => {
    const huge = join(PNG_SAMPLE.subarray(0, 8), pngHeaderChunk(30_000, 30_000), cameraPng({ marker: MARKER }).subarray(33));
    expect(checkImage(huge).status).toBe("too_many_pixels");
    const result = cleaned(huge);
    expect(leaks(result.data)).toEqual([]);
    const wide = webpFile(webpExtendedHeader(0x08, 40_000, 40_000), WEBP_SAMPLE.subarray(12), webpChunk("EXIF", cameraTiff({ marker: MARKER })));
    expect(checkImage(wide).status).toBe("too_many_pixels");
    expect(leaks(copyOf(wide))).toEqual([]);
  });

  it("passes the copy it built, and fails one that drops, moves or changes a part, or adds one", () => {
    const jpeg = cameraJpeg({ marker: MARKER });
    const copy = copyOf(jpeg);
    expect(verifyStoredCopy(jpeg, copy)).toBe(true);
    const at = (data: Uint8Array, marker: number, from = 0) => Buffer.from(data).indexOf(Buffer.from([0xff, marker]), from);
    const segment = (data: Uint8Array, start: number) => data.subarray(start, start + 2 + ((data[start + 2] << 8) | data[start + 3]));
    // Drop the first Huffman table.
    const huffman = at(copy, 0xc4);
    const table = segment(copy, huffman);
    expect(verifyStoredCopy(jpeg, join(copy.subarray(0, huffman), copy.subarray(huffman + table.length)))).toBe(false);
    // Move it after the next one.
    const next = segment(copy, huffman + table.length);
    expect(verifyStoredCopy(jpeg, join(copy.subarray(0, huffman), next, table, copy.subarray(huffman + table.length + next.length)))).toBe(false);
    // Change one byte of the compressed data.
    const changed = Uint8Array.from(copy);
    changed[copy.length - 4] ^= 0x01;
    expect(verifyStoredCopy(jpeg, changed)).toBe(false);
    // Drop the colour profile.
    const profile = at(copy, 0xe2);
    expect(verifyStoredCopy(jpeg, join(copy.subarray(0, profile), copy.subarray(profile + segment(copy, profile).length)))).toBe(false);
    // Add a block a clean copy never holds.
    expect(verifyStoredCopy(jpeg, join(copy.subarray(0, 2), jpegSegment(0xfe, "comment"), copy.subarray(2)))).toBe(false);
    // Cut off, or the original itself.
    expect(verifyStoredCopy(jpeg, copy.subarray(0, copy.length - 2))).toBe(false);
    expect(verifyStoredCopy(jpeg, jpeg)).toBe(false);
  });

  it("fails a PNG or WebP copy that loses a frame or moves one", () => {
    const png = makeAnimatedPng({ frames: 3 });
    const chunks = pngChunks(png).map(([type, data]) => pngChunk(type, data));
    expect(verifyStoredCopy(png, join(png.subarray(0, 8), ...chunks))).toBe(true);
    expect(verifyStoredCopy(png, join(png.subarray(0, 8), ...chunks.slice(0, 6), ...chunks.slice(8)))).toBe(false);
    expect(verifyStoredCopy(png, join(png.subarray(0, 8), ...chunks.slice(0, 4), chunks[6], chunks[7], chunks[4], chunks[5], chunks[8]))).toBe(false);

    const webp = makeAnimatedWebp({ frames: 3 });
    expect(verifyStoredCopy(webp, copyOf(webp))).toBe(true);
    expect(verifyStoredCopy(webp, makeAnimatedWebp({ frames: 2 }))).toBe(false);
  });

  it("does not write a copy that would be longer than the file: such a file is unverified, never changed", () => {
    // An EXIF block of 32 bytes that a browser reads an orientation from: the
    // fixed block written in its place is 36.
    const tiff = Buffer.from(orientationTiff(6)).subarray(0, 22);
    const tight = jpegWithHeader(jpegSegment(0xe1, join("Exif\0\0", tiff)));
    expect(cleanStoredImage(tight)).toEqual({ status: "unverified" });
  });
});

describe("a file that is not a whole image", () => {
  it.each(Object.entries(NOT_IMAGES))("%s is not an image, and nothing is built for it", (_name, bytes) => {
    expect(cleanStoredImage(bytes)).toEqual({ status: "not_an_image" });
  });

  it.each([
    ["camera JPEG", cameraJpeg({ marker: MARKER, trailing: false })],
    ["camera PNG", cameraPng({ marker: MARKER })],
    ["camera WebP", cameraWebp({ marker: MARKER, trailing: false })],
    ["animated PNG", makeAnimatedPng({ frames: 3 })],
    ["animated WebP", makeAnimatedWebp({ frames: 3 })],
    ["redrawn WebP", redrawnWebp()],
  ])("%s cut off at any point is not an image", (_name, bytes) => {
    // Every shorter file, from nothing up to one byte short.
    for (let length = 0; length < bytes.length; length++) {
      if (cleanStoredImage(bytes.subarray(0, length)).status === "ok") throw new Error(`cleaned when cut to ${length} of ${bytes.length} bytes`);
    }
  });

  it("never throws on damaged files, and never returns more than it was given plus a fixed margin", () => {
    let state = 0x5eed58;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    for (const [, input] of SAMPLES) {
      for (let round = 0; round < 1000; round++) {
        const damaged = Uint8Array.from(input);
        for (let changes = 1 + (random() % 3); changes > 0; changes--) damaged[random() % damaged.length] = random() & 0xff;
        const result = cleanStoredImage(damaged);
        if (result.status === "ok" && result.data.length > damaged.length + 64) throw new Error("the copy grew");
      }
    }
  });
});

describe("a 10 MB file built to make the walk expensive (threat 49)", () => {
  const MAX = 10 * 1024 * 1024;
  const fill = (unit: Uint8Array | number[], total: number) => {
    const count = Math.floor(total / unit.length);
    const out = new Uint8Array(count * unit.length);
    for (let index = 0; index < count; index++) out.set(unit, index * unit.length);
    return out;
  };
  const jpegBody = JPEG_SAMPLE.subarray(0, JPEG_SAMPLE.length - 2);
  const end = [0xff, 0xd9];
  // The start of a scan of the sample's one component.
  const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0];
  const restarts = [0xff, 0xd0, 0xff, 0xd1, 0xff, 0xd2, 0xff, 0xd3, 0xff, 0xd4, 0xff, 0xd5, 0xff, 0xd6, 0xff, 0xd7];
  const emptyAlpha = webpChunk("ALPH", "");
  const emptyIdat = pngChunk("IDAT");
  const pngStart = PNG_SAMPLE.subarray(0, PNG_SAMPLE.length - 12);

  /** `count` scaled from a file of MAX bytes to one of `size`. */
  const share = (count: number, size: number) => Math.round((count * size) / MAX);

  // Each file is built to `size` bytes, MAX here: an accepted one is also
  // built to a sixteenth of that, and timed against it.
  const FILES: [name: string, make: (size: number) => Uint8Array, expected: string][] = [
    // The four QA measured before the copy was written into one buffer.
    ["JPEG of 2.1 million minimal scans", (size) => join(jpegBody, fill([0xff, 0xda, 0, 2, 0x55], size - JPEG_SAMPLE.length), end), "not_an_image"],
    ["JPEG of 2.6 million four-byte segments", (size) => join(jpegBody, fill([0xff, 0xf0, 0, 2], size - JPEG_SAMPLE.length), end), "not_an_image"],
    ["JPEG of 2.6 million four-byte segments before its picture", (size) => join(JPEG_SAMPLE.subarray(0, 2), fill([0xff, 0xf0, 0, 2], size - JPEG_SAMPLE.length), JPEG_SAMPLE.subarray(2)), "not_an_image"],
    ["WebP of 1.3 million empty transparency chunks", (size) => webpFile(webpExtendedHeader(0x10, 16, 8), fill(emptyAlpha, size - 100), WEBP_SAMPLE.subarray(12)), "not_an_image"],
    // Accepted: the clean copy is built and checked.
    ["PNG, accepted: one pixel chunk of 10 MB", (size) => join(pngStart, pngChunk("IDAT", new Uint8Array(size - 1000)), pngChunk("IEND")), "ok"],
    ["PNG, accepted: 30 thousand empty pixel chunks each between two text chunks", (size) => join(pngStart, fill(join(emptyIdat, pngChunk("tEXt", "k\0v")), share(30_000, size) * 27), pngChunk("IDAT", new Uint8Array(share(9 * 1024 * 1024, size))), pngChunk("IEND")), "ok"],
    ["JPEG, accepted: one scan of 10 MB", (size) => join(jpegBody, scan, new Uint8Array(size - 1000), end), "ok"],
    // Scans made only of what the walk must stop at and step over: the
    // architect's and QA's most expensive valid files.
    ["JPEG, accepted: a scan of 10 MB of stuffed FF 00 bytes", (size) => join(jpegBody, scan, fill([0xff, 0x00], size - 1000), end), "ok"],
    ["JPEG, accepted: a scan of 10 MB of FF fill bytes", (size) => join(jpegBody, scan, new Uint8Array(size - 1000).fill(0xff), end), "ok"],
    ["JPEG, accepted: a scan of 10 MB of restart markers", (size) => join(jpegBody, scan, fill(restarts, size - 1000), end), "ok"],
    ["WebP, accepted: 20 thousand frames, each with a chunk to leave out", (size) => makeAnimatedWebp({ frames: share(20_000, size), inFrame: [webpChunk("EXIF", "x".repeat(400))] }), "ok"],
  ];

  const used = () => {
    const memory = process.memoryUsage();
    return memory.heapUsed + memory.arrayBuffers;
  };

  // Walks of a 10 MB file, again and again for each measurement, which a
  // busy machine stretched past the five seconds a test then had (USE-158). The checks
  // below bound the walk; the test's own limit is wall-clock time, so it is
  // set well beyond them.
  it.each(FILES)("%s: bounded memory and time", (_name, make, expected) => {
    const file = make(MAX);
    expect(file.length).toBeGreaterThan(8 * 1024 * 1024);
    const before = used();
    const result = cleanStoredImage(file);
    const grown = used() - before;
    expect(result.status).toBe(expected);
    // A refused file costs the one buffer the walk allocates; an accepted
    // one, the copy and the second walk's copy, which the check drops.
    expect(grown).toBeLessThan((expected === "ok" ? 3 : 2) * file.length);
    if (result.status === "ok") expect(result.data.length).toBeLessThanOrEqual(file.length + 1);

    // Time is this thread's CPU time, the least of the measurements after a
    // walk to warm up: a busy machine made the wall clock fail good walks
    // (USE-158). Measured on 19 December 2026: refused at most 8 ms; accepted
    // 6 to 346 ms on an idle machine and up to 701 ms on an efficiency core
    // under load, the most for the scan of fill bytes; a whole file 15 to 17
    // times its sixteenth.
    if (expected !== "ok") {
      // Given up at the limit on parts or sooner, whatever the file's size.
      const [ms] = leastCpuMs([() => cleanStoredImage(file)], 3);
      expect(ms).toBeLessThan(50);
      return;
    }
    // Walked to the end, at a cost that grows in step with the file: against
    // a sixteenth of it built the same way, timed in the same run, so a busy
    // machine slows both alike. A walk that grows with the square of the
    // size would take 256 times as long.
    const part = make(MAX / 16);
    expect(cleanStoredImage(part).status).toBe("ok");
    const [whole, sixteenth] = leastCpuMs([() => cleanStoredImage(file), () => cleanStoredImage(part)], 2);
    expect(whole / sixteenth).toBeLessThan(SIXTEENFOLD_LIMIT);
    expect(whole).toBeLessThan(2000);
  }, 60_000);

  it("refuses at the limit on parts, as the model's walk does", () => {
    const padded = (count: number) => cleanStoredImage(join(jpegBody, fill([0xff, 0xdd, 0, 4, 0, 0], count * 6), end)).status;
    expect(padded(IMAGE_LIMITS.maxParts + 10)).toBe("not_an_image");
    expect(padded(IMAGE_LIMITS.maxParts - 100)).toBe("ok");
  });
});
