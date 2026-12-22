import { describe, expect, it } from "vitest";

import { mayAutoSave, type AutoSaveInput } from "./auto-save";

const NOW = 1_800_000_000_000;

/** A share made in the installed app on an Android phone, a second ago, shown for the first time. */
const madeInTheApp: AutoSaveInput = { android: true, standalone: true, arrivedByRedirect: true, receivedAt: NOW - 1_000, openedAt: undefined, now: NOW };

describe("saving without asking", () => {
  it("happens for a share made in the installed app on Android, straight after the share", () => {
    expect(mayAutoSave(madeInTheApp)).toBe(true);
    expect(mayAutoSave({ ...madeInTheApp, receivedAt: NOW - 59_000 })).toBe(true);
    expect(mayAutoSave({ ...madeInTheApp, receivedAt: NOW - 60_000 })).toBe(true);
    expect(mayAutoSave({ ...madeInTheApp, receivedAt: NOW, openedAt: null })).toBe(true);
  });

  // Phone check 5 (USE-74): another site's form, its redirect handed to the
  // app, which opened the share's address as a new page load.
  it("does not happen when the app opened the share's address from a hand-off: Android, standalone, a second old, first look, no redirect", () => {
    expect(mayAutoSave({ ...madeInTheApp, arrivedByRedirect: false })).toBe(false);
  });

  it.each<[string, Partial<AutoSaveInput>]>([
    ["on a computer, in an installed window reached by the worker's redirect", { android: false }],
    ["in a browser tab on Android, where another site's form posts", { standalone: false }],
    ["in a browser tab on a computer", { android: false, standalone: false }],
    ["61 seconds after the share", { receivedAt: NOW - 61_000 }],
    ["for a share dated in the future", { receivedAt: NOW + 5_000 }],
    ["with no share", { receivedAt: null }],
    ["on a second look at the same share", { openedAt: NOW - 500 }],
  ])("does not happen %s: the page asks", (_what, change) => {
    expect(mayAutoSave({ ...madeInTheApp, ...change })).toBe(false);
  });

  it("needs all five: without any one of them the page asks", () => {
    const missing: Partial<AutoSaveInput>[] = [{ android: false }, { standalone: false }, { arrivedByRedirect: false }, { receivedAt: NOW - 61_000 }, { openedAt: NOW - 500 }];
    for (const change of missing) expect(mayAutoSave({ ...madeInTheApp, ...change }), JSON.stringify(change)).toBe(false);
    expect(mayAutoSave(madeInTheApp)).toBe(true);
  });
});
