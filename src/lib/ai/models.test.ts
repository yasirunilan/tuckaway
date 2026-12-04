import { describe, expect, it } from "vitest";

import { PROVIDERS } from "./config";
import { embeddingModelFor, languageModelFor } from "./models";

// Building a model makes no network call, so this only checks the wiring.
describe("provider wiring", () => {
  const job = (provider: (typeof PROVIDERS)[number]) => ({
    provider,
    model: "some/model",
    apiKey: "k",
    baseUrl: provider === "openai-compatible" ? "http://localhost:1234/v1" : undefined,
  });

  it.each(PROVIDERS)("builds a language model for %s", (provider) => {
    expect(languageModelFor(job(provider))).toBeTruthy();
  });

  it.each(PROVIDERS.filter((provider) => provider !== "anthropic"))("builds an embedding model for %s", (provider) => {
    expect(embeddingModelFor(job(provider))).toBeTruthy();
  });

  it("refuses an Anthropic embedding model", () => {
    expect(() => embeddingModelFor(job("anthropic"))).toThrow(/no embedding models/);
  });
});
