import { describe, expect, it } from "vitest";

import { displayName } from "./names";

describe("displayName", () => {
  it("keeps an ordinary name as it is, other scripts and emoji included", () => {
    for (const name of ["Screenshot 2026-12-06 at 10.15.png", "لقطة شاشة.png", "👩‍👩‍👧 family.webp", "<img src=x onerror=alert(1)>.png"]) {
      expect(displayName(name)).toBe(name);
    }
  });

  it("shows a direction override as U+FFFD, so 'gnp.exe' cannot pass for 'exe.png'", () => {
    expect(displayName("photo‮gnp.exe")).toBe("photo�gnp.exe");
  });

  it.each([
    ["NUL", "\u0000"],
    ["a tab", "\t"],
    ["a line break", "\n"],
    ["DEL", "\u007f"],
    ["a C1 control", "\u0085"],
    ["LRM", "‎"],
    ["RLM", "‏"],
    ["ALM", "؜"],
    ["LRE", "‪"],
    ["PDF", "‬"],
    ["LRI", "⁦"],
    ["PDI", "⁩"],
  ])("shows %s as U+FFFD", (_name, character) => {
    expect(displayName(`a${character}b`)).toBe("a�b");
  });
});
