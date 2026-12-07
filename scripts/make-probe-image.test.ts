import { inflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { probeInput } from "@/lib/ai/probe";

import { drawProbeImage, probeScanlines } from "./make-probe-image.mjs";

// USE-52: the picture the settings probe sends is the one this script draws.
// Pixels are compared, not compressed bytes: another build of zlib may
// compress the same pixels differently.

/** The chunks of a PNG, in order. */
function chunks(png: Uint8Array) {
  const bytes = Buffer.from(png);
  const found: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    found.push({ type: bytes.toString("ascii", at + 4, at + 8), data: bytes.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return found;
}

describe("the probe's picture", () => {
  const sent = probeInput("image");
  if (sent.kind !== "image") throw new Error("the image probe is an image");

  it("is the script's drawing, pixel for pixel, with the same header and no other chunk", () => {
    const stored = chunks(sent.data);
    const drawn = chunks(drawProbeImage());
    expect(stored.map((chunk) => chunk.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(stored[0].data.equals(drawn[0].data)).toBe(true);
    expect(inflateSync(stored[1].data).equals(probeScanlines())).toBe(true);
  });

  it("is 240 by 128 pixels and holds the made-up word in ink, not only shapes", () => {
    const header = chunks(sent.data)[0].data;
    expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([240, 128]);
    const scanlines = probeScanlines();
    const ink = (x: number, y: number) => {
      const at = y * (1 + 240 * 3) + 1 + x * 3;
      return scanlines[at] === 32 && scanlines[at + 1] === 32 && scanlines[at + 2] === 32;
    };
    // The word is 123 pixels wide and centred, so its P starts at x 58.
    expect(ink(58, 88)).toBe(true);
    expect(ink(57, 88)).toBe(false);
    expect(ink(5, 5)).toBe(false);
  });
});
