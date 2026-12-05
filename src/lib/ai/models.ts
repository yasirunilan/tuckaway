import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createGateway, type EmbeddingModel, type LanguageModel } from "ai";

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
