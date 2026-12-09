import { describe, expect, it } from "vitest";

import { DEFAULT_SEARCH_SETTINGS, readSearchSettings, SearchConfigError } from "./config";
import { createSearchLogger, safeSearchLogFields } from "./log";
import { meaningFromEnv, searchSendsQueries } from "./meaning";
import { cleanQuery, MAX_QUERY_LENGTH, parseSearch } from "./query";
import { searchItems, type Meaning } from "./search";
import { stubClient } from "./testing";

describe("search settings", () => {
  it("uses the defaults when nothing is set or the values are blank", () => {
    expect(readSearchSettings({})).toEqual(DEFAULT_SEARCH_SETTINGS);
    expect(readSearchSettings({ SEARCH_MIN_SIMILARITY: " ", SEARCH_STRONG_SIMILARITY: "", SEARCH_DAILY_EMBED_CAP: "", SEARCH_EMBED_TIMEOUT_MS: "  " })).toEqual(DEFAULT_SEARCH_SETTINGS);
    expect(DEFAULT_SEARCH_SETTINGS).toEqual({ minSimilarity: 0.3, strongSimilarity: 0.45, dailyEmbedCap: 200, embedTimeoutMs: 2500 });
  });

  it("reads values inside their ranges", () => {
    expect(readSearchSettings({ SEARCH_MIN_SIMILARITY: "0.5", SEARCH_STRONG_SIMILARITY: "0.6", SEARCH_DAILY_EMBED_CAP: "0", SEARCH_EMBED_TIMEOUT_MS: "100" })).toEqual({
      minSimilarity: 0.5,
      strongSimilarity: 0.6,
      dailyEmbedCap: 0,
      embedTimeoutMs: 100,
    });
    expect(readSearchSettings({ SEARCH_MIN_SIMILARITY: "0", SEARCH_EMBED_TIMEOUT_MS: "5000" })).toMatchObject({ minSimilarity: 0, strongSimilarity: 0.45, embedTimeoutMs: 5000 });
    expect(readSearchSettings({ SEARCH_MIN_SIMILARITY: " 0.99 ", SEARCH_STRONG_SIMILARITY: "1" })).toMatchObject({ minSimilarity: 0.99, strongSimilarity: 1 });
    expect(readSearchSettings({ SEARCH_STRONG_SIMILARITY: " .31 " }).strongSimilarity).toBe(0.31);
  });

  it.each([
    ["at the floor", { SEARCH_STRONG_SIMILARITY: "0.3" }],
    ["under the floor", { SEARCH_STRONG_SIMILARITY: "0.2" }],
    ["at a raised floor", { SEARCH_MIN_SIMILARITY: "0.6", SEARCH_STRONG_SIMILARITY: "0.6" }],
    // A floor raised to the default mark or past it needs the mark raised too.
    ["left at its default under a raised floor", { SEARCH_MIN_SIMILARITY: "0.5" }],
    ["with a floor of 1, which leaves no room above it", { SEARCH_MIN_SIMILARITY: "1", SEARCH_STRONG_SIMILARITY: "1" }],
  ])("treats a strong mark %s as a configuration error", (_what, env) => {
    expect(() => readSearchSettings(env)).toThrow(SearchConfigError);
  });

  it.each([
    ["SEARCH_MIN_SIMILARITY", "1.01"],
    ["SEARCH_MIN_SIMILARITY", "-0.1"],
    ["SEARCH_MIN_SIMILARITY", "half"],
    ["SEARCH_MIN_SIMILARITY", "NaN"],
    ["SEARCH_MIN_SIMILARITY", "1e-1"],
    ["SEARCH_STRONG_SIMILARITY", "1.01"],
    ["SEARCH_STRONG_SIMILARITY", "-0.5"],
    ["SEARCH_STRONG_SIMILARITY", "strong"],
    ["SEARCH_STRONG_SIMILARITY", "NaN"],
    ["SEARCH_STRONG_SIMILARITY", "Infinity"],
    ["SEARCH_STRONG_SIMILARITY", "4.5e-1"],
    ["SEARCH_DAILY_EMBED_CAP", "-1"],
    ["SEARCH_DAILY_EMBED_CAP", "1.5"],
    ["SEARCH_DAILY_EMBED_CAP", "1000001"],
    ["SEARCH_DAILY_EMBED_CAP", "unlimited"],
    ["SEARCH_EMBED_TIMEOUT_MS", "99"],
    ["SEARCH_EMBED_TIMEOUT_MS", "5001"],
    ["SEARCH_EMBED_TIMEOUT_MS", "0x64"],
  ])("treats %s=%s as a configuration error, never as a default", (name, value) => {
    expect(() => readSearchSettings({ [name]: value })).toThrow(SearchConfigError);
  });
});

describe("the meaning half, from settings", () => {
  it("is off when no embedding model is set, whatever else is or is not", () => {
    expect(meaningFromEnv({})).toEqual({ state: "off" });
    // Search does not need the describe job, and is not stopped by its settings.
    expect(meaningFromEnv({ AI_DESCRIBE_PROVIDER: "openai" })).toEqual({ state: "off" });
    // With no model, the search settings are not read.
    expect(meaningFromEnv({ SEARCH_DAILY_EMBED_CAP: "nonsense" })).toEqual({ state: "off" });
  });

  it("is on with the fake model, which needs no key", async () => {
    const meaning = meaningFromEnv({ AI_EMBED_PROVIDER: "fake", SEARCH_MIN_SIMILARITY: "0.4" });
    if (meaning.state !== "on") throw new Error("expected the meaning half to be on");
    expect(meaning.embedder.model).toBe("fake/embed-v2");
    expect(meaning.settings).toEqual({ ...DEFAULT_SEARCH_SETTINGS, minSimilarity: 0.4 });
    // The ceiling's settings come with it: the default ceilings, the default describe model's prices, the fake embed's 0.
    expect(meaning.budget).toEqual({ userCeilingUsd: 0.1, appCeilingUsd: 1, prices: { describeInput: 0.1, describeOutput: 0.5, embed: 0 }, typicalImageTokens: { input: 6000, output: 2000, embed: 1000 } });
    expect((await meaning.embedder.embed("car", { maxRetries: 0 }))?.embedding).toHaveLength(64);
  });

  it.each([
    ["a model with no key", { AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small" }],
    ["a provider with no model", { AI_EMBED_PROVIDER: "openai", AI_EMBED_API_KEY: "k" }],
    ["a provider that has no embedding models", { AI_EMBED_PROVIDER: "anthropic", AI_EMBED_MODEL: "x", AI_EMBED_API_KEY: "k" }],
    ["an unknown provider", { AI_EMBED_PROVIDER: "nope" }],
    ["a search setting outside its range", { AI_EMBED_PROVIDER: "fake", SEARCH_EMBED_TIMEOUT_MS: "5" }],
    ["a strong mark at the floor", { AI_EMBED_PROVIDER: "fake", SEARCH_MIN_SIMILARITY: "0.4", SEARCH_STRONG_SIMILARITY: "0.4" }],
    // A wrong ceiling setting stops paid calls, never lifts the ceiling.
    ["a ceiling that is not a number", { AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_PER_USER_USD: "1e3" }],
    ["an embed model with no price", { AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "unpriced-model", AI_EMBED_API_KEY: "k" }],
    ["a describe model with no price", { AI_EMBED_PROVIDER: "fake", AI_DESCRIBE_PROVIDER: "google", AI_DESCRIBE_MODEL: "unpriced-model" }],
  ])("is a configuration error with %s", (_name, env) => {
    expect(meaningFromEnv(env)).toEqual({ state: "config_error" });
  });

  it("sends queries to the provider only when the meaning half is on", () => {
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake" })).toBe(true);
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small", AI_EMBED_API_KEY: "k" })).toBe(true);
    // No model: keyword only.
    expect(searchSendsQueries({})).toBe(false);
    expect(searchSendsQueries({ AI_DESCRIBE_PROVIDER: "openai" })).toBe(false);
    // Wrong settings: keyword only, so nothing is sent either.
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small" })).toBe(false);
  });

  it("sends none when the daily embed cap is 0", () => {
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", SEARCH_DAILY_EMBED_CAP: "0" })).toBe(false);
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", SEARCH_DAILY_EMBED_CAP: "1" })).toBe(true);
  });

  it("sends none when the per-user daily AI ceiling is 0", () => {
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_PER_USER_USD: "0" })).toBe(false);
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_PER_USER_USD: "0.01" })).toBe(true);
  });

  it("sends none when the whole app's daily AI ceiling is 0, or in the wrong form (USE-100)", () => {
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_APP_USD: "0" })).toBe(false);
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_APP_USD: "1e3" })).toBe(false);
    expect(meaningFromEnv({ AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_APP_USD: "1e3" }).state).toBe("config_error");
    expect(searchSendsQueries({ AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_APP_USD: "0.01" })).toBe(true);
  });

  it("takes no daily embed cap above the 1,000 query embeddings the database counts (USE-100)", () => {
    expect(meaningFromEnv({ AI_EMBED_PROVIDER: "fake", SEARCH_DAILY_EMBED_CAP: "1000" }).state).toBe("on");
    expect(meaningFromEnv({ AI_EMBED_PROVIDER: "fake", SEARCH_DAILY_EMBED_CAP: "1001" }).state).toBe("config_error");
  });

  // The Settings line and search itself must agree: run a real search for each
  // setting, nothing spent and nothing counted, and see whether the embedder is asked.
  it.each([
    ["the fake model", { AI_EMBED_PROVIDER: "fake" }],
    ["no model", {}],
    ["wrong settings", { AI_EMBED_PROVIDER: "fake", SEARCH_EMBED_TIMEOUT_MS: "5" }],
    ["a strong mark under the floor", { AI_EMBED_PROVIDER: "fake", SEARCH_STRONG_SIMILARITY: "0.1" }],
    ["a cap of 0", { AI_EMBED_PROVIDER: "fake", SEARCH_DAILY_EMBED_CAP: "0" }],
    ["a ceiling of 0", { AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_PER_USER_USD: "0" }],
    ["a cap of 0 and a ceiling of 0", { AI_EMBED_PROVIDER: "fake", SEARCH_DAILY_EMBED_CAP: "0", AI_DAILY_CEILING_PER_USER_USD: "0" }],
    ["the whole app's ceiling at 0", { AI_EMBED_PROVIDER: "fake", AI_DAILY_CEILING_APP_USD: "0" }],
  ])("agrees with search itself, with %s", async (_, env: Record<string, string>) => {
    const meaning = meaningFromEnv(env);
    let asked = 0;
    const counted: Meaning =
      meaning.state === "on"
        ? {
            ...meaning,
            embedder: {
              ...meaning.embedder,
              embed: (...args) => {
                asked += 1;
                return meaning.embedder.embed(...args);
              },
            },
          }
        : meaning;
    const { client } = stubClient({ usage: { data: [], error: null } });
    await searchItems(client, "11111111-1111-4111-8111-111111111111", "car", { meaning: counted, storageBase: "http://storage.test", today: "2026-12-06", defer() {} });
    expect(asked > 0).toBe(searchSendsQueries(env));
  });
});

describe("the search request", () => {
  it("accepts one field, q, and returns it cleaned", () => {
    expect(parseSearch({ q: "  pricing guide " })).toEqual({ ok: true, query: "pricing guide" });
    expect(parseSearch({ q: "a" })).toEqual({ ok: true, query: "a" });
    expect(parseSearch({ q: "é".repeat(MAX_QUERY_LENGTH) })).toMatchObject({ ok: true });
    // Trimmed before it is counted.
    expect(parseSearch({ q: ` ${"é".repeat(MAX_QUERY_LENGTH)} ` })).toMatchObject({ ok: true });
  });

  it.each([
    [null, "invalid_json"],
    ["q", "invalid_json"],
    [[], "invalid_json"],
    [{}, "invalid_query"],
    [{ q: 1 }, "invalid_query"],
    [{ q: "" }, "invalid_query"],
    [{ q: "\u0000" }, "invalid_query"],
    [{ q: "a\ud800" }, "invalid_query"],
    [{ q: "\n \t" }, "invalid_query"],
    [{ q: "é".repeat(MAX_QUERY_LENGTH + 1) }, "query_too_long"],
    [{ q: "x".repeat(100_000) }, "query_too_long"],
    [{ q: "x", user: "y" }, "unknown_field"],
    [{ query: "x" }, "unknown_field"],
  ])("refuses %j as %s", (body, code) => {
    expect(parseSearch(body)).toEqual({ ok: false, code });
  });

  it("turns control characters into spaces and trims", () => {
    expect(cleanQuery("\tpricing\r\nguide\u0085 ")).toBe("pricing  guide");
    expect(cleanQuery(" \n ")).toBe("");
    // Letters of any script, marks and joiners are left as they are.
    expect(cleanQuery("ශ්‍රී ලංකා")).toBe("ශ්‍රී ලංකා");
  });
});

describe("the search log", () => {
  it("keeps only the allow-listed fields, and only in their shapes", () => {
    const fields = {
      event: "search",
      outcome: "ok",
      embed: "timeout",
      counted: "failed",
      results: 12,
      ms: 40,
      // Everything below must be dropped.
      query: "divorce lawyer",
      q: "divorce lawyer",
      length: 14,
      userId: "11111111-1111-4111-8111-111111111111",
      error: new Error("divorce lawyer"),
      terms: ["divorce", "lawyer"],
    };
    expect(safeSearchLogFields(fields)).toEqual({ event: "search", outcome: "ok", embed: "timeout", counted: "failed", results: 12, ms: 40 });
  });

  it("drops an allowed field whose value is not a fixed code or a count", () => {
    expect(safeSearchLogFields({ event: "search", outcome: "divorce lawyer", embed: { text: "x" }, counted: "No", results: "12", ms: -1 })).toEqual({ event: "search" });
    expect(safeSearchLogFields({ outcome: "a".repeat(41), results: Number.NaN, ms: Number.POSITIVE_INFINITY })).toEqual({});
  });

  it("writes one JSON line marked as coming from search", () => {
    const lines: string[] = [];
    createSearchLogger((line) => lines.push(line))({ event: "search", outcome: "ok", embed: "off", results: 0, ms: 3 });
    expect(lines).toEqual(['{"source":"search","event":"search","outcome":"ok","embed":"off","results":0,"ms":3}']);
  });
});
