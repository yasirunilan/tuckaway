import type { SupabaseClient } from "@supabase/supabase-js";

import { isSameOrigin } from "@/lib/auth/origin";
import { accountChanged } from "@/lib/auth/page-account";
import { NOT_FOUND_BODY, UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { isSecondFactorRequired, isSessionEnded, signedOutIfEnded } from "@/lib/auth/session-ended";
import { refusedRequest, type TakeRequest } from "@/lib/limits/requests";
import { namesBearerScheme } from "@/lib/tokens/format";

import type { PlayTestLinks } from "./play-test";

// `POST /api/play-test-notice/close`: the signed-in person is done with the
// invitation to the Play test (USE-174, threat 255). "No thanks" and the Play
// link send this same request, with no body, so the app cannot tell them
// apart (decision 169). It sets one boolean on the caller's own settings row,
// with their own session and no service key. It reads no body and no
// parameter, so nothing a caller sends can name an account, a value or which
// way out was taken, and it logs nothing when it succeeds.

export type PlayTestNoticeDeps = {
  /** Who is asking, or null. This is the gate: the proxy's check is not relied on. */
  authenticate(): Promise<{ userId: string; supabase: SupabaseClient } | null>;
  /** Counts the request against the account's `item` limits (USE-116), with the caller's own client. */
  takeRequest: TakeRequest;
  /** The invitation's links as the deployment's settings hold them now, or null while it is off. */
  links(): PlayTestLinks | null;
  log(line: string): void;
  /** Whether the session has ended, asked only before a server error is sent. */
  sessionEnded?(): Promise<boolean>;
};

const NO_STORE = { "cache-control": "private, no-store" };
/** The write is one small row. One that has not answered by now will not in time. */
const WRITE_TIMEOUT_MS = 5_000;

const MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  server_error: "Closing the invitation could not be saved. Try again.",
} as const;

function refuse(status: number, code: keyof typeof MESSAGES): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

/** A database error's code when it is one, or "unknown". The message is never logged: it can quote a value. */
function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown";
}

export async function handleClosePlayTestNotice(request: Request, deps: PlayTestNoticeDeps): Promise<Response> {
  return signedOutIfEnded(await close(request, deps), deps.sessionEnded);
}

async function close(request: Request, deps: PlayTestNoticeDeps): Promise<Response> {
  const failed = (code: string) => {
    deps.log(JSON.stringify({ source: "play_test", event: "close", outcome: "server_error", code }));
    return refuse(500, "server_error");
  };
  try {
    const who = await deps.authenticate();
    if (!who) return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });

    // A capture token never closes it, and a session cookie only from the
    // app's own pages: route handlers get no origin check from Next.js.
    if (namesBearerScheme(request.headers.get("authorization")) || !isSameOrigin(request)) return refuse(403, "forbidden_origin");

    // The page says which account it was drawn for: nothing is written for
    // another (see page-account.ts).
    const changed = accountChanged(request, who.userId);
    if (changed) return changed;

    // Turned off since the page was drawn: nothing to close, and the
    // database is not asked anything.
    if (deps.links() === null) return Response.json(NOT_FOUND_BODY, { status: 404, headers: NO_STORE });

    // The first database call: over the account's limits, nothing is written.
    const verdict = await deps.takeRequest(who.supabase, "item");
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      deps.log(JSON.stringify({ source: "play_test", event: "close", outcome: verdict.outcome }));
      return turnedAway;
    }

    // The value is always true, and the owner comes from the session: the
    // column is the only one written, and user_id is in no write grant.
    const { data, error } = await who.supabase
      .from("user_settings")
      .upsert({ play_test_notice_closed: true }, { onConflict: "user_id" })
      .select("user_id, play_test_notice_closed")
      .abortSignal(AbortSignal.timeout(WRITE_TIMEOUT_MS))
      .single();
    if (error) {
      if (isSessionEnded(error) || isSecondFactorRequired(error)) return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });
      return failed(codeOf(error));
    }
    const row = (data ?? {}) as { user_id?: unknown; play_test_notice_closed?: unknown };
    if (row.user_id !== who.userId || row.play_test_notice_closed !== true) return failed("unexpected_row");
    return Response.json({ closed: true }, { status: 200, headers: NO_STORE });
  } catch (error) {
    // A count that could not be taken, or a write with no answer.
    return failed(codeOf(error));
  }
}
