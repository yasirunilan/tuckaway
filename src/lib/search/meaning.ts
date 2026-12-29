import { createEmbedderFromConfig } from "@/lib/ai/adapter";
import { readBudgetSettings } from "@/lib/ai/budget";
import { readEmbedConfig } from "@/lib/ai/config";

import { readSearchSettings } from "./config";
import { queriesReachProvider, type Meaning } from "./search";

/**
 * The meaning half of search, from settings. With no embedding model set it
 * is off, and the search settings are not read at all. Wrong settings, for
 * the model, for search or for the daily AI ceiling (`src/lib/ai/budget.ts`),
 * are a configuration error: searches then run by
 * keyword, and each one's log line says `config_error` until it is fixed.
 * The provider is reached only through the AI adapter (`src/lib/ai/`).
 */
export function meaningFromEnv(env: Record<string, string | undefined> = process.env): Meaning {
  try {
    const embedder = createEmbedderFromConfig(readEmbedConfig(env));
    if (!embedder) return { state: "off" };
    // A wrong budget setting stops paid calls here as in the worker: search
    // goes on by keyword.
    return { state: "on", embedder, settings: readSearchSettings(env), budget: readBudgetSettings(env) };
  } catch {
    // The cause is not logged from here: only fixed codes leave search.
    return { state: "config_error" };
  }
}

/**
 * Whether a search sends what is typed to the embedding provider, decided from
 * the same settings and the same rule `searchItems` uses
 * (`queriesReachProvider`). Not with no embedding model, wrong settings, a
 * daily embed cap of 0 or a per-user daily AI ceiling of 0: search then runs
 * by keyword alone and no query leaves the app's own server. Settings says so
 * in "What's sent to an AI provider" (USE-55, threat 27).
 */
export function searchSendsQueries(env: Record<string, string | undefined> = process.env): boolean {
  return queriesReachProvider(meaningFromEnv(env));
}
