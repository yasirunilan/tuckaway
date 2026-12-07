// Draws every icon of the app from the shape below. The one place the icon is
// defined: to change it, change ARTWORK and run
//
//   node scripts/make-icons.mjs
//
// The designer's candidate 1, "Tucked page", decided by the owner on
// 6 December 2026 (docs/DESIGN.md, "Manifest, app name and icon"): a #FAF7F2
// page with its lower-right corner folded under, on a full-bleed #2F5D50
// square. scripts/make-icons.test.ts fails if a file on disk is not what
// this script draws.
//
// Plain Node, no image library: the shape is a polygon, drawn with 4x4
// samples per pixel for smooth edges, and written as a PNG with node:zlib.

import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

const BACKGROUND = [0x2f, 0x5d, 0x50];
const PAGE = [0xfa, 0xf7, 0xf2];

// The page, in units of the icon's side, centred. Its corners stay inside the
// centre circle of radius 0.4 that a maskable icon keeps (half-diagonal 0.31).
const WIDTH = 0.38;
const HEIGHT = 0.5;
const FOLD = 0.13;
const left = 0.5 - WIDTH / 2;
const right = 0.5 + WIDTH / 2;
const top = 0.5 - HEIGHT / 2;
const bottom = 0.5 + HEIGHT / 2;
// Clockwise. The lower-right corner is cut along a diagonal: that triangle is folded under.
export const ARTWORK = [
  [left, top],
  [right, top],
  [right, bottom - FOLD],
  [right - FOLD, bottom],
  [left, bottom],
];

/**
 * Every icon file, where it goes from the repository's root, and what is in it.
 * - `square`: the page on the full #2F5D50 square, with no transparency.
 * - `motif`: the page alone, in one colour on a transparent square. A launcher
 *   that themes icons (Android's "monochrome" purpose) reads only its alpha.
 * - `favicon`: the square at 16, 32 and 48 px in one .ico file, each a PNG.
 *
 * The 180 px Apple touch icon and the favicon live in src/app/, where Next.js
 * links them from every page's head; the others are named by
 * public/manifest.webmanifest.
 */
export const ICONS = [
  { file: "public/icons/icon-192.png", kind: "square", size: 192 },
  { file: "public/icons/icon-512.png", kind: "square", size: 512 },
  // The same artwork: it already sits inside the maskable safe zone.
  { file: "public/icons/icon-maskable-512.png", kind: "square", size: 512 },
  { file: "public/icons/icon-monochrome-512.png", kind: "motif", size: 512 },
  { file: "src/app/apple-icon.png", kind: "square", size: 180 },
  { file: "src/app/favicon.ico", kind: "favicon", sizes: [16, 32, 48] },
];

/** Inside a convex polygon given clockwise in screen coordinates (y down). */
function inside(x, y, polygon) {
  for (let i = 0; i < polygon.length; i += 1) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[(i + 1) % polygon.length];
    if ((bx - ax) * (y - ay) - (by - ay) * (x - ax) < 0) return false;
  }
  return true;
}

/** How much of each pixel the page covers, from 0 to 1, row by row. */
function coverage(size) {
  const SAMPLES = 4;
  const cover = new Float64Array(size * size);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          if (inside((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size, ARTWORK)) hits += 1;
        }
      }
      cover[py * size + px] = hits / (SAMPLES * SAMPLES);
    }
  }
  return cover;
}

/**
 * The pixels of one icon as PNG scanlines. `alpha` adds a fourth channel:
 * opaque for the square, the page's coverage for the motif.
 */
function scanlines(size, { motif = false, alpha = false } = {}) {
  const channels = alpha ? 4 : 3;
  const cover = coverage(size);
  const rows = [];
  for (let py = 0; py < size; py += 1) {
    const row = Buffer.alloc(1 + size * channels);
    for (let px = 0; px < size; px += 1) {
      const c = cover[py * size + px];
      const at = 1 + px * channels;
      for (let k = 0; k < 3; k += 1) row[at + k] = motif ? PAGE[k] : Math.round(BACKGROUND[k] * (1 - c) + PAGE[k] * c);
      if (alpha) row[at + 3] = motif ? Math.round(255 * c) : 255;
    }
    rows.push(row);
  }
  return Buffer.concat(rows);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An 8-bit RGB or RGBA PNG with no metadata. */
function png(size, data, alpha) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = alpha ? 6 : 2; // RGBA or RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(data, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * An .ico file holding one 32-bit PNG per size, which every current browser
 * reads. A 6-byte header, a 16-byte entry per image, then the images.
 */
function ico(sizes) {
  const images = sizes.map((size) => png(size, scanlines(size, { alpha: true }), true));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // an icon, not a cursor
  header.writeUInt16LE(images.length, 4);
  let offset = header.length + 16 * images.length;
  const entries = images.map((image, i) => {
    const entry = Buffer.alloc(16);
    entry[0] = sizes[i]; // width; every size here is below 256
    entry[1] = sizes[i]; // height
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(image.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += image.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images]);
}

/** The bytes of one icon file. */
export function drawIcon(icon) {
  if (icon.kind === "favicon") return ico(icon.sizes);
  const motif = icon.kind === "motif";
  return png(icon.size, scanlines(icon.size, { motif, alpha: motif }), motif);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.join(import.meta.dirname, "..");
  for (const icon of ICONS) writeFileSync(path.join(root, icon.file), drawIcon(icon));
}
