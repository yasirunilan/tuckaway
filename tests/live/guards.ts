import { readBudgetSettings } from "@/lib/ai/budget";
import { readEmbedModel } from "@/lib/ai/config";

// The settings the paid part of the live check of search order (USE-42)
// refuses to run with. Kept apart from the harness so a unit test can hold
// them without a stack or a model: tests/live-guards.test.ts.

/** The most a run may be allowed to spend, whatever LIVE_SPEND_CAP_USD says, so a typo cannot lift it. */
export const MAX_CAP_USD = 0.05;

/** The one model the owner's approval covers, and its published price in US dollars per million tokens. */
export const LIVE_MODEL = { provider: "gateway", model: "openai/text-embedding-3-small", pricePerMTok: 0.02 } as const;

export type LiveSettings = {
  capUsd: number;
  /** US dollars per million embedding tokens, from the app's own budget settings. */
  pricePerMTok: number;
  /** The built-in fake model: a free run of the harness, whose numbers say nothing about search order. */
  rehearsal: boolean;
};

/**
 * The cap, the price and the model, or an error before anything is spent.
 * The cap is worked out from the price setting, so for the approved model a
 * price under its published one would loosen the cap, and 0 would switch it
 * off: that is refused. Blank uses the default, which is the published price.
 */
export function readLiveSettings(env: Record<string, string | undefined>): LiveSettings {
  const text = env.LIVE_SPEND_CAP_USD?.trim() ?? "";
  const capUsd = /^\d*\.?\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(capUsd > 0 && capUsd <= MAX_CAP_USD)) throw new Error(`LIVE_SPEND_CAP_USD must be a plain decimal above 0 and at most ${MAX_CAP_USD}.`);

  const ref = readEmbedModel(env);
  const rehearsal = ref?.provider === "fake";
  if (!ref || (!rehearsal && (ref.provider !== LIVE_MODEL.provider || ref.model !== LIVE_MODEL.model))) {
    throw new Error("The live check is approved for openai/text-embedding-3-small through Vercel AI Gateway only. For another model, stop and ask the owner.");
  }
  const pricePerMTok = readBudgetSettings(env).prices.embed;
  if (!rehearsal && !(pricePerMTok >= LIVE_MODEL.pricePerMTok)) {
    throw new Error(`AI_EMBED_PRICE_PER_MTOK is under ${LIVE_MODEL.pricePerMTok}, which would loosen the spending cap. Leave it blank or set it to at least ${LIVE_MODEL.pricePerMTok}.`);
  }
  return { capUsd, pricePerMTok, rehearsal };
}
