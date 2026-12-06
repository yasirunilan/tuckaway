import { AISDKError, APICallError, generateText, LoadAPIKeyError, NoSuchModelError, RetryError } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AiCallError, classifyAiError, MAX_RETRY_AFTER_MS } from "./errors";
import { createFakeLanguageModel, fakeProviderError, GATEWAY_ONLY_FILTER_BODY, type FakeFailure } from "./fake";

const NOW = Date.parse("2026-12-06T12:00:00Z");

function answered(statusCode: number | undefined, more: { headers?: Record<string, string>; body?: string; message?: string } = {}) {
  return new APICallError({
    message: more.message ?? "provider answered",
    url: "https://provider.invalid/v1",
    requestBodyValues: { prompt: "SENTINEL item text" },
    statusCode,
    responseHeaders: more.headers,
    responseBody: more.body,
  });
}

describe("classifyAiError", () => {
  it.each<[string, number, ReturnType<typeof classifyAiError>]>([
    ["a wrong key", 401, { kind: "config", setting: "key" }],
    ["an account that cannot pay", 402, { kind: "config", setting: "account" }],
    ["a key that may not use the model", 403, { kind: "config", setting: "permission" }],
    ["an unknown model", 404, { kind: "config", setting: "model" }],
    ["a refused request", 400, { kind: "refused" }],
    ["an input too large", 413, { kind: "refused" }],
    ["a request it cannot process", 422, { kind: "refused" }],
    ["a rate limit", 429, { kind: "busy" }],
    ["a provider that is unavailable", 503, { kind: "busy" }],
    ["an overloaded provider", 529, { kind: "busy" }],
    ["a provider error", 500, { kind: "transient" }],
    ["a bad gateway", 502, { kind: "transient" }],
    ["a gateway timeout", 504, { kind: "transient" }],
    ["a request timeout", 408, { kind: "transient" }],
    ["a conflict", 409, { kind: "transient" }],
    ["a failed dependency", 424, { kind: "transient" }],
  ])("reads %s (%i) by its status", (_name, status, expected) => {
    expect(classifyAiError(answered(status), NOW)).toEqual(expected);
  });

  it("reads no answer at all as transient", () => {
    expect(classifyAiError(answered(undefined), NOW)).toEqual({ kind: "transient" });
    expect(classifyAiError(new TypeError("fetch failed"), NOW)).toEqual({ kind: "transient" });
    expect(classifyAiError(undefined, NOW)).toEqual({ kind: "transient" });
    expect(classifyAiError("a string", NOW)).toEqual({ kind: "transient" });
  });

  it("never reads the message: words that name a setting do not make a setting error", () => {
    expect(classifyAiError(answered(500, { message: "401 Unauthorized: invalid api key" }), NOW)).toEqual({ kind: "transient" });
    expect(classifyAiError(answered(400, { message: "model not found" }), NOW)).toEqual({ kind: "refused" });
    expect(classifyAiError(new Error("invalid_api_key"), NOW)).toEqual({ kind: "transient" });
  });

  it("reads the last request's error inside the SDK's retry wrapper", () => {
    const wrapped = new RetryError({ message: "failed after 3 attempts", reason: "maxRetriesExceeded", errors: [answered(500), answered(500), answered(429)] });
    expect(classifyAiError(wrapped, NOW)).toEqual({ kind: "busy" });
  });

  it("reads a missing key and a model the provider package does not know as settings", () => {
    expect(classifyAiError(new LoadAPIKeyError({ message: "no key" }), NOW)).toEqual({ kind: "config", setting: "key" });
    expect(classifyAiError(new NoSuchModelError({ modelId: "x", modelType: "languageModel" }), NOW)).toEqual({ kind: "config", setting: "model" });
  });

  describe("error codes in the body", () => {
    it("reads Google's wrong key, a 400 with the reason API_KEY_INVALID, as the key", () => {
      expect(classifyAiError(fakeProviderError("google_key"), NOW)).toEqual({ kind: "config", setting: "key" });
    });

    it.each([
      [{ error: { code: "invalid_api_key", type: "invalid_request_error" } }, "key"],
      [{ error: { type: "authentication_error" } }, "key"],
      [{ error: { code: "model_not_found" } }, "model"],
      [{ error: { status: "PERMISSION_DENIED" } }, "permission"],
      [{ type: "error", error: { type: "permission_error" } }, "permission"],
      // Vercel AI Gateway with zero data retention asked for and no company that can give it (USE-39).
      [{ error: "no provider", type: "no_zdr_providers_available", statusCode: 400 }, "terms"],
    ])("reads the code in %j on a 400 as the setting %s", (body, setting) => {
      expect(classifyAiError(answered(400, { body: JSON.stringify(body) }), NOW)).toEqual({ kind: "config", setting });
    });

    it("reads codes only, compared whole: a code inside a message is not read", () => {
      const body = JSON.stringify({ error: { type: "invalid_request_error", message: "API_KEY_INVALID model_not_found" } });
      expect(classifyAiError(answered(400, { body }), NOW)).toEqual({ kind: "refused" });
    });

    it("does not read a body on a status outside 4xx, or one that is not JSON or too long", () => {
      const code = JSON.stringify({ error: { code: "invalid_api_key" } });
      expect(classifyAiError(answered(500, { body: code }), NOW)).toEqual({ kind: "transient" });
      expect(classifyAiError(answered(400, { body: "invalid_api_key" }), NOW)).toEqual({ kind: "refused" });
      const long = JSON.stringify({ error: { code: "invalid_api_key", padding: "x".repeat(5_000) } });
      expect(classifyAiError(answered(400, { body: long }), NOW)).toEqual({ kind: "refused" });
    });
  });

  describe("Vercel AI Gateway", () => {
    const gateway = (name: string, type: string, statusCode: number) =>
      Object.assign(new Error("gateway"), { name, type, statusCode, cause: answered(statusCode), [Symbol.for("vercel.ai.gateway.error")]: true });

    it("reads the gateway's authentication error as the key, whatever status it came with", () => {
      expect(classifyAiError(fakeProviderError("gateway_key"), NOW)).toEqual({ kind: "config", setting: "key" });
      expect(classifyAiError(gateway("GatewayAuthenticationError", "authentication_error", 401), NOW)).toEqual({ kind: "config", setting: "key" });
    });

    it.each([
      ["GatewayModelNotFoundError", "model_not_found", 404, { kind: "config", setting: "model" }],
      ["GatewayForbiddenError", "forbidden", 403, { kind: "config", setting: "permission" }],
      ["GatewayAccessPolicyDeniedError", "access_policy_denied", 403, { kind: "config", setting: "permission" }],
      ["GatewayRateLimitError", "rate_limit_exceeded", 429, { kind: "busy" }],
      ["GatewayInvalidRequestError", "invalid_request_error", 400, { kind: "refused" }],
      ["GatewayInternalServerError", "internal_server_error", 500, { kind: "transient" }],
      ["GatewayResponseError", "response_error", 200, { kind: "transient" }],
      ["GatewayTimeoutError", "timeout_error", 408, { kind: "transient" }],
    ])("reads %s by its type", (name, type, status, expected) => {
      expect(classifyAiError(gateway(name, type, status), NOW)).toEqual(expected);
    });

    it("reads an account out of credit as `account` (USE-38): the gateway's unknown-type error with 402, and the insufficient-funds codes", () => {
      // An error type the installed gateway does not know becomes its internal-server error, keeping the status and the body.
      const unknownType = Object.assign(new Error("gateway"), {
        name: "GatewayInternalServerError",
        type: "internal_server_error",
        statusCode: 402,
        cause: answered(402, { body: JSON.stringify({ error: { type: "insufficient_funds", message: "x" } }) }),
        [Symbol.for("vercel.ai.gateway.error")]: true,
      });
      expect(classifyAiError(unknownType, NOW)).toEqual({ kind: "config", setting: "account" });
      expect(classifyAiError(answered(402), NOW)).toEqual({ kind: "config", setting: "account" });
      expect(classifyAiError(answered(400, { body: JSON.stringify({ error: { type: "insufficient_funds" } }) }), NOW)).toEqual({ kind: "config", setting: "account" });
      // OpenAI's, sent with 429: out of credit, not busy.
      expect(classifyAiError(answered(429, { body: JSON.stringify({ error: { code: "insufficient_quota", type: "insufficient_quota" } }) }), NOW)).toEqual({ kind: "config", setting: "account" });
      // A real internal error stays transient.
      expect(classifyAiError(Object.assign(unknownType, { statusCode: 500, cause: answered(500) }), NOW)).toEqual({ kind: "transient" });
    });

    describe("an `only` list that names no company serving the model (USE-39 live check)", () => {
      // The gateway's error as its package builds it: its message is the body's, the provider's answer is the cause.
      const invalidRequest = (body: string, statusCode = 400, name = "GatewayInvalidRequestError") =>
        Object.assign(new Error("gateway"), {
          name,
          type: "invalid_request_error",
          statusCode,
          cause: answered(statusCode, { body }),
          [Symbol.for("vercel.ai.gateway.error")]: true,
        });
      const withMessage = (message: string, type = "invalid_request_error") =>
        JSON.stringify({ error: { message, type, param: { modelId: "anthropic/claude-haiku-5.5" } } });

      it("reads the exact answer seen as the gateway terms setting, not a refusal of the item", () => {
        expect(classifyAiError(invalidRequest(GATEWAY_ONLY_FILTER_BODY), NOW)).toEqual({ kind: "config", setting: "terms" });
        expect(classifyAiError(fakeProviderError("gateway_only_filter"), NOW)).toEqual({ kind: "config", setting: "terms" });
      });

      it("still reads the gateway's other invalid requests as refused", () => {
        expect(classifyAiError(invalidRequest(withMessage("Input is too long for the requested model.")), NOW)).toEqual({ kind: "refused" });
        // The words, but not at the start.
        expect(classifyAiError(invalidRequest(withMessage("Note: No available providers match the 'only' filter")), NOW)).toEqual({ kind: "refused" });
        // No body to read.
        expect(classifyAiError(invalidRequest(""), NOW)).toEqual({ kind: "refused" });
      });

      it("reads it only from the gateway, on that type and on a 400", () => {
        // A provider other than the gateway sending a look-alike body.
        expect(classifyAiError(answered(400, { body: GATEWAY_ONLY_FILTER_BODY }), NOW)).toEqual({ kind: "refused" });
        const otherType = withMessage("No available providers match the 'only' filter: azure", "bad_request");
        expect(classifyAiError(invalidRequest(otherType), NOW)).toEqual({ kind: "refused" });
        expect(classifyAiError(invalidRequest(GATEWAY_ONLY_FILTER_BODY, 422), NOW)).toEqual({ kind: "refused" });
        // An error named like the gateway's but of another type.
        const typed = Object.assign(invalidRequest(GATEWAY_ONLY_FILTER_BODY, 400, "GatewayResponseError"), { type: "response_error" });
        expect(classifyAiError(typed, NOW)).toEqual({ kind: "refused" });
      });

      it("keeps the message out of the error it throws", () => {
        const error = new AiCallError(classifyAiError(fakeProviderError("gateway_only_filter"), NOW));
        expect(JSON.stringify(error)).not.toContain("only");
        expect(String(error)).not.toContain("filter");
      });
    });

    it("does not take a `type` field from an error that is not the gateway's", () => {
      const other = Object.assign(answered(500), { type: "authentication_error" });
      expect(classifyAiError(other, NOW)).toEqual({ kind: "transient" });
    });

    it("reads the wait the provider asked for from the cause's headers", () => {
      const limited = Object.assign(new Error("gateway"), {
        name: "GatewayRateLimitError",
        type: "rate_limit_exceeded",
        statusCode: 429,
        cause: answered(429, { headers: { "Retry-After": "90" } }),
      });
      expect(classifyAiError(limited, NOW)).toEqual({ kind: "busy", retryAfterMs: 90_000 });
    });
  });

  describe("the wait a busy provider asks for", () => {
    const wait = (headers: Record<string, string>, status = 429) => classifyAiError(answered(status, { headers }), NOW);

    it("reads retry-after in seconds, retry-after-ms, and retry-after as a date", () => {
      expect(wait({ "retry-after": "120" })).toEqual({ kind: "busy", retryAfterMs: 120_000 });
      expect(wait({ "Retry-After": " 2.5 " })).toEqual({ kind: "busy", retryAfterMs: 2_500 });
      expect(wait({ "retry-after-ms": "1500" })).toEqual({ kind: "busy", retryAfterMs: 1_500 });
      expect(wait({ "retry-after": new Date(NOW + 30_000).toUTCString() })).toEqual({ kind: "busy", retryAfterMs: 30_000 });
      expect(wait({ "retry-after": "60" }, 529)).toEqual({ kind: "busy", retryAfterMs: 60_000 });
    });

    it("prefers retry-after-ms when both are sent", () => {
      expect(wait({ "retry-after-ms": "500", "retry-after": "9" })).toEqual({ kind: "busy", retryAfterMs: 500 });
    });

    it("caps a wait at one hour", () => {
      expect(wait({ "retry-after": "86400" })).toEqual({ kind: "busy", retryAfterMs: MAX_RETRY_AFTER_MS });
      expect(MAX_RETRY_AFTER_MS).toBe(3_600_000);
    });

    it("leaves out a wait that is missing, negative, in the past or unreadable", () => {
      expect(wait({})).toEqual({ kind: "busy" });
      expect(wait({ "retry-after": "-5" })).toEqual({ kind: "busy" });
      expect(wait({ "retry-after": new Date(NOW - 10_000).toUTCString() })).toEqual({ kind: "busy" });
      expect(wait({ "retry-after": "soon" })).toEqual({ kind: "busy" });
      expect(wait({ "retry-after": "" })).toEqual({ kind: "busy" });
      expect(wait({ "retry-after-ms": "NaN" })).toEqual({ kind: "busy" });
    });

    it("reads no wait on an answer that is not busy", () => {
      expect(wait({ "retry-after": "30" }, 401)).toEqual({ kind: "config", setting: "key" });
    });
  });

  it("reads every error the fake provider can give as the kind it stands for", () => {
    const expected: Record<FakeFailure, ReturnType<typeof classifyAiError>> = {
      key: { kind: "config", setting: "key" },
      model: { kind: "config", setting: "model" },
      permission: { kind: "config", setting: "permission" },
      account: { kind: "config", setting: "account" },
      google_key: { kind: "config", setting: "key" },
      gateway_key: { kind: "config", setting: "key" },
      rate_limit: { kind: "busy" },
      overloaded: { kind: "busy" },
      refused: { kind: "refused" },
      gateway_no_zdr: { kind: "config", setting: "terms" },
      gateway_only_filter: { kind: "config", setting: "terms" },
      server: { kind: "transient" },
      network: { kind: "transient" },
    };
    for (const [failure, kind] of Object.entries(expected)) expect(classifyAiError(fakeProviderError(failure as FakeFailure), NOW)).toEqual(kind);
  });
});

// QA, USE-37: a wrong gateway key on describe was read as transient, because
// `generateText` replaces the gateway's authentication error before the
// caller sees it. These run the installed SDK itself, so a change in what it
// hands on fails here.
describe("the gateway's authentication error as generateText hands it on", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function thrownByGenerateText() {
    const model = createFakeLanguageModel({ failures: ["gateway_key"] });
    return generateText({ model, prompt: "x", maxRetries: 0 }).then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  it("outside production: a plain Error named GatewayAuthenticationError, with no status or type, read as the key", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const error = await thrownByGenerateText();
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "GatewayAuthenticationError" });
    expect(error).not.toHaveProperty("statusCode");
    expect(error).not.toHaveProperty("type");
    expect(Symbol.for("vercel.ai.gateway.error") in (error as object)).toBe(false);
    expect(classifyAiError(error, NOW)).toEqual({ kind: "config", setting: "key" });
  });

  it("in production: an AISDKError named GatewayError, with no status or type, read as the key", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const error = await thrownByGenerateText();
    expect(AISDKError.isInstance(error)).toBe(true);
    expect(error).toMatchObject({ name: "GatewayError" });
    expect(error).not.toHaveProperty("statusCode");
    expect(error).not.toHaveProperty("type");
    expect(classifyAiError(error, NOW)).toEqual({ kind: "config", setting: "key" });
  });

  it("reads only those exact shapes: other errors named like the gateway's are not a wrong key", () => {
    expect(classifyAiError(Object.assign(new Error("x"), { name: "GatewayError" }), NOW)).toEqual({ kind: "transient" });
    expect(classifyAiError(new AISDKError({ name: "GatewayResponseError", message: "x" }), NOW)).toEqual({ kind: "transient" });
    // The gateway's own errors carry its marker and are read by their type and status instead.
    const gatewayOwn = Object.assign(new AISDKError({ name: "GatewayError", message: "x" }), { [Symbol.for("vercel.ai.gateway.error")]: true, statusCode: 500 });
    expect(classifyAiError(gatewayOwn, NOW)).toEqual({ kind: "transient" });
  });
});

describe("AiCallError", () => {
  it("carries the kind and nothing of the provider's error", () => {
    const error = new AiCallError(classifyAiError(answered(401, { body: "SENTINEL body", headers: { "x-key": "SENTINEL" } }), NOW));
    expect(error.failure).toEqual({ kind: "config", setting: "key" });
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain("SENTINEL");
    expect(String(error)).not.toContain("SENTINEL");
    expect(Object.keys(error).sort()).toEqual(["failure", "name"]);
  });

  it("keeps its kind when it is classified again", () => {
    expect(classifyAiError(new AiCallError({ kind: "refused" }), NOW)).toEqual({ kind: "refused" });
  });
});
