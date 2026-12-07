// Draws the settings probe's made-up picture (USE-52), which
// src/lib/ai/probe.ts holds as base64. The one place the picture is defined:
// to change it, change it here, run
//
//   node scripts/make-probe-image.mjs
//
// and put what it prints into PROBE_PNG_BASE64. scripts/make-probe-image.test.ts
// checks that the two show the same picture.
//
// Three shapes and a made-up word, drawn by the team for this purpose: a red
// circle, a blue square and a green triangle above the word PLOMBIX in a 5 by
// 7 pixel font, on white. It is a 240 by 128 pixel, 8-bit RGB PNG with no
// metadata, written with node:zlib and no image library, as
// scripts/make-icons.mjs writes the app icons.

import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

const WIDTH = 240;
const HEIGHT = 128;
const WHITE = [255, 255, 255];
const INK = [32, 32, 32];
const RED = [210, 60, 60];
const BLUE = [60, 110, 210];
const GREEN = [60, 160, 90];

const WORD = "PLOMBIX";
// Each letter is 5 by 7 cells; a cell is SCALE by SCALE pixels.
const FONT = {
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
};
const SCALE = 3;
const GAP = 3;

/** The picture as PNG scanlines: each row a filter byte (0, none) and its RGB pixels. */
export function probeScanlines() {
  const pixels = Array.from({ length: HEIGHT }, () => Array.from({ length: WIDTH }, () => WHITE));
  const set = (x, y, colour) => {
    if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) pixels[y][x] = colour;
  };

  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) if ((x - 50) ** 2 + (y - 42) ** 2 <= 26 ** 2) set(x, y, RED);
  }
  for (let y = 16; y <= 68; y += 1) for (let x = 96; x <= 148; x += 1) set(x, y, BLUE);
  for (let y = 14; y <= 68; y += 1) {
    const half = ((y - 14) / (68 - 14)) * 28;
    for (let x = Math.round(196 - half); x <= Math.round(196 + half); x += 1) set(x, y, GREEN);
  }

  const wordWidth = WORD.length * (5 * SCALE + GAP) - GAP;
  const left = Math.floor((WIDTH - wordWidth) / 2);
  const top = 88;
  [...WORD].forEach((letter, index) => {
    const x0 = left + index * (5 * SCALE + GAP);
    FONT[letter].forEach((row, gy) =>
      [...row].forEach((cell, gx) => {
        if (cell !== "#") return;
        for (let dy = 0; dy < SCALE; dy += 1) for (let dx = 0; dx < SCALE; dx += 1) set(x0 + gx * SCALE + dx, top + gy * SCALE + dy, INK);
      }),
    );
  });

  const scanlines = Buffer.alloc(HEIGHT * (1 + WIDTH * 3));
  let at = 0;
  for (const row of pixels) {
    scanlines[at++] = 0;
    for (const [r, g, b] of row) {
      scanlines[at++] = r;
      scanlines[at++] = g;
      scanlines[at++] = b;
    }
  }
  return scanlines;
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

/** The picture as an 8-bit RGB PNG with no metadata. */
export function drawProbeImage() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(probeScanlines(), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(`${drawProbeImage().toString("base64")}\n`);
