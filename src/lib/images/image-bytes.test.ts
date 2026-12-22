import { describe, expect, it } from "vitest";

import { cpuMs } from "../../../../tests/cpu-time";
import { checkImage, IMAGE_LIMITS } from "./image-bytes";
import {
  exifSegment,
  JPEG_HEADER_BYTES,
  JPEG_SAMPLE,
  jpegSegment,
  jpegWith,
  jpegWithAfterHeader,
  jpegWithHeader,
  makeAnimatedWebp,
  makeExtendedWebp,
  makePng,
  NOT_IMAGES,
  PNG_SAMPLE,
  pngChunk,
  pngHeaderChunk,
  WEBP_LOSSLESS_SAMPLE,
  WEBP_SAMPLE,
  webpChunk,
  webpExtendedHeader,
  webpFile,
} from "@/lib/worker/enrichers/image-samples";

const SENTINEL = "PRIVATE-SENTINEL-51.5007N-0.1246W";
const latin1 = (data: Uint8Array) => Buffer.from(data).toString("latin1");
const join = (...parts: (Uint8Array | string | number[])[]) =>
  new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)))));
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** The copy of an image that must be accepted. */
function copyOf(bytes: Uint8Array): Uint8Array {
  const checked = checkImage(bytes);
  if (checked.status !== "ok") throw new Error(`refused: ${checked.status}`);
  return checked.data;
}
const statusOf = (bytes: Uint8Array) => checkImage(bytes).status;

const SAMPLES: [name: string, bytes: Uint8Array, mediaType: string][] = [
  ["JPEG", JPEG_SAMPLE, "image/jpeg"],
  ["PNG", PNG_SAMPLE, "image/png"],
  ["lossy WebP", WEBP_SAMPLE, "image/webp"],
  ["lossless WebP", WEBP_LOSSLESS_SAMPLE, "image/webp"],
];

describe("a real image", () => {
  it.each(SAMPLES)("%s is recognised from its bytes, with the size it declares", (_name, bytes, mediaType) => {
    expect(checkImage(bytes)).toMatchObject({ status: "ok", mediaType, width: 16, height: 8 });
  });

  it.each(SAMPLES)("%s with nothing to leave out comes back byte for byte, in memory of its own", (_name, bytes) => {
    const copy = copyOf(bytes);
    expect(same(copy, bytes)).toBe(true);
    expect(copy).not.toBe(bytes);
    expect(copy.buffer).not.toBe(bytes.buffer);
    // Changing the copy does not change the file that was read.
    const first = bytes[0];
    copy[0] ^= 0xff;
    expect(bytes[0]).toBe(first);
  });

  it("an animated WebP keeps its frames", () => {
    const animated = makeAnimatedWebp({ frames: 3 });
    expect(checkImage(animated)).toMatchObject({ status: "ok", mediaType: "image/webp", width: 16, height: 8 });
    expect(same(copyOf(animated), animated)).toBe(true);
  });
});

describe("something that is not an image", () => {
  it.each(Object.entries(NOT_IMAGES))("%s is refused", (_name, bytes) => {
    expect(statusOf(bytes)).toBe("not_an_image");
  });

  it.each([...SAMPLES, ["animated WebP", makeAnimatedWebp(), "image/webp"] as const])("a %s cut off at any point is refused", (_name, bytes) => {
    // Every shorter file, from nothing up to one byte short.
    for (let length = 0; length < bytes.length; length++) {
      if (statusOf(bytes.subarray(0, length)) !== "not_an_image") throw new Error(`accepted when cut to ${length} of ${bytes.length} bytes`);
    }
  });

  it("only the first bytes of each type, with nothing behind them, are refused", () => {
    expect(statusOf(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toBe("not_an_image");
    expect(statusOf(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("not_an_image");
    expect(statusOf(join("RIFF", [4, 0, 0, 0], "WEBP"))).toBe("not_an_image");
  });

  it("a page with an image inside it is refused: the type is decided by the first bytes", () => {
    expect(statusOf(join("<html><body>", PNG_SAMPLE, "</body></html>"))).toBe("not_an_image");
    expect(statusOf(join("\n", JPEG_SAMPLE))).toBe("not_an_image");
  });

  it("a PNG without pixel data, with a zero size, an impossible header or its header in the wrong place is refused", () => {
    const header = PNG_SAMPLE.subarray(8, 33);
    const signature = PNG_SAMPLE.subarray(0, 8);
    expect(statusOf(join(signature, header, pngChunk("IEND")))).toBe("not_an_image");
    const zeroWide = Uint8Array.from(PNG_SAMPLE);
    zeroWide.fill(0, 16, 20);
    expect(statusOf(zeroWide)).toBe("not_an_image");
    expect(statusOf(join(signature, pngChunk("tEXt", "a\0b"), PNG_SAMPLE.subarray(8)))).toBe("not_an_image");
    for (const [offset, value] of [[24, 3], [25, 5], [26, 1], [27, 1], [28, 2]]) {
      // Bit depth, colour type, compression, filter, interlacing.
      const odd = Uint8Array.from(PNG_SAMPLE);
      odd[offset] = value;
      expect(statusOf(odd)).toBe("not_an_image");
    }
  });

  it("a chunk or segment that claims to be longer than the file is refused", () => {
    const png = Uint8Array.from(PNG_SAMPLE);
    png.set([0x7f, 0xff, 0xff, 0xff], 33); // the length of the pixel chunk
    expect(statusOf(png)).toBe("not_an_image");

    const jpeg = Uint8Array.from(JPEG_SAMPLE);
    jpeg.set([0xff, 0xff], 4); // the length of the first segment
    expect(statusOf(jpeg)).toBe("not_an_image");

    const webp = Uint8Array.from(WEBP_SAMPLE);
    webp.set([0xff, 0xff, 0xff, 0x7f], 16); // the length of the picture chunk
    expect(statusOf(webp)).toBe("not_an_image");
  });

  it("a JPEG with no picture in it is refused", () => {
    expect(statusOf(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))).toBe("not_an_image");
    expect(statusOf(join([0xff, 0xd8], jpegSegment(0xfe, "only a comment"), [0xff, 0xd9]))).toBe("not_an_image");
  });

  it.each([0xc3, 0xc9, 0xca, 0xcf])("a JPEG coded in a way no browser reads (frame marker %i) is refused", (marker) => {
    const other = Uint8Array.from(JPEG_SAMPLE);
    const frame = Buffer.from(other).indexOf(Buffer.from([0xff, 0xc0]));
    other[frame + 1] = marker;
    expect(statusOf(other)).toBe("not_an_image");
  });

  it("a WebP container that holds no picture, or whose picture does not start like one, is refused", () => {
    expect(statusOf(webpFile(webpChunk("EXIF", "no picture here")))).toBe("not_an_image");
    expect(statusOf(webpFile(webpExtendedHeader(0, 16, 8), webpChunk("EXIF", "no picture here")))).toBe("not_an_image");
    expect(statusOf(webpFile(webpChunk("VP8 ", "not a lossy bitstream at all")))).toBe("not_an_image");
    expect(statusOf(webpFile(webpChunk("VP8L", "not a lossless bitstream")))).toBe("not_an_image");
    expect(statusOf(makeAnimatedWebp({ frames: 0 }))).toBe("not_an_image");
  });

  it("never throws on damaged files, and never returns more than it was given plus a fixed margin", () => {
    // A fixed sequence, so a failure can be repeated.
    let state = 0x2f6e2b1;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    const inputs = [
      ...SAMPLES.map(([, bytes]) => bytes),
      jpegWith(exifSegment({ orientation: 6, text: SENTINEL })),
      makeExtendedWebp({ flags: 0x0c }),
      makeAnimatedWebp({ inFrame: [webpChunk("EXIF", SENTINEL)] }),
      makePng({ extra: [pngChunk("gAMA", "\0\0\xb1\x8f"), pngChunk("tEXt", SENTINEL)] }),
    ];
    for (const input of inputs) {
      for (let round = 0; round < 3000; round++) {
        const damaged = Uint8Array.from(input);
        for (let changes = 1 + (random() % 3); changes > 0; changes--) damaged[random() % damaged.length] = random() & 0xff;
        const result = checkImage(damaged);
        if (result.status === "ok" && result.data.length > damaged.length + 64) throw new Error("the copy grew");
      }
    }
  });
});

describe("JPEG: what the copy holds", () => {
  it("EXIF, XMP, IPTC, the colour profile, the multi-picture index, comments and other application blocks are left out", () => {
    const withMetadata = jpegWith(
      exifSegment({ text: SENTINEL }),
      jpegSegment(0xe1, `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${SENTINEL}</x:xmpmeta>`),
      jpegSegment(0xed, `Photoshop 3.0\x008BIM${SENTINEL}`),
      jpegSegment(0xe2, `ICC_PROFILE\0\x01\x01${SENTINEL} profile description`),
      jpegSegment(0xe2, `MPF\0${SENTINEL}`),
      jpegSegment(0xec, `Ducky${SENTINEL}`),
      jpegSegment(0xfe, `comment ${SENTINEL}`),
    );
    expect(latin1(withMetadata)).toContain(SENTINEL);
    expect(same(copyOf(withMetadata), JPEG_SAMPLE)).toBe(true);
  });

  it("the same blocks placed between the tables, after the header, are left out too", () => {
    const tables = Buffer.from(JPEG_SAMPLE).indexOf(Buffer.from([0xff, 0xdb]));
    const scattered = join(JPEG_SAMPLE.subarray(0, tables), jpegSegment(0xe1, `Exif\0\0${SENTINEL}`), jpegSegment(0xfe, SENTINEL), JPEG_SAMPLE.subarray(tables));
    expect(same(copyOf(scattered), JPEG_SAMPLE)).toBe(true);
  });

  it("a thumbnail in the JFIF header, and a JFXX block that is nothing but a thumbnail, are left out", () => {
    // A header that conforms to the format and carries an 8 by 8 picture, the
    // way a cropped photo can carry the uncropped one.
    const thumbnail = `THUMB-${SENTINEL}`.repeat(8).slice(0, 8 * 8 * 3);
    const withThumbnails = jpegWithHeader(
      jpegSegment(0xe0, join("JFIF\0", [1, 2, 0, 0, 72, 0, 72, 8, 8], thumbnail)),
      jpegSegment(0xe0, join("JFXX\0", [0x10], `SECOND-${SENTINEL}`)),
    );
    const copy = copyOf(withThumbnails);
    expect(latin1(copy)).not.toContain("THUMB-");
    expect(latin1(copy)).not.toContain("SECOND-");
    // The header that is written is a fixed one; nothing of the file's own is in it.
    expect(same(copy, JPEG_SAMPLE)).toBe(true);
    expect(Buffer.from(copy.subarray(2, JPEG_HEADER_BYTES)).toString("hex")).toBe("ffe000104a46494600010100000100010000");
  });

  it("a file without a JFIF header is not given one", () => {
    const bare = jpegWithHeader();
    expect(same(copyOf(bare), bare)).toBe(true);
    expect(latin1(copyOf(jpegWithHeader(jpegSegment(0xe0, `JFXX\0\x10${SENTINEL}`))))).not.toContain("JF");
  });

  it.each([0x02, 0xbf, 0xc8, 0xdc, 0xde, 0xdf, 0xf0, 0xf7, 0xfd])("a segment with marker %i, which is not needed to decode, is left out with its payload", (marker) => {
    expect(same(copyOf(jpegWith(jpegSegment(marker, SENTINEL))), JPEG_SAMPLE)).toBe(true);
    expect(same(copyOf(jpegWithAfterHeader(jpegSegment(marker, SENTINEL))), JPEG_SAMPLE)).toBe(true);
  });

  it("of the Adobe block only the colour transform is carried over; a padded one is left out", () => {
    const adobe = (transform: number, filler = "\0d\x80\0\0\0") => jpegSegment(0xee, join("Adobe", filler, [transform]));
    for (const transform of [0, 1, 2]) {
      // Version and flags hold other values in the file; the copy has fixed ones.
      const copy = copyOf(jpegWithAfterHeader(adobe(transform, "MARKER")));
      expect(latin1(copy)).not.toContain("MARKER");
      expect(same(copy, jpegWithAfterHeader(join([0xff, 0xee, 0, 14], "Adobe", [0, 100, 0, 0, 0, 0, transform])))).toBe(true);
    }
    const padded = jpegWithAfterHeader(jpegSegment(0xee, join("Adobe", "\0d\0\0\0\0", [1], SENTINEL)));
    expect(same(copyOf(padded), JPEG_SAMPLE)).toBe(true);
    expect(same(copyOf(jpegWithAfterHeader(adobe(3))), JPEG_SAMPLE)).toBe(true);
    // A second one is not carried over.
    expect(same(copyOf(jpegWithAfterHeader(adobe(1), adobe(2))), copyOf(jpegWithAfterHeader(adobe(1))))).toBe(true);
  });

  it("a table, frame or scan segment with bytes beyond what its format defines refuses the file", () => {
    const sample = Buffer.from(JPEG_SAMPLE);
    for (const marker of [0xdb, 0xc4, 0xc0, 0xda]) {
      const at = sample.indexOf(Buffer.from([0xff, marker]));
      const length = sample.readUInt16BE(at + 2);
      const padded = join(sample.subarray(0, at + 2), [(length + 4) >> 8, (length + 4) & 0xff], sample.subarray(at + 4, at + 2 + length), "PAD!", sample.subarray(at + 2 + length));
      expect(statusOf(padded)).toBe("not_an_image");
    }
    expect(statusOf(jpegWithAfterHeader(jpegSegment(0xdd, "\0\x04PAD!")))).toBe("not_an_image");
    // A restart interval of the right length is kept.
    const withInterval = jpegWithAfterHeader(jpegSegment(0xdd, "\0\0"));
    expect(same(copyOf(withInterval), withInterval)).toBe(true);
  });

  it("whatever follows the end of the picture is dropped", () => {
    expect(same(copyOf(join(JPEG_SAMPLE, `<script>${SENTINEL}</script>`)), JPEG_SAMPLE)).toBe(true);
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("orientation %i is the one value carried over from EXIF, in a block that holds nothing else", (orientation) => {
    for (const littleEndian of [true, false]) {
      const copy = copyOf(jpegWith(exifSegment({ orientation, text: SENTINEL, littleEndian })));
      expect(latin1(copy)).not.toContain(SENTINEL);
      // The sample plus one 36-byte block after its 18-byte JFIF header.
      expect(copy.length).toBe(JPEG_SAMPLE.length + 36);
      const block = copy.subarray(20, 56);
      // Marker and length, "Exif", a TIFF header, one entry (tag 0x0112, one SHORT), no next directory.
      const expected = ["ffe10022", "457869660000", "4d4d002a00000008", "0001", "0112", "0003", "00000001", `000${orientation}0000`, "00000000"];
      expect(Buffer.from(block).toString("hex")).toBe(expected.join(""));
      expect(same(join(copy.subarray(0, 20), copy.subarray(56)), JPEG_SAMPLE)).toBe(true);
      // Checking the copy again changes nothing.
      expect(same(copyOf(copy), copy)).toBe(true);
    }
  });

  it("reads an orientation stored as a LONG as well", () => {
    for (const littleEndian of [true, false]) {
      const copy = copyOf(jpegWith(exifSegment({ orientation: 6, text: SENTINEL, littleEndian, asLong: true })));
      expect(same(copy, copyOf(jpegWith(exifSegment({ orientation: 6, text: SENTINEL }))))).toBe(true);
      expect(copy.length).toBe(JPEG_SAMPLE.length + 36);
    }
    expect(same(copyOf(jpegWith(exifSegment({ orientation: 0x10006, text: SENTINEL, asLong: true }))), JPEG_SAMPLE)).toBe(true);
  });

  it("the orientation block comes first when the file has no JFIF header", () => {
    const copy = copyOf(jpegWithHeader(exifSegment({ orientation: 6, text: SENTINEL })));
    expect(Buffer.from(copy.subarray(2, 12)).toString("hex")).toBe("ffe10022457869660000");
    expect(copy.length).toBe(JPEG_SAMPLE.length - 18 + 36);
  });

  it.each([0, 1, 9, 255])("orientation %i (upright, or not a real value) adds nothing", (orientation) => {
    expect(same(copyOf(jpegWith(exifSegment({ orientation, text: SENTINEL }))), JPEG_SAMPLE)).toBe(true);
  });

  it("an EXIF block that comes after the frame and tables is left out whole: its orientation is not read", () => {
    const tables = Buffer.from(JPEG_SAMPLE).indexOf(Buffer.from([0xff, 0xda]));
    const late = join(JPEG_SAMPLE.subarray(0, tables), exifSegment({ orientation: 6, text: SENTINEL }), JPEG_SAMPLE.subarray(tables));
    expect(same(copyOf(late), JPEG_SAMPLE)).toBe(true);
  });

  it("a damaged EXIF block is dropped without failing the image", () => {
    const damaged = jpegWith(jpegSegment(0xe1, "Exif\0\0II*\0\xff\xff\xff\x7f"), jpegSegment(0xe1, "Exif\0\0"), jpegSegment(0xe1, "Exif\0\0XX"));
    expect(same(copyOf(damaged), JPEG_SAMPLE)).toBe(true);
  });
});

describe("PNG: what the copy holds", () => {
  it("text, EXIF, the colour profile, time, density and unknown chunks are left out, as are trailing bytes", () => {
    const withMetadata = join(
      makePng({
        extra: [
          pngChunk("tEXt", `Comment\0${SENTINEL}`),
          pngChunk("iTXt", `XML:com.adobe.xmp\0\0\0\0\0${SENTINEL}`),
          pngChunk("zTXt", `Location\0\0${SENTINEL}`),
          pngChunk("eXIf", `II*\0${SENTINEL}`),
          pngChunk("iCCP", `${SENTINEL} profile name\0\0compressed profile`),
          pngChunk("tIME", "\x07\xea\x0c\x05\x09\x00\x00"),
          pngChunk("pHYs", "PHYSDATA!"),
          pngChunk("cHRM", "CHROMATICITIES-32-BYTES-OF-DATA!"),
          pngChunk("bKGD", "BKGD!!"),
          pngChunk("sBIT", "BIT"),
          pngChunk("prVt", SENTINEL),
        ],
      }),
      `<html>${SENTINEL}</html>`,
    );
    expect(latin1(withMetadata)).toContain(SENTINEL);
    expect(same(copyOf(withMetadata), PNG_SAMPLE)).toBe(true);
  });

  it("the gamma, sRGB and colour-coding values and transparency are kept, each once and at its defined length", () => {
    const look = [pngChunk("gAMA", "\0\0\xb1\x8f"), pngChunk("sRGB", "\0"), pngChunk("cICP", "\x01\x0d\0\x01"), pngChunk("tRNS", "\0\x10\0\x20\0\x30")];
    const withLook = makePng({ extra: look });
    expect(same(copyOf(withLook), withLook)).toBe(true);
    // A second of each is left out.
    expect(same(copyOf(makePng({ extra: [...look, pngChunk("gAMA", "LEAK"), pngChunk("cICP", "LEAK")] })), withLook)).toBe(true);
  });

  it.each([
    ["gamma of five bytes", pngChunk("gAMA", "\0\0\xb1\x8f!")],
    ["sRGB of two bytes", pngChunk("sRGB", "\0!")],
    ["sRGB with a value that does not exist", pngChunk("sRGB", "\x09")],
    ["colour coding of five bytes", pngChunk("cICP", "\x01\x0d\0\x01!")],
    ["transparency longer than one colour", pngChunk("tRNS", `\0\x10\0\x20\0\x30${SENTINEL}`)],
    ["a palette that is not whole colours", pngChunk("PLTE", "abcd")],
    ["a palette of more than 256 colours", pngChunk("PLTE", "abc".repeat(257))],
  ])("an over-long or malformed kept chunk refuses the file: %s", (_name, chunk) => {
    expect(statusOf(makePng({ extra: [chunk] }))).toBe("not_an_image");
  });

  it("a chunk after the pixel data, other than more pixel data and the end, is left out", () => {
    const end = PNG_SAMPLE.length - 12;
    const late = join(PNG_SAMPLE.subarray(0, end), pngChunk("gAMA", "LATE"), pngChunk("tEXt", SENTINEL), PNG_SAMPLE.subarray(end));
    expect(same(copyOf(late), PNG_SAMPLE)).toBe(true);
  });
});

describe("WebP: what the copy holds", () => {
  it("EXIF, XMP, the colour profile and unknown chunks are left out, and the header no longer announces them", () => {
    const withMetadata = join(
      makeExtendedWebp({
        flags: 0x20 | 0x08 | 0x04,
        extra: [webpChunk("ICCP", `${SENTINEL} profile`), webpChunk("EXIF", `II*\0${SENTINEL}`), webpChunk("XMP ", `<x:xmpmeta>${SENTINEL}</x:xmpmeta>`), webpChunk("UNKN", SENTINEL)],
      }),
      SENTINEL,
    );
    expect(latin1(withMetadata)).toContain(SENTINEL);
    const copy = copyOf(withMetadata);
    expect(same(copy, makeExtendedWebp())).toBe(true);
    // The length the container states is the length it has.
    expect(Buffer.from(copy).readUInt32LE(4)).toBe(copy.length - 8);
  });

  it("of the extended header's flags only transparency and animation are kept, and its reserved bytes are cleared", () => {
    const header = makeExtendedWebp({ flags: 0xff });
    header.set([0x4c, 0x45, 0x4b], 21); // the three reserved bytes
    const copy = copyOf(header);
    expect(copy[20]).toBe(0x10 | 0x02);
    expect([copy[21], copy[22], copy[23]]).toEqual([0, 0, 0]);
  });

  it("a file in the simple layout is its one picture chunk: anything after it is left out", () => {
    const withTail = webpFile(WEBP_SAMPLE.subarray(12), webpChunk("EXIF", SENTINEL), webpChunk("VP8 ", SENTINEL));
    expect(same(copyOf(withTail), WEBP_SAMPLE)).toBe(true);
  });

  it("inside an animation frame only the picture data is kept: a chunk of any other name is left out", () => {
    const hidden = makeAnimatedWebp({
      frames: 3,
      inFrame: [webpChunk("EXIF", `II*\0${SENTINEL}`), webpChunk("XMP ", SENTINEL), webpChunk("ICCP", SENTINEL), webpChunk("JUNK", SENTINEL), webpChunk("VP8 ", `second ${SENTINEL}`)],
      extra: [webpChunk("EXIF", SENTINEL)],
    });
    expect(latin1(hidden)).toContain(SENTINEL);
    const copy = copyOf(hidden);
    expect(latin1(copy)).not.toContain(SENTINEL);
    expect(same(copy, makeAnimatedWebp({ frames: 3 }))).toBe(true);
    expect(Buffer.from(copy).readUInt32LE(4)).toBe(copy.length - 8);
  });

  it("a second picture, or a frame outside an animation, is left out", () => {
    const twice = makeExtendedWebp({ extra: [webpChunk("VP8 ", `second ${SENTINEL}`), webpChunk("ALPH", SENTINEL)] });
    expect(same(copyOf(twice), makeExtendedWebp())).toBe(true);
  });

  it("a last chunk that lacks its padding byte is given one", () => {
    const odd = webpFile(webpChunk("VP8L", WEBP_LOSSLESS_SAMPLE.subarray(20, 47)));
    const unpadded = odd.subarray(0, odd.length - 1);
    Buffer.from(unpadded.buffer, unpadded.byteOffset).writeUInt32LE(unpadded.length - 8, 4);
    const copy = copyOf(Uint8Array.from(unpadded));
    expect(copy.length).toBe(unpadded.length + 1);
    expect(copy.length % 2).toBe(0);
  });
});

describe("an image that declares more pixels than is sent to a model", () => {
  const png = (width: number, height: number) => join(PNG_SAMPLE.subarray(0, 8), pngHeaderChunk(width, height), PNG_SAMPLE.subarray(33));
  const jpeg = (width: number, height: number) => {
    const sized = Uint8Array.from(JPEG_SAMPLE);
    const frame = Buffer.from(sized).indexOf(Buffer.from([0xff, 0xc0]));
    Buffer.from(sized.buffer).writeUInt16BE(height, frame + 5);
    Buffer.from(sized.buffer).writeUInt16BE(width, frame + 7);
    return sized;
  };
  const webp = (width: number, height: number) => makeExtendedWebp({ width, height });

  it("has a side limit of 16 384 pixels and a limit of 120 million pixels", () => {
    expect(IMAGE_LIMITS.maxSide).toBe(16_384);
    expect(IMAGE_LIMITS.maxPixels).toBe(120_000_000);
  });

  it.each([
    ["a 48-megapixel photo", 8000, 6000, "ok"],
    ["a 64-megapixel photo", 9248, 6936, "ok"],
    ["a 108-megapixel photo", 12_000, 9000, "ok"],
    ["a scrolling screenshot 16 000 pixels long", 1290, 16_000, "ok"],
    ["a scrolling screenshot 20 000 pixels long", 1290, 20_000, "too_many_pixels"],
    ["a 200-megapixel photo", 16_320, 12_240, "too_many_pixels"],
  ])("%s: %i by %i is %s", (_name, width, height, expected) => {
    expect(statusOf(png(width, height))).toBe(expected);
    expect(statusOf(jpeg(width, height))).toBe(expected);
    expect(statusOf(webp(width, height))).toBe(expected);
  });

  it.each([
    ["PNG", png],
    ["WebP", webp],
  ])("%s: refused beyond the longest side or the pixel count, accepted at the limit", (_name, make) => {
    expect(statusOf(make(16_384, 8))).toBe("ok");
    expect(statusOf(make(16, 16_384))).toBe("ok");
    expect(statusOf(make(8000, 8000))).toBe("ok");
    expect(statusOf(make(16_384, 7324))).toBe("ok");
    expect(statusOf(make(10_954, 10_954))).toBe("ok");
    expect(statusOf(make(16_385, 8))).toBe("too_many_pixels");
    expect(statusOf(make(16, 16_385))).toBe("too_many_pixels");
    expect(statusOf(make(10_955, 10_955))).toBe("too_many_pixels");
    expect(statusOf(make(16_384, 16_384))).toBe("too_many_pixels");
    expect(statusOf(make(16_384, 7325))).toBe("too_many_pixels");
  });

  it("PNG and WebP: the largest size the format can declare is refused", () => {
    expect(statusOf(png(0x7fffffff, 0x7fffffff))).toBe("too_many_pixels");
    expect(statusOf(png(0xffffffff, 0xffffffff))).toBe("too_many_pixels");
    expect(statusOf(webp(0x1000000, 0x1000000))).toBe("too_many_pixels");
  });

  it("JPEG: refused beyond the limits, accepted at them", () => {
    expect(statusOf(jpeg(16_384, 7324))).toBe("ok");
    expect(statusOf(jpeg(8000, 8000))).toBe("ok");
    expect(statusOf(jpeg(16_385, 8))).toBe("too_many_pixels");
    expect(statusOf(jpeg(8, 16_385))).toBe("too_many_pixels");
    expect(statusOf(jpeg(65_535, 65_535))).toBe("too_many_pixels");
    expect(statusOf(jpeg(10_955, 10_955))).toBe("too_many_pixels");
    expect(statusOf(jpeg(16_384, 7325))).toBe("too_many_pixels");
  });

  it("a lossless WebP in the simple layout is measured from its own first bytes", () => {
    // 16 384 by 16 384 is the most this layout can declare.
    const huge = Uint8Array.from(WEBP_LOSSLESS_SAMPLE);
    huge.set([0xff, 0xff, 0xff, 0x0f], 21);
    expect(statusOf(huge)).toBe("too_many_pixels");
  });

  describe("inside an extended WebP", () => {
    /** A lossless picture chunk that declares the given size. */
    const picture = (width: number, height: number) => {
      const chunk = Uint8Array.from(WEBP_LOSSLESS_SAMPLE.subarray(12));
      const view = Buffer.from(chunk.buffer);
      const rest = view.readUInt32LE(9) >>> 28;
      view.writeUInt32LE((((width - 1) | ((height - 1) << 14) | (rest << 28)) >>> 0), 9);
      return chunk;
    };
    const still = (canvas: [number, number], inner: [number, number]) => webpFile(webpExtendedHeader(0, ...canvas), picture(...inner));

    it("a picture chunk may be as large as the canvas, and no larger", () => {
      expect(statusOf(still([100, 100], [100, 100]))).toBe("ok");
      expect(statusOf(still([100, 100], [16, 8]))).toBe("ok");
      expect(statusOf(still([100, 100], [16_383, 16_383]))).toBe("not_an_image");
      expect(statusOf(still([100, 100], [101, 100]))).toBe("not_an_image");
      expect(statusOf(still([100, 100], [100, 101]))).toBe("not_an_image");
      // A lossy picture chunk is held to the same rule.
      expect(statusOf(makeExtendedWebp({ width: 15, height: 8 }))).toBe("not_an_image");
      expect(statusOf(makeExtendedWebp({ width: 16, height: 7 }))).toBe("not_an_image");
    });

    it("an animation frame lies inside the canvas, and its picture inside the frame", () => {
      expect(statusOf(makeAnimatedWebp({ frameSize: [16, 8] }))).toBe("ok");
      expect(statusOf(makeAnimatedWebp({ frameSize: [16, 8], picture: picture(8, 8) }))).toBe("ok");
      // A frame that declares a huge size, or one that sticks out of the canvas.
      expect(statusOf(makeAnimatedWebp({ frameSize: [16_000, 16_000], picture: picture(16_000, 16_000) }))).toBe("not_an_image");
      expect(statusOf(makeAnimatedWebp({ frameSize: [17, 8] }))).toBe("not_an_image");
      expect(statusOf(makeAnimatedWebp({ frameSize: [16, 9] }))).toBe("not_an_image");
      expect(statusOf(makeAnimatedWebp({ frameSize: [16, 8], frameAt: [2, 0] }))).toBe("not_an_image");
      expect(statusOf(makeAnimatedWebp({ frameSize: [16, 8], frameAt: [0, 2] }))).toBe("not_an_image");
      // A frame of an honest size around a picture that declares a huge one.
      expect(statusOf(makeAnimatedWebp({ frameSize: [16, 8], picture: picture(16_383, 16_383) }))).toBe("not_an_image");
      expect(statusOf(makeAnimatedWebp({ frameSize: [8, 8], picture: picture(16, 8) }))).toBe("not_an_image");
    });
  });

  it("the copy is not built for a refused size: nothing but the status comes back", () => {
    expect(checkImage(png(20_000, 20_000))).toEqual({ status: "too_many_pixels" });
  });
});

describe("a 10 MB file built to make the walk expensive", () => {
  const MAX = 10 * 1024 * 1024;
  /** `unit` repeated to fill `total` bytes. */
  const fill = (unit: Uint8Array | number[], total: number) => {
    const count = Math.floor(total / unit.length);
    const out = new Uint8Array(count * unit.length);
    for (let index = 0; index < count; index++) out.set(unit, index * unit.length);
    return out;
  };
  const jpegBody = JPEG_SAMPLE.subarray(0, JPEG_SAMPLE.length - 2); // without the end marker
  const pngStart = PNG_SAMPLE.subarray(0, PNG_SAMPLE.length - 12); // without the end chunk
  const end = [0xff, 0xd9];
  const emptyIdat = pngChunk("IDAT");
  const emptyAlpha = webpChunk("ALPH", "");
  const frame = makeAnimatedWebp({ frames: 1 }).subarray(12 + 18 + 14);

  // The four files QA measured at +459, +281, +286 and +102 MB before the copy
  // was written into one buffer, then files that stay under the part limit
  // and are accepted, then ones that switch between kept and dropped parts.
  const FILES: [name: string, make: () => Uint8Array, expected: string][] = [
    ["JPEG of 2.1 million minimal scans", () => join(jpegBody, fill([0xff, 0xda, 0, 2, 0x55], MAX - JPEG_SAMPLE.length), end), "not_an_image"],
    ["JPEG of 2.6 million four-byte segments", () => join(jpegBody, fill([0xff, 0xf0, 0, 2], MAX - JPEG_SAMPLE.length), end), "not_an_image"],
    ["JPEG of 2.6 million four-byte segments before its picture", () => join(JPEG_SAMPLE.subarray(0, 2), fill([0xff, 0xf0, 0, 2], MAX - JPEG_SAMPLE.length), JPEG_SAMPLE.subarray(2)), "not_an_image"],
    ["WebP of 1.3 million empty transparency chunks", () => webpFile(webpExtendedHeader(0x10, 16, 8), fill(emptyAlpha, MAX - 100), WEBP_SAMPLE.subarray(12)), "not_an_image"],
    ["PNG of 873 thousand empty pixel chunks", () => join(pngStart, fill(emptyIdat, MAX - PNG_SAMPLE.length), pngChunk("IEND")), "not_an_image"],
    ["JPEG of 950 thousand well-formed scans", () => join(jpegBody, fill([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x55], MAX - JPEG_SAMPLE.length), end), "not_an_image"],
    ["WebP of 140 thousand animation frames", () => webpFile(webpExtendedHeader(0x02, 16, 8), webpChunk("ANIM", "\0\0\0\0\0\0"), fill(frame, MAX - 100)), "not_an_image"],
    ["JPEG, accepted: 60 thousand kept segments and one scan of nothing but stuffed bytes", () => join(jpegBody, fill([0xff, 0xdd, 0, 4, 0, 0], 60_000 * 6), [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0], fill([0xff, 0x00], MAX - 400_000), end), "ok"],
    ["JPEG, accepted: 30 thousand dropped segments each between two kept ones", () => join(jpegBody, fill([0xff, 0xdd, 0, 4, 0, 0, 0xff, 0xfe, 0, 4, 0x4c, 0x4b], 30_000 * 12), [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0], new Uint8Array(MAX - 400_000), end), "ok"],
    ["PNG, accepted: 60 thousand empty pixel chunks and one of 9 MB", () => join(pngStart, fill(emptyIdat, 60_000 * 12), pngChunk("IDAT", new Uint8Array(9 * 1024 * 1024)), pngChunk("IEND")), "ok"],
    ["PNG, accepted: 30 thousand text chunks each between two pixel chunks", () => join(pngStart, fill(join(emptyIdat, pngChunk("tEXt", "k\0v")), 30_000 * 27), pngChunk("IDAT", new Uint8Array(9 * 1024 * 1024)), pngChunk("IEND")), "ok"],
    ["WebP, accepted: one picture chunk of 10 MB", () => webpFile(webpChunk("VP8 ", join(WEBP_SAMPLE.subarray(20), new Uint8Array(MAX - 100)))), "ok"],
    ["WebP, accepted: 20 thousand frames, each with a chunk to leave out", () => makeAnimatedWebp({ frames: 20_000, inFrame: [webpChunk("EXIF", "x".repeat(400))] }), "ok"],
  ];

  const used = () => {
    const memory = process.memoryUsage();
    return memory.heapUsed + memory.arrayBuffers;
  };

  // Building a 10 MB file and walking it twice, which a busy machine
  // stretches past the usual limit of five seconds (USE-158). The walk is
  // bounded below in CPU time; the test's own limit is set well beyond it.
  it.each(FILES)("%s: bounded memory and time", (_name, make, expected) => {
    const file = make();
    expect(file.length).toBeGreaterThan(8 * 1024 * 1024);
    expect(file.length).toBeLessThanOrEqual(MAX + 64);

    const before = used();
    const result = checkImage(file);
    const grown = used() - before;

    expect(result.status).toBe(expected);
    // One buffer the size of the file, and small change. Before the fix these
    // files took 10 to 46 times their own size.
    expect(grown).toBeLessThan(2 * file.length);
    // This thread's CPU time for a walk: a busy machine stretches the wall
    // clock, not this (USE-158). Measured at most 159 ms on an efficiency
    // core under load, 19 December 2026; a cost for each part that grows with
    // the parts before it took over 2,000 ms on some files.
    expect(cpuMs(() => checkImage(file))).toBeLessThan(1000);
    if (result.status === "ok") expect(result.data.length).toBeLessThanOrEqual(file.length + 64);
  }, 60_000);

  it("refuses at the limit on parts, and accepts one part fewer", () => {
    const padded = (count: number) => statusOf(join(jpegBody, fill([0xff, 0xdd, 0, 4, 0, 0], count * 6), end));
    // The sample has a handful of segments of its own, so the turn comes a
    // little before the limit: accepted up to it, refused from there on.
    const statuses = Array.from({ length: 40 }, (_, index) => padded(IMAGE_LIMITS.maxParts - 39 + index));
    const turn = statuses.indexOf("not_an_image");
    expect(turn).toBeGreaterThan(0);
    expect(statuses.slice(0, turn).every((status) => status === "ok")).toBe(true);
    expect(statuses.slice(turn).every((status) => status === "not_an_image")).toBe(true);
  });
});
