import "server-only";

import { headers } from "next/headers";

import { createClient } from "@/lib/supabase/server";
import { namesBearerScheme } from "@/lib/tokens/format";

import { isSameOrigin } from "./origin";
import { getUser, type SessionUser } from "./session";
import { isRefusedState, sessionState } from "./session-ended";

/**
 * Why a server function would not act.
 * - `forbidden`: the request did not come from the app's own pages, or it
 *   carries a capture token. Nothing about the session is looked at.
 * - `signed_out`: no session.
 * - `account_changed`: the page that sent it was drawn for another account
 *   than the session now belongs to (see page-account.ts).
 */
export type CallerRefusal = "forbidden" | "signed_out" | "account_changed";

/**
 * The checks a server function called from a page makes before it reads or
 * changes anything. Server functions are reachable by a direct POST, so each
 * one runs this itself, in this order:
 *
 * 1. A request whose `Authorization` header names the Bearer scheme is
 *    refused. A capture token can add items through the capture endpoints and
 *    do nothing else; it never reaches a session's functions, even beside a
 *    valid cookie. Another scheme, such as HTTP Basic added by a reverse
 *    proxy, is not ours and is ignored, as the capture endpoints ignore it.
 * 2. The request must come from the app's own pages. Next.js compares
 *    `Origin` with the host for server functions too, but lets a request with
 *    no `Origin` through; the app's own rule refuses it.
 * 3. There must be a session.
 * 4. `owner`, the account the calling page was drawn for, must be the
 *    session's account. A server function call cannot carry the page's
 *    account header, so the page passes it as an argument. Like the header it
 *    grants nothing: whose data is read or written is still decided by the
 *    session alone, and naming another account only gets a refusal.
 * 5. The database must not say the session has ended, that it has given
 *    only the email code on an account with an authenticator app (USE-49),
 *    or that its account is stopped (USE-265): each is `signed_out`. The
 *    cookie's token is checked by its signature only, which stays good for
 *    up to an hour after "Sign out everywhere" (threat 121) and says nothing
 *    of the second step. `live` is the
 *    database's answer: true for a clean `live`, or null when there was no
 *    usable answer, which is let through because the database still refuses
 *    such a session's reads and writes. A function that acts with the service
 *    key, or changes the sign-in itself, must require `true`.
 */
export async function checkCaller(owner: unknown): Promise<{ user: SessionUser; live: true | null } | { refused: CallerRefusal }> {
  const request = { headers: await headers() };
  if (namesBearerScheme(request.headers.get("authorization"))) return { refused: "forbidden" };
  if (!isSameOrigin(request)) return { refused: "forbidden" };
  const user = await getUser();
  if (!user) return { refused: "signed_out" };
  if (typeof owner !== "string" || owner !== user.id) return { refused: "account_changed" };
  const state = await sessionState(await createClient());
  if (isRefusedState(state)) return { refused: "signed_out" };
  return { user, live: state === "live" ? true : null };
}
