import { describe, expect, it } from "vitest";

import { AiConfigError, GATEWAY_PROVIDER_SLUGS, readAiConfig, readEmbedConfig, readGatewayTerms } from "./config";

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

describe("the gateway settings (USE-39)", () => {
  const gatewayJobs = {
    AI_DESCRIBE_PROVIDER: "gateway",
    AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5",
    AI_DESCRIBE_API_KEY: "k",
    AI_EMBED_PROVIDER: "gateway",
    AI_EMBED_MODEL: "openai/text-embedding-3-small",
    AI_EMBED_API_KEY: "k",
  };

  it("asks for nothing when both are blank or unset", () => {
    expect(readGatewayTerms({})).toBeUndefined();
    expect(readGatewayTerms({ AI_GATEWAY_ONLY_PROVIDERS: " ", AI_GATEWAY_ZERO_DATA_RETENTION: "" })).toBeUndefined();
    expect(readGatewayTerms({ AI_GATEWAY_ZERO_DATA_RETENTION: "false" })).toBeUndefined();
    const config = readAiConfig(gatewayJobs);
    expect(config.describe).not.toHaveProperty("gateway");
    expect(config.embed).not.toHaveProperty("gateway");
  });

  it("reads the provider list, trimmed and without repeats, and the retention switch", () => {
    expect(readGatewayTerms({ AI_GATEWAY_ONLY_PROVIDERS: " anthropic, openai ,anthropic,", AI_GATEWAY_ZERO_DATA_RETENTION: "TRUE" })).toEqual({
      only: ["anthropic", "openai"],
      zeroDataRetention: true,
    });
  });

  it("gives the same terms to both jobs when both go through the gateway", () => {
    const config = readAiConfig({ ...gatewayJobs, AI_GATEWAY_ONLY_PROVIDERS: "anthropic,openai", AI_GATEWAY_ZERO_DATA_RETENTION: "true" });
    const terms = { only: ["anthropic", "openai"], zeroDataRetention: true };
    expect(config.describe.gateway).toEqual(terms);
    expect(config.embed?.gateway).toEqual(terms);
    expect(readEmbedConfig({ ...gatewayJobs, AI_GATEWAY_ONLY_PROVIDERS: "openai" })?.gateway).toEqual({ only: ["openai"] });
  });

  it("leaves a job with a provider's own key untouched", () => {
    const config = readAiConfig({
      AI_DESCRIBE_PROVIDER: "anthropic",
      AI_DESCRIBE_MODEL: "claude-haiku-5-5",
      AI_DESCRIBE_API_KEY: "k",
      AI_EMBED_PROVIDER: "gateway",
      AI_EMBED_MODEL: "openai/text-embedding-3-small",
      AI_EMBED_API_KEY: "k",
      AI_GATEWAY_ONLY_PROVIDERS: "openai",
    });
    expect(config.describe).not.toHaveProperty("gateway");
    expect(config.embed?.gateway).toEqual({ only: ["openai"] });
  });

  it.each([
    [{ AI_GATEWAY_ONLY_PROVIDERS: "," }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ONLY_PROVIDERS: "Anthropic" }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ONLY_PROVIDERS: "anthropic;openai" }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ONLY_PROVIDERS: "-anthropic" }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ONLY_PROVIDERS: [...GATEWAY_PROVIDER_SLUGS].slice(0, 21).join(",") }, "AI_GATEWAY_ONLY_PROVIDERS"],
    // Misspelt, or a company's display name rather than its gateway name.
    [{ AI_GATEWAY_ONLY_PROVIDERS: "anthropic,opeanai" }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ONLY_PROVIDERS: "amazon-bedrock" }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ONLY_PROVIDERS: "microsoft" }, "AI_GATEWAY_ONLY_PROVIDERS"],
    [{ AI_GATEWAY_ZERO_DATA_RETENTION: "yes" }, "AI_GATEWAY_ZERO_DATA_RETENTION"],
    [{ AI_GATEWAY_ZERO_DATA_RETENTION: "1" }, "AI_GATEWAY_ZERO_DATA_RETENTION"],
  ])("refuses a value it does not understand rather than asking for less %#", (env, name) => {
    expect(() => readGatewayTerms(env)).toThrow(AiConfigError);
    expect(() => readGatewayTerms(env)).toThrow(name);
    expect(() => readAiConfig({ ...gatewayJobs, ...env })).toThrow(name);
  });

  it("names the setting in its error, never the value", () => {
    expect(() => readGatewayTerms({ AI_GATEWAY_ONLY_PROVIDERS: "anthropic,opeanai" })).toThrow(/^(?!.*opeanai).*AI_GATEWAY_ONLY_PROVIDERS/);
    expect(() => readGatewayTerms({ AI_GATEWAY_ZERO_DATA_RETENTION: "maybe" })).toThrow(/^(?!.*maybe).*AI_GATEWAY_ZERO_DATA_RETENTION/);
  });

  it("accepts the names Vercel lists, such as the ones that serve the default models", () => {
    expect(readGatewayTerms({ AI_GATEWAY_ONLY_PROVIDERS: "anthropic,bedrock,vertex,azure,openai" })?.only).toEqual(["anthropic", "bedrock", "vertex", "azure", "openai"]);
  });

  it("accepts every company the gateway named for the default describe model in the USE-39 live check, spelt as it named them", () => {
    const named = ["anthropic", "bedrock", "claudeaws", "vertexAnthropic"];
    expect(readGatewayTerms({ AI_GATEWAY_ONLY_PROVIDERS: named.join(",") })?.only).toEqual(named);
    expect(() => readGatewayTerms({ AI_GATEWAY_ONLY_PROVIDERS: "vertexanthropic" })).toThrow("AI_GATEWAY_ONLY_PROVIDERS");
  });

  it("are not read when no job uses the gateway, so a wrong value there does not stop other providers", () => {
    const own = {
      AI_DESCRIBE_PROVIDER: "anthropic",
      AI_DESCRIBE_MODEL: "claude-haiku-5-5",
      AI_DESCRIBE_API_KEY: "k",
      AI_EMBED_PROVIDER: "openai",
      AI_EMBED_MODEL: "text-embedding-3-small",
      AI_EMBED_API_KEY: "k",
      AI_GATEWAY_ONLY_PROVIDERS: "opeanai",
      AI_GATEWAY_ZERO_DATA_RETENTION: "maybe",
    };
    expect(readAiConfig(own).describe).not.toHaveProperty("gateway");
    expect(readEmbedConfig(own)).not.toHaveProperty("gateway");
    // The same values stop a job that does use the gateway.
    expect(() => readEmbedConfig({ ...own, AI_EMBED_PROVIDER: "gateway", AI_EMBED_MODEL: "openai/text-embedding-3-small" })).toThrow(AiConfigError);
    expect(() => readAiConfig({ ...own, AI_DESCRIBE_PROVIDER: "gateway", AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5" })).toThrow(AiConfigError);
  });
});
