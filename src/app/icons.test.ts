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
// It also checks the artwork (USE-120): every pixel away from an edge is the
// tile, the mark or clear, as the SVG source draws it, so a blank tile,
// another mark or the maskable mark at full size fails.

const ROOT = process.cwd();
const ACCENT = [0x2f, 0x5d, 0x50];
const CREAM = [0xfa, 0xf7, 0xf2];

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

// The mark as every icon source in docs/design/logo/ draws it, on the 48-unit
// grid. `inMark` is the same shape, from docs/DESIGN.md, "Geometry".
const MARK = "M12 12H18A6 6 0 0 0 30 12H36A3 3 0 0 1 39 15V33A3 3 0 0 1 36 36H12A3 3 0 0 1 9 33V15A3 3 0 0 1 12 12Z M15 21H33V33H15Z M18 24H30V27L27 30H18Z";
const NINETY = "translate(24 24) scale(0.9) translate(-24 -24)";

const inRoundedRect = (x: number, y: number, [left, top, right, bottom]: number[], radius: number) =>
  x >= left && x <= right && y >= top && y <= bottom && Math.hypot(x - Math.min(Math.max(x, left + radius), right - radius), y - Math.min(Math.max(y, top + radius), bottom - radius)) <= radius;

/**
 * Whether a point of the 48-unit grid is in the mark, filled even-odd as
 * `MARK` is: the drawer front less its thumb notch, less the label holder,
 * plus the label, whose lower-right corner is clipped along x + y = 57.
 */
function inMark(x: number, y: number): boolean {
  const front = inRoundedRect(x, y, [9, 12, 39, 36], 3) && Math.hypot(x - 24, y - 12) > 6;
  const holder = x > 15 && x < 33 && y > 21 && y < 33;
  const label = x > 18 && x < 30 && y > 24 && y < 30 && x + y < 57;
  return front && (!holder || label);
}

type Artwork = { tile: "rounded" | "square" | "none"; scale: number };
type Part = "mark" | "tile" | "clear";

/** What a point of the 48-unit grid shows: the mark, drawn at `scale` about the centre, else the tile, else nothing. */
function partAt({ tile, scale }: Artwork, x: number, y: number): Part {
  if (inMark(24 + (x - 24) / scale, 24 + (y - 24) / scale)) return "mark";
  if (tile === "square" || (tile === "rounded" && inRoundedRect(x, y, [0, 0, 48, 48], 10.5))) return "tile";
  return "clear";
}

/**
 * Each pixel whose square, and half a pixel around it, lies in one part,
 * against the colour that part must be: so edges, which the renderer blends,
 * are left out. The mark on transparent is checked by its alpha only, which
 * is all Android reads. Returns how many of each part were checked, and the
 * first few pixels that differ.
 */
function compare(png: Png, artwork: Artwork) {
  const checked: Record<Part, number> = { mark: 0, tile: 0, clear: 0 };
  const wrong: string[] = [];
  const unit = 48 / png.width;
  const steps = [-0.5, 0, 0.5, 1, 1.5];
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const parts = new Set(steps.flatMap((dy) => steps.map((dx) => partAt(artwork, (x + dx) * unit, (y + dy) * unit))));
      if (parts.size !== 1) continue;
      const [part] = parts;
      const pixel = png.pixel(x, y);
      const right =
        part === "clear" ? pixel[3] === 0 : part === "tile" ? isAccent(pixel) : artwork.tile === "none" ? pixel[3] === 255 : pixel.every((value, i) => value === [...CREAM, 255][i]);
      checked[part] += 1;
      if (!right && wrong.length < 5) wrong.push(`(${x}, ${y}) should be ${part}: ${pixel.join(",")}`);
    }
  }
  return { checked, wrong };
}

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

  // USE-120: the artwork itself, pixel by pixel, away from its edges.
  it.each([
    ["public/icons/icon-192.png", { tile: "rounded", scale: 1 }],
    ["public/icons/icon-512.png", { tile: "rounded", scale: 1 }],
    ["src/app/apple-icon.png", { tile: "square", scale: 1 }],
    ["public/icons/icon-maskable-512.png", { tile: "square", scale: 0.9 }],
    ["public/icons/icon-monochrome-512.png", { tile: "none", scale: 0.9 }],
  ] as const)("%s shows the mark as its source draws it", (file, artwork) => {
    const png = readPng(onDisk(file));
    const { checked, wrong } = compare(png, artwork);
    expect(wrong).toEqual([]);
    expect(checked.mark).toBeGreaterThan(0.08 * png.width * png.height);
    expect(checked.tile + checked.clear).toBeGreaterThan(0.3 * png.width * png.height);
  });

  it("the favicon's three images show the mark as its source draws it", () => {
    for (const png of readIco(onDisk("src/app/favicon.ico"))) {
      const { checked, wrong } = compare(png, { tile: "rounded", scale: 1 });
      expect(wrong, `${png.width} px`).toEqual([]);
      expect(checked.mark, `${png.width} px`).toBeGreaterThan(0);
      expect(checked.tile, `${png.width} px`).toBeGreaterThan(0);
    }
  });

  it("draws each icon's source with the mark the checks above hold its export to", () => {
    const source = (name: string) => onDisk(`docs/design/logo/${name}`).toString("utf8");
    for (const name of ["icon.svg", "icon-square.svg", "icon-maskable.svg", "icon-monochrome.svg"]) expect(source(name), name).toContain(` d="${MARK}"`);
    expect(source("icon.svg")).toContain('<rect width="48" height="48" rx="10.5" fill="#2F5D50"/>');
    expect(source("icon-square.svg")).toContain('<rect width="48" height="48" fill="#2F5D50"/>');
    expect(source("icon-maskable.svg")).toContain(`<rect width="48" height="48" fill="#2F5D50"/><path transform="${NINETY}" fill="#FAF7F2"`);
    expect(source("icon-monochrome.svg")).toContain(`<path transform="${NINETY}"`);
    expect(source("icon-monochrome.svg")).not.toContain("<rect");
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
