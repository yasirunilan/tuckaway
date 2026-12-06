// Draws the app icons in public/icons/ from the shape below. The one place
// the icon is defined: to change it, change ARTWORK and run
//
//   node scripts/make-icons.mjs
//
// PLACEHOLDER, awaiting the owner's decision: this is the designer's
// candidate 1, "Tucked page" (docs/DESIGN.md, "Manifest, app name and icon"):
// a #FAF7F2 page with its lower-right corner folded under, on a full-bleed
// #2F5D50 square. Candidate 2 is a serif "t".
//
// Plain Node, no image library: the shape is a polygon, drawn with 4x4
// samples per pixel for smooth edges, and written as a PNG with node:zlib.

import { writeFileSync } from "node:fs";
import path from "node:path";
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
const ARTWORK = [
  [left, top],
  [right, top],
  [right, bottom - FOLD],
  [right - FOLD, bottom],
  [left, bottom],
];

const FILES = [
  { name: "icon-192.png", size: 192 },
  { name: "icon-512.png", size: 512 },
  // The same artwork: it already sits inside the maskable safe zone.
  { name: "icon-maskable-512.png", size: 512 },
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

function draw(size) {
  const SAMPLES = 4;
  const rows = [];
  for (let py = 0; py < size; py += 1) {
    const row = Buffer.alloc(1 + size * 3);
    for (let px = 0; px < size; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          if (inside((px + (sx + 0.5) / SAMPLES) / size, (py + (sy + 0.5) / SAMPLES) / size, ARTWORK)) hits += 1;
        }
      }
      const cover = hits / (SAMPLES * SAMPLES);
      for (let c = 0; c < 3; c += 1) row[1 + px * 3 + c] = Math.round(BACKGROUND[c] * (1 - cover) + PAGE[c] * cover);
    }
    rows.push(row);
  }
  return png(size, Buffer.concat(rows));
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

/** An 8-bit RGB PNG with no metadata. */
function png(size, scanlines) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const folder = path.join(import.meta.dirname, "..", "public", "icons");
for (const { name, size } of FILES) writeFileSync(path.join(folder, name), draw(size));
