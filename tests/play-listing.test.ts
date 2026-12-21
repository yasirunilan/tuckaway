import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The Play Store listing's files (USE-215) in docs/design/play-listing/: the
// owner-approved texts, and the images Play Console takes. This checks the
// sizes and formats Play asks for, as the designer read its help pages on 21
// December 2026 (USE-215, comment 37d25463), so a file made again after the
// app changes can't be refused when it is uploaded.

const DIR = path.join(process.cwd(), "docs/design/play-listing");
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RGB = 2;
const RGBA = 6;

// The texts the owner approved word for word on 21 December 2026 (USE-215,
// comment 13930369), pinned by their bytes. A change to either file needs the
// owner's new word-for-word approval on USE-215 first; only then does its
// hash here change with it.
const APPROVED_SHA256: Record<string, string> = {
  "short-description.txt": "9b889fc9aaf28050c26287460504a4bf02f8eb5d7b83e07d45dced5322d7727e",
  "full-description.txt": "1532ee09927274fccbb916e6b477c45498ed942e3897ffc50b17b0922b94ca54",
};

const text = (name: string) => readFileSync(path.join(DIR, name), "utf8");
const characters = (value: string) => [...value].length;

type PngHeader = { width: number; height: number; depth: number; colourType: number; bytes: number };

function readHeader(file: string): PngHeader {
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 8).equals(SIGNATURE), `${file} is a PNG`).toBe(true);
  expect(bytes.toString("ascii", 12, 16)).toBe("IHDR");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), depth: bytes[24], colourType: bytes[25], bytes: bytes.length };
}

describe("the Play listing's texts", () => {
  it("are byte for byte the texts the owner approved", () => {
    for (const [name, sha256] of Object.entries(APPROVED_SHA256)) {
      expect(createHash("sha256").update(readFileSync(path.join(DIR, name))).digest("hex"), name).toBe(sha256);
    }
  });

  it("keeps the short description to one line of at most 80 characters", () => {
    const short = text("short-description.txt");
    expect(short.trim()).toBe(short);
    expect(short).not.toMatch(/[\r\n]/);
    expect(characters(short)).toBeGreaterThan(0);
    expect(characters(short)).toBeLessThanOrEqual(80);
  });

  it("keeps the full description within 4,000 characters, even with two per line break", () => {
    const full = text("full-description.txt");
    expect(full).not.toMatch(/\r/);
    expect(full.trim()).toBe(full);
    const breaks = full.split("\n").length - 1;
    expect(characters(full) + breaks).toBeLessThanOrEqual(4000);
  });
});

describe("the Play listing's images", () => {
  it("has a 512 x 512, 32-bit icon of at most 1 MB", () => {
    const icon = readHeader(path.join(DIR, "icon-512.png"));
    expect(icon).toMatchObject({ width: 512, height: 512, depth: 8, colourType: RGBA });
    expect(icon.bytes).toBeLessThanOrEqual(1024 * 1024);
  });

  it("has a 1,024 x 500, 24-bit feature graphic with no transparency", () => {
    const graphic = readHeader(path.join(DIR, "feature-graphic-1024x500.png"));
    expect(graphic).toMatchObject({ width: 1024, height: 500, depth: 8, colourType: RGB });
  });

  it("has 4 to 8 phone screenshots of 1,080 x 1,920, 24-bit with no transparency", () => {
    // Play takes up to 8, and recommends an app only with at least 4 of 1,080 px or more.
    const folder = path.join(DIR, "screenshots");
    const names = readdirSync(folder).filter((name) => name.endsWith(".png"));
    expect(names.length).toBeGreaterThanOrEqual(4);
    expect(names.length).toBeLessThanOrEqual(8);
    for (const name of names) {
      const shot = readHeader(path.join(folder, name));
      expect(shot, name).toMatchObject({ width: 1080, height: 1920, depth: 8, colourType: RGB });
    }
  });
});
