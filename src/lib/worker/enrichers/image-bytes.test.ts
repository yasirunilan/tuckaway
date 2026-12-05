import { describe, expect, it } from "vitest";

import { checkImage } from "./image-bytes";
import {
  exifSegment,
  JPEG_SAMPLE,
  jpegSegment,
  jpegWith,
  makeExtendedWebp,
  makePng,
  NOT_IMAGES,
  PNG_SAMPLE,
  pngChunk,
  WEBP_LOSSLESS_SAMPLE,
  WEBP_SAMPLE,
  webpChunk,
} from "./image-samples";

const SENTINEL = "PRIVATE-SENTINEL-51.5007N-0.1246W";
const latin1 = (data: Uint8Array) => Buffer.from(data).toString("latin1");
const join = (...parts: (Uint8Array | string)[]) =>
  new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)))));

const SAMPLES: [name: string, bytes: Uint8Array, mediaType: string][] = [
  ["JPEG", JPEG_SAMPLE, "image/jpeg"],
  ["PNG", PNG_SAMPLE, "image/png"],
  ["lossy WebP", WEBP_SAMPLE, "image/webp"],
  ["lossless WebP", WEBP_LOSSLESS_SAMPLE, "image/webp"],
];

describe("a real image", () => {
  it.each(SAMPLES)("%s is recognised from its bytes", (_name, bytes, mediaType) => {
    expect(checkImage(bytes)?.mediaType).toBe(mediaType);
  });

  it.each(SAMPLES)("%s with no metadata comes back byte for byte, as a new array", (_name, bytes) => {
    const checked = checkImage(bytes)!;
    expect(Buffer.from(checked.data).equals(Buffer.from(bytes))).toBe(true);
    expect(checked.data).not.toBe(bytes);
    expect(checked.data.buffer).not.toBe(bytes.buffer);
  });
});

describe("something that is not an image", () => {
  it.each(Object.entries(NOT_IMAGES))("%s is refused", (_name, bytes) => {
    expect(checkImage(bytes)).toBeNull();
  });

  it.each(SAMPLES)("a %s cut off at any point is refused", (_name, bytes) => {
    // Every shorter file, from nothing up to one byte short.
    for (let length = 0; length < bytes.length; length++) {
      if (checkImage(bytes.subarray(0, length)) !== null) throw new Error(`accepted when cut to ${length} of ${bytes.length} bytes`);
    }
  });

  it("only the first bytes of each type, with nothing behind them, are refused", () => {
    expect(checkImage(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0))).toBeNull();
    expect(checkImage(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBeNull();
    expect(checkImage(join("RIFF", Uint8Array.of(4, 0, 0, 0), "WEBP"))).toBeNull();
  });

  it("a page with an image inside it is refused: the type is decided by the first bytes", () => {
    expect(checkImage(join("<html><body>", PNG_SAMPLE, "</body></html>"))).toBeNull();
    expect(checkImage(join("\n", JPEG_SAMPLE))).toBeNull();
  });

  it("a PNG without pixel data, with a zero size or with its header in the wrong place is refused", () => {
    const header = PNG_SAMPLE.subarray(8, 33);
    const signature = PNG_SAMPLE.subarray(0, 8);
    expect(checkImage(join(signature, header, pngChunk("IEND")))).toBeNull();
    const zeroWide = Uint8Array.from(PNG_SAMPLE);
    zeroWide.fill(0, 16, 20);
    expect(checkImage(zeroWide)).toBeNull();
    expect(checkImage(join(signature, pngChunk("tEXt", "a\0b"), PNG_SAMPLE.subarray(8)))).toBeNull();
  });

  it("a chunk or segment that claims to be longer than the file is refused", () => {
    const png = Uint8Array.from(PNG_SAMPLE);
    png.set([0x7f, 0xff, 0xff, 0xff], 33); // the length of the pixel chunk
    expect(checkImage(png)).toBeNull();

    const jpeg = Uint8Array.from(JPEG_SAMPLE);
    jpeg.set([0xff, 0xff], 4); // the length of the first segment
    expect(checkImage(jpeg)).toBeNull();

    const webp = Uint8Array.from(WEBP_SAMPLE);
    webp.set([0xff, 0xff, 0xff, 0x7f], 16); // the length of the picture chunk
    expect(checkImage(webp)).toBeNull();
  });

  it("a JPEG with no picture in it is refused", () => {
    expect(checkImage(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))).toBeNull();
    expect(checkImage(join(Uint8Array.of(0xff, 0xd8), jpegSegment(0xfe, "only a comment"), Uint8Array.of(0xff, 0xd9)))).toBeNull();
  });

  it("a WebP container that holds no picture is refused", () => {
    const body = join("WEBP", webpChunk("EXIF", "no picture here"));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    expect(checkImage(join("RIFF", size, body))).toBeNull();
  });

  it("never throws on damaged files, whatever byte is changed", () => {
    // A fixed sequence, so a failure can be repeated.
    let state = 0x2f6e2b1;
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state;
    };
    const inputs = [...SAMPLES.map(([, bytes]) => bytes), jpegWith(exifSegment({ orientation: 6, text: SENTINEL })), makeExtendedWebp({ flags: 0x0c })];
    for (const input of inputs) {
      for (let round = 0; round < 3000; round++) {
        const damaged = Uint8Array.from(input);
        for (let changes = 1 + (random() % 3); changes > 0; changes--) damaged[random() % damaged.length] = random() & 0xff;
        const result = checkImage(damaged);
        if (result !== null && !["image/jpeg", "image/png", "image/webp"].includes(result.mediaType)) throw new Error("unexpected type");
      }
    }
  });
});

describe("metadata is left out of the copy", () => {
  it("JPEG: EXIF, XMP, IPTC, comments and other application blocks are gone, and the picture is unchanged", () => {
    const withMetadata = jpegWith(
      exifSegment({ text: SENTINEL }),
      jpegSegment(0xe1, `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${SENTINEL}</x:xmpmeta>`),
      jpegSegment(0xed, `Photoshop 3.0\x008BIM${SENTINEL}`),
      jpegSegment(0xe2, `MPF\0${SENTINEL}`),
      jpegSegment(0xec, `Ducky${SENTINEL}`),
      jpegSegment(0xfe, `comment ${SENTINEL}`),
    );
    expect(latin1(withMetadata)).toContain(SENTINEL);
    const checked = checkImage(withMetadata)!;
    expect(checked.mediaType).toBe("image/jpeg");
    expect(latin1(checked.data)).not.toContain(SENTINEL);
    expect(Buffer.from(checked.data).equals(Buffer.from(JPEG_SAMPLE))).toBe(true);
  });

  it("JPEG: a colour profile and the Adobe colour block are kept, because the picture needs them", () => {
    const withColour = jpegWith(jpegSegment(0xe2, "ICC_PROFILE\0\x01\x01profile"), jpegSegment(0xee, "Adobe\0d\0\0\0\0\0\x01"));
    expect(Buffer.from(checkImage(withColour)!.data).equals(Buffer.from(withColour))).toBe(true);
  });

  it("JPEG: whatever follows the end of the picture is dropped", () => {
    const checked = checkImage(join(JPEG_SAMPLE, `<script>${SENTINEL}</script>`))!;
    expect(Buffer.from(checked.data).equals(Buffer.from(JPEG_SAMPLE))).toBe(true);
  });

  it.each([2, 3, 4, 5, 6, 7, 8])("JPEG: orientation %i is the one value carried over, in a block that holds nothing else", (orientation) => {
    for (const littleEndian of [true, false]) {
      const checked = checkImage(jpegWith(exifSegment({ orientation, text: SENTINEL, littleEndian })))!;
      expect(latin1(checked.data)).not.toContain(SENTINEL);
      // The sample plus one 36-byte block after its 18-byte JFIF header.
      expect(checked.data.length).toBe(JPEG_SAMPLE.length + 36);
      const block = checked.data.subarray(20, 56);
      // Marker and length, "Exif", a TIFF header, one entry (tag 0x0112, one SHORT), no next directory.
      const expected = ["ffe10022", "457869660000", "4d4d002a00000008", "0001", "0112", "0003", "00000001", `000${orientation}0000`, "00000000"];
      expect(Buffer.from(block).toString("hex")).toBe(expected.join(""));
      expect(Buffer.from(join(checked.data.subarray(0, 20), checked.data.subarray(56))).equals(Buffer.from(JPEG_SAMPLE))).toBe(true);
      // Checking the copy again changes nothing.
      expect(Buffer.from(checkImage(checked.data)!.data).equals(Buffer.from(checked.data))).toBe(true);
    }
  });

  it.each([0, 1, 9, 255])("JPEG: orientation %i (upright, or not a real value) adds nothing", (orientation) => {
    const checked = checkImage(jpegWith(exifSegment({ orientation, text: SENTINEL })))!;
    expect(Buffer.from(checked.data).equals(Buffer.from(JPEG_SAMPLE))).toBe(true);
  });

  it("JPEG: a damaged EXIF block is dropped without failing the image", () => {
    const damaged = jpegWith(jpegSegment(0xe1, "Exif\0\0II*\0\xff\xff\xff\x7f"), jpegSegment(0xe1, "Exif\0\0"), jpegSegment(0xe1, "Exif\0\0XX"));
    expect(Buffer.from(checkImage(damaged)!.data).equals(Buffer.from(JPEG_SAMPLE))).toBe(true);
  });

  it("PNG: text, EXIF and time chunks, unknown chunks and trailing bytes are gone, and the picture is unchanged", () => {
    const withMetadata = join(
      makePng({
        extra: [
          pngChunk("tEXt", `Comment\0${SENTINEL}`),
          pngChunk("iTXt", `XML:com.adobe.xmp\0\0\0\0\0${SENTINEL}`),
          pngChunk("zTXt", `Location\0\0${SENTINEL}`),
          pngChunk("eXIf", `II*\0${SENTINEL}`),
          pngChunk("tIME", "\x07\xea\x0c\x05\x09\x00\x00"),
          pngChunk("prVt", SENTINEL),
        ],
      }),
      `<html>${SENTINEL}</html>`,
    );
    expect(latin1(withMetadata)).toContain(SENTINEL);
    const checked = checkImage(withMetadata)!;
    expect(checked.mediaType).toBe("image/png");
    expect(latin1(checked.data)).not.toContain(SENTINEL);
    expect(Buffer.from(checked.data).equals(Buffer.from(PNG_SAMPLE))).toBe(true);
  });

  it("PNG: chunks that change how the picture looks are kept", () => {
    const withLook = makePng({ extra: [pngChunk("gAMA", "\0\0\xb1\x8f"), pngChunk("pHYs", "\0\0\x0e\xc3\0\0\x0e\xc3\x01"), pngChunk("sRGB", "\0")] });
    expect(Buffer.from(checkImage(withLook)!.data).equals(Buffer.from(withLook))).toBe(true);
  });

  it("WebP: EXIF and XMP chunks are gone and the header no longer announces them", () => {
    const withMetadata = join(makeExtendedWebp({ flags: 0x0c, extra: [webpChunk("EXIF", `II*\0${SENTINEL}`), webpChunk("XMP ", `<x:xmpmeta>${SENTINEL}</x:xmpmeta>`), webpChunk("UNKN", SENTINEL)] }), SENTINEL);
    expect(latin1(withMetadata)).toContain(SENTINEL);
    const checked = checkImage(withMetadata)!;
    expect(checked.mediaType).toBe("image/webp");
    expect(latin1(checked.data)).not.toContain(SENTINEL);
    expect(Buffer.from(checked.data).equals(Buffer.from(makeExtendedWebp()))).toBe(true);
    // The length the container states is the length it has.
    expect(Buffer.from(checked.data).readUInt32LE(4)).toBe(checked.data.length - 8);
  });

  it("WebP: other header flags, such as transparency, are left alone", () => {
    const withAlphaFlag = makeExtendedWebp({ flags: 0x10 | 0x08 });
    expect(checkImage(withAlphaFlag)!.data[20]).toBe(0x10);
  });
});
