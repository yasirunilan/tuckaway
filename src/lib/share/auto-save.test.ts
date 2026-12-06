import { describe, expect, it } from "vitest";

import { mayAutoSave } from "./auto-save";

const NOW = 1_800_000_000_000;

describe("saving without asking", () => {
  it("happens in the installed app's window, straight after the share", () => {
    expect(mayAutoSave({ standalone: true, receivedAt: NOW - 59_000, openedAt: undefined, now: NOW })).toBe(true);
    expect(mayAutoSave({ standalone: true, receivedAt: NOW - 60_000, openedAt: undefined, now: NOW })).toBe(true);
    expect(mayAutoSave({ standalone: true, receivedAt: NOW, openedAt: null, now: NOW })).toBe(true);
  });

  it.each([
    ["in a browser tab, where a form on another site lands", { standalone: false, receivedAt: NOW - 1_000, openedAt: undefined }],
    ["61 seconds after the share, as after a sign-in by emailed code", { standalone: true, receivedAt: NOW - 61_000, openedAt: undefined }],
    ["for a share dated in the future", { standalone: true, receivedAt: NOW + 5_000, openedAt: undefined }],
    ["with no share", { standalone: true, receivedAt: null, openedAt: undefined }],
    ["on a second look at the same share, such as a reload", { standalone: true, receivedAt: NOW - 1_000, openedAt: NOW - 500 }],
  ])("does not happen %s: the page asks", (_what, input) => {
    expect(mayAutoSave({ ...input, now: NOW })).toBe(false);
  });
});
