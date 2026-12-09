import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

// The app's icons are the logo of USE-73, rendered from the SVG sources in
// docs/design/logo/ by the designer; no script here draws them. This checks
// what the platforms rely on: each file's name, pixel size and opacity. The
// "any" icons are the rounded tile, so their corners are transparent. The
// maskable and Apple icons are full bleed, because the launcher or the system
// cuts its own shape, and the maskable mark stays inside Android's safe circle.

const ROOT = process.cwd();
const ACCENT = [0x2f, 0x5d, 0x50];

type Png = { width: number; height: number; alpha: boolean; pixel(x: number, y: number): number[] };

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG, the only kinds the icons are. */
function readPng(bytes: Buffer): Png {
  expect(bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, colourType, , , interlace] = bytes.subarray(24, 29);
  expect([depth, interlace]).toEqual([8, 0]);
  expect([2, 6]).toContain(colourType);
  const channels = colourType === 6 ? 4 : 3;
  const idat: Buffer[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString("ascii", at + 4, at + 8) === "IDAT") idat.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows: Buffer[] = [];
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error(`row ${y} has unknown filter ${filter}`);
    const row = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, upLeft);
      row[x] = (row[x] + predicted) & 0xff;
    }
    rows.push(row);
    previous = row;
  }
  return {
    width,
    height,
    alpha: channels === 4,
    pixel: (x, y) => [...rows[y].subarray(x * channels, (x + 1) * channels), ...(channels === 3 ? [255] : [])],
  };
}

/** The PNG images inside an .ico file, from its directory. */
function readIco(bytes: Buffer): Png[] {
  expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2)]).toEqual([0, 1]);
  return Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => {
    const entry = 6 + 16 * i;
    const png = readPng(bytes.subarray(bytes.readUInt32LE(entry + 12), bytes.readUInt32LE(entry + 12) + bytes.readUInt32LE(entry + 8)));
    expect([png.width, png.height]).toEqual([bytes[entry], bytes[entry + 1]]);
    return png;
  });
}

const onDisk = (file: string) => readFileSync(path.join(ROOT, file));
const corners = (png: Png) => [png.pixel(0, 0), png.pixel(png.width - 1, 0), png.pixel(0, png.height - 1), png.pixel(png.width - 1, png.height - 1)];
// On the 48-unit grid, (24, 3) is inside the tile and above the drawer front.
const tileTop = (png: Png) => png.pixel(png.width / 2, Math.floor((3 / 48) * png.width));

/** The farthest pixel from the centre, as a share of the side, that `drawn` picks out. */
function reach(png: Png, drawn: (pixel: number[]) => boolean) {
  let farthest = 0;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      if (drawn(png.pixel(x, y))) farthest = Math.max(farthest, Math.hypot(x + 0.5 - png.width / 2, y + 0.5 - png.height / 2) / png.width);
    }
  }
  return farthest;
}

const isAccent = (pixel: number[]) => pixel.every((value, i) => value === [...ACCENT, 255][i]);

describe("the app's icons (USE-73)", () => {
  const manifest = JSON.parse(onDisk("public/manifest.webmanifest").toString("utf8")) as { icons: { src: string; sizes: string; purpose: string }[] };

  it("names two any icons, a maskable and a monochrome one, each the pixel size it says", () => {
    expect(manifest.icons.map(({ src, purpose }) => [src, purpose])).toEqual([
      ["/icons/icon-192.png", "any"],
      ["/icons/icon-512.png", "any"],
      ["/icons/icon-maskable-512.png", "maskable"],
      ["/icons/icon-monochrome-512.png", "monochrome"],
    ]);
    for (const icon of manifest.icons) {
      const png = readPng(onDisk(`public${icon.src}`));
      expect(`${png.width}x${png.height}`).toBe(icon.sizes);
    }
  });

  it.each(["public/icons/icon-192.png", "public/icons/icon-512.png"])("%s is the rounded tile, with transparent corners", (file) => {
    const png = readPng(onDisk(file));
    expect(png.alpha).toBe(true);
    for (const corner of corners(png)) expect(corner[3]).toBe(0);
    expect(tileTop(png)).toEqual([...ACCENT, 255]);
  });

  it.each([
    ["public/icons/icon-maskable-512.png", 512],
    ["src/app/apple-icon.png", 180],
  ])("%s is full bleed: %i px and opaque to the corners", (file, size) => {
    const png = readPng(onDisk(file));
    expect([png.width, png.height]).toEqual([size, size]);
    expect(reach(png, (pixel) => pixel[3] !== 255)).toBe(0);
    for (const corner of corners(png)) expect(corner).toEqual([...ACCENT, 255]);
  });

  it("keeps the maskable icon's mark inside the centre circle of radius 0.4 that no launcher mask cuts", () => {
    const farthest = reach(readPng(onDisk("public/icons/icon-maskable-512.png")), (pixel) => !isAccent(pixel));
    expect(farthest).toBeGreaterThan(0.3);
    expect(farthest).toBeLessThan(0.4);
  });

  it("the monochrome icon is the mark alone on transparent, inside the same circle", () => {
    const png = readPng(onDisk("public/icons/icon-monochrome-512.png"));
    expect(png.alpha).toBe(true);
    for (const corner of corners(png)) expect(corner[3]).toBe(0);
    const farthest = reach(png, (pixel) => pixel[3] > 0);
    expect(farthest).toBeGreaterThan(0.3);
    expect(farthest).toBeLessThan(0.4);
  });

  it("the favicon holds the rounded tile at 16, 32 and 48 px, with transparent corners", () => {
    const images = readIco(onDisk("src/app/favicon.ico"));
    expect(images.map((png) => png.width)).toEqual([16, 32, 48]);
    for (const png of images) {
      expect(png.alpha).toBe(true);
      for (const corner of corners(png)) expect(corner[3]).toBe(0);
      expect(tileTop(png)).toEqual([...ACCENT, 255]);
    }
  });
});
