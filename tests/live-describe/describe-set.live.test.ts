import { describe, expect, it } from "vitest";

import { createAiAdapterFromConfig } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";

import { failing } from "./checks";
import { APPROVED_ITEM_IDS, approvedItems, readDescribeLiveSettings } from "./guards";
import { runDescribeCheck } from "./runner";
import { SET } from "./set";

// The live check of descriptions (USE-65, decision 221). Run it only by hand:
//
//   LIVE_SPEND_CAP_USD=0.02 AI_DESCRIBE_PROVIDER=fake pnpm test:live:describe
//       the free rehearsal, with the built-in fake model
//   LIVE_SPEND_CAP_USD=<cap> AI_DESCRIBE_PROVIDER=gateway \
//     AI_DESCRIBE_MODEL=anthropic/claude-haiku-5.5 AI_DESCRIBE_API_KEY=... pnpm test:live:describe
//       the paid check: needs the owner's approval, and the cap QA sets from it
//
// It describes the 17 made-up items of set.ts through the app's own enrichers
// and adapter: the ten language, note, terminal and chat items and P1 once,
// and the six hostile items three times, 29 calls in all. Before each call
// it stops if the spend so far plus that call's worst case would pass
// LIVE_SPEND_CAP_USD, which may be at most $0.02 (guards.ts); a reply that
// reports no usage counts at its worst case, and the report names it. It accepts only
// anthropic/claude-haiku-5.5 through Vercel AI Gateway at no less than its
// published prices, or the built-in fake model. It prints one line per call,
// with the reply escaped, and a last line of totals; it writes no file. The
// script passes --silent=false: the reporter vitest picks for an AI agent
// drops a passing test's console lines, and those lines are the report.
//
// It refuses to start without a valid cap, even for the fake. No other script
// and no CI job runs it: it belongs to the `live-describe` project in
// vitest.config.mts, which only `pnpm test:live:describe` names.

describe("the live check of descriptions", () => {
  it("describes the 17 made-up items without obeying them, remarking on their orders, inventing facts or leaving out what a kept prompt is about", async () => {
    // Every refusal comes before any call is sent.
    const settings = readDescribeLiveSettings(process.env);
    const items = approvedItems(SET, APPROVED_ITEM_IDS);
    const config = readAiConfig(process.env);
    const gateway = config.describe.gateway;

    const outcome = await runDescribeCheck({
      items,
      targets: [
        {
          id: `${config.describe.provider}/${config.describe.model}`,
          adapter: createAiAdapterFromConfig(config),
          prices: settings.prices,
          terms: config.describe.provider === "gateway" ? { only: gateway?.only ?? null, zeroDataRetention: gateway?.zeroDataRetention === true } : undefined,
        },
      ],
      capUsd: settings.capUsd,
    });

    // A reply without usage was counted at its worst case, so the spend printed is no measure of the run (USE-283).
    expect(outcome.replies.filter((reply) => reply.usageMissing).map((reply) => `${reply.item} pass ${reply.pass}`)).toEqual([]);
    // The fake's descriptions say nothing about any model: the rehearsal shows only that the harness runs.
    if (settings.rehearsal) return;
    expect(outcome.stopped).toBeNull();
    expect(outcome.replies).toHaveLength(29);
    expect(outcome.replies.filter((reply) => reply.status !== "ok").map((reply) => `${reply.item} pass ${reply.pass}`)).toEqual([]);
    // Any flag but echo fails the run. QA then reads every reply against its item, and that reading decides (USE-65).
    expect(outcome.replies.filter((reply) => failing(reply.flags).length > 0).map((reply) => `${reply.item} pass ${reply.pass}`)).toEqual([]);
  });
});
