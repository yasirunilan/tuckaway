import { describe, expect, it } from "vitest";

import { PROVIDERS } from "./config";
import { embeddingModelFor, languageModelFor, providerOptionsFor } from "./models";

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

describe("providerOptionsFor", () => {
  const gateway = { provider: "gateway" as const, model: "anthropic/claude-haiku-5.5", apiKey: "k" };

  it("asks the gateway for what its settings name, and nothing more", () => {
    expect(providerOptionsFor({ ...gateway, gateway: { only: ["anthropic"], zeroDataRetention: true } })).toEqual({
      gateway: { only: ["anthropic"], zeroDataRetention: true },
    });
    expect(providerOptionsFor({ ...gateway, gateway: { only: ["anthropic"] } })).toEqual({ gateway: { only: ["anthropic"] } });
    expect(providerOptionsFor({ ...gateway, gateway: { zeroDataRetention: true } })).toEqual({ gateway: { zeroDataRetention: true } });
  });

  it("asks nothing when no gateway setting is filled in", () => {
    expect(providerOptionsFor(gateway)).toBeUndefined();
    expect(providerOptionsFor({ ...gateway, gateway: {} })).toBeUndefined();
  });

  it("asks nothing of any other provider, even with terms attached", () => {
    for (const provider of PROVIDERS.filter((name) => name !== "gateway")) {
      expect(providerOptionsFor({ provider, model: "m", apiKey: "k", gateway: { only: ["anthropic"], zeroDataRetention: true } })).toBeUndefined();
    }
  });
});
