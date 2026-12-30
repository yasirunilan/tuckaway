import { isAccountId, isShareId } from "./store";

// What the app's pages ask of the share worker (USE-389), and what it tells
// them. A page sends a request with a port, and the worker answers on that
// port once it is done (./ask-worker.ts, ./worker/emptying.ts). It imports no
// package, so the worker stays one small script.
//
// - `account`: a page was drawn for this account, so it is signed in here.
// - `empty`: a session is over on this phone. `account` is the one the page
//   was drawn for, or null for the sign-in page, which was drawn for no one.
//   `over`: for certain, and not only as a page's request found it (`isOver`,
//   src/lib/auth/marker-cookies.ts).
// - `forget`: the same person is about to sign in again.
// - `dismiss`: the person dismissed home's line about this share (USE-402).

export type WorkerRequest = { type: "account"; account: string } | { type: "empty"; account: string | null; over: boolean } | { type: "forget" } | { type: "dismiss"; id: string };

/**
 * A message read as a request, or null for anything else. What arrives is
 * untrusted: only these four, with exactly their fields and an account's or a
 * share's id of the right shape, are requests.
 */
export function readRequest(data: unknown): WorkerRequest | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  const fields = Object.keys(data).length;
  if (data.type === "forget") return fields === 1 ? { type: "forget" } : null;
  if (data.type === "dismiss") return fields === 2 && "id" in data && isShareId(data.id) ? { type: "dismiss", id: data.id } : null;
  if (!("account" in data)) return null;
  const { type, account } = data;
  if (type === "account" && fields === 2 && isAccountId(account)) return { type, account };
  if (type !== "empty" || fields !== 3 || !("over" in data)) return null;
  const { over } = data;
  return typeof over === "boolean" && (account === null || isAccountId(account)) ? { type, account, over } : null;
}

/** Marks a message of the worker as news of a kept share. */
export const SHARE_NEWS = "tuckaway-share";

/**
 * What the worker tells every open page of a kept share (decision 201,
 * planned; nothing sends it yet): before it sends the share, and what came of
 * it. Only the share's id and its state, never anything that was shared, nor
 * whose it is: a page reads that from the share's record.
 */
export const SHARE_STATES = ["sending", "waiting", "saved", "ended"] as const;
export type ShareNews = { type: typeof SHARE_NEWS; id: string; state: (typeof SHARE_STATES)[number] };

/** A message from the worker read as news of a share, or null for anything else. What a newer worker says besides is not read. */
export function readNews(data: unknown): ShareNews | null {
  if (typeof data !== "object" || data === null || !("type" in data) || data.type !== SHARE_NEWS) return null;
  if (!("id" in data) || !isShareId(data.id) || !("state" in data)) return null;
  const state = SHARE_STATES.find((known) => known === data.state);
  return state ? { type: SHARE_NEWS, id: data.id, state } : null;
}
