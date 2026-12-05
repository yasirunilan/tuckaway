import { describe, expect, it } from "vitest";

import { AiConfigError, readAiConfig, readEmbedConfig } from "./config";

describe("readAiConfig", () => {
  it("defaults the describe job to Claude Haiku and leaves embeddings off", () => {
    const config = readAiConfig({ AI_DESCRIBE_API_KEY: "k" });
    expect(config.describe).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5" });
    expect(config.embed).toBeNull();
  });

  it("lets each job use a different provider", () => {
    const config = readAiConfig({
      AI_DESCRIBE_PROVIDER: "google",
      AI_DESCRIBE_MODEL: "some-vision-model",
      AI_DESCRIBE_API_KEY: "g",
      AI_EMBED_PROVIDER: "openai",
      AI_EMBED_MODEL: "some-embedding-model",
      AI_EMBED_API_KEY: "o",
    });
    expect(config.describe.provider).toBe("google");
    expect(config.embed).toMatchObject({ provider: "openai", model: "some-embedding-model" });
  });

  it("accepts one gateway key for both jobs", () => {
    const config = readAiConfig({
      AI_DESCRIBE_PROVIDER: "gateway",
      AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5",
      AI_DESCRIBE_API_KEY: "k",
      AI_EMBED_PROVIDER: "gateway",
      AI_EMBED_MODEL: "openai/text-embedding-3-small",
      AI_EMBED_API_KEY: "k",
    });
    expect(config.describe).toMatchObject({ provider: "gateway", model: "anthropic/claude-haiku-5.5" });
    expect(config.embed).toMatchObject({ provider: "gateway", model: "openai/text-embedding-3-small" });
  });

  it("accepts a local openai-compatible endpoint with no key", () => {
    const config = readAiConfig({
      AI_DESCRIBE_PROVIDER: "openai-compatible",
      AI_DESCRIBE_MODEL: "local-model",
      AI_DESCRIBE_BASE_URL: "http://localhost:11434/v1",
    });
    expect(config.describe.baseUrl).toBe("http://localhost:11434/v1");
    expect(config.describe.apiKey).toBeUndefined();
  });

  it("treats blank values as unset", () => {
    const config = readAiConfig({ AI_DESCRIBE_API_KEY: "k", AI_EMBED_PROVIDER: "  ", AI_EMBED_MODEL: "" });
    expect(config.embed).toBeNull();
  });

  it.each([
    [{ AI_DESCRIBE_PROVIDER: "acme", AI_DESCRIBE_MODEL: "m", AI_DESCRIBE_API_KEY: "k" }, /Use one of/],
    [{}, /AI_DESCRIBE_API_KEY is not set/],
    [{ AI_DESCRIBE_PROVIDER: "openai", AI_DESCRIBE_API_KEY: "k" }, /AI_DESCRIBE_MODEL is not set/],
    [{ AI_DESCRIBE_PROVIDER: "openai-compatible", AI_DESCRIBE_MODEL: "m" }, /AI_DESCRIBE_BASE_URL is required/],
    [{ AI_DESCRIBE_API_KEY: "k", AI_DESCRIBE_BASE_URL: "ftp://x" }, /must start with http/],
    [{ AI_DESCRIBE_API_KEY: "k", AI_EMBED_PROVIDER: "anthropic", AI_EMBED_MODEL: "m" }, /no embedding models/],
    [{ AI_DESCRIBE_API_KEY: "k", AI_EMBED_MODEL: "m" }, /AI_EMBED_PROVIDER is not set/],
  ])("rejects bad settings %#", (env, message) => {
    expect(() => readAiConfig(env)).toThrow(AiConfigError);
    expect(() => readAiConfig(env)).toThrow(message);
  });
});

describe("readEmbedConfig", () => {
  it("is null when no embedding model is set, whatever the describe settings are", () => {
    expect(readEmbedConfig({})).toBeNull();
    // The describe job is not set up here: readAiConfig would throw.
    expect(readEmbedConfig({ AI_DESCRIBE_PROVIDER: "openai" })).toBeNull();
    expect(readEmbedConfig({ AI_EMBED_PROVIDER: " ", AI_EMBED_MODEL: "" })).toBeNull();
  });

  it("reads the embed job without needing the describe job", () => {
    expect(readEmbedConfig({ AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small", AI_EMBED_API_KEY: "k" })).toMatchObject({ provider: "openai", model: "text-embedding-3-small" });
    expect(readEmbedConfig({ AI_EMBED_PROVIDER: "fake" })).toEqual({ provider: "fake", model: "embed-v2" });
  });

  it.each([
    [{ AI_EMBED_PROVIDER: "anthropic", AI_EMBED_MODEL: "m", AI_EMBED_API_KEY: "k" }, /no embedding models/],
    [{ AI_EMBED_MODEL: "m" }, /AI_EMBED_PROVIDER is not set/],
    [{ AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "m" }, /AI_EMBED_API_KEY is not set/],
    [{ AI_EMBED_PROVIDER: "fake", AI_EMBED_MODEL: "embed-v1" }, /must be blank or "embed-v2"/],
  ])("rejects bad settings %#", (env, message) => {
    expect(() => readEmbedConfig(env)).toThrow(AiConfigError);
    expect(() => readEmbedConfig(env)).toThrow(message);
  });
});
