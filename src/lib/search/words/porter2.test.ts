import { describe, expect, it } from "vitest";

import { stemEnglish } from "./porter2";

// Pairs from the published description and Snowball's own test data for
// v2.2.0. tests/db/words-parity.test.ts checks over a million more against
// Postgres.
const PAIRS: [string, string][] = [
  // Step 1a: plurals
  ["caresses", "caress"],
  ["ponies", "poni"],
  ["ties", "tie"],
  ["cries", "cri"],
  ["gas", "gas"],
  ["gaps", "gap"],
  ["bias", "bias"],
  // Step 1b: -ed, -ing, -eed, and the e or double letter they leave
  ["agreed", "agre"],
  ["feed", "feed"],
  ["hoping", "hope"],
  ["hopped", "hop"],
  ["hopping", "hop"],
  ["kneeling", "kneel"],
  ["yelling", "yell"],
  ["luxuriating", "luxuri"],
  // Step 1c: y after a consonant
  ["happy", "happi"],
  ["cry", "cri"],
  ["by", "by"],
  ["say", "say"],
  ["enjoy", "enjoy"],
  ["abbey", "abbey"],
  ["yield", "yield"],
  // Steps 2 to 5
  ["conditional", "condit"],
  ["rational", "ration"],
  ["differently", "differ"],
  ["fluently", "fluentli"],
  ["operator", "oper"],
  ["formality", "formal"],
  ["sensibility", "sensibl"],
  ["callousness", "callous"],
  ["hopefulness", "hope"],
  ["hopeful", "hope"],
  ["goodness", "good"],
  ["electricity", "electr"],
  ["electrical", "electr"],
  ["revival", "reviv"],
  ["allowance", "allow"],
  ["inference", "infer"],
  ["adjustment", "adjust"],
  ["dependent", "depend"],
  ["adoption", "adopt"],
  ["effective", "effect"],
  ["analogous", "analog"],
  ["cease", "ceas"],
  ["rate", "rate"],
  ["roll", "roll"],
  ["consign", "consign"],
  ["consigned", "consign"],
  ["consigning", "consign"],
  ["consignment", "consign"],
  ["consistency", "consist"],
  ["consolation", "consol"],
  ["consolatory", "consolatori"],
  ["consolidate", "consolid"],
  ["knackeries", "knackeri"],
  ["knaves", "knave"],
  ["knightly", "knight"],
  ["knives", "knive"],
  // The regions start after gener, commun and arsen
  ["generate", "generat"],
  ["generations", "generat"],
  ["generously", "generous"],
  ["communication", "communic"],
  ["community", "communiti"],
  ["communism", "communism"],
  // Exceptions
  ["skies", "sky"],
  ["dying", "die"],
  ["news", "news"],
  ["early", "earli"],
  ["only", "onli"],
  ["ugly", "ugli"],
  ["innings", "inning"],
  ["proceeding", "proceed"],
  ["succeed", "succeed"],
];

describe("stemEnglish", () => {
  it.each(PAIRS)("stems %s to %s", (word, stem) => {
    expect(stemEnglish(word)).toBe(stem);
  });

  it("leaves words of fewer than three characters as they are", () => {
    expect(stemEnglish("is")).toBe("is");
    expect(stemEnglish("ys")).toBe("ys");
  });

  it("counts a letter outside ASCII as one consonant", () => {
    expect(stemEnglish("cafés")).toBe("café");
    expect(stemEnglish("කිරිබත්")).toBe("කිරිබත්");
  });

  it("does not take a word for a property of an object", () => {
    expect(stemEnglish("constructor")).toBe("constructor");
    expect(stemEnglish("__proto__")).toBe("__proto__");
  });
});
