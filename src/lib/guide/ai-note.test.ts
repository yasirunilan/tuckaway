import { describe, expect, it } from "vitest";

import { aiNote, type AiNote, type AiNoteFacts } from "./ai-note";

// Line 2 as the design's table writes it: the links' words in brackets.
function written(note: AiNote): string {
  return note.parts.map((part) => (typeof part === "string" ? part : part.link === "skip-ai" ? "[Don't analyze new items]" : "[privacy policy]")).join("");
}

const POLICY = "https://usetuckaway.example/privacy";
const facts = (skipAi: boolean | null, searchSendsQueries: boolean, privacyUrl: string | null = POLICY): AiNoteFacts => ({ skipAi, searchSendsQueries, privacyUrl });

describe("the AI note (USE-107)", () => {
  it.each([
    [
      "off, search sends what is typed",
      facts(false, true),
      "info",
      "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. To keep new items from it, turn on [Don't analyze new items] in Settings; the [privacy policy] names the providers.",
    ],
    [
      "off, search does not",
      facts(false, false),
      "info",
      "What you save is sent to an AI provider, so that it can be described and found by search. To keep new items from it, turn on [Don't analyze new items] in Settings; the [privacy policy] names the providers.",
    ],
    [
      "on, search sends what is typed",
      facts(true, true),
      "eye-off",
      "[Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. What you type in search is still sent, to find items by meaning; the [privacy policy] names the providers.",
    ],
    [
      "on, search does not",
      facts(true, false),
      "eye-off",
      "[Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. The [privacy policy] says more.",
    ],
    [
      "not known, search sends what is typed",
      facts(null, true),
      "info",
      "Unless [Don't analyze new items] is on in Settings, what you save is sent to an AI provider, so that it can be described and found by search. The [privacy policy] names the providers.",
    ],
    [
      "not known, search does not",
      facts(null, false),
      "info",
      "Unless [Don't analyze new items] is on in Settings, what you save is sent to an AI provider, so that it can be described and found by search. The [privacy policy] names the providers.",
    ],
  ] as const)("%s: the design's words, word for word", (_state, input, icon, words) => {
    const note = aiNote(input);
    expect(note.icon).toBe(icon);
    expect(written(note)).toBe(words);
  });

  it.each([
    [facts(false, true, null), "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. To keep new items from it, turn on [Don't analyze new items] in Settings."],
    [facts(false, false, null), "What you save is sent to an AI provider, so that it can be described and found by search. To keep new items from it, turn on [Don't analyze new items] in Settings."],
    // The search sentence stays: the note never suggests that searches are private while they are sent.
    [facts(true, true, null), "[Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. What you type in search is still sent, to find items by meaning."],
    [facts(true, false, null), "[Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note."],
    [facts(null, true, null), "Unless [Don't analyze new items] is on in Settings, what you save is sent to an AI provider, so that it can be described and found by search."],
  ])("leaves out the clause that holds the privacy link when the deployment has no address: %j", (input, words) => {
    const note = aiNote(input);
    expect(written(note)).toBe(words);
    expect(note.parts).not.toContainEqual({ link: "privacy" });
  });

  it("always links to the setting, once", () => {
    for (const skipAi of [true, false, null]) {
      for (const search of [true, false]) {
        for (const policy of [POLICY, null]) {
          expect(aiNote(facts(skipAi, search, policy)).parts.filter((part) => typeof part !== "string" && part.link === "skip-ai")).toHaveLength(1);
        }
      }
    }
  });

  it("says that searches are sent whenever they are and the setting is known", () => {
    for (const skipAi of [true, false]) {
      for (const policy of [POLICY, null]) expect(written(aiNote(facts(skipAi, true, policy)))).toMatch(/what you type in search/i);
    }
  });
});
