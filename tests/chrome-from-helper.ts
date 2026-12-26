import { launchChrome, type LaunchOptions } from "./built/chrome";

/**
 * Chrome asked for from a file other than the test's own, as a test's helper
 * does (tests/built/added-above-clear-page.ts), for tests/chrome.test.ts.
 */
export function launchFromHelper(options: LaunchOptions) {
  return launchChrome(options);
}
