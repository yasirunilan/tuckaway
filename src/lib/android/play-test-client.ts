import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy } from "@/lib/auth/session-busy";

// The browser's side of the invitation to the Play test (USE-174): the one
// request that both ways out send, and what this tab remembers once it is
// done with the invitation. The memory is this document's only, never
// storage: a reload asks the server, which holds the record (decision 168).

export const CLOSE_PLAY_TEST_PATH = "/api/play-test-notice/close";
const TIMEOUT_MS = 10_000;

export type CloseAnswer =
  /** The record is saved. */
  | "closed"
  /** The session is gone. */
  | "signed_out"
  /** The session is another account's now: nothing more may be drawn. */
  | "account_changed"
  /** The owner turned the invitation off after the page was drawn. */
  | "off"
  /** Tuckaway is busy (USE-226): the record was not saved. */
  | "session_busy"
  /** No usable answer, a limit or a server error: the record may not be saved. */
  | "failed";

/**
 * Records that `owner` is done with the invitation. "No thanks" and the Play
 * link send exactly this, with no body, so nothing tells the server which way
 * out was taken (decision 169). `keepalive` lets it finish if the page is
 * put away while the Play link opens. Never throws.
 */
export async function sendPlayTestClose(owner: string): Promise<CloseAnswer> {
  try {
    const response = await fetch(CLOSE_PLAY_TEST_PATH, {
      method: "POST",
      headers: { [PAGE_ACCOUNT_HEADER]: owner },
      keepalive: true,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return "signed_out";
    if (response.status === 404) return "off";
    if (await readSessionBusy(response)) return "session_busy";
    const body = (await response.json().catch(() => null)) as { closed?: unknown; error?: unknown } | null;
    if (response.status === 409) return body?.error === "account_changed" ? "account_changed" : "failed";
    return response.status === 200 && body?.closed === true ? "closed" : "failed";
  } catch {
    return "failed";
  }
}

// The accounts whose invitation this tab is done with: closed, recorded or
// turned off. A home that Back shows again, or the router makes again from a
// page drawn before, then draws nothing.
const done = new Set<string>();

/** This tab is done with `owner`'s invitation. */
export function noteInvitationDone(owner: string): void {
  done.add(owner);
}

/** Whether this tab is done with `owner`'s invitation. Never another account's. */
export function invitationDone(owner: string): boolean {
  return done.has(owner);
}

/** For tests: forget it. */
export function resetInvitationMemory(): void {
  done.clear();
}
