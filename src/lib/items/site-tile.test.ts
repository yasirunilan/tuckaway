import { describe, expect, it } from "vitest";

import { siteCharacter } from "./site-tile";
import { siteName } from "./url";

describe("siteCharacter", () => {
  // The spec's own table (docs/DESIGN.md, A3 "Site tile"), from the saved address on.
  it.each([
    ["https://news.example/today", "N"],
    ["https://www.garden.example/roses", "G"],
    ["https://WWW.Garden.Example/", "G"],
    ["https://www.www.example/", "W"],
    ["https://3d-prints.example/", "3"],
    ["https://192.0.2.7/notes", "1"],
    ["https://bücher.example/", null],
    ["https://www.bücher.example/", null],
    ["https://[2001:db8::1]/", null],
    ["https://-made-up.example/", null],
    ["https://_made-up.example/", null],
    ["javascript:alert(1)", null],
    ["not an address", null],
    [null, null],
  ])("%s gives %s", (address, character) => {
    expect(siteCharacter(siteName(address))).toBe(character);
  });

  it("gives only A to Z and 0 to 9, whatever it is handed", () => {
    const seen = new Set<string>();
    for (let code = 0; code <= 0xffff; code += 1) {
      const character = siteCharacter(String.fromCharCode(code) + "made-up.example");
      if (character !== null) seen.add(character);
    }
    expect([...seen].sort().join("")).toBe("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    expect(siteCharacter("")).toBeNull();
  });
});
