import { describe, expect, it } from "vitest";

import { LIVE_MODEL, MAX_CAP_USD, readLiveSettings } from "./live/guards";

// What the paid part of the live check of search order (USE-42) refuses to
// run with. No stack, no model, no network: these only read settings.

const APPROVED = { AI_EMBED_PROVIDER: "gateway", AI_EMBED_MODEL: "openai/text-embedding-3-small", LIVE_SPEND_CAP_USD: "0.01" };

describe("the live check's settings", () => {
  it("takes the approved model at its default price, or at a price set at or above it", () => {
    expect(readLiveSettings(APPROVED)).toEqual({ capUsd: 0.01, pricePerMTok: LIVE_MODEL.pricePerMTok, rehearsal: false });
    expect(readLiveSettings({ ...APPROVED, AI_EMBED_PRICE_PER_MTOK: "" }).pricePerMTok).toBe(0.02);
    expect(readLiveSettings({ ...APPROVED, AI_EMBED_PRICE_PER_MTOK: "0.02" }).pricePerMTok).toBe(0.02);
    expect(readLiveSettings({ ...APPROVED, AI_EMBED_PRICE_PER_MTOK: "0.13" }).pricePerMTok).toBe(0.13);
    expect(readLiveSettings({ ...APPROVED, LIVE_SPEND_CAP_USD: String(MAX_CAP_USD) }).capUsd).toBe(MAX_CAP_USD);
  });

  it.each(["0", "0.0", "0.0002", "0.019", ".01"])("refuses the approved model priced at %s, which would loosen the cap", (price) => {
    expect(() => readLiveSettings({ ...APPROVED, AI_EMBED_PRICE_PER_MTOK: price })).toThrow(/AI_EMBED_PRICE_PER_MTOK/);
  });

  it("takes the built-in fake model as a free rehearsal, at any price", () => {
    expect(readLiveSettings({ AI_EMBED_PROVIDER: "fake", LIVE_SPEND_CAP_USD: "0.01" })).toEqual({ capUsd: 0.01, pricePerMTok: 0, rehearsal: true });
    expect(readLiveSettings({ AI_EMBED_PROVIDER: "fake", AI_EMBED_PRICE_PER_MTOK: "2", LIVE_SPEND_CAP_USD: "0.01" }).pricePerMTok).toBe(2);
  });

  it.each([
    ["another model of the gateway", { AI_EMBED_MODEL: "openai/text-embedding-3-large" }],
    ["the same model through another provider", { AI_EMBED_PROVIDER: "openai", AI_EMBED_MODEL: "text-embedding-3-small" }],
    ["no embedding model", { AI_EMBED_PROVIDER: undefined, AI_EMBED_MODEL: undefined }],
  ])("refuses %s", (_what, change) => {
    expect(() => readLiveSettings({ ...APPROVED, ...change })).toThrow(/approved for openai\/text-embedding-3-small/);
  });

  it.each([undefined, "", "0", "-0.01", "0.06", "1", "1e-2", "0.01 USD", "NaN", "Infinity"])("refuses a cap of %s", (cap) => {
    expect(() => readLiveSettings({ ...APPROVED, LIVE_SPEND_CAP_USD: cap })).toThrow(/LIVE_SPEND_CAP_USD/);
  });
});
