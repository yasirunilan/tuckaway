import { describe, expect, it } from "vitest";

import { AndroidAppSettingError, androidApp, assetLinks } from "./asset-links";

// Made-up values, built here so that nothing in the repository looks like a
// real fingerprint.
const pairs = (pair: string, count = 32) => Array.from({ length: count }, () => pair).join(":");
const ONE = pairs("AB");
const TWO = pairs("0F");
const PACKAGE = ["com", "example", "tuckaway"].join(".");

const settings = (packageName?: string, fingerprints?: string) => ({ ANDROID_APP_PACKAGE: packageName, ANDROID_APP_SHA256: fingerprints });

/** The error the settings give, checked to name a setting and never to repeat what was typed. */
function refusal(packageName: string | undefined, fingerprints: string | undefined): AndroidAppSettingError {
  let caught: unknown;
  try {
    androidApp(settings(packageName, fingerprints));
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AndroidAppSettingError);
  const message = (caught as Error).message;
  expect(message).toMatch(/^ANDROID_APP_(PACKAGE|SHA256) is not usable: /);
  for (const value of [packageName, fingerprints]) {
    for (const part of (value ?? "").split(/[,\s]+/).filter((piece) => piece.length > 3)) expect(message).not.toContain(part);
  }
  return caught as AndroidAppSettingError;
}

describe("androidApp", () => {
  it.each([
    ["unset", undefined, undefined],
    ["empty", "", ""],
    ["spaces only", "  ", " \t "],
  ])("is null when both settings are %s", (_what, packageName, fingerprints) => {
    expect(androidApp(settings(packageName, fingerprints))).toBeNull();
  });

  it("reads one fingerprint", () => {
    expect(androidApp(settings(PACKAGE, ONE))).toEqual({ packageName: PACKAGE, fingerprints: [ONE] });
  });

  it("reads up to four, in order, with spaces around each ignored", () => {
    const four = [ONE, TWO, pairs("12"), pairs("9C")];
    expect(androidApp(settings(` ${PACKAGE} `, four.join(" , ")))).toEqual({ packageName: PACKAGE, fingerprints: four });
  });

  it.each(["com.example.app", "com.usetuckaway.app", "org.example_2.a1", "a.b"])("accepts the package %s", (packageName) => {
    expect(androidApp(settings(packageName, ONE))?.packageName).toBe(packageName);
  });

  it("refuses a package without its fingerprints, naming the missing setting", () => {
    expect(refusal(PACKAGE, undefined).message).toMatch(/^ANDROID_APP_SHA256 is not usable: it is blank/);
    expect(refusal(PACKAGE, " ").message).toMatch(/^ANDROID_APP_SHA256 /);
  });

  it("refuses fingerprints without a package, naming the missing setting", () => {
    expect(refusal(undefined, ONE).message).toMatch(/^ANDROID_APP_PACKAGE is not usable: it is blank/);
    expect(refusal("", ONE).message).toMatch(/^ANDROID_APP_PACKAGE /);
  });

  it.each([
    ["an upper-case first letter", "Com.example.app"],
    ["an upper-case letter later", "com.Example.app"],
    ["a single segment", "tuckaway"],
    ["a hyphen", "com.use-tuckaway.app"],
    ["a segment starting with a digit", "com.1example.app"],
    ["a segment starting with _", "com._example.app"],
    ["an empty segment", "com..app"],
    ["a leading dot", ".com.example"],
    ["a trailing dot", "com.example."],
    ["a space inside", "com.example .app"],
    ["a slash", "com.example/app"],
    ["a quote", 'com.example".app'],
    ["a letter outside a to z", "com.exämple.app"],
  ])("refuses a package with %s", (_what, packageName) => {
    expect(refusal(packageName, ONE).message).toMatch(/^ANDROID_APP_PACKAGE /);
  });

  it.each([
    ["lower-case hex", pairs("ab")],
    ["mixed case", `${pairs("AB", 31)}:aB`],
    ["no colons", "AB".repeat(32)],
    ["dashes for colons", pairs("AB").replaceAll(":", "-")],
    ["31 pairs", pairs("AB", 31)],
    ["33 pairs", pairs("AB", 33)],
    ["a letter that is not hex", `${pairs("AB", 31)}:AG`],
    ["a trailing colon", `${ONE}:`],
    ["a SHA-1 length", pairs("AB", 20)],
    ["an empty entry between two", `${ONE},,${TWO}`],
    ["a trailing comma", `${ONE},`],
    ["a semicolon for a comma", `${ONE};${TWO}`],
    ["a fifth fingerprint", [ONE, TWO, pairs("12"), pairs("34"), pairs("56")].join(",")],
    ["the same fingerprint twice", `${ONE},${ONE}`],
  ])("refuses fingerprints with %s", (_what, fingerprints) => {
    expect(refusal(PACKAGE, fingerprints).message).toMatch(/^ANDROID_APP_SHA256 /);
  });
});

describe("assetLinks", () => {
  it("is exactly one statement with the one relation a Trusted Web Activity needs", () => {
    const app = androidApp(settings(PACKAGE, `${ONE},${TWO}`))!;
    expect(JSON.stringify(assetLinks(app))).toBe(
      `[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"com.example.tuckaway","sha256_cert_fingerprints":["${ONE}","${TWO}"]}}]`,
    );
  });
});
