import { isAccountId, isShareId, SIGN_OUT_REASONS, type SignOutReason } from "./store";

// What the app's pages ask of the share worker (USE-389), and what it tells
// them. A page sends a request with a port, and the worker answers on that
// port (./ask-worker.ts, ./worker/requests.ts). It imports no package, so the
// worker stays one small script.
//
// Answered `true` once it is done:
// - `signed_in`: a page was drawn for this account, so it is signed in here.
//   Until USE-404 this was `account`, which a worker from then answers without
//   remembering whose phone it is. It doesn't know this name and stays silent,
//   so on the first page after an update the page does the work itself.
// - `empty`: a session is over on this phone. `account` is the one the page
//   was drawn for, or null for the sign-in page, which was drawn for no one.
//   `why`: how it ended (`SignOutReason`, ./store.ts).
// - `forget`: the same person is about to sign in again.
// - `dismiss`: the person dismissed home's line about this share (USE-402).
//
// Answered `true` at once, and done after it:
// - `send`: save what waits on this phone now (USE-404).
//
// Answered with the state the share is in then (`ShareAnswer`, USE-404):
// - `facts`: how the worker's own page for a share was loaded, for a share no
//   page has shown before. The worker decides whether it is kept.
// - `keep`: the share page couldn't save this share, because the phone is
//   offline.

/** How a page was loaded, as its script reads it. ./arrival.ts and ./auto-save.ts say what each is for. */
export type Facts = {
  type: "facts";
  id: string;
  navigation: { type: string; redirectCount: number; name: string };
  standalone: boolean;
  userAgent: string;
  maxTouchPoints: number;
};

export type WorkerRequest =
  | { type: "signed_in"; account: string }
  | { type: "empty"; account: string | null; why: SignOutReason }
  | { type: "forget" }
  | { type: "dismiss"; id: string }
  | { type: "send" }
  | { type: "keep"; id: string }
  | Facts;

/** What became of a share a page asks about: kept to be saved later, not kept, not kept because the phone keeps as many as it may, saved, ended without being saved, or nothing is known of it. */
export const SHARE_ANSWERS = ["kept", "not_kept", "full", "saved", "ended", "nothing"] as const;
export type ShareAnswer = (typeof SHARE_ANSWERS)[number];

const NAVIGATIONS: readonly unknown[] = ["navigate", "reload", "back_forward", "prerender"];

const isText = (value: unknown, longest: number): value is string => typeof value === "string" && value.length <= longest;
const isCount = (value: unknown, most: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= most;

/** The value, if it is an object with exactly these fields. */
function withFields<K extends string>(value: unknown, names: readonly K[]): Record<K, unknown> | null {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== names.length) return null;
  return names.every((name) => Object.hasOwn(value, name)) ? (value as Record<K, unknown>) : null;
}

function readFacts(data: unknown): Facts | null {
  const facts = withFields(data, ["type", "id", "navigation", "standalone", "userAgent", "maxTouchPoints"]);
  const navigation = withFields(facts?.navigation, ["type", "redirectCount", "name"]);
  if (!facts || !navigation) return null;
  const { id, standalone, userAgent, maxTouchPoints } = facts;
  const { type, redirectCount, name } = navigation;
  if (!isShareId(id) || typeof standalone !== "boolean" || !isText(userAgent, 512) || !isCount(maxTouchPoints, 32)) return null;
  if (!NAVIGATIONS.includes(type) || !isCount(redirectCount, 20) || !isText(name, 2048)) return null;
  return { type: "facts", id, navigation: { type: String(type), redirectCount, name }, standalone, userAgent, maxTouchPoints };
}

/**
 * A message read as a request, or null for anything else. What arrives is
 * untrusted: only these, with exactly their fields and each value of the
 * right shape and size, are requests.
 */
export function readRequest(data: unknown): WorkerRequest | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  switch (data.type) {
    case "forget":
    case "send":
      return withFields(data, ["type"]) && { type: data.type };
    case "dismiss":
    case "keep": {
      const id = withFields(data, ["type", "id"])?.id;
      return isShareId(id) ? { type: data.type, id } : null;
    }
    case "signed_in": {
      const account = withFields(data, ["type", "account"])?.account;
      return isAccountId(account) ? { type: "signed_in", account } : null;
    }
    case "empty": {
      const request = withFields(data, ["type", "account", "why"]);
      const why = SIGN_OUT_REASONS.find((reason) => reason === request?.why);
      const account = request?.account;
      return why && (account === null || isAccountId(account)) ? { type: "empty", account, why } : null;
    }
    case "facts":
      return readFacts(data);
    default:
      return null;
  }
}

/** Marks a message of the worker as news of a kept share. */
export const SHARE_NEWS = "tuckaway-share";

/**
 * What the worker tells every open page of a kept share: before it sends the
 * share, and what came of it. Only the share's id and its state, never
 * anything that was shared, nor whose it is: a page reads that from the
 * share's record.
 */
export const SHARE_STATES = ["sending", "waiting", "saved", "ended"] as const;
export type ShareNews = {
  type: typeof SHARE_NEWS;
  id: string;
  state: (typeof SHARE_STATES)[number];
  /** `waiting`: Tuckaway is busy, and not this phone's connection. */
  busy?: true;
  /** `ended`: the server's refusal, by its reply's own names, for a share page that shows its numbers. In no record. */
  refusal?: unknown;
};

/** A message from the worker read as news of a share, or null for anything else. What a newer worker says besides is not read. */
export function readNews(data: unknown): ShareNews | null {
  if (typeof data !== "object" || data === null || !("type" in data) || data.type !== SHARE_NEWS) return null;
  if (!("id" in data) || !isShareId(data.id) || !("state" in data)) return null;
  const state = SHARE_STATES.find((known) => known === data.state);
  if (!state) return null;
  return { type: SHARE_NEWS, id: data.id, state, ...("busy" in data && data.busy === true ? { busy: true } : {}), ...("refusal" in data ? { refusal: data.refusal } : {}) };
}
