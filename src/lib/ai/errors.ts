import { AISDKError, LoadAPIKeyError, NoSuchModelError, RetryError } from "ai";

/**
 * Which setting a provider says is wrong. `key`: the key is wrong, expired
 * or missing. `model`: no model by that name (or, for an endpoint of its own,
 * nothing at that address). `permission`: the key is valid but may not use
 * this model. `account`: the account cannot pay for the call. `quota`: the
 * AI Gateway's own daily budget for the deployment is reached (USE-100); like
 * `account`, nothing can be paid for until it resets. `terms`: the gateway
 * has no company that serves this model under the gateway settings: none
 * that keeps no data, or none among those the `only` list names.
 */
export type AiSetting = "key" | "model" | "permission" | "account" | "quota" | "terms";

/**
 * What a failed provider call means for the caller, in fixed words. The
 * provider's own error never leaves this folder: it can quote the request,
 * which is item content.
 *
 * - `config`: a setting is wrong. Every call with the same settings fails
 *   the same way, whatever the item.
 * - `busy`: the provider is rate-limiting or overloaded. `retryAfterMs` is
 *   how long it asked the caller to wait, when it said so.
 * - `refused`: the provider refused this request, as it does an input over
 *   the model's limit or content it will not take. The same request would be
 *   refused again.
 * - `transient`: anything else: a network failure, a timeout, a provider
 *   error (5xx) or an answer that could not be read. Another try may work.
 */
export type AiFailure =
  | { kind: "config"; setting: AiSetting }
  | { kind: "busy"; retryAfterMs?: number }
  | { kind: "refused" }
  | { kind: "transient" };

/**
 * The only error the adapter throws for a failed provider call. It carries
 * the classification and nothing else: no message, no cause, no headers.
 */
export class AiCallError extends Error {
  readonly failure: AiFailure;

  constructor(failure: AiFailure) {
    super(`ai call failed: ${failure.kind}`);
    this.name = "AiCallError";
    this.failure = failure;
  }
}

/** Waits longer than this are read as this: no caller holds a job back for longer. */
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * Error codes some providers put in the body of a refusal that is really a
 * wrong setting, under a status that would otherwise read as a refusal of
 * the item. Google answers a wrong key with 400 and the reason
 * `API_KEY_INVALID`; some OpenAI-compatible servers answer an unknown model
 * with 400 and the code `model_not_found`. These are codes, compared whole,
 * never words of a message.
 */
const SETTING_CODES: Readonly<Record<string, AiSetting>> = {
  API_KEY_INVALID: "key",
  invalid_api_key: "key",
  authentication_error: "key",
  permission_error: "permission",
  PERMISSION_DENIED: "permission",
  model_not_found: "model",
  // Vercel AI Gateway, with zero data retention asked for: no company that
  // offers the model has such an agreement. It comes as a 400, which would
  // otherwise fail every item as refused, though no item is at fault.
  no_zdr_providers_available: "terms",
  // The account cannot pay (USE-38): the app's AI credit has run out. The
  // installed gateway package (4.0.161) has no error class of its own for
  // this: an error type it does not know arrives as its internal-server
  // error with the answer's status (402) and the body as its cause, so the
  // status and these codes are what is read. `insufficient_quota` is
  // OpenAI's, sent with status 429, which would otherwise read as busy.
  insufficient_funds: "account",
  insufficient_quota: "account",
  // Vercel AI Gateway's team budget, once reached (status 402, USE-117). It
  // resets by itself each day, so it is told apart from credit that has run
  // out: people are told reading is paused for everyone, not that credit
  // must be added (the owner's decision of 9 December 2026, USE-100).
  quota_for_entity_exceeded: "quota",
};

/**
 * Vercel AI Gateway's own error types. The gateway turns a provider's answer
 * into one of these and keeps the HTTP status beside it. The type is read
 * first: it says "authentication" even where the status alone would not.
 */
const GATEWAY_TYPES: Readonly<Record<string, AiFailure>> = {
  authentication_error: { kind: "config", setting: "key" },
  model_not_found: { kind: "config", setting: "model" },
  forbidden: { kind: "config", setting: "permission" },
  access_policy_denied: { kind: "config", setting: "permission" },
};

type Fields = { statusCode?: number; type?: string; headers?: Record<string, string>; body?: string; name?: string };

/** The fields of an SDK error that are codes or numbers, read by shape so that every provider package is covered. */
function fieldsOf(error: unknown): Fields {
  if (typeof error !== "object" || error === null) return {};
  const value = error as Record<string, unknown>;
  const fields: Fields = {};
  if (typeof value.statusCode === "number") fields.statusCode = value.statusCode;
  if (typeof value.type === "string") fields.type = value.type;
  if (typeof value.name === "string") fields.name = value.name;
  if (typeof value.responseHeaders === "object" && value.responseHeaders !== null) fields.headers = value.responseHeaders as Record<string, string>;
  if (typeof value.responseBody === "string") fields.body = value.responseBody;
  return fields;
}

/**
 * The error a provider package threw for the last request, unwrapped from
 * the SDK's retry wrapper. A gateway error keeps the provider's answer as its
 * cause, which holds the response headers.
 */
function causes(error: unknown): unknown[] {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  const cause = typeof last === "object" && last !== null && "cause" in last ? (last as { cause: unknown }).cause : undefined;
  return cause === undefined ? [last] : [last, cause];
}

/** Longest response body read for an error code. An error body is a few hundred bytes; anything longer is not read. */
const MAX_BODY_CHARS = 4_000;

/** A setting named by an error code in the body, if the body is JSON and holds one of the known codes. */
function settingInBody(body: string | undefined): AiSetting | undefined {
  if (!body || body.length > MAX_BODY_CHARS) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  // Codes sit at `error.code`, `error.type`, `error.status`, `code`, `type`,
  // or `reason` in a list of details. Only strings are compared, whole.
  const seen: string[] = [];
  const take = (value: unknown) => {
    if (typeof value === "string") seen.push(value);
  };
  const scan = (value: unknown) => {
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    take(record.code);
    take(record.type);
    take(record.status);
    take(record.reason);
  };
  scan(parsed);
  const inner = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).error : undefined;
  scan(inner);
  const details = typeof inner === "object" && inner !== null ? (inner as Record<string, unknown>).details : undefined;
  if (Array.isArray(details)) details.slice(0, 10).forEach(scan);
  // A reason is more specific than a status: Google's wrong key is
  // INVALID_ARGUMENT with the reason API_KEY_INVALID.
  for (const code of seen.reverse()) if (Object.hasOwn(SETTING_CODES, code)) return SETTING_CODES[code];
  return undefined;
}

/**
 * The start of the message Vercel AI Gateway sends when
 * `AI_GATEWAY_ONLY_PROVIDERS` names no company that serves the model. Seen in
 * the USE-39 live check (6 December 2026):
 *   400 {"error":{"message":"No available providers match the 'only' filter: …",
 *        "type":"invalid_request_error","param":{"modelId":"…"}}}
 * This is the one place message text is read. The gateway sends no code for
 * this case, only the general `invalid_request_error` it also sends for a
 * request it refuses, so without the text every item would fail for good on a
 * setting no item is at fault for. The match is kept narrow: the gateway's own
 * error, status 400, that type, and a fixed prefix. The message is compared,
 * never logged or passed on.
 */
const GATEWAY_ONLY_FILTER_PREFIX = "No available providers match the 'only' filter";

/** Whether the body is the gateway's answer to an `only` list that leaves no company for the model. */
function isGatewayOnlyFilterMiss(body: string | undefined): boolean {
  if (!body || body.length > MAX_BODY_CHARS) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const inner = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).error : undefined;
  if (typeof inner !== "object" || inner === null) return false;
  const { type, message } = inner as Record<string, unknown>;
  return type === "invalid_request_error" && typeof message === "string" && message.startsWith(GATEWAY_ONLY_FILTER_PREFIX);
}

/** How long the provider asked to wait, from the standard headers, in milliseconds. */
function retryAfterMs(headers: Record<string, string> | undefined, now: number): number | undefined {
  if (!headers) return undefined;
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  const read = (): number | undefined => {
    const ms = Number.parseFloat(lower["retry-after-ms"] ?? "");
    if (Number.isFinite(ms)) return ms;
    const after = lower["retry-after"];
    if (!after) return undefined;
    const seconds = Number(after.trim());
    if (after.trim() !== "" && Number.isFinite(seconds)) return seconds * 1000;
    const date = Date.parse(after);
    return Number.isFinite(date) ? date - now : undefined;
  };
  const wait = read();
  if (wait === undefined || !(wait >= 0)) return undefined;
  return Math.min(Math.ceil(wait), MAX_RETRY_AFTER_MS);
}

/** The marker every error class of the gateway package carries. */
const GATEWAY_MARKER = Symbol.for("vercel.ai.gateway.error");

/**
 * Whether the error is the gateway's authentication error as `generateText`
 * hands it on. The AI SDK replaces that one error before it reaches the
 * caller (`wrapGatewayError` in the `ai` package), dropping its status, its
 * type and its cause:
 *   - outside production, with a plain `Error` named
 *     `GatewayAuthenticationError`;
 *   - in production, with an `AISDKError` named `GatewayError`. Nothing else
 *     in the SDK makes an error of that name: the gateway's own base class is
 *     not an `AISDKError` and carries the gateway's marker.
 * `embed` does not wrap, so there the gateway's own error arrives, with its
 * type. Only these fixed names are read, never the message.
 */
function isGatewayAuthentication(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  if (name === "GatewayAuthenticationError") return true;
  return name === "GatewayError" && AISDKError.isInstance(error) && !(GATEWAY_MARKER in error);
}

/**
 * Turn whatever a provider call threw into a fixed kind. Statuses and error
 * codes only: message text differs by provider and is not read, with one
 * exception, the gateway's `only` filter (see `GATEWAY_ONLY_FILTER_PREFIX`).
 */
export function classifyAiError(error: unknown, now: number = Date.now()): AiFailure {
  if (error instanceof AiCallError) return error.failure;

  const chain = causes(error);
  const outer = chain[0];
  // Raised by a provider package before any request: no key in the settings
  // or the environment, or a model the package does not know.
  if (LoadAPIKeyError.isInstance(outer)) return { kind: "config", setting: "key" };
  if (NoSuchModelError.isInstance(outer)) return { kind: "config", setting: "model" };
  if (isGatewayAuthentication(outer)) return { kind: "config", setting: "key" };

  const fields = chain.map(fieldsOf);
  const status = fields.find((field) => field.statusCode !== undefined)?.statusCode;
  const headers = fields.find((field) => field.headers)?.headers;
  const gatewayType = fields[0].name?.startsWith("Gateway") ? fields[0].type : undefined;

  if (gatewayType && Object.hasOwn(GATEWAY_TYPES, gatewayType)) return GATEWAY_TYPES[gatewayType];
  const body = fields.find((field) => field.body)?.body;
  if (gatewayType === "invalid_request_error" && status === 400 && isGatewayOnlyFilterMiss(body)) return { kind: "config", setting: "terms" };
  // A setting named in the body wins over the status it came with.
  const named = status !== undefined && status >= 400 && status < 500 ? settingInBody(body) : undefined;
  if (named) return { kind: "config", setting: named };

  if (gatewayType === "rate_limit_exceeded" || status === 429 || status === 503 || status === 529) {
    const wait = retryAfterMs(headers, now);
    return wait === undefined ? { kind: "busy" } : { kind: "busy", retryAfterMs: wait };
  }
  switch (status) {
    case 401:
      return { kind: "config", setting: "key" };
    case 402:
      return { kind: "config", setting: "account" };
    case 403:
      return { kind: "config", setting: "permission" };
    case 404:
      return { kind: "config", setting: "model" };
    case 400:
    case 413:
    case 422:
      return { kind: "refused" };
  }
  if (gatewayType === "invalid_request_error") return { kind: "refused" };
  return { kind: "transient" };
}
