import "server-only";

import { DEFAULT_CAPACITY_SHARE, MAX_CAPACITY_SHARE, MIN_CAPACITY_SHARE } from "./limits";

// The deployment settings of the capacity check (USE-108).
//
// CAPACITY_SHARE: the whole percent of each free limit at which sign-ups
// close, 50 to 95; blank is 80. A value in any other form is not replaced by
// the default: the check is not run, and the warning goes out as a failure,
// so a typo can never quietly lift the protection.
//
// CAPACITY_PING_URL: the Healthchecks.io check's ping address, chosen by the
// deployer, https only and with no user name or password in it. Blank means
// no ping. It is a secret of sorts (anyone holding it can mark the check up),
// so it is never logged.

export const CAPACITY_SHARE_SETTING = "CAPACITY_SHARE";
export const CAPACITY_PING_URL_SETTING = "CAPACITY_PING_URL";

export type CapacitySettings = {
  /** The share, or `wrong` when the setting is in another form. */
  share: number | "wrong";
  /** Where to ping, `unset` when blank, `wrong` when not an https address. */
  ping: URL | "unset" | "wrong";
};

function readShare(value: string | undefined): number | "wrong" {
  const text = (value ?? "").trim();
  if (text === "") return DEFAULT_CAPACITY_SHARE;
  if (!/^[1-9][0-9]?$/.test(text)) return "wrong";
  const share = Number(text);
  return share >= MIN_CAPACITY_SHARE && share <= MAX_CAPACITY_SHARE ? share : "wrong";
}

function readPing(value: string | undefined): URL | "unset" | "wrong" {
  const text = (value ?? "").trim();
  if (text === "") return "unset";
  if (text.length > 2048) return "wrong";
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hash !== "") return "wrong";
    return url;
  } catch {
    return "wrong";
  }
}

/** Reads only the environment, and never throws: a wrong capacity setting must not stop the worker. */
export function readCapacitySettings(env: Record<string, string | undefined> = process.env): CapacitySettings {
  return { share: readShare(env[CAPACITY_SHARE_SETTING]), ping: readPing(env[CAPACITY_PING_URL_SETTING]) };
}
