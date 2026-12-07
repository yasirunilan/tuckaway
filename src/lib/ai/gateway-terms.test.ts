import { afterEach, describe, expect, it, vi } from "vitest";

import { createAiAdapterFromConfig } from "./adapter";
import { readAiConfig } from "./config";
import { AiCallError } from "./errors";

// USE-39: what goes out to Vercel AI Gateway with the gateway settings. The
// real gateway package builds each request; only `fetch` is replaced, so the
// test reads the request body as the gateway would receive it, and no call
// leaves the machine.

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

const DESCRIPTION = { title: "A note", summary: "A short note.", itemType: "note", tags: ["note"], extractedText: "" };

type Sent = { url: string; body: Record<string, unknown> };

/** Answers every gateway request as a working gateway would, or with `failure`, and keeps what was sent. */
function stubGateway(failure?: { status: number; body: unknown }) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      sent.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (failure) return json(failure.status, failure.body);
      if (url.endsWith("/embedding-model")) return json(200, { embeddings: [[0.1, 0.2, 0.3]], usage: { tokens: 3 } });
      return json(200, {
        content: [{ type: "text", text: JSON.stringify(DESCRIPTION) }],
        finishReason: { unified: "stop", raw: "end_turn" },
        usage: {
          inputTokens: { total: 10, noCache: 10 },
          outputTokens: { total: 20, text: 20 },
        },
        warnings: [],
      });
    }),
  );
  return sent;
}

const optionsOf = (request: Sent | undefined) => request?.body.providerOptions as Record<string, unknown> | undefined;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the gateway settings on outgoing requests", () => {
  it("send the provider list and zero data retention with every describe and embed request", async () => {
    const sent = stubGateway();
    const adapter = createAiAdapterFromConfig(
      readAiConfig({ ...GATEWAY_JOBS, AI_GATEWAY_ONLY_PROVIDERS: "anthropic,openai", AI_GATEWAY_ZERO_DATA_RETENTION: "true" }),
    );

    expect(await adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 })).toMatchObject({ status: "ok" });
    expect(await adapter.embed("a note", { maxRetries: 0 })).toMatchObject({ dimensions: 3 });

    const describeCalls = sent.filter((request) => request.url.endsWith("/language-model"));
    const embedCalls = sent.filter((request) => request.url.endsWith("/embedding-model"));
    expect(describeCalls).toHaveLength(1);
    expect(embedCalls).toHaveLength(1);
    for (const request of [...describeCalls, ...embedCalls]) {
      expect(optionsOf(request)?.gateway).toEqual({ only: ["anthropic", "openai"], zeroDataRetention: true });
    }
  });

  it("send no gateway options when the settings are blank, as before", async () => {
    const sent = stubGateway();
    const adapter = createAiAdapterFromConfig(readAiConfig(GATEWAY_JOBS));

    await adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 });
    await adapter.embed("a note", { maxRetries: 0 });

    const gatewayCalls = sent.filter((request) => /\/(language|embedding)-model$/.test(request.url));
    expect(gatewayCalls).toHaveLength(2);
    for (const request of gatewayCalls) expect(optionsOf(request)?.gateway).toBeUndefined();
  });

  it("send only the provider list when retention is not asked for", async () => {
    const sent = stubGateway();
    const adapter = createAiAdapterFromConfig(readAiConfig({ ...GATEWAY_JOBS, AI_GATEWAY_ONLY_PROVIDERS: "anthropic" }));

    await adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 });
    expect(optionsOf(sent.find((request) => request.url.endsWith("/language-model")))?.gateway).toEqual({ only: ["anthropic"] });
  });

  it("do not reach a job that uses a provider's own key", async () => {
    const sent = stubGateway();
    const adapter = createAiAdapterFromConfig(
      readAiConfig({
        AI_DESCRIBE_PROVIDER: "openai-compatible",
        AI_DESCRIBE_MODEL: "local-model",
        AI_DESCRIBE_BASE_URL: "http://localhost:1234/v1",
        AI_GATEWAY_ONLY_PROVIDERS: "anthropic",
        AI_GATEWAY_ZERO_DATA_RETENTION: "true",
      }),
    );

    // The stub's answer is not one this provider understands; only the request matters here.
    await adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }).catch(() => undefined);
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.body).not.toHaveProperty("providerOptions");
      expect(JSON.stringify(request.body)).not.toContain("zeroDataRetention");
    }
  });
});

describe("a call the gateway cannot serve under the terms asked for", () => {
  // The answer documented at https://vercel.com/docs/ai-gateway/security-and-compliance/zdr
  // when no company that offers the model has a zero data retention agreement.
  const NO_ZDR = { status: 400, body: { error: "No ZDR providers available", type: "no_zdr_providers_available", statusCode: 400 } };

  const failureOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "no error",
      (error: unknown) => (error instanceof AiCallError ? error.failure : "not an AiCallError"),
    );

  it("is a wrong setting, which leaves the item waiting, not a refusal of the item, for describe and embed", async () => {
    stubGateway(NO_ZDR);
    const adapter = createAiAdapterFromConfig(readAiConfig({ ...GATEWAY_JOBS, AI_GATEWAY_ZERO_DATA_RETENTION: "true" }));

    expect(await failureOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "config", setting: "terms" });
    expect(await failureOf(adapter.embed("a note", { maxRetries: 0 }))).toEqual({ kind: "config", setting: "terms" });
  });

  it("reads the gateway's answer to zero data retention on a free account (403) as a permission setting", async () => {
    // The documentation gives the type `permission_denied` and the status 403; the body's exact nesting is not shown, so both are tried.
    for (const body of [
      { error: { message: "fake: needs a paid account", type: "permission_denied" } },
      { error: "fake: needs a paid account", type: "permission_denied", statusCode: 403 },
    ]) {
      stubGateway({ status: 403, body });
      const adapter = createAiAdapterFromConfig(readAiConfig({ ...GATEWAY_JOBS, AI_GATEWAY_ZERO_DATA_RETENTION: "true" }));
      expect(await failureOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "config", setting: "permission" });
      expect(await failureOf(adapter.embed("a note", { maxRetries: 0 }))).toEqual({ kind: "config", setting: "permission" });
      vi.unstubAllGlobals();
    }
  });

  it("still reads the gateway's ordinary invalid-request answer as a refusal of the item", async () => {
    stubGateway({ status: 400, body: { error: { message: "fake: too long", type: "invalid_request_error" } } });
    const adapter = createAiAdapterFromConfig(readAiConfig(GATEWAY_JOBS));

    expect(await failureOf(adapter.describe({ kind: "text", source: "note", text: "a note" }, { maxRetries: 0 }))).toEqual({ kind: "refused" });
  });
});
