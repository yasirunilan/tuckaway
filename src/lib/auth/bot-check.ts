import "server-only";

// The security check on account creation (USE-103, decision 137): the
// create-account step's server function asks Cloudflare's siteverify about
// the Turnstile token the page sent, before it reads the address
// (sign-up-flow.ts, step 3). The sign-in service's own CAPTCHA can't guard
// this step, because the account is made through the account API, which that
// check skips; it guards every email-code request instead.
//
// Settings (.env.example):
//   TURNSTILE_SECRET_KEY  Type Secret, Production only. Read here and nowhere else.
//   BOT_CHECK             Only `off` means anything, and never on Vercel
//                         production: for running off-host without Cloudflare.
//
// It fails closed: anything but a clean pass is a refusal. One fixed line is
// logged per refusal, from a closed set of codes, never with the token, the
// secret, the host name or the visitor's address. Cloudflare's reply is
// untrusted input (CLAUDE.md, rule 4): only four fields are read, and none is
// logged or shown.

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Cloudflare's published test secrets: always pass, always fail, and "already spent". Never accepted in production. */
export const TEST_SECRETS: readonly string[] = [
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
];

/** The host name Cloudflare's test answers always carry. */
const TEST_HOSTNAME = "example.com";

/** The widget's action on the create-account step; Cloudflare echoes it back. */
export const SIGN_UP_ACTION = "sign_up";

const TIMEOUT_MS = 5_000;
// Cloudflare's own limit on a token's length.
const MAX_TOKEN_LENGTH = 2_048;

export type BotCheckRefusal =
  | "off_in_production"
  | "no_secret"
  | "token_shape"
  | "test_key_in_production"
  | "timeout"
  | "network"
  | "status"
  | "unparsed"
  | "secret_rejected"
  | "not_success"
  | "hostname"
  | "action";

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export type BotCheckDeps = {
  env: Record<string, string | undefined>;
  fetcher: Fetcher;
  log: (line: string) => void;
  timeoutMs?: number;
};

class TimedOut extends Error {}

/** `promise`, or a TimedOut rejection after `ms`; the request is called off then too. */
function withTimeout<T>(start: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimedOut());
    }, ms);
  });
  return Promise.race([start(controller.signal), timeout]).finally(() => clearTimeout(timer));
}

/**
 * The check itself, with everything it reaches passed in. True lets the
 * request on. `hostname` is the request's own host name, from its `Origin`,
 * which the caller has already proved is the app's; a port on it is ignored.
 */
export async function checkBotToken(token: unknown, hostname: string, deps: BotCheckDeps): Promise<boolean> {
  const production = deps.env.VERCEL_ENV === "production";
  const refuse = (code: BotCheckRefusal) => {
    deps.log(`bot check refused: ${code}`);
    return false;
  };

  // 1. The switch for running off-host. On Vercel production it never
  //    switches the check off: there it refuses, so the setting is noticed.
  if (deps.env.BOT_CHECK === "off") return production ? refuse("off_in_production") : true;

  // 2 to 4. Nothing to ask Cloudflare with, or nothing it should be asked.
  const secret = deps.env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  if (secret === "") return refuse("no_secret");
  if (typeof token !== "string" || token.length < 1 || token.length > MAX_TOKEN_LENGTH) return refuse("token_shape");
  const testSecret = TEST_SECRETS.includes(secret);
  if (testSecret && production) return refuse("test_key_in_production");

  // 5. Exactly the secret and the token. No visitor address: Cloudflare saw
  //    it when the browser ran the widget. No retry: a token works once.
  let reply: Response;
  try {
    reply = await withTimeout(
      (signal) =>
        deps.fetcher(SITEVERIFY_URL, {
          method: "POST",
          body: new URLSearchParams({ secret, response: token }),
          credentials: "omit",
          cache: "no-store",
          signal,
        }),
      deps.timeoutMs ?? TIMEOUT_MS,
    );
  } catch (error) {
    return refuse(error instanceof TimedOut ? "timeout" : "network");
  }
  if (reply.status !== 200) return refuse("status");

  let body: unknown;
  try {
    body = await withTimeout(() => reply.json(), deps.timeoutMs ?? TIMEOUT_MS);
  } catch (error) {
    return refuse(error instanceof TimedOut ? "timeout" : "unparsed");
  }
  if (typeof body !== "object" || body === null) return refuse("unparsed");
  const answer = body as Record<string, unknown>;

  // 6. A pass, for this app's own address and this step's action.
  if (answer.success !== true) {
    const codes = Array.isArray(answer["error-codes"]) ? answer["error-codes"] : [];
    const wrongSecret = codes.some((code) => code === "missing-input-secret" || code === "invalid-input-secret");
    return refuse(wrongSecret ? "secret_rejected" : "not_success");
  }
  // Cloudflare's test answers always say example.com and leave out the action.
  const expectedHost = testSecret ? TEST_HOSTNAME : hostname.toLowerCase().replace(/:\d+$/, "");
  if (typeof answer.hostname !== "string" || answer.hostname.toLowerCase() !== expectedHost) return refuse("hostname");
  if (!testSecret && answer.action !== SIGN_UP_ACTION) return refuse("action");
  return true;
}

/** The check for the create-account step, with the deployment's own settings. */
export function isHumanRequest(token: unknown, hostname: string): Promise<boolean> {
  return checkBotToken(token, hostname, {
    env: process.env,
    fetcher: (input, init) => fetch(input, init),
    log: (line) => console.error(line),
  });
}
