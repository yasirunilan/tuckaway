import { z } from "zod";

export const PROVIDERS = ["anthropic", "openai", "google", "gateway", "openai-compatible", "fake"] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * What a job sent through Vercel AI Gateway asks the gateway for. Left out,
 * the gateway may serve a call through any company that offers the model,
 * under that company's own retention terms.
 */
export type GatewayTerms = {
  /** The only companies (gateway provider slugs) that may serve a call. */
  only?: string[];
  /** Serve a call only through companies with a zero data retention agreement with Vercel. */
  zeroDataRetention?: boolean;
};

export type JobConfig = {
  provider: Provider;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  /** Set only when the provider is gateway and a gateway setting is filled in. */
  gateway?: GatewayTerms;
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
 * The provider names Vercel AI Gateway accepts in `only`, as listed under
 * "Available providers" at
 * https://vercel.com/docs/ai-gateway/models-and-providers/provider-options#available-providers
 * (read 6 December 2026; the filtering page,
 * https://vercel.com/docs/ai-gateway/models-and-providers/provider-filtering-and-ordering,
 * points there for "the full list of provider slugs"), plus `token-pass`,
 * which the same page names in a note, plus `vertexAnthropic`. That page
 * (last updated 2 December 2026, read again 6 December 2026) lists only
 * `vertex` for Google, but the gateway serves Claude on Vertex under
 * `vertexAnthropic`: its public endpoint list,
 * https://ai-gateway.vercel.sh/v1/models/anthropic/claude-haiku-5.5/endpoints
 * (read 6 December 2026), gives that as the `provider_name`, and the USE-39
 * live check got it back in the gateway's list of available providers. Names
 * are compared as written, so its capital A must be kept. What the gateway
 * answers for a name it does not know is not documented and has not been
 * seen, so a misspelt name is refused here, before any request. A provider
 * Vercel adds later is refused too until it is added to this list.
 */
export const GATEWAY_PROVIDER_SLUGS: ReadonlySet<string> = new Set([
  "alibaba", "anthropic", "assemblyai", "azure", "baseten", "bedrock", "bfl", "boundless", "browserbase", "bytedance",
  "callstack", "cerebras", "claudeaws", "cohere", "crusoe", "deepinfra", "deepseek", "digitalocean", "elevenlabs",
  "elorian", "exa", "fireworks", "fish-audio", "friendli", "google", "groq", "heygen", "humansand", "inception",
  "inference-net", "interfaze", "klingai", "liquid", "meituan", "meta", "minimax", "mistral", "mixedbread", "modaic",
  "modal", "moonshotai", "morph", "nace-ai", "nebius", "novita", "nvidia", "openai", "parallel", "parasail", "pareto",
  "particle", "perplexity", "piris", "prodia", "quiverai", "recraft", "recursive", "reflection", "relace", "runinfra",
  "runware", "sail-research", "sakana", "scaledown", "scx-ai", "stealth", "stepfun", "streamlake", "subconscious",
  "subquadratic", "tako", "telnyx", "tencent", "thinkingmachines", "togetherai", "token-pass", "topaz", "typesafe-ai",
  "vertex", "vertexAnthropic", "voyage", "wafer", "xai", "xiaomi", "zai",
]);

const MAX_ONLY_PROVIDERS = 20;

/**
 * The gateway settings. They apply to every job whose provider is gateway, so
 * one list can name the companies for both jobs: the gateway matches each
 * name against the companies that offer the model asked for. They are read
 * only for a job whose provider is gateway; with no such job they are not
 * read at all. A value that is not understood is an error, never ignored: a
 * typo must not quietly send content to companies the deployer meant to
 * leave out. The error names the setting, never its value.
 */
export function readGatewayTerms(env: Record<string, string | undefined> = process.env): GatewayTerms | undefined {
  const terms: GatewayTerms = {};

  const only = optional.parse(env.AI_GATEWAY_ONLY_PROVIDERS);
  if (only !== undefined) {
    const slugs = [...new Set(only.split(",").map((slug) => slug.trim()).filter(Boolean))];
    if (slugs.length === 0 || slugs.length > MAX_ONLY_PROVIDERS || !slugs.every((slug) => GATEWAY_PROVIDER_SLUGS.has(slug))) {
      throw new AiConfigError(
        `AI_GATEWAY_ONLY_PROVIDERS must be 1 to ${MAX_ONLY_PROVIDERS} names from Vercel AI Gateway's list of providers, spelt as Vercel lists them, separated by commas.`,
      );
    }
    terms.only = slugs;
  }

  const zdr = optional.parse(env.AI_GATEWAY_ZERO_DATA_RETENTION)?.toLowerCase();
  if (zdr !== undefined) {
    if (zdr !== "true" && zdr !== "false") throw new AiConfigError("AI_GATEWAY_ZERO_DATA_RETENTION must be true, false or blank.");
    if (zdr === "true") terms.zeroDataRetention = true;
  }

  return Object.keys(terms).length > 0 ? terms : undefined;
}

function withGatewayTerms(job: JobConfig, env: Record<string, string | undefined>): JobConfig {
  if (job.provider !== "gateway") return job;
  const terms = readGatewayTerms(env);
  return terms ? { ...job, gateway: terms } : job;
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
  return embed.provider !== undefined || embed.model !== undefined ? withGatewayTerms(finishJob(embed, "AI_EMBED"), env) : null;
}

/** Which model a job uses, without its key or endpoint. */
export type ModelRef = { provider: Provider; model: string };

function refOf(job: Partial<JobConfig>, prefix: keyof typeof FAKE_MODELS): ModelRef {
  if (job.provider === "fake") return { provider: "fake", model: FAKE_MODELS[prefix] };
  if (!job.provider) throw new AiConfigError(`${prefix}_PROVIDER is not set.`);
  if (!job.model) throw new AiConfigError(`${prefix}_MODEL is not set.`);
  return { provider: job.provider, model: job.model };
}

// The jobs' models, for pricing. Unlike `readAiConfig` they need no key:
// search prices a describe model it never calls, and must not fail because
// the describe key is missing. Each throws `AiConfigError` when its job's
// settings are wrong.

export function readDescribeModel(env: Record<string, string | undefined> = process.env): ModelRef {
  const describe = readJob(env, "AI_DESCRIBE");
  if (!describe.provider && !describe.model) Object.assign(describe, DEFAULT_DESCRIBE);
  return refOf(describe, "AI_DESCRIBE");
}

/** Null when embeddings are off. */
export function readEmbedModel(env: Record<string, string | undefined> = process.env): ModelRef | null {
  const embed = readJob(env, "AI_EMBED");
  return embed.provider !== undefined || embed.model !== undefined ? refOf(embed, "AI_EMBED") : null;
}

/** Whether any embed setting is filled in, even a wrong one. */
export const embedSettingsGiven = (env: Record<string, string | undefined> = process.env) =>
  Boolean(env.AI_EMBED_PROVIDER?.trim() || env.AI_EMBED_MODEL?.trim());

/**
 * Read the AI settings. Each job (describe, embed) picks its own provider,
 * model, key and endpoint, so they can come from different vendors.
 */
export function readAiConfig(env: Record<string, string | undefined> = process.env): AiConfig {
  const describe = readJob(env, "AI_DESCRIBE");
  if (!describe.provider && !describe.model) Object.assign(describe, DEFAULT_DESCRIBE);

  const embed = readEmbedConfig(env);

  return {
    describe: withGatewayTerms(finishJob(describe, "AI_DESCRIBE"), env),
    embed,
  };
}
