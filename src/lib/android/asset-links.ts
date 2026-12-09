// The Digital Asset Links statement for the Android app from Google Play
// (USE-74, threat 193). The app is a Trusted Web Activity: it opens this site
// in Chrome with no address bar only while the site vouches for it here, by
// its package name and the SHA-256 fingerprints of the keys that sign it.
//
// Both values come from two deployment settings, which are not secret. Either
// both are set or neither is: a deployment with no Android app serves no
// statement. A value in any other form stops the build and the start, through
// next.config.ts, so a typing mistake cannot vouch for the wrong app. Errors
// name the setting and never its value.
//
// This module imports nothing from the app, because next.config.ts loads it by
// relative path before the app is built.

export const ANDROID_PACKAGE_SETTING = "ANDROID_APP_PACKAGE";
export const ANDROID_SHA256_SETTING = "ANDROID_APP_SHA256";

export class AndroidAppSettingError extends Error {
  constructor(setting: string, reason: string) {
    super(`${setting} is not usable: ${reason}. See .env.example.`);
    this.name = "AndroidAppSettingError";
  }
}

export type AndroidApp = {
  packageName: string;
  /** One to four, in the order the setting lists them. */
  fingerprints: readonly string[];
};

// Two or more segments, each a lower-case letter followed by lower-case
// letters, digits or "_". Android allows upper case too, but Play's own advice
// is lower case, and a stricter rule cannot vouch for an unexpected name.
const PACKAGE_SHAPE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
// 32 upper-case hex pairs joined by colons: how keytool, Bubblewrap and Play
// Console write a SHA-256 certificate fingerprint.
const FINGERPRINT_SHAPE = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;
// The Play app-signing key and the upload key, with room to replace each.
export const MAX_FINGERPRINTS = 4;

const blank = (value: string | undefined) => value === undefined || value.trim() === "";

/**
 * The Android app this deployment vouches for, from its settings, or null
 * when both settings are blank. Throws AndroidAppSettingError for anything
 * else: one setting without the other, or a value in the wrong form.
 */
export function androidApp(env: Readonly<Record<string, string | undefined>>): AndroidApp | null {
  const packageValue = env[ANDROID_PACKAGE_SETTING];
  const fingerprintValue = env[ANDROID_SHA256_SETTING];
  if (blank(packageValue) && blank(fingerprintValue)) return null;
  if (blank(packageValue)) throw new AndroidAppSettingError(ANDROID_PACKAGE_SETTING, `it is blank while ${ANDROID_SHA256_SETTING} is set; set both or neither`);
  if (blank(fingerprintValue)) throw new AndroidAppSettingError(ANDROID_SHA256_SETTING, `it is blank while ${ANDROID_PACKAGE_SETTING} is set; set both or neither`);

  const packageName = packageValue!.trim();
  if (!PACKAGE_SHAPE.test(packageName)) {
    throw new AndroidAppSettingError(ANDROID_PACKAGE_SETTING, "it must be two or more parts joined by dots, each starting with a lower-case letter and holding only lower-case letters, digits and _");
  }

  const fingerprints = fingerprintValue!.split(",").map((part) => part.trim());
  if (fingerprints.length > MAX_FINGERPRINTS) throw new AndroidAppSettingError(ANDROID_SHA256_SETTING, `it lists more than ${MAX_FINGERPRINTS} fingerprints`);
  if (fingerprints.some((fingerprint) => !FINGERPRINT_SHAPE.test(fingerprint))) {
    throw new AndroidAppSettingError(ANDROID_SHA256_SETTING, "each fingerprint must be 32 pairs of upper-case hex digits joined by colons, and fingerprints are separated by commas");
  }
  if (new Set(fingerprints).size !== fingerprints.length) throw new AndroidAppSettingError(ANDROID_SHA256_SETTING, "it lists the same fingerprint twice");
  return { packageName, fingerprints };
}

/**
 * The whole file served at /.well-known/assetlinks.json: one statement, with
 * the one relation a Trusted Web Activity needs. No other relation, such as
 * sharing sign-in details with the app, is ever granted.
 */
export function assetLinks(app: AndroidApp) {
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: app.packageName, sha256_cert_fingerprints: [...app.fingerprints] },
    },
  ];
}
