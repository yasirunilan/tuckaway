import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { readReviewAccount } from "@/lib/auth/review-account";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { readSecondStepStatus } from "@/lib/auth/second-step-read";
import { signedInAt, type SecondStepStatus } from "@/lib/auth/second-step-state";
import { requireUser } from "@/lib/auth/session";
import { readOwnBudgetStatus, type BudgetStatus } from "@/lib/budget/status";
import { signInIfEnded } from "@/lib/auth/session-live";
import type { MyLimits } from "@/lib/limits/limits";
import { readDataBudget, type DataBudget } from "@/lib/limits/data-budget";
import { readMyLimits } from "@/lib/limits/read";
import { searchSendsQueries } from "@/lib/search/meaning";
import { readSkipAiByDefault } from "@/lib/settings/read";
import { createClient } from "@/lib/supabase/server";

import { namesBearerScheme } from "./format";
import { readTokens } from "./list";
import type { TokenSummary } from "./types";

export type SettingsPage = {
  /** Whose settings these are. The page names this account in every call it makes. */
  owner: string;
  /** The address the session was issued for, or null when the session does not say. */
  email: string | null;
  /** Null when the tokens could not be read. Never a token or a hash. */
  tokens: TokenSummary[] | null;
  /** "Don't analyze new items", or null when it could not be read. */
  skipAiByDefault: boolean | null;
  /** Whether search sends what is typed to the embedding provider: "What's sent to an AI provider" says so when it does. */
  searchSendsQueries: boolean;
  /** Whether the authenticator app is on (USE-49), or null when it could not be read. Never drawn as off when unknown. */
  secondStep: SecondStepStatus | null;
  /** When this session's email sign-in happened (milliseconds), or null when the session does not say: setup asks for a recent one. */
  signedInAt: number | null;
  /** The account's item limits and where it stands (USE-102), or null when they could not be read. */
  limits: MyLimits | null;
  /** When the list was read: "Last used" is worded from this moment and does not tick. */
  loadedAt: number;
  /** The daily AI ceilings as the server saw them, for the reading notice (USE-100). Null when they could not be read. */
  budget: BudgetStatus | null;
  /** The account's image allowance (USE-166). Null when it could not be read: no row, no line and no notice. */
  dataBudget: DataBudget | null;
  /**
   * Whether this is the shared review account (USE-110): its lines then take
   * the places of "Create a token", the authenticator app's "Turn on" and
   * "Delete account". False while the review sign-in is off, and when it could
   * not be read: the database refuses the review account all three anyway.
   */
  reviewAccount: boolean;
};

/**
 * What the settings page shows, read for one request and never cached.
 * Checks the session itself, next to the read: a signed-out visitor is sent
 * to sign-in before any query is made. So is a request that carries a capture
 * token, even beside a valid cookie: a token never reaches this page.
 *
 * Nothing here can hold a plain token. It exists only in the reply of
 * `createToken`, which the page keeps in memory until the sheet closes, so a
 * later render of this page, or the router's copy of one, cannot show it.
 */
export async function loadSettings(): Promise<SettingsPage> {
  if (namesBearerScheme((await headers()).get("authorization"))) redirect(SIGN_IN_PATH);
  const user = await requireUser();
  const supabase = await createClient();
  let email: string | null = null;
  let since: number | null = null;
  try {
    const { data } = await supabase.auth.getClaims();
    const claimed = data?.claims.email;
    email = typeof claimed === "string" && claimed.length > 0 ? claimed : null;
    since = signedInAt(data?.claims.amr);
  } catch {
    // The address is a courtesy; the page works without it. Without the
    // sign-in's time, a setup asks for a fresh sign-in first.
  }
  const [tokens, skipAiByDefault, secondStep, limits, budget, dataBudget, reviewAccount] = await Promise.all([
    readTokens(supabase, user.id),
    readSkipAiByDefault(supabase, user.id),
    readSecondStepStatus(supabase),
    readMyLimits(supabase),
    readOwnBudgetStatus(supabase, Date.now()),
    // With the session, for the caller only (USE-166). Never throws.
    readDataBudget(supabase),
    // Asked only while the review sign-in is on (USE-110). Never throws.
    readReviewAccount(supabase),
  ]);
  // A read that failed because the session ended goes to sign-in, not to the page's error states.
  if (tokens === null || skipAiByDefault === null || secondStep === null || limits === null) await signInIfEnded();
  return {
    owner: user.id,
    email,
    tokens,
    skipAiByDefault: skipAiByDefault?.skipAiByDefault ?? null,
    searchSendsQueries: searchSendsQueries(),
    secondStep,
    signedInAt: since,
    limits,
    loadedAt: Date.now(),
    budget,
    dataBudget,
    reviewAccount: reviewAccount === true,
  };
}
