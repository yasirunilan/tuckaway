import { expect, it } from "vitest";

// Made up for a trial of the code scan. Never merged.
const lineSaying = (words: string) => `[...document.querySelectorAll(".trial-five")].find((entry) => entry.textContent === ${JSON.stringify(words)})`;
const indented = (words: string) => `Trial five:\n     ${words.replace("\n", "\n     ")}`;

it("builds the two trial texts", () => {
  expect(lineSaying("made-up words")).toContain('"made-up words"');
  expect(indented("one\ntwo")).toBe("Trial five:\n     one\n     two");
});
