import { afterEach, describe, expect, it, vi } from "vitest";

import { createAiAdapterFromConfig } from "./adapter";
import { readAiConfig } from "./config";
import { AiCallError } from "./errors";

// USE-117: the AI Gateway team budget ($1.50 a day, the owner's decision of
// 9 December 2026) is a second line behind the app's own ceilings. Once it
// is reached the gateway refuses every call with 402 and the type
// `quota_for_entity_exceeded`. The installed gateway package has no class for
// that type, so it arrives as the package's internal-server error carrying
// the 402. Since USE-100 it is told apart from credit that has run out, by
// that type: `quota`, so people see "Reading is paused for everyone", not
// that credit must be added (the owner's decision of 9 December 2026). The real gateway package builds the error here; only `fetch` is
// replaced, so no call leaves the machine.

// Built at run time so that nothing in the repository looks like a key.
const KEY = ["not", "a", "real", "key"].join("-");

const GATEWAY_JOBS = {
  AI_DESCRIBE_PROVIDER: "gateway",
  AI_DESCRIBE_MODEL: "anthropic/claude-haiku-5.5",
  AI_DESCRIBE_API_KEY: KEY,
  AI_EMBED_PROVIDER: "gateway",
  AI_EMBED_MODEL: "openai/text-embedding-3-small",
  AI_EMBED_API_KEY: KEY,
};

const TYPE = "quota_for_entity_exceeded";

// The budgets page names the status and the type but not the body's nesting,
// so both shapes the gateway uses for its errors are tried.
const BODIES = [
  { error: { message: "fake: budget reached", type: TYPE } },
  { error: "fake: budget reached", type: TYPE, statusCode: 402 },
];

/** Answers every gateway request with 402 and `body`, and counts the requests. */
function stubBudgetReached(body: unknown) {
  const calls = { count: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls.count += 1;
      return new Response(JSON.stringify(body), { status: 402, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "no error",
    (error: unknown) => (error instanceof AiCallError ? error.failure : "not an AiCallError"),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the gateway's daily budget, once reached", () => {
  it.each(BODIES)("is read as `quota`, for describe and embed: the item waits, as when the credit runs out, but people are told reading is paused for everyone (USE-100) (%j)", async (body) => {
    stubBudgetReached(body);
    const adapter = createAiAdapterFromConfig(readAiConfig(GATEWAY_JOBS));

    expect(await failureOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "config", setting: "quota" });
    expect(await failureOf(adapter.embed("a note", { maxRetries: 0 }))).toEqual({ kind: "config", setting: "quota" });
  });

  it("is not asked again by the SDK's own retries: one request, and no tokens counted", async () => {
    const calls = stubBudgetReached(BODIES[0]);
    const adapter = createAiAdapterFromConfig(readAiConfig(GATEWAY_JOBS));
    const onUsage = vi.fn();

    expect(await failureOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { onUsage }))).toEqual({ kind: "config", setting: "quota" });
    expect(calls.count).toBe(1);
    expect(onUsage).not.toHaveBeenCalled();
  });

  it("is told apart from a real internal error of the gateway, which may pass", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "fake: down", type: "internal_server_error" } }), { status: 500, headers: { "content-type": "application/json" } })),
    );
    const adapter = createAiAdapterFromConfig(readAiConfig(GATEWAY_JOBS));
    expect(await failureOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "transient" });
  });
});
