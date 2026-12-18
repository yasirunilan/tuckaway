import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readPolicyLinks, readSignUpSettings, resetSignUpSettingsReport } from "./sign-up-settings";

// The switch that opens sign-ups (USE-106) fails closed: only `open`, with
// the terms settings, opens it.

const TERMS = { TERMS_URL: "https://example.com/terms", PRIVACY_URL: "https://example.com/privacy", TERMS_VERSION: "2026-12-01" };

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetSignUpSettingsReport();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());

describe("readSignUpSettings", () => {
  it("opens with exactly `open` and the three terms settings", () => {
    expect(readSignUpSettings({ SIGN_UPS: "open", ...TERMS })).toEqual({ open: true, termsUrl: TERMS.TERMS_URL, privacyUrl: TERMS.PRIVACY_URL, termsVersion: "2026-12-01" });
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "on", " open", "open ", "OPEN", "Open", "true", "1", "yes"])("stays closed for SIGN_UPS=%j, saying nothing", (value) => {
    expect(readSignUpSettings({ SIGN_UPS: value, ...TERMS })).toEqual({ open: false });
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    ["no terms address", { ...TERMS, TERMS_URL: undefined }],
    ["no privacy address", { ...TERMS, PRIVACY_URL: "" }],
    ["no version", { ...TERMS, TERMS_VERSION: undefined }],
    ["an http address", { ...TERMS, TERMS_URL: "http://example.com/terms" }],
    ["an address with a user", { ...TERMS, PRIVACY_URL: "https://me:pw@example.com/privacy" }],
    ["a javascript address", { ...TERMS, TERMS_URL: "javascript:alert(1)" }],
    ["an address with spaces around it", { ...TERMS, TERMS_URL: " https://example.com/terms" }],
    ["a version that is not a date", { ...TERMS, TERMS_VERSION: "v2" }],
    ["a version that is not a real day", { ...TERMS, TERMS_VERSION: "2026-02-30" }],
  ])("stays closed with %s, and says so once without a value", (_name, terms) => {
    expect(readSignUpSettings({ SIGN_UPS: "open", ...terms })).toEqual({ open: false });
    expect(readSignUpSettings({ SIGN_UPS: "open", ...terms })).toEqual({ open: false });
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0][0]);
    expect(line).toContain("TERMS_URL, PRIVACY_URL or TERMS_VERSION");
    expect(line).not.toMatch(/example\.com|2026|alert|v2/);
  });
});

// The links on sign-in and in Settings (USE-169): each address on its own,
// whatever SIGN_UPS says, with the create step's check of an address.
describe("readPolicyLinks", () => {
  const PRIVACY = "https://example.com/privacy";
  const TERMS_PAGE = "https://example.com/terms";

  it("gives no link with neither setting", () => {
    expect(readPolicyLinks({})).toEqual({ privacyUrl: null, termsUrl: null });
    expect(readPolicyLinks({ PRIVACY_URL: "", TERMS_URL: "" })).toEqual({ privacyUrl: null, termsUrl: null });
  });

  it("gives each address on its own when only one is set", () => {
    expect(readPolicyLinks({ PRIVACY_URL: PRIVACY })).toEqual({ privacyUrl: PRIVACY, termsUrl: null });
    expect(readPolicyLinks({ TERMS_URL: TERMS_PAGE })).toEqual({ privacyUrl: null, termsUrl: TERMS_PAGE });
  });

  it("gives both when both are set", () => {
    expect(readPolicyLinks({ PRIVACY_URL: PRIVACY, TERMS_URL: TERMS_PAGE })).toEqual({ privacyUrl: PRIVACY, termsUrl: TERMS_PAGE });
  });

  it.each([undefined, "", "open", "closed"])("reads them whatever SIGN_UPS says (%j), and without TERMS_VERSION", (value) => {
    expect(readPolicyLinks({ SIGN_UPS: value, PRIVACY_URL: PRIVACY, TERMS_URL: TERMS_PAGE })).toEqual({ privacyUrl: PRIVACY, termsUrl: TERMS_PAGE });
  });

  it.each([
    ["an http address", "http://example.com/privacy"],
    ["an address with a user", "https://me:pw@example.com/privacy"],
    ["a javascript address", "javascript:alert(1)"],
    ["an address with spaces around it", ` ${PRIVACY}`],
    ["an address longer than 2048 characters", `https://example.com/${"a".repeat(2048)}`],
    ["something that is not an address", "privacy"],
  ])("counts %s as unset, and leaves the other alone", (_name, value) => {
    expect(readPolicyLinks({ PRIVACY_URL: value, TERMS_URL: TERMS_PAGE })).toEqual({ privacyUrl: null, termsUrl: TERMS_PAGE });
    expect(readPolicyLinks({ PRIVACY_URL: PRIVACY, TERMS_URL: value })).toEqual({ privacyUrl: PRIVACY, termsUrl: null });
  });

  it("logs nothing", () => {
    readPolicyLinks({ PRIVACY_URL: "http://example.com/privacy", TERMS_URL: "javascript:alert(1)" });
    expect(logged).not.toHaveBeenCalled();
  });
});
