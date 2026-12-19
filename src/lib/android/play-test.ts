import "server-only";

import { platformOf } from "@/lib/share/install";

import { androidApp } from "./asset-links";

// The invitation to the Android app's closed test on Google Play (USE-174,
// threat 254, decision 169). It is on only while both of the owner's
// settings hold this deployment's own links. They are read on the server for
// each request, never as `NEXT_PUBLIC_`, and not checked in next.config.ts:
// an invitation is not worth a failed deploy, so a value in the wrong form
// turns it off and is reported once per process, with a fixed line that
// never holds the value, as `TURNSTILE_SITE_KEY` is.

export const PLAY_TEST_OPT_IN_SETTING = "PLAY_TEST_OPT_IN_URL";
export const PLAY_TEST_GROUP_SETTING = "PLAY_TEST_GROUP_URL";

/** The two links the invitation shows, in its order: the group first, then Play's opt-in page. */
export type PlayTestLinks = { optIn: string; group: string };

// Play's opt-in page for one package's test. Only a final "/" may follow the
// package: a query, a fragment or another path would send people somewhere
// the owner did not choose, or carry something to Google.
const OPT_IN_PREFIX = "https://play.google.com/apps/testing/";
// A group on Google Groups by its name, as Google writes its address. Not a
// Workspace group (`/a/<domain>/g/<name>`), and nothing after the name.
const GROUP_SHAPE = /^https:\/\/groups\.google\.com\/g\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/?$/;

const LINES = {
  package: "PLAY_TEST_OPT_IN_URL is set but ANDROID_APP_PACKAGE is blank; the Play test invitation is off.",
  optIn: "PLAY_TEST_OPT_IN_URL is not this app's closed-test link; the Play test invitation is off. See .env.example.",
  group: "PLAY_TEST_GROUP_URL is blank or not a Google Group address; the Play test invitation is off. See .env.example.",
} as const;

type Fault = keyof typeof LINES;

// Kept on the process, not in this module: Next.js bundles a copy of the
// module for each route that uses it, home's page and the close endpoint
// among them, and each copy would report the same fault again.
const REPORTED = Symbol.for("tuckaway.play-test.reported");
const processWide = globalThis as typeof globalThis & Record<symbol, Set<Fault> | undefined>;

function reportedFaults(): Set<Fault> {
  return (processWide[REPORTED] ??= new Set());
}

function report(fault: Fault, log: (line: string) => void) {
  const reported = reportedFaults();
  if (reported.has(fault)) return;
  reported.add(fault);
  log(LINES[fault]);
}

/** Tests only: each fault is reported again, as in a new process. */
export function resetPlayTestReports(): void {
  reportedFaults().clear();
}

/** The Android app's package, or null when there is none. */
function packageOf(env: Readonly<Record<string, string | undefined>>): string | null {
  try {
    return androidApp(env)?.packageName ?? null;
  } catch {
    // A package or fingerprint in the wrong form stops the build and the
    // start (next.config.ts), so a running app never gets here; if it did,
    // there would be no package this link could be for.
    return null;
  }
}

/**
 * The invitation's links, or null when it is off. A blank
 * `PLAY_TEST_OPT_IN_URL` is off and says nothing. With it set, both must
 * hold their exact forms: `PLAY_TEST_OPT_IN_URL` Play's opt-in link for
 * `ANDROID_APP_PACKAGE`, and `PLAY_TEST_GROUP_URL` a Google Group's address,
 * each with an optional final "/". Each setting at fault is reported once per
 * process. Never throws.
 */
export function playTestLinks(env: Readonly<Record<string, string | undefined>> = process.env, log: (line: string) => void = (line) => console.error(line)): PlayTestLinks | null {
  const optIn = env[PLAY_TEST_OPT_IN_SETTING]?.trim() ?? "";
  if (optIn === "") return null;

  const packageName = packageOf(env);
  let optInUsable = false;
  if (packageName === null) report("package", log);
  else if (optIn === `${OPT_IN_PREFIX}${packageName}` || optIn === `${OPT_IN_PREFIX}${packageName}/`) optInUsable = true;
  else report("optIn", log);

  // Checked whenever the opt-in link is set, so a second fault is reported too.
  const group = env[PLAY_TEST_GROUP_SETTING]?.trim() ?? "";
  const groupUsable = GROUP_SHAPE.test(group);
  if (!groupUsable) report("group", log);

  return optInUsable && groupUsable ? { optIn, group } : null;
}

/**
 * Whether a request's user agent is Android's, in any browser, in a tab or
 * installed. Chrome's "Desktop site" sends a computer's user agent, so it
 * counts as a computer.
 */
export function isAndroidUserAgent(userAgent: string | null): boolean {
  return platformOf(userAgent ?? "", 0) === "android";
}
