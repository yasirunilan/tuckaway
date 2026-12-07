import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { drawIcon, ICONS } from "./make-icons.mjs";

// Every icon of the app is drawn from one artwork by scripts/make-icons.mjs
// (USE-43): the manifest's icons, the monochrome icon, the 180 px Apple touch
// icon and the favicon. A file that was drawn by hand, left over, or not
// redrawn after the artwork changed fails here.

const ROOT = process.cwd();
const BACKGROUND = [0x2f, 0x5d, 0x50];
const PAGE = [0xfa, 0xf7, 0xf2];

type Png = { width: number; height: number; channels: number; pixel(x: number, y: number): number[] };

/** Reads the PNGs this script writes: 8-bit RGB or RGBA, one IDAT, every row unfiltered. */
function readPng(bytes: Buffer): Png {
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = bytes[25] === 6 ? 4 : 3;
  const idat = bytes.indexOf("IDAT", 8, "ascii");
  const data = inflateSync(bytes.subarray(idat + 4, idat + 4 + bytes.readUInt32BE(idat - 4)));
  const stride = 1 + width * channels;
  return {
    width,
    height,
    channels,
    pixel: (x, y) => {
      expect(data[y * stride]).toBe(0);
      return [...data.subarray(y * stride + 1 + x * channels, y * stride + 1 + (x + 1) * channels)];
    },
  };
}

/** The PNG images inside an .ico file, from its directory. */
function readIco(bytes: Buffer): { size: number; png: Png }[] {
  expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2)]).toEqual([0, 1]);
  return Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + 16 * i;
    const length = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    const png = readPng(bytes.subarray(offset, offset + length));
    expect([png.width, png.height]).toEqual([bytes[entry], bytes[entry + 1]]);
    return { size: bytes[entry], png };
  });
}

const onDisk = (file: string) => readFileSync(path.join(ROOT, file));

describe("the app's icons", () => {
  it.each(ICONS.map((icon) => [icon.file, icon] as const))("%s is exactly what the script draws", (file, icon) => {
    expect(onDisk(file).equals(drawIcon(icon))).toBe(true);
  });

  it("draws every icon the manifest names, and the manifest names the square, maskable and monochrome ones", () => {
    const manifest = JSON.parse(onDisk("public/manifest.webmanifest").toString("utf8")) as { icons: { src: string; purpose: string }[] };
    const drawn = new Set(ICONS.map((icon) => icon.file));
    for (const icon of manifest.icons) expect(drawn).toContain(`public${icon.src}`);
    expect(manifest.icons.map((icon) => icon.purpose).sort()).toEqual(["any", "any", "maskable", "monochrome"]);
  });

  it.each(["public/icons/icon-192.png", "public/icons/icon-512.png", "public/icons/icon-maskable-512.png", "src/app/apple-icon.png"])(
    "%s is the page on the full square, with no transparency",
    (file) => {
      const png = readPng(onDisk(file));
      expect(png.channels).toBe(3);
      const middle = Math.floor(png.width / 2);
      expect(png.pixel(0, 0)).toEqual(BACKGROUND);
      expect(png.pixel(png.width - 1, png.height - 1)).toEqual(BACKGROUND);
      expect(png.pixel(middle, middle)).toEqual(PAGE);
    },
  );

  it("the Apple touch icon is 180 px, in src/app/ where Next.js links it from every page", () => {
    const png = readPng(onDisk("src/app/apple-icon.png"));
    expect([png.width, png.height]).toEqual([180, 180]);
  });

  it("the monochrome icon is the page alone, on transparent", () => {
    const png = readPng(onDisk("public/icons/icon-monochrome-512.png"));
    expect([png.width, png.height, png.channels]).toEqual([512, 512, 4]);
    expect(png.pixel(0, 0)[3]).toBe(0);
    expect(png.pixel(511, 511)[3]).toBe(0);
    expect(png.pixel(256, 256)).toEqual([...PAGE, 255]);
    // The folded corner is cut away: just inside the page's lower-right corner is empty.
    expect(png.pixel(Math.floor(0.69 * 512) - 2, Math.floor(0.75 * 512) - 2)[3]).toBe(0);
  });

  it("the favicon holds the same artwork at 16, 32 and 48 px", () => {
    const images = readIco(onDisk("src/app/favicon.ico"));
    expect(images.map((image) => image.size)).toEqual([16, 32, 48]);
    for (const { size, png } of images) {
      expect(png.pixel(0, 0)).toEqual([...BACKGROUND, 255]);
      expect(png.pixel(size / 2, size / 2)).toEqual([...PAGE, 255]);
    }
  });
});
