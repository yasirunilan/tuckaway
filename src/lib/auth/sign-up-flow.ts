import "server-only";

import { createClient } from "@supabase/supabase-js";

import { supabaseEnv } from "@/lib/supabase/env";
import { namesBearerScheme } from "@/lib/tokens/format";

import { isSameOrigin } from "./origin";
import { emailSchema } from "./sign-in-state";
import type { SignUpOutcome } from "./sign-up";
import type { SignUpSettings } from "./sign-up-settings";
import { AGREE_VALUE, SIGN_UP_HOLD_MS, type SignUpFormError, type SignUpReply } from "./sign-up-state";

// "Send code" on the create-account step (USE-106), as one function with
// everything it reaches passed in, so tests give their own. The server
// function in sign-up-actions.ts runs it with the real ones.
//
// The checks run in this order, and each refusal stops everything after it:
//
// 1. The caller: no Bearer header, and the app's own pages only.
// 2. The switch (SIGN_UPS, with the terms settings). Closed answers before
//    anything else is done: no database call, nothing read from the form.
// 3. The security check (USE-103, bot-check.ts): Cloudflare's answer about
//    the Turnstile token in the form field `bot_token`, for the request's own
//    host name. A refusal, or a throw, answers "later" at once. It runs
//    after the switch, so a closed switch costs no call to Cloudflare, and
//    before room, so a refused request learns nothing about room.
// 4. Room: `sign_up_state()`, asked with the publishable key and no
//    session. `open` goes on; `full` and `closed` are answered as they are;
//    any other answer, or a failed call, is closed.
// 5. The form: the address, and the tick together with the terms version
//    the page was drawn with.
// 6. The account, made by the sign-up module with the service key.
// 7. Every answer from here waits until SIGN_UP_HOLD_MS after the request
//    began, so a new address and one with an account take the same time.
//
// Steps 1 to 4 never read the address, so every refusal they make is the
// same for everyone (threat 37). Nothing after step 5 reads the state
// again, and the state does not change with whether this request made an
// account: an unclaimed sign-up takes no place. Only fixed codes are logged, never the
// address.

export type SignUpDeps = {
  /** The request's headers. */
  headers: () => Promise<Pick<Headers, "get">>;
  settings: () => SignUpSettings;
  /**
   * USE-103's security check, with the page's token (or none) and the
   * request's host name, from its `Origin`. True lets the request on.
   */
  botCheck: (token: string | undefined, hostname: string) => Promise<boolean>;
  /** `public.sign_up_state()`. May throw. */
  signUpState: () => Promise<unknown>;
  makeAccount: (email: string, termsVersion: string) => Promise<SignUpOutcome>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

const FAILED: SignUpReply = { step: "failed" };
const LATER: SignUpReply = { step: "refused", reason: "later" };

function field(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

/** `sign_up_state()`'s answer as a step: anything but the three known words is closed. */
async function room(deps: SignUpDeps): Promise<"open" | "full" | "closed"> {
  try {
    const state = await deps.signUpState();
    return state === "open" || state === "full" ? state : "closed";
  } catch {
    deps.log("Sign-up state check failed");
    return "closed";
  }
}

/** Step 3. Step 1 has proved `Origin` is the app's own, so its host name is the app's. */
async function passesBotCheck(formData: FormData, headers: Pick<Headers, "get">, deps: SignUpDeps): Promise<boolean> {
  try {
    const hostname = new URL(headers.get("origin") ?? "").hostname;
    return (await deps.botCheck(field(formData, "bot_token"), hostname)) === true;
  } catch {
    deps.log("Sign-up bot check failed");
    return false;
  }
}

export async function runSignUp(formData: FormData, deps: SignUpDeps): Promise<SignUpReply> {
  const started = deps.now();

  // 1. The caller.
  const headers = await deps.headers();
  if (namesBearerScheme(headers.get("authorization")) || !isSameOrigin({ headers })) return FAILED;

  // 2. The switch.
  const settings = deps.settings();
  if (!settings.open) return { step: "refused", reason: "closed" };

  // 3. The security check (USE-103). Only the token is read from the form,
  // never the address.
  if (!(await passesBotCheck(formData, headers, deps))) return LATER;

  // 4. Room.
  const before = await room(deps);
  if (before !== "open") return { step: "refused", reason: before };

  // 5. The form.
  const email = emailSchema.safeParse(field(formData, "email"));
  const agreed = field(formData, "agree") === AGREE_VALUE && field(formData, "terms") === settings.termsVersion;
  if (!email.success || !agreed) {
    const errors: SignUpFormError[] = [];
    if (!email.success) errors.push("invalid_email");
    if (!agreed) errors.push("must_agree");
    return { step: "form", errors };
  }

  // 6. The account.
  // A failure is answered as it is, and the state is not read again: a
  // second read was the one place the reply could differ with the address.
  // Making an account never takes a place now; the first sign-in does
  // (sign_up_claim, decision 136), so `full` is said at the code step.
  const outcome = await deps.makeAccount(email.data, settings.termsVersion);
  let reply: SignUpReply = { step: "code", email: email.data };
  if (outcome === "failed") {
    deps.log("Sign-up failed: account");
    reply = FAILED;
  }

  // 7. The wait.
  const elapsed = deps.now() - started;
  if (elapsed < SIGN_UP_HOLD_MS) await deps.sleep(SIGN_UP_HOLD_MS - elapsed);
  else deps.log("Sign-up took longer than its hold");
  return reply;
}


/** `public.sign_up_state()`, asked as a visitor: the publishable key and no session. */
export async function askSignUpState(): Promise<unknown> {
  const { url, publishableKey } = supabaseEnv();
  const client = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.rpc("sign_up_state");
  if (error) throw new Error("sign_up_state failed");
  return data;
}
