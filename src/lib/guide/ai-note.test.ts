import { describe, expect, it } from "vitest";

import { aiNote, type AiNote, type AiNoteFacts } from "./ai-note";

// Line 2 as the design's table writes it: the links' words in brackets.
function written(note: AiNote): string {
  return note.parts.map((part) => (typeof part === "string" ? part : part.link === "skip-ai" ? "[Don't analyze new items]" : "[privacy policy]")).join("");
}

const POLICY = "https://usetuckaway.example/privacy";
const facts = (skipAi: boolean | null, searchSendsQueries: boolean, privacyUrl: string | null = POLICY): AiNoteFacts => ({ skipAi, searchSendsQueries, privacyUrl });

describe("the AI note (USE-107, USE-175)", () => {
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
      "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. If [Don't analyze new items] is on in Settings, what you save isn't sent, but what you type in search is still sent; the [privacy policy] names the providers.",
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

  // Only the words that hold the link go; what is said about search always stays, so no state suggests that searches are private while they are sent.
  it.each([
    ["off, search sends what is typed", facts(false, true, null), "info", "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. To keep new items from it, turn on [Don't analyze new items] in Settings."],
    ["off, search does not", facts(false, false, null), "info", "What you save is sent to an AI provider, so that it can be described and found by search. To keep new items from it, turn on [Don't analyze new items] in Settings."],
    ["on, search sends what is typed", facts(true, true, null), "eye-off", "[Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. What you type in search is still sent, to find items by meaning."],
    ["on, search does not", facts(true, false, null), "eye-off", "[Don't analyze new items] is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note."],
    [
      "not known, search sends what is typed",
      facts(null, true, null),
      "info",
      "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. If [Don't analyze new items] is on in Settings, what you save isn't sent, but what you type in search is still sent.",
    ],
    ["not known, search does not", facts(null, false, null), "info", "Unless [Don't analyze new items] is on in Settings, what you save is sent to an AI provider, so that it can be described and found by search."],
  ] as const)("%s, and the deployment has no privacy policy address: the design's words, without the link", (_state, input, icon, words) => {
    const note = aiNote(input);
    expect(note.icon).toBe(icon);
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

  it("says that what is typed in search is sent in every state while it is, and never while it isn't", () => {
    for (const skipAi of [true, false, null]) {
      for (const policy of [POLICY, null]) {
        expect(written(aiNote(facts(skipAi, true, policy)))).toMatch(/what you type in search/i);
        expect(written(aiNote(facts(skipAi, false, policy)))).not.toMatch(/what you type in search/i);
      }
    }
  });

  it("names search in both sentences when the setting is not known and search is sent", () => {
    for (const policy of [POLICY, null]) {
      const sentences = written(aiNote(facts(null, true, policy))).split(/(?<=\.) /);
      expect(sentences).toHaveLength(2);
      expect(sentences[0]).toMatch(/what you type in search are sent/);
      expect(sentences[1]).toMatch(/what you type in search is still sent/);
    }
  });
});
