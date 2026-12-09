import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { androidApp } from "../src/lib/android/asset-links";

// The example Bubblewrap manifest for the Android app from Google Play
// (USE-74) stays in step with the web app's manifest: the same name, colours,
// start address, icons and share target. And it keeps the wrapper bare
// (threat 195): no notification permission, no WebView fallback and no extra
// feature. The real twa-manifest.json, with the owner's address, package name
// and version code, lives outside the repository with the Android project.

type ShareTarget = { action: string; method: string; enctype: string; params: unknown };
type WebManifest = {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; sizes: string; purpose: string }[];
  share_target: ShareTarget;
};

const read = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"));
const web: WebManifest = read("../public/manifest.webmanifest");
const twa = read("./twa-manifest.example.json");
const HOST = twa.host as string;

/** An absolute address in the example: on the example's own host, over https. Returns its path. */
function pathOn(address: string): string {
  const url = new URL(address);
  expect(url.protocol).toBe("https:");
  expect(url.host).toBe(HOST);
  expect(url.search).toBe("");
  expect(url.hash).toBe("");
  return url.pathname;
}

/** The path of the web manifest's one 512 px icon with this purpose. */
function iconFor(purpose: string): string {
  const icons = web.icons.filter((icon) => icon.purpose === purpose && icon.sizes === "512x512");
  expect(icons).toHaveLength(1);
  return icons[0].src;
}

describe("the example TWA manifest", () => {
  it("has the web app's name, display, start address and colours", () => {
    expect(twa.name).toBe(web.name);
    expect(twa.launcherName).toBe(web.short_name);
    expect(twa.display).toBe(web.display);
    expect(twa.display).toBe("standalone");
    expect(twa.startUrl).toBe(web.start_url);
    expect(twa.startUrl).toBe("/");
    expect(twa.themeColor.toUpperCase()).toBe(web.theme_color.toUpperCase());
    expect(twa.backgroundColor.toUpperCase()).toBe(web.background_color.toUpperCase());
  });

  it("points at the web app's manifest, scope and icons on one host", () => {
    expect(pathOn(twa.webManifestUrl)).toBe("/manifest.webmanifest");
    expect(pathOn(twa.fullScopeUrl)).toBe(web.scope);
    expect(pathOn(twa.iconUrl)).toBe(iconFor("any"));
    expect(pathOn(twa.maskableIconUrl)).toBe(iconFor("maskable"));
    expect(pathOn(twa.monochromeIconUrl)).toBe(iconFor("monochrome"));
  });

  it("has the web app's share target, as Bubblewrap writes it", () => {
    const { action, ...rest } = twa.shareTarget as ShareTarget;
    const { action: webAction, ...webRest } = web.share_target;
    // Bubblewrap makes the action absolute; everything else is copied as it is.
    expect(pathOn(action)).toBe(webAction);
    expect(rest).toEqual(webRest);
    expect(webRest).toEqual({
      method: "POST",
      enctype: "multipart/form-data",
      params: { title: "title", text: "text", url: "url", files: [{ name: "file", accept: ["image/jpeg", "image/png", "image/webp"] }] },
    });
  });

  it("adds no notification permission, no WebView fallback and no feature (threat 195)", () => {
    // Bubblewrap's own default is true, which adds POST_NOTIFICATIONS.
    expect(twa.enableNotifications).toBe(false);
    // A WebView would add INTERNET and run the site in the app's own process.
    expect(twa.fallbackType).toBe("customtabs");
    // AppsFlyer, Play Billing, location delegation, the first-run flag and ARCore are all off.
    expect(twa.features).toEqual({});
    expect(twa.alphaDependencies).toEqual({ enabled: false });
  });

  it("vouches for no other origin and opens nothing beyond the web app's own", () => {
    expect(twa.additionalTrustedOrigins).toEqual([]);
    expect(twa.shortcuts).toEqual([]);
    expect(twa.protocolHandlers).toEqual([]);
    expect(twa.fileHandlers).toEqual([]);
  });

  it("holds placeholders only: no real address, package, fingerprint or key location", () => {
    expect(HOST.endsWith(".example.com")).toBe(true);
    expect(twa.packageId.startsWith("com.example.")).toBe(true);
    // The placeholder is a package the asset-links setting would accept.
    expect(androidApp({ ANDROID_APP_PACKAGE: twa.packageId, ANDROID_APP_SHA256: Array.from({ length: 32 }, () => "AB").join(":") })?.packageName).toBe(twa.packageId);
    expect(twa.fingerprints).toEqual([]);
    expect(twa.serviceAccountJsonFile).toBeUndefined();
    // Bubblewrap's default: inside the Android project's own folder, which is outside the repository.
    expect(twa.signingKey).toEqual({ path: "./android.keystore", alias: "android" });
  });
});

describe(".gitignore", () => {
  // `git check-ignore --no-index` answers from the rules alone, whether or not a file exists.
  // core.ignoreCase is off as on Linux: on macOS it is on by default, and every
  // pattern would then match any letter case whatever .gitignore says (USE-97).
  const ignored = (path: string) => {
    try {
      execFileSync("git", ["-c", "core.ignoreCase=false", "check-ignore", "--quiet", "--no-index", path], { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };

  it.each([
    "android/twa-manifest.json",
    "twa-manifest.json",
    "android/app/build.gradle",
    "android/app/src/main/AndroidManifest.xml",
    "android/build.gradle",
    "android/gradlew",
    "android/store_icon.png",
    "android/android.keystore",
    "android.keystore",
    "upload.jks",
    "upload.p12",
    "android/app-release-bundle.aab",
    "app-release-signed.apk",
    "app-release-signed.apk.idsig",
    "android/manifest-checksum.txt",
  ])("keeps %s out of the repository", (path) => {
    expect(ignored(path)).toBe(true);
  });

  // Key and build files whatever their letter case, anywhere in the repository (USE-97).
  it.each([
    "Android.Keystore",
    "ANDROID.KEYSTORE",
    "docs/upload.KeyStore",
    "UPLOAD.JKS",
    "upload.Jks",
    "upload.P12",
    "upload.pfx",
    "UPLOAD.PFX",
    "docs/upload.Pfx",
    "APP-RELEASE.APK",
    "app-release-signed.Apk",
    "APP-RELEASE-BUNDLE.AAB",
    "app-release-signed.apk.IDSIG",
    "private-key.PEM",
    "docs/cert.Pem",
  ])("keeps %s out of the repository, whatever its letter case", (path) => {
    expect(ignored(path)).toBe(true);
  });

  it.each(["docs/keystore.md", "src/lib/apk.ts", "public/icons/icon-192.png"])("does not keep out %s, which only names such a file", (path) => {
    expect(ignored(path)).toBe(false);
  });

  it.each(["android/twa-manifest.example.json", "android/twa-manifest.test.ts", "public/manifest.webmanifest"])("keeps %s in it", (path) => {
    expect(ignored(path)).toBe(false);
  });
});
