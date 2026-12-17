import { beforeEach, describe, expect, it, vi } from "vitest";

// The security check's site key (USE-103): what counts as set, and that a
// value in another form turns the check off, logged once and never shown.

let turnstileSiteKey: typeof import("./turnstile-key").turnstileSiteKey;

beforeEach(async () => {
  vi.resetModules();
  ({ turnstileSiteKey } = await import("./turnstile-key"));
});

describe("turnstileSiteKey", () => {
  it.each(["1x00000000000000000000BB", "3x00000000000000000000FF", "0x4AAAAAAAB_c-dEfGh1"])("takes %s", (key) => {
    expect(turnstileSiteKey(key)).toBe(key);
    expect(turnstileSiteKey(` ${key}\n`)).toBe(key);
  });

  it.each([undefined, "", "   "])("is off, saying nothing, when unset or blank (%j)", (value) => {
    const log = vi.fn();
    expect(turnstileSiteKey(value, log)).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    "key with space",
    "key'; script-src *",
    "https://challenges.cloudflare.com",
    "key;frame-src",
    "x".repeat(101),
    "ключ",
  ])("counts %j as unset, and says so once without the value", (value) => {
    const log = vi.fn();
    expect(turnstileSiteKey(value, log)).toBeNull();
    expect(turnstileSiteKey(value, log)).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("TURNSTILE_SITE_KEY is not a site key; the security check is off. See .env.example.");
  });
});
