import type { ModelRef } from "./config";

// Default prices, in US dollars per million tokens, for the models this app
// is set up with by default. Any other model has no default: its deployer
// states its price in a setting, or paid calls stop (see budget.ts).
//
// Source: the Vercel AI Gateway model catalogue, read on 6 December 2026
// through its model lookup. No live call was made. The describe prices are
// the tier up to 100,000 input tokens; above it the gateway lists a price 5
// times higher, and regional routing (which this app does not ask for) adds
// 10%. The direct Anthropic and OpenAI providers are given the gateway's
// published price; their own price lists were not checked (threat 112).

export type DescribePrice = { input: number; output: number };

const DESCRIBE_PRICES: Record<string, DescribePrice> = {
  "gateway:anthropic/claude-haiku-5.5": { input: 0.1, output: 0.5 },
  "anthropic:claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

const EMBED_PRICES: Record<string, number> = {
  "gateway:openai/text-embedding-3-small": 0.02,
  "openai:text-embedding-3-small": 0.02,
};

const key = (ref: ModelRef) => `${ref.provider}:${ref.model}`;

/** The default describe price for exactly this model, or null when it has none. The built-in fake model costs nothing. */
export function defaultDescribePrice(ref: ModelRef): DescribePrice | null {
  if (ref.provider === "fake") return { input: 0, output: 0 };
  return Object.hasOwn(DESCRIBE_PRICES, key(ref)) ? DESCRIBE_PRICES[key(ref)] : null;
}

/** The default embed price for exactly this model, or null when it has none. */
export function defaultEmbedPrice(ref: ModelRef): number | null {
  if (ref.provider === "fake") return 0;
  return Object.hasOwn(EMBED_PRICES, key(ref)) ? EMBED_PRICES[key(ref)] : null;
}

/** Tokens one described item takes: the describe call's input and output, and its embedding. */
export type ItemTokens = { input: number; output: number; embed: number };

/**
 * A typical imported screenshot, for the import estimate (USE-56) until the
 * owner has 20 descriptions of their own in the last 7 days (decision 87).
 * The team's estimate from the live checks of 5 and 7 December 2026: about
 * 2,200 tokens of fixed request, 864 to 4,300 for a picture, and replies of
 * 300 to 4,000 tokens. About $0.0016 at the default prices, inside threat
 * 25's range of $0.001 to $0.005. An estimate, never a measurement of any
 * one account (threat 172).
 */
export const TYPICAL_IMPORTED_IMAGE_TOKENS: Readonly<ItemTokens> = { input: 6000, output: 2000, embed: 1000 };
