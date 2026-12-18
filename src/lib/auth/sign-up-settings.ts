import "server-only";

// The deployment settings of the create-account step (USE-106).
//
// SIGN_UPS opens sign-ups only when it is exactly `open`. Anything else,
// unset, `on`, ` open` or `OPEN` included, is closed: the switch fails
// closed. Open also needs the terms and the privacy policy (docs/DESIGN.md,
// "Create an account", A5): their addresses and the date of the versions a
// new account agrees to. Without all three the step stays closed, and the
// server log says so once, naming the settings and never a value.

export const SIGN_UPS_SETTING = "SIGN_UPS";
export const TERMS_URL_SETTING = "TERMS_URL";
export const PRIVACY_URL_SETTING = "PRIVACY_URL";
export const TERMS_VERSION_SETTING = "TERMS_VERSION";

export type SignUpSettings =
  | { open: false }
  | { open: true; termsUrl: string; privacyUrl: string; termsVersion: string };

const CLOSED: SignUpSettings = { open: false };

function httpsAddress(value: string | undefined): string | null {
  if (!value || value !== value.trim() || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.href : null;
  } catch {
    return null;
  }
}

// A real calendar date, written YYYY-MM-DD.
function versionDate(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

/**
 * The policy pages' addresses for the links on sign-in and in Settings
 * (USE-169), each on its own: null when unset or not a usable address. Read
 * whatever SIGN_UPS says, and logged nowhere: a missing link is the whole
 * answer to a missing setting.
 */
export type PolicyLinks = { privacyUrl: string | null; termsUrl: string | null };

/** The policy pages' addresses. Reads only the environment. */
export function readPolicyLinks(env: Record<string, string | undefined> = process.env): PolicyLinks {
  return { privacyUrl: httpsAddress(env[PRIVACY_URL_SETTING]), termsUrl: httpsAddress(env[TERMS_URL_SETTING]) };
}

let reported = false;

/** Whether sign-ups are open, and with which terms. Reads only the environment. */
export function readSignUpSettings(env: Record<string, string | undefined> = process.env): SignUpSettings {
  if (env[SIGN_UPS_SETTING] !== "open") return CLOSED;
  const termsUrl = httpsAddress(env[TERMS_URL_SETTING]);
  const privacyUrl = httpsAddress(env[PRIVACY_URL_SETTING]);
  const termsVersion = versionDate(env[TERMS_VERSION_SETTING]);
  if (!termsUrl || !privacyUrl || !termsVersion) {
    if (!reported) {
      reported = true;
      console.error(`${SIGN_UPS_SETTING} is open, but ${TERMS_URL_SETTING}, ${PRIVACY_URL_SETTING} or ${TERMS_VERSION_SETTING} is missing or not valid, so sign-ups stay closed.`);
    }
    return CLOSED;
  }
  return { open: true, termsUrl, privacyUrl, termsVersion };
}

/** Tests only: the next wrong setting is reported again. */
export function resetSignUpSettingsReport(): void {
  reported = false;
}
