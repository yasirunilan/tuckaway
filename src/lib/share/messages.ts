import { isAccountId } from "./store";

// What the app's pages ask of the share worker (USE-389). A page sends one of
// these with a port, and the worker answers on that port once it is done
// (./ask-worker.ts, ./worker/emptying.ts). It imports no package, so the
// worker stays one small script.
//
// - `account`: a page was drawn for this account, so it is signed in here.
// - `empty`: a session is over on this phone. `account` is the one the page
//   was drawn for, or null for the sign-in page, which was drawn for no one.
// - `forget`: the same person is about to sign in again.

export type WorkerRequest = { type: "account"; account: string } | { type: "empty"; account: string | null } | { type: "forget" };

/**
 * A message read as a request, or null for anything else. What arrives is
 * untrusted: only these three, with exactly their fields and an account's id
 * of the right shape, are requests.
 */
export function readRequest(data: unknown): WorkerRequest | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  const fields = Object.keys(data).length;
  if (data.type === "forget") return fields === 1 ? { type: "forget" } : null;
  if (fields !== 2 || !("account" in data)) return null;
  const { type, account } = data;
  if (type === "account" && isAccountId(account)) return { type, account };
  if (type === "empty" && (account === null || isAccountId(account))) return { type, account };
  return null;
}
