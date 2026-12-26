import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { EASE_ARRIVE, MOTION_FAST_MS, MOTION_SAVED_MS } from "./motion";

// The movements started from script use the stylesheet's tokens, which
// docs/DESIGN.md sets. A token changed in one place and not the other fails here.
const css = readFileSync(path.join(process.cwd(), "src", "app", "globals.css"), "utf8");

function token(name: string): string {
  const found = [...css.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, "g"))].map((match) => match[1].trim());
  expect(found, name).toHaveLength(1);
  return found[0];
}

describe("the motion tokens used from script", () => {
  it("are the stylesheet's", () => {
    expect(`${MOTION_FAST_MS}ms`).toBe(token("motion-fast"));
    expect(`${MOTION_SAVED_MS}ms`).toBe(token("motion-saved"));
    expect(EASE_ARRIVE).toBe(token("ease-arrive"));
  });

  it("are the design's", () => {
    // docs/DESIGN.md, A2's motion table.
    expect(MOTION_FAST_MS).toBe(100);
    expect(MOTION_SAVED_MS).toBe(600);
    expect(EASE_ARRIVE).toBe("cubic-bezier(0.2, 0, 0, 1)");
  });
});
