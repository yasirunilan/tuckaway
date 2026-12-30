import { isAccountId } from "./store";

// What the app's pages ask of the share worker (USE-389). A page sends one of
// these with a port, and the worker answers on that port once it is done
// (./ask-worker.ts, ./worker/emptying.ts). It imports no package, so the
// worker stays one small script.
//
// - `account`: a page was drawn for this account, so it is signed in here.
// - `empty`: a session is over on this phone. `account` is the one the page
//   was drawn for, or null for the sign-in page, which was drawn for no one.
//   `over`: for certain, and not only as a page's request found it (`isOver`,
//   src/lib/auth/marker-cookies.ts).
// - `forget`: the same person is about to sign in again.

export type WorkerRequest = { type: "account"; account: string } | { type: "empty"; account: string | null; over: boolean } | { type: "forget" };

/**
 * A message read as a request, or null for anything else. What arrives is
 * untrusted: only these three, with exactly their fields and an account's id
 * of the right shape, are requests.
 */
export function readRequest(data: unknown): WorkerRequest | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  const fields = Object.keys(data).length;
  if (data.type === "forget") return fields === 1 ? { type: "forget" } : null;
  if (!("account" in data)) return null;
  const { type, account } = data;
  if (type === "account" && fields === 2 && isAccountId(account)) return { type, account };
  if (type !== "empty" || fields !== 3 || !("over" in data)) return null;
  const { over } = data;
  return typeof over === "boolean" && (account === null || isAccountId(account)) ? { type, account, over } : null;
}
