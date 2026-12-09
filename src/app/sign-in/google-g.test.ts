import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Google's G for "Continue with Google" (USE-119), cut from Google's own
// asset bundle. A PNG that carries gAMA, cHRM or iCCP is colour-managed by
// the browser, and the first cut's dark G drew its square as #0B0B0C on the
// button's #131314 (design review of PR #117). Without those chunks it
// draws its pixels as they are.

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunks(file: Buffer): { type: string; data: Buffer }[] {
  expect(file.subarray(0, 8).equals(SIGNATURE)).toBe(true);
  const found: { type: string; data: Buffer }[] = [];
  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);
    found.push({ type: file.toString("latin1", at + 4, at + 8), data: file.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return found;
}

describe.each(["light", "dark"])("public/google-g-%s.png", (theme) => {
  const file = readFileSync(join(process.cwd(), "public", `google-g-${theme}.png`));
  const found = chunks(file);

  it("is 80 by 80 pixels, the 20px G at 4x", () => {
    const header = found[0];
    expect(header.type).toBe("IHDR");
    expect([header.data.readUInt32BE(0), header.data.readUInt32BE(4)]).toEqual([80, 80]);
  });

  it("carries image data only: no colour profile, gamma or other metadata", () => {
    expect([...new Set(found.map((chunk) => chunk.type))]).toEqual(["IHDR", "IDAT", "IEND"]);
  });
});
