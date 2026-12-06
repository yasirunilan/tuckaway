import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createGateway, type EmbeddingModel, type JSONValue, type LanguageModel } from "ai";

import { AiConfigError, type JobConfig } from "./config";
import { createFakeEmbeddingModel, createFakeLanguageModel } from "./fake";

// This file is the only place that knows about individual providers.

export function languageModelFor(job: JobConfig): LanguageModel {
  const settings = { apiKey: job.apiKey, baseURL: job.baseUrl };
  switch (job.provider) {
    case "anthropic":
      return createAnthropic(settings).languageModel(job.model);
    case "openai":
      return createOpenAI(settings).languageModel(job.model);
    case "google":
      return createGoogle(settings).languageModel(job.model);
    case "gateway":
      // Vercel AI Gateway: one key, model ids written as "vendor/model".
      return createGateway(settings).languageModel(job.model);
    case "openai-compatible":
      return createOpenAICompatible({
        name: "openai-compatible",
        apiKey: job.apiKey,
        baseURL: job.baseUrl!,
      }).languageModel(job.model);
    case "fake":
      return createFakeLanguageModel();
  }
}

/** How much a model is asked to reason before it answers, in the AI SDK's own provider-neutral words. */
export type Reasoning = "none" | "provider-default";

/**
 * Describing one item needs no reasoning, and reasoning is billed and comes
 * out of the reply's output limit. The AI SDK turns "none" into each
 * provider's own setting, and into the lowest level for a model that cannot
 * switch reasoning off. An openai-compatible endpoint is the exception: the
 * SDK passes the value on as it is, and a server that does not know the
 * setting may refuse the whole request, so nothing is asked of it.
 */
export function reasoningFor(job: JobConfig): Reasoning {
  return job.provider === "openai-compatible" ? "provider-default" : "none";
}

/** Options sent with every request of a job, keyed by provider as the AI SDK expects. */
export type ProviderOptions = Record<string, Record<string, JSONValue>>;

/**
 * What a job asks the provider for on every request, beyond the prompt: for
 * the gateway, the companies it may use and whether it must keep nothing.
 * Undefined when there is nothing to ask, so the request is the one it was
 * before these settings existed. Only the gateway reads them; a provider's
 * own key already reaches one company.
 */
export function providerOptionsFor(job: JobConfig): ProviderOptions | undefined {
  if (job.provider !== "gateway" || !job.gateway) return undefined;
  const gateway: Record<string, JSONValue> = {};
  if (job.gateway.only) gateway.only = job.gateway.only;
  if (job.gateway.zeroDataRetention) gateway.zeroDataRetention = true;
  return Object.keys(gateway).length > 0 ? { gateway } : undefined;
}

export function embeddingModelFor(job: JobConfig): EmbeddingModel {
  const settings = { apiKey: job.apiKey, baseURL: job.baseUrl };
  switch (job.provider) {
    case "openai":
      return createOpenAI(settings).embeddingModel(job.model);
    case "google":
      return createGoogle(settings).embeddingModel(job.model);
    case "gateway":
      return createGateway(settings).embeddingModel(job.model);
    case "openai-compatible":
      return createOpenAICompatible({
        name: "openai-compatible",
        apiKey: job.apiKey,
        baseURL: job.baseUrl!,
      }).embeddingModel(job.model);
    case "fake":
      return createFakeEmbeddingModel();
    case "anthropic":
      throw new AiConfigError("Anthropic has no embedding models.");
  }
}
