import { z } from "zod";

export const PROVIDERS = ["anthropic", "openai", "google", "gateway", "openai-compatible", "fake"] as const;
export type Provider = (typeof PROVIDERS)[number];

export type JobConfig = {
  provider: Provider;
  model: string;
  apiKey?: string;
  baseUrl?: string;
};

export type AiConfig = {
  describe: JobConfig;
  /** null means embeddings are off and search is keyword-only. */
  embed: JobConfig | null;
};

export class AiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiConfigError";
  }
}

const DEFAULT_DESCRIBE = { provider: "anthropic", model: "claude-haiku-5-5" } as const;

/**
 * The built-in stand-in models. They call no provider, so a local setup needs
 * no key. The ids are fixed because they are stored with every result. The
 * embedding id changes whenever the fake vectors do (v2 added a synonym
 * list), so vectors of two versions are never compared with each other.
 */
export const FAKE_MODELS = { AI_DESCRIBE: "describe-v1", AI_EMBED: "embed-v2" } as const;

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

function readJob(env: Record<string, string | undefined>, prefix: string): Partial<JobConfig> {
  const provider = optional.parse(env[`${prefix}_PROVIDER`]);
  if (provider !== undefined && !PROVIDERS.includes(provider as Provider)) {
    throw new AiConfigError(
      `${prefix}_PROVIDER is "${provider}". Use one of: ${PROVIDERS.join(", ")}.`,
    );
  }
  const baseUrl = optional.parse(env[`${prefix}_BASE_URL`]);
  if (baseUrl !== undefined && !/^https?:\/\//i.test(baseUrl)) {
    throw new AiConfigError(`${prefix}_BASE_URL must start with http:// or https://.`);
  }
  return {
    provider: provider as Provider | undefined,
    model: optional.parse(env[`${prefix}_MODEL`]),
    apiKey: optional.parse(env[`${prefix}_API_KEY`]),
    baseUrl,
  };
}

function finishJob(job: Partial<JobConfig>, prefix: keyof typeof FAKE_MODELS): JobConfig {
  if (job.provider === "fake") {
    const model = FAKE_MODELS[prefix];
    if (job.model !== undefined && job.model !== model) {
      throw new AiConfigError(`${prefix}_MODEL must be blank or "${model}" when the provider is fake.`);
    }
    return { provider: "fake", model };
  }
  if (!job.provider) throw new AiConfigError(`${prefix}_PROVIDER is not set.`);
  if (!job.model) throw new AiConfigError(`${prefix}_MODEL is not set.`);
  if (job.provider === "openai-compatible" && !job.baseUrl) {
    throw new AiConfigError(`${prefix}_BASE_URL is required for an openai-compatible endpoint.`);
  }
  // A local endpoint may need no key, so only the hosted providers require one.
  if (job.provider !== "openai-compatible" && !job.apiKey) {
    throw new AiConfigError(`${prefix}_API_KEY is not set.`);
  }
  return job as JobConfig;
}

/**
 * The embed job's settings alone, or null when embeddings are off. For a
 * caller that never describes anything, such as search: it must work whether
 * or not the describe job is set up.
 */
export function readEmbedConfig(env: Record<string, string | undefined> = process.env): JobConfig | null {
  const embed = readJob(env, "AI_EMBED");
  if (embed.provider === "anthropic") {
    throw new AiConfigError(
      "AI_EMBED_PROVIDER cannot be anthropic: Anthropic has no embedding models. Use openai, google, gateway or openai-compatible.",
    );
  }
  return embed.provider !== undefined || embed.model !== undefined ? finishJob(embed, "AI_EMBED") : null;
}

/**
 * Read the AI settings. Each job (describe, embed) picks its own provider,
 * model, key and endpoint, so they can come from different vendors.
 */
export function readAiConfig(env: Record<string, string | undefined> = process.env): AiConfig {
  const describe = readJob(env, "AI_DESCRIBE");
  if (!describe.provider && !describe.model) Object.assign(describe, DEFAULT_DESCRIBE);

  const embed = readEmbedConfig(env);

  return {
    describe: finishJob(describe, "AI_DESCRIBE"),
    embed,
  };
}
