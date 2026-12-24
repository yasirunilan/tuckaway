import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ALLOWED_SUFFIX, allowedPermission, BUNDLE_ENTRIES, judge, main, otherManifests, PERMISSION_ELEMENTS, readManifestTree, readPermissionsDump, runTool, SIGNATURE } from "./android-permissions.mjs";

// The owner's check of an Android build's permissions against threat 195
// (USE-210). The Android tools aren't installed here: every dump below is
// made up, in the format `aapt2` prints (QA's comment eceb00fe on USE-74
// holds the first build's whole output), for the made-up package
// com.example.tuckaway.
// Where the command itself runs, a stand-in `aapt2` prints these dumps and
// records what it was asked to read.

const PKG = "com.example.tuckaway";
const ALLOWED = `${PKG}.${ALLOWED_SUFFIX}`;
const NS = "http://schemas.android.com/apk/res/android";
const AD_ID = "com.google.android.gms.permission.AD_ID";
const INTERNET = "android.permission.INTERNET";
/** Added by Google Play's Install Referrer library, not by Bubblewrap. */
const LIBRARY = "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE";

type Format = "apk" | "proto";
type Extra = { list?: string[]; tree?: string[] };

/** One permission element of the tree, at the manifest's children's depth. */
function element(kind: string, value: string | null, attributes: string[] = []) {
  const lines = [`    E: ${kind} (line=48)`];
  if (value !== null) lines.push(`      A: ${NS}:name(0x01010003)="${value}" (Raw: "${value}")`);
  return [...lines, ...attributes.map((attribute) => `      ${attribute}`)];
}

/** `aapt2 dump permissions`. */
function permissionsDump({ declare = true, use = true, extra = [] as string[] } = {}) {
  return [`package: ${PKG}`, ...(declare ? [`permission: ${ALLOWED}`] : []), ...(use ? [`uses-permission: name='${ALLOWED}'`] : []), ...extra, ""].join("\n");
}

/**
 * `aapt2 dump xmltree --file AndroidManifest.xml`: an APK's binary manifest,
 * or a proto APK's (an AAB's), which spells the level out again and prints
 * the whitespace between elements.
 */
function manifestTree({ format = "apk" as Format, level = "0x00000002", declare = true, use = true, extra = [] as string[] } = {}) {
  const raw = (word: string) => (format === "proto" ? ` (Raw: "${word}")` : "");
  const gap = format === "proto" ? [`    T: '\\n\\n    '`] : [];
  const words: Record<string, string> = { "0x00000000": "normal", "0x00000002": "signature", "0x00000003": "signatureOrSystem", "0x00000012": "signature|privileged" };
  return [
    `N: android=${NS} (line=2)`,
    `  E: manifest (line=2)`,
    `    A: ${NS}:versionCode(0x0101021b)=3`,
    `    A: ${NS}:versionName(0x0101021c)="3" (Raw: "3")`,
    `    A: ${NS}:compileSdkVersion(0x01010572)=35`,
    `    A: package="${PKG}" (Raw: "${PKG}")`,
    `    A: platformBuildVersionCode=35`,
    `    E: uses-sdk (line=7)`,
    `      A: ${NS}:minSdkVersion(0x0101020c)=21`,
    `      A: ${NS}:targetSdkVersion(0x01010270)=35`,
    ...gap,
    `    E: queries (line=11)`,
    `      E: intent (line=12)`,
    `        E: action (line=13)`,
    `          A: ${NS}:name(0x01010003)="android.support.customtabs.action.CustomTabsService" (Raw: "android.support.customtabs.action.CustomTabsService")`,
    ...gap,
    ...(declare
      ? [
          `    E: permission (line=43)`,
          `      A: ${NS}:name(0x01010003)="${ALLOWED}" (Raw: "${ALLOWED}")`,
          `      A: ${NS}:protectionLevel(0x01010009)=${level}${raw(words[level] ?? level)}`,
          ...gap,
        ]
      : []),
    ...(use ? [`    E: uses-permission (line=47)`, `      A: ${NS}:name(0x01010003)="${ALLOWED}" (Raw: "${ALLOWED}")`, ...gap] : []),
    ...extra,
    `    E: application (line=49)`,
    `      A: ${NS}:label(0x01010001)=@0x7f0e0001`,
    `      A: ${NS}:allowBackup(0x01010280)=(type 0x12)0xffffffff`,
    `      E: activity (line=60)`,
    `        A: ${NS}:name(0x01010003)="${PKG}.LauncherActivity" (Raw: "${PKG}.LauncherActivity")`,
    `        A: ${NS}:exported(0x01010010)=(type 0x12)0xffffffff`,
    // A component that needs a permission from its callers asks for nothing itself.
    `      E: service (line=101)`,
    `        A: ${NS}:name(0x01010003)="androidx.work.impl.background.systemjob.SystemJobService" (Raw: "androidx.work.impl.background.systemjob.SystemJobService")`,
    `        A: ${NS}:permission(0x01010006)="android.permission.BIND_JOB_SERVICE" (Raw: "android.permission.BIND_JOB_SERVICE")`,
    `      E: receiver (line=110)`,
    `        A: ${NS}:name(0x01010003)="${PKG}.DelegationReceiver" (Raw: "${PKG}.DelegationReceiver")`,
    `        A: ${NS}:permission(0x01010006)="${ALLOWED}" (Raw: "${ALLOWED}")`,
    "",
  ].join("\n");
}

/** The two dumps of a build, for one format. */
function build({ format = "apk" as Format, level = "0x00000002", declare = true, use = true, extra = {} as Extra } = {}) {
  return { permissions: permissionsDump({ declare, use, extra: extra.list }), tree: manifestTree({ format, level, declare, use, extra: extra.tree }) };
}

const usesExtra = (name: string): Extra => ({ list: [`uses-permission: name='${name}'`], tree: element("uses-permission", name) });

describe("reading the dumps", () => {
  it("reads aapt2 dump permissions: the package, what is declared and what is asked for", () => {
    expect(readPermissionsDump(permissionsDump({ extra: [`uses-permission-sdk-23: name='${INTERNET}'`, `uses-permission: name='${AD_ID}' maxSdkVersion='32'`] }))).toEqual({
      pkg: PKG,
      declared: [ALLOWED],
      used: [
        { kind: "uses-permission", name: ALLOWED },
        { kind: "uses-permission-sdk-23", name: INTERNET },
        { kind: "uses-permission", name: AD_ID },
      ],
      unknown: [],
    });
  });

  it("finds the manifests of an AAB's modules other than base", () => {
    const listing = ["BundleConfig.pb", "base/manifest/AndroidManifest.xml", "base/resources.pb", "base/root/AndroidManifest.xml", "feature/manifest/AndroidManifest.xml", "a/b/manifest/AndroidManifest.xml", ""].join("\n");
    expect(otherManifests(listing)).toEqual(["feature/manifest/AndroidManifest.xml", "a/b/manifest/AndroidManifest.xml"]);
    expect(otherManifests("base/manifest/AndroidManifest.xml\nbase/resources.pb\n")).toEqual([]);
  });

  it("reads each permission element of either tree, with its name and protection level, and nothing else", () => {
    for (const format of ["apk", "proto"] as const) {
      expect(readManifestTree(manifestTree({ format }))).toEqual([
        { kind: "permission", name: ALLOWED, protectionLevel: "0x00000002" },
        { kind: "uses-permission", name: ALLOWED, protectionLevel: null },
      ]);
    }
  });
});

describe("a build that meets threat 195", () => {
  it.each(["apk", "proto"] as const)("passes, in the %s format", (format) => {
    const { permissions, tree } = build({ format });
    expect(judge(permissions, tree)).toEqual({ pkg: PKG, declared: [ALLOWED], used: [{ kind: "uses-permission", name: ALLOWED }], problems: [] });
  });
});

describe("a build that doesn't", () => {
  // Each names what it found. Both dumps show an extra use, so each names it once.
  it.each([
    ["the advertising ID", AD_ID],
    ["INTERNET", INTERNET],
    ["a library's permission", LIBRARY],
    ["another package's receiver permission", `com.example.otherlibrary.${ALLOWED_SUFFIX}`],
  ])("fails on %s, in both dumps", (_, name) => {
    for (const format of ["apk", "proto"] as const) {
      const { permissions, tree } = build({ format, extra: usesExtra(name) });
      expect(judge(permissions, tree).problems).toEqual([
        `aapt2 dump permissions: asks for ${name}, which threat 195 doesn't allow.`,
        `the manifest: ${name} (uses-permission), which threat 195 doesn't allow.`,
      ]);
    }
  });

  it("fails on the advertising ID asked for only below some Android version", () => {
    const { permissions, tree } = build({
      extra: { list: [`uses-permission: name='${AD_ID}' maxSdkVersion='32'`], tree: element("uses-permission", AD_ID, [`A: ${NS}:maxSdkVersion(0x01010271)=32`]) },
    });
    expect(judge(permissions, tree).problems).toContain(`aapt2 dump permissions: asks for ${AD_ID}, which threat 195 doesn't allow.`);
  });

  it.each(["0x00000000", "0x00000003", "0x00000012"])("fails on the allowed permission at protection level %s", (level) => {
    for (const format of ["apk", "proto"] as const) {
      const { permissions, tree } = build({ format, level });
      expect(judge(permissions, tree).problems).toEqual([`the manifest: declares ${ALLOWED} with protectionLevel ${level}, not signature (0x00000002).`]);
    }
  });

  it("fails on the allowed permission declared with no protection level", () => {
    const tree = manifestTree().replace(/\n.*protectionLevel.*\n/, "\n");
    expect(tree).not.toContain("protectionLevel");
    expect(judge(permissionsDump(), tree).problems).toEqual([`the manifest: declares ${ALLOWED} with protectionLevel unset, not signature (0x00000002).`]);
  });

  it("fails on a library declaring a permission of its own", () => {
    const own = `${PKG}.permission.C2D_MESSAGE`;
    const { permissions, tree } = build({
      extra: { list: [`permission: ${own}`], tree: element("permission", own, [`A: ${NS}:protectionLevel(0x01010009)=0x00000002`]) },
    });
    expect(judge(permissions, tree).problems).toEqual([
      `aapt2 dump permissions: declares ${own}, which threat 195 doesn't allow.`,
      `the manifest: ${own} (permission), which threat 195 doesn't allow.`,
    ]);
  });

  it("fails on uses-permission-sdk-23, even for the allowed permission", () => {
    for (const name of [INTERNET, ALLOWED]) {
      const { permissions, tree } = build({ extra: { list: [`uses-permission-sdk-23: name='${name}'`], tree: element("uses-permission-sdk-23", name) } });
      expect(judge(permissions, tree).problems).toEqual([
        `aapt2 dump permissions: asks for ${name} with uses-permission-sdk-23, which threat 195 doesn't allow.`,
        `the manifest: ${name} (uses-permission-sdk-23), which threat 195 doesn't allow.`,
      ]);
    }
  });

  it.each(["permission-group", "permission-tree", "uses-permission-sdk-m"])("fails on a %s element in the manifest", (kind) => {
    const { permissions, tree } = build({ extra: { tree: element(kind, `${PKG}.something`) } });
    expect(judge(permissions, tree).problems).toEqual([`the manifest: ${PKG}.something (${kind}), which threat 195 doesn't allow.`]);
  });

  it("fails on a permission element without an android:name", () => {
    const { permissions, tree } = build({ extra: { tree: element("uses-permission", null, [`A: name="${AD_ID}" (Raw: "${AD_ID}")`]) } });
    expect(judge(permissions, tree).problems).toEqual(["the manifest: a uses-permission element with no android:name, which threat 195 doesn't allow."]);
  });

  // The two dumps are read separately, so one that shows more than the other fails.
  it("fails when only one of the dumps shows an extra permission", () => {
    expect(judge(permissionsDump({ extra: [`uses-permission: name='${AD_ID}'`] }), manifestTree()).problems).toEqual([
      `aapt2 dump permissions: asks for ${AD_ID}, which threat 195 doesn't allow.`,
    ]);
    expect(judge(permissionsDump(), manifestTree({ extra: element("uses-permission", AD_ID) })).problems).toEqual([
      `the manifest: ${AD_ID} (uses-permission), which threat 195 doesn't allow.`,
    ]);
  });

  it("fails on a line of aapt2 dump permissions that it doesn't know", () => {
    const line = `uses-implied-permission: name='${INTERNET}' reason='made up'`;
    expect(judge(permissionsDump({ extra: [line] }), manifestTree()).problems).toEqual([
      `aapt2 dump permissions: a line this check doesn't know, so it can't be allowed: "${line}"`,
    ]);
  });

  it("fails when the allowed permission is missing or there twice", () => {
    expect(judge(permissionsDump({ declare: false }), manifestTree({ declare: false })).problems).toEqual([
      `aapt2 dump permissions: declares ${ALLOWED} 0 times, not once.`,
      `the manifest: declares ${ALLOWED} 0 times, not once.`,
    ]);
    const twice = build({ extra: { list: [`uses-permission: name='${ALLOWED}'`], tree: element("uses-permission", ALLOWED) } });
    expect(judge(twice.permissions, twice.tree).problems).toEqual([
      `aapt2 dump permissions: asks for ${ALLOWED} 2 times, not once.`,
      `the manifest: asks for ${ALLOWED} 2 times, not once.`,
    ]);
  });

  it("fails when aapt2 names no package, or a second one", () => {
    expect(judge(permissionsDump().replace(/^package: .*\n/, ""), manifestTree()).problems).toEqual([
      "aapt2 dump permissions names no package, so the allowed permission's name isn't known.",
    ]);
    expect(judge(`${permissionsDump()}package: com.example.other\n`, manifestTree()).problems).toEqual([
      `aapt2 dump permissions: a line this check doesn't know, so it can't be allowed: "package: com.example.other"`,
    ]);
  });

  it("quotes a name with a character a terminal would act on", () => {
    const odd = `${PKG}.EVIL\u001b[2J`;
    const { problems } = judge(permissionsDump({ extra: [`uses-permission: name='${odd}'`] }), manifestTree());
    expect(problems).toEqual([`aapt2 dump permissions: asks for ${JSON.stringify(odd)}, which threat 195 doesn't allow.`]);
  });

  // JSON.stringify leaves both of these as themselves: a C1 control that some
  // terminals act on, and the override that shows text right to left.
  it("escapes every character outside printable ASCII, and a quote or backslash, in a quoted name", () => {
    const odd = `${PKG}.A${String.fromCharCode(0x9b)}2J${String.fromCharCode(0x202e)}"\\Z`;
    const { problems } = judge(permissionsDump({ extra: [`uses-permission: name='${odd}'`] }), manifestTree());
    expect(problems).toEqual([`aapt2 dump permissions: asks for "${PKG}.A\\u009b2J\\u202e\\"\\\\Z", which threat 195 doesn't allow.`]);
    expect(problems.join("")).toMatch(/^[\x20-\x7e]*$/);
  });
});

// Line 4 of USE-210: the script's list is threat 195's.
describe("threat 195's row", () => {
  const read = (file: string) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
  const rows = read("docs/THREAT_MODEL.md")
    .split("\n")
    .filter((line) => line.startsWith("| 195 |"));

  it("allows the same one permission, at the same protection level, and names this command", () => {
    expect(rows).toHaveLength(1);
    const [row] = rows;
    // The whole clause, so a second permission added to it shows here.
    expect(row.split("One permission is allowed").length).toBe(2);
    expect(row).toContain(`One permission is allowed, and no other: \`${allowedPermission("<package>")}\`, where \`<package>\` is \`ANDROID_APP_PACKAGE\`.`);
    expect([...row.matchAll(/`protectionLevel` signature \(value (\d+)\)/g)].map((match) => Number(match[1]))).toEqual([SIGNATURE]);
    expect(row).toContain("`pnpm android:permissions`");
  });

  it("names every kind of permission element the script refuses", () => {
    const [list] = rows[0].split("no other permission element (")[1].split(")");
    expect([...list.matchAll(/`([^`]+)`/g)].map((match) => match[1]).sort()).toEqual([...PERMISSION_ELEMENTS].sort());
  });

  it("fails on each permission the row names as failing", () => {
    const [sentence] = rows[0].split("Anything else fails, whatever adds it: ")[1].split(". ");
    const named = [...sentence.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
    expect(named).toEqual(["android.permission.*", "INTERNET", "POST_NOTIFICATIONS", "com.google.android.gms.permission.AD_ID"]);
    for (const name of named.map((word) => (word.endsWith(".*") ? word.replace("*", "MADE_UP") : word.includes(".") ? word : `android.permission.${word}`))) {
      const { permissions, tree } = build({ extra: usesExtra(name) });
      expect(judge(permissions, tree).problems).toEqual([
        `aapt2 dump permissions: asks for ${name}, which threat 195 doesn't allow.`,
        `the manifest: ${name} (uses-permission), which threat 195 doesn't allow.`,
      ]);
    }
  });

  it("is what the README's step 4 runs, on both builds, and prints what the step shows", async () => {
    const readme = read("README.md").split("\n");
    expect(readme.filter((line) => line.startsWith("   pnpm android:permissions "))).toEqual([
      "   pnpm android:permissions --aapt2 <path to aapt2> <project folder>/app-release-signed.apk",
      "   pnpm android:permissions --aapt2 <path to aapt2> <project folder>/app-release-bundle.aab",
    ]);
    expect(JSON.parse(read("package.json")).scripts["android:permissions"]).toBe("node scripts/android-permissions.mjs");

    const from = readme.findIndex((line) => line.startsWith("   A passing APK prints these lines"));
    expect(from).toBeGreaterThan(0);
    const shown = readme.slice(from + 2, readme.indexOf("   ```", from + 3) + 1);
    expect(shown[0]).toBe("   ```");
    const printed: string[] = [];
    const apk = join(mkdtempSync(join(tmpdir(), "android-permissions-test-")), "app-release-signed.apk");
    writeFileSync(apk, "made up");
    const dumps = build();
    await main([apk], { log: (line) => printed.push(line), error: () => {}, run: (_, args) => ({ status: 0, stdout: args[1] === "permissions" ? dumps.permissions : dumps.tree, stderr: "" }) });
    rmSync(join(apk, ".."), { recursive: true });
    expect(shown.slice(1, -1).map((line) => line.slice(3).replaceAll("<your package>", PKG))).toEqual(printed);
  });
});

// Line 3 of USE-210: it reads the build and changes nothing.
describe("what it runs", () => {
  it("imports nothing that could reach the network", () => {
    const source = readFileSync(fileURLToPath(new URL("./android-permissions.mjs", import.meta.url)), "utf8");
    expect([...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1])).toEqual(["node:child_process", "node:fs", "node:os", "node:path", "node:url"]);
    expect(source).not.toMatch(/\bfetch\(|process\.env/);
  });

  const LISTING = ["BundleConfig.pb", ...BUNDLE_ENTRIES, "base/dex/classes.dex", ""].join("\n");

  function record(dumps: { permissions: string; tree: string }, listing = LISTING) {
    const calls: { command: string; args: string[] }[] = [];
    const run = (command: string, args: string[]) => {
      calls.push({ command, args });
      if (command === "unzip" && args[0] === "-Z1") return { status: 0, stdout: listing, stderr: "" };
      if (!command.endsWith("aapt2")) return { status: 0, stdout: "", stderr: "" };
      return { status: 0, stdout: args[1] === "permissions" ? dumps.permissions : dumps.tree, stderr: "" };
    };
    return { calls, run };
  }

  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "android-permissions-test-"));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("runs only aapt2's two dumps on an APK, on that file", async () => {
    const apk = join(folder, "app-release-signed.apk");
    writeFileSync(apk, "made-up apk");
    const { calls, run } = record(build());
    expect(await main([apk], { log: () => {}, error: () => {}, run })).toBe(0);
    expect(calls).toEqual([
      { command: "aapt2", args: ["dump", "permissions", apk] },
      { command: "aapt2", args: ["dump", "xmltree", "--file", "AndroidManifest.xml", apk] },
    ]);
  });

  it("on an AAB, lists its files, unzips its two manifest files into a new folder, zips them there and runs aapt2 on that, then removes the folder", async () => {
    const aab = join(folder, "app-release-bundle.aab");
    writeFileSync(aab, "made-up aab");
    const { calls, run } = record(build({ format: "proto" }));
    expect(await main([aab], { log: () => {}, error: () => {}, run })).toBe(0);
    expect(calls.map(({ command }) => command)).toEqual(["unzip", "unzip", "zip", "aapt2", "aapt2"]);
    expect(calls[0].args).toEqual(["-Z1", aab]);
    const made = calls[1].args.at(-1) as string;
    expect(calls[1].args).toEqual(["-q", "-n", "-j", aab, ...BUNDLE_ENTRIES, "-d", made]);
    expect(calls[2].args).toEqual(["-q", "-j", "-X", join(made, "proto.apk"), join(made, "AndroidManifest.xml"), join(made, "resources.pb")]);
    expect(calls[3].args).toEqual(["dump", "permissions", join(made, "proto.apk")]);
    expect(calls[4].args).toEqual(["dump", "xmltree", "--file", "AndroidManifest.xml", join(made, "proto.apk")]);
    expect(made.startsWith(join(tmpdir(), "android-permissions-"))).toBe(true);
    expect(existsSync(made)).toBe(false);
  });

  it("fails an AAB with another module's manifest, naming it, even when base's passes", async () => {
    const aab = join(folder, "app-release-bundle.aab");
    writeFileSync(aab, "made-up aab");
    const printed: string[] = [];
    const { run } = record(build({ format: "proto" }), `${LISTING}feature/manifest/AndroidManifest.xml\n`);
    expect(await main([aab], { log: (line) => printed.push(line), error: () => {}, run })).toBe(1);
    expect(printed.slice(-2)).toEqual([
      "Failed: this build doesn't meet threat 195. Don't install or upload it until the change is reviewed and threat 195's row is changed.",
      "- the AAB: feature/manifest/AndroidManifest.xml is another module's manifest, which this check doesn't read, so the build can't pass.",
    ]);
  });

  it("uses the aapt2 it is given", async () => {
    const apk = join(folder, "a.apk");
    writeFileSync(apk, "made-up apk");
    const { calls, run } = record(build());
    expect(await main(["--aapt2", "/made/up/build-tools/36.1.0/aapt2", apk], { log: () => {}, error: () => {}, run })).toBe(0);
    expect(calls.map(({ command }) => command)).toEqual(["/made/up/build-tools/36.1.0/aapt2", "/made/up/build-tools/36.1.0/aapt2"]);
  });

  it.each([
    ["no build", []],
    ["two builds", ["a.apk", "b.apk"]],
    ["a file that isn't an APK or AAB", ["app.zip"]],
    ["a build that isn't there", ["missing.apk"]],
    ["--aapt2 with no path", ["--aapt2"]],
  ])("checks nothing and exits 2 for %s", async (_, argv) => {
    const errors: string[] = [];
    const { calls, run } = record(build());
    for (const name of ["a.apk", "b.apk", "app.zip"]) writeFileSync(join(folder, name), "made up");
    const args = argv.map((arg) => (arg.startsWith("--") ? arg : join(folder, arg)));
    expect(await main(args, { log: () => {}, error: (line) => errors.push(line), run })).toBe(2);
    expect(calls).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^Not checked: .*Usage: pnpm android:permissions/);
  });

  it("exits 2 when aapt2 fails, and still removes the AAB's folder", async () => {
    const aab = join(folder, "b.aab");
    writeFileSync(aab, "made up");
    const errors: string[] = [];
    let made = "";
    const run = (command: string, args: string[]) => {
      if (command === "unzip") made = args.at(-1) as string;
      return command === "aapt2" ? { status: 1, stdout: "", stderr: "W/ziparchive: made-up failure" } : { status: 0, stdout: "", stderr: "" };
    };
    expect(await main([aab], { log: () => {}, error: (line) => errors.push(line), run })).toBe(2);
    expect(errors).toEqual(["Not checked: aapt2 dump permissions failed (exit 1: W/ziparchive: made-up failure)."]);
    expect(made).not.toBe("");
    expect(existsSync(made)).toBe(false);
  });

  it("escapes what aapt2 says on failing, and says when it was stopped", async () => {
    const apk = join(folder, "a.apk");
    writeFileSync(apk, "made up");
    const errors: string[] = [];
    const said = `bad${String.fromCharCode(0x1b)}[2J${String.fromCharCode(0x202e)}end\nsecond line`;
    expect(await main([apk], { log: () => {}, error: (line) => errors.push(line), run: () => ({ status: 1, stdout: "", stderr: said }) })).toBe(2);
    expect(await main([apk], { log: () => {}, error: (line) => errors.push(line), run: () => ({ status: null, signal: "SIGINT", stdout: "", stderr: "" }) })).toBe(2);
    expect(errors).toEqual([
      "Not checked: aapt2 dump permissions failed (exit 1: bad\\u001b[2J\\u202eend / second line).",
      "Not checked: aapt2 dump permissions failed (stopped by SIGINT).",
    ]);
  });

  it("escapes the error of a tool that couldn't be run", async () => {
    const apk = join(folder, "a.apk");
    writeFileSync(apk, "made up");
    const errors: string[] = [];
    const failure = new Error(`spawn /made/up/aapt2${String.fromCharCode(0x1b)}[2J${String.fromCharCode(0x9b)} ENOENT`);
    expect(await main(["--aapt2", "/made/up/aapt2", apk], { log: () => {}, error: (line) => errors.push(line), run: () => ({ status: -2, stdout: "", stderr: "", error: failure }) })).toBe(2);
    expect(errors).toEqual(["Not checked: aapt2 dump permissions failed (spawn /made/up/aapt2\\u001b[2J\\u009b ENOENT)."]);
  });

  // A signal to the command alone (`kill <pid>`) can come while a tool goes
  // on to finish: whatever the tool printed, the check gives no verdict.
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)("on %s while a tool runs, prints no verdict, says it was stopped, removes the AAB's folder and exits %i", async (signal, code) => {
    const aab = join(folder, "b.aab");
    writeFileSync(aab, "made up");
    const stopping = new AbortController();
    const printed: string[] = [];
    const errors: string[] = [];
    const { calls, run: answer } = record(build({ format: "proto" }));
    const run = (command: string, args: string[]) => {
      if (args[1] === "permissions") stopping.abort(signal);
      return answer(command, args);
    };
    expect(await main([aab], { log: (line) => printed.push(line), error: (line) => errors.push(line), run, stop: stopping.signal })).toBe(code);
    expect(printed).toEqual([]);
    expect(errors).toEqual([`Not checked: aapt2 dump permissions failed (stopped by ${signal}).`]);
    expect(calls.map(({ command }) => command)).toEqual(["unzip", "unzip", "zip", "aapt2"]);
    const made = calls[1].args.at(-1) as string;
    expect(made.startsWith(join(tmpdir(), "android-permissions-"))).toBe(true);
    expect(existsSync(made)).toBe(false);
  });

  it("hands each tool it runs the stop, so that a signal stops the tool too", async () => {
    const aab = join(folder, "b.aab");
    writeFileSync(aab, "made up");
    const stopping = new AbortController();
    const given: (AbortSignal | undefined)[] = [];
    const { run: answer } = record(build({ format: "proto" }));
    const run = (command: string, args: string[], stop?: AbortSignal) => {
      given.push(stop);
      return answer(command, args);
    };
    expect(await main([aab], { log: () => {}, error: () => {}, run, stop: stopping.signal })).toBe(0);
    expect(given).toHaveLength(5);
    expect(given.every((stop) => stop === stopping.signal)).toBe(true);
  });
});

// How a tool is run: without blocking, so that a signal to the command is
// heard while the tool runs, and within the limits spawnSync used to set.
describe("running a tool", () => {
  it("gives what the tool printed and how it ended, with a character split across two writes put back together", async () => {
    const code = 'process.stdout.write("out "); process.stdout.write(Buffer.from([0xc3])); setTimeout(() => { process.stdout.write(Buffer.from([0xa9])); process.stderr.write("err"); process.exitCode = 3; }, 100);';
    expect(await runTool(process.execPath, ["-e", code])).toEqual({ status: 3, signal: null, stdout: `out ${String.fromCharCode(0xe9)}`, stderr: "err", error: undefined });
  });

  it("says why a tool that isn't there couldn't be run", async () => {
    const ran = await runTool(join(tmpdir(), "android-permissions-no-such-tool"), []);
    expect(ran.error?.message).toMatch(/^spawn \/.*\/android-permissions-no-such-tool ENOENT$/);
    expect(ran.stdout).toBe("");
  });

  it("stops a tool that runs too long, or prints too much", async () => {
    const slow = await runTool(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], undefined, { seconds: 0.5, megabytes: 64 });
    expect(slow).toMatchObject({ status: null, signal: "SIGTERM" });
    expect(slow.error?.message).toBe("took more than 0.5 seconds");
    const loud = await runTool(process.execPath, ["-e", 'process.stderr.write("x".repeat(4096)); setTimeout(() => {}, 60_000)'], undefined, { seconds: 30, megabytes: 0.001 });
    expect(loud).toMatchObject({ status: null, signal: "SIGTERM" });
    expect(loud.error?.message).toBe("printed more than 0.001 MB");
    expect(loud.stderr.length).toBeLessThanOrEqual(0.001 * 1024 * 1024);
  });

  // qa74's test (USE-210, 511130f1): with its input piped, a tool that reads
  // it would wait out the time limit.
  it("gives a tool no input to wait on, so a prompt ends at once", async () => {
    const started = Date.now();
    const ran = await runTool("/bin/sh", ["-c", 'if read -r line; then echo "typed: $line"; else echo "no input"; fi'], undefined, { seconds: 5, megabytes: 1 });
    expect(ran.error).toBeUndefined();
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("no input\n");
    expect(Date.now() - started).toBeLessThan(4000);
  });

  // A session of its own has no terminal, so a tool that opens one itself to
  // ask something can't; its process group is its own too.
  it("starts a tool in a process group of its own", async () => {
    const ran = await runTool("/bin/sh", ["-c", 'echo "$$ $(ps -o pgid= -p $$)"']);
    const [pid, group] = ran.stdout.trim().split(/\s+/);
    expect(pid).toMatch(/^\d+$/);
    expect(group).toBe(pid);
  });

  it.each(["SIGINT", "SIGTERM"] as const)("sends the tool %s when it is stopped with it", async (signal) => {
    const stopping = new AbortController();
    const ran = runTool(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], stopping.signal);
    setTimeout(() => stopping.abort(signal), 200);
    expect(await ran).toMatchObject({ status: null, signal, error: undefined });
  });
});

// The command itself, with a stand-in aapt2 first on PATH and the real unzip
// and zip, as the owner runs it. The stand-in prints the dumps it is given and
// keeps a copy of each file it is asked to read.
describe("pnpm android:permissions", () => {
  const SCRIPT = fileURLToPath(new URL("./android-permissions.mjs", import.meta.url));
  const STAND_IN = `#!/usr/bin/env node
const { appendFileSync, copyFileSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const dir = process.env.STAND_IN_DIR;
const args = process.argv.slice(2);
const calls = readFileSync(join(dir, "calls.jsonl"), "utf8").split("\\n").filter(Boolean).length;
copyFileSync(args.at(-1), join(dir, "seen-" + calls));
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify(args) + "\\n");
const print = () => process.stdout.write(readFileSync(join(dir, args[1] === "permissions" ? "permissions.txt" : "tree.txt"), "utf8"));
// Held as a slow tool would be, until a signal stops it.
if (process.env.STAND_IN_HOLD) setTimeout(() => {}, 60_000);
// Slow as a big build's dump is: it prints after 5 s, and leaves a mark, unless it is stopped first.
else if (process.env.STAND_IN_SLOW)
  setTimeout(() => {
    writeFileSync(join(dir, "finished-" + calls), "");
    print();
  }, 5000);
else print();
`;

  let folder: string;
  let tools: string;
  // The command's TMPDIR, so a folder it leaves behind is seen here and not left in the real one.
  let temp: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "android-permissions-test-"));
    tools = join(folder, "tools");
    mkdirSync(tools);
    writeFileSync(join(tools, "aapt2"), STAND_IN);
    chmodSync(join(tools, "aapt2"), 0o755);
    writeFileSync(join(tools, "calls.jsonl"), "");
    temp = join(folder, "tmp");
    mkdirSync(temp);
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  function runCommand(file: string, dumps: { permissions: string; tree: string }) {
    writeFileSync(join(tools, "permissions.txt"), dumps.permissions);
    writeFileSync(join(tools, "tree.txt"), dumps.tree);
    const before = createHash("sha256").update(readFileSync(file)).digest("hex");
    const ran = spawnSync(process.execPath, [SCRIPT, file], {
      encoding: "utf8",
      cwd: folder,
      env: { PATH: `${tools}:${process.env.PATH ?? ""}`, HOME: folder, TMPDIR: temp, NODE_ENV: "test", STAND_IN_DIR: tools },
    });
    expect(createHash("sha256").update(readFileSync(file)).digest("hex")).toBe(before);
    const calls = readFileSync(join(tools, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]);
    expect(readdirSync(temp)).toEqual([]);
    return { status: ran.status, out: ran.stdout, err: ran.stderr, calls };
  }

  it("passes an APK that meets threat 195, listing its permissions, and reads it twice unchanged", () => {
    const apk = join(folder, "app-release-signed.apk");
    writeFileSync(apk, "made-up apk bytes");
    const { status, out, err, calls } = runCommand(apk, build());
    expect(err).toBe("");
    expect(out.split("\n")).toEqual([
      "Checked app-release-signed.apk (APK) against threat 195 with aapt2.",
      `Package: ${PKG}`,
      `Declares: ${ALLOWED}`,
      `Asks for: ${ALLOWED}`,
      `Passed: only ${ALLOWED}, declared with protectionLevel signature (0x00000002) and asked for once.`,
      "",
    ]);
    expect(status).toBe(0);
    expect(calls).toEqual([
      ["dump", "permissions", apk],
      ["dump", "xmltree", "--file", "AndroidManifest.xml", apk],
    ]);
    for (const seen of ["seen-0", "seen-1"]) expect(readFileSync(join(tools, seen), "utf8")).toBe("made-up apk bytes");
  });

  it("fails an APK that asks for the advertising ID, naming it", () => {
    const apk = join(folder, "app-release-signed.apk");
    writeFileSync(apk, "made-up apk bytes");
    const { status, out } = runCommand(apk, build({ extra: usesExtra(AD_ID) }));
    expect(status).toBe(1);
    expect(out).toContain(`Asks for: ${ALLOWED}, ${AD_ID}\n`);
    expect(out).toContain("Failed: this build doesn't meet threat 195.");
    expect(out).toContain(`- aapt2 dump permissions: asks for ${AD_ID}, which threat 195 doesn't allow.\n`);
    expect(out).toContain(`- the manifest: ${AD_ID} (uses-permission), which threat 195 doesn't allow.\n`);
  });

  /** A made-up AAB: the two files the check needs, among others it doesn't read. */
  function makeBundle(entries: Record<string, string>) {
    const tree = join(folder, "bundle");
    for (const [name, text] of Object.entries(entries)) {
      mkdirSync(join(tree, name, ".."), { recursive: true });
      writeFileSync(join(tree, name), text);
    }
    const aab = join(folder, "app-release-bundle.aab");
    execFileSync("zip", ["-q", "-r", aab, "."], { cwd: tree });
    return aab;
  }

  it("passes an AAB that meets threat 195, read as a proto APK of its manifest and resources only", () => {
    const aab = makeBundle({
      "BundleConfig.pb": "made-up config",
      "base/manifest/AndroidManifest.xml": "made-up proto manifest",
      "base/resources.pb": "made-up resource table",
      "base/dex/classes.dex": "made-up code",
    });
    const { status, out, calls } = runCommand(aab, build({ format: "proto" }));
    expect(out).toContain("Checked app-release-bundle.aab (AAB) against threat 195 with aapt2.\n");
    expect(status).toBe(0);
    expect(calls.map((args) => args.slice(0, -1))).toEqual([
      ["dump", "permissions"],
      ["dump", "xmltree", "--file", "AndroidManifest.xml"],
    ]);
    const made = calls[0].at(-1) as string;
    expect(made).toMatch(/\/proto\.apk$/);
    expect(calls[1].at(-1)).toBe(made);
    // The folder it was made in is gone.
    expect(existsSync(made)).toBe(false);
    const seen = join(tools, "seen-0");
    expect(execFileSync("unzip", ["-Z1", seen], { encoding: "utf8" }).split("\n").filter(Boolean).sort()).toEqual(["AndroidManifest.xml", "resources.pb"]);
    expect(execFileSync("unzip", ["-p", seen, "AndroidManifest.xml"], { encoding: "utf8" })).toBe("made-up proto manifest");
    expect(execFileSync("unzip", ["-p", seen, "resources.pb"], { encoding: "utf8" })).toBe("made-up resource table");
  });

  it("fails an AAB whose permission is at another protection level", () => {
    const aab = makeBundle({ "base/manifest/AndroidManifest.xml": "made up", "base/resources.pb": "made up" });
    const { status, out } = runCommand(aab, build({ format: "proto", level: "0x00000000" }));
    expect(status).toBe(1);
    expect(out).toContain(`- the manifest: declares ${ALLOWED} with protectionLevel 0x00000000, not signature (0x00000002).\n`);
  });

  it("fails an AAB with a second module's manifest", () => {
    const aab = makeBundle({
      "base/manifest/AndroidManifest.xml": "made up",
      "base/resources.pb": "made up",
      "feature/manifest/AndroidManifest.xml": "made up",
    });
    const { status, out } = runCommand(aab, build({ format: "proto" }));
    expect(status).toBe(1);
    expect(out).toContain("- the AAB: feature/manifest/AndroidManifest.xml is another module's manifest, which this check doesn't read, so the build can't pass.\n");
  });

  // Ctrl-C in a terminal signals the whole group: the command and the tool it waits on.
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("stops on %s to its process group during a dump, with nothing of the AAB left behind", async (signal, code) => {
    const aab = makeBundle({ "base/manifest/AndroidManifest.xml": "made up", "base/resources.pb": "made up" });
    const child = spawn(process.execPath, [SCRIPT, aab], {
      cwd: folder,
      detached: true,
      env: { PATH: `${tools}:${process.env.PATH ?? ""}`, HOME: folder, TMPDIR: temp, NODE_ENV: "test", STAND_IN_DIR: tools, STAND_IN_HOLD: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    child.stderr.on("data", (chunk) => (err += chunk));
    const ended = new Promise<number | null>((done) => child.on("exit", (status) => done(status)));
    const calls = () => readFileSync(join(tools, "calls.jsonl"), "utf8").split("\n").filter(Boolean);
    for (let waited = 0; calls().length === 0 && waited < 15_000; waited += 50) await new Promise((done) => setTimeout(done, 50));
    expect(calls()).toHaveLength(1);
    const made = (JSON.parse(calls()[0]) as string[]).at(-1) as string;
    expect(existsSync(made)).toBe(true);

    process.kill(-(child.pid as number), signal);
    expect(await ended).toBe(code);
    expect(err).toBe(`Not checked: aapt2 dump permissions failed (stopped by ${signal}).\n`);
    expect(join(made, "..").startsWith(`${temp}/android-permissions-`)).toBe(true);
    expect(readdirSync(temp)).toEqual([]);
  });

  // `kill <pid>`, or Activity Monitor's Quit, signals the command alone: the
  // tool isn't signalled, and without the command stopping it would finish.
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)(
    "stops on %s to the command alone during a dump, stopping the dump too, with no verdict and nothing of the AAB left behind",
    async (signal, code) => {
      const dumps = build({ format: "proto" });
      writeFileSync(join(tools, "permissions.txt"), dumps.permissions);
      writeFileSync(join(tools, "tree.txt"), dumps.tree);
      const aab = makeBundle({ "base/manifest/AndroidManifest.xml": "made up", "base/resources.pb": "made up" });
      const child = spawn(process.execPath, [SCRIPT, aab], {
        cwd: folder,
        env: { PATH: `${tools}:${process.env.PATH ?? ""}`, HOME: folder, TMPDIR: temp, NODE_ENV: "test", STAND_IN_DIR: tools, STAND_IN_SLOW: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      const ended = new Promise<number | null>((done) => child.on("close", (status) => done(status)));
      const calls = () => readFileSync(join(tools, "calls.jsonl"), "utf8").split("\n").filter(Boolean);
      for (let waited = 0; calls().length === 0 && waited < 15_000; waited += 50) await new Promise((done) => setTimeout(done, 50));
      expect(calls()).toHaveLength(1);

      process.kill(child.pid as number, signal);
      expect(await ended).toBe(code);
      expect({ out, err }).toEqual({ out: "", err: `Not checked: aapt2 dump permissions failed (stopped by ${signal}).\n` });
      expect(calls()).toHaveLength(1);
      expect(existsSync(join(tools, "finished-0"))).toBe(false);
      expect(readdirSync(temp)).toEqual([]);
    },
    30_000,
  );

  // The command in a terminal of its own, as the owner's Terminal runs it,
  // with nothing typed. Node can't make a terminal, so Python's standard pty
  // module does; it stops the command after the seconds it is given (exit 124).
  const IN_A_TERMINAL = `
import os, pty, select, signal, sys, time
deadline = time.time() + float(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])
out, status = b"", None
while status is None:
    if time.time() > deadline:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        sys.stdout.buffer.write(out)
        sys.exit(124)
    if select.select([fd], [], [], 0.1)[0]:
        try:
            out += os.read(fd, 65536)
        except OSError:
            pass
    ended, code = os.waitpid(pid, os.WNOHANG)
    if ended:
        status = code
while select.select([fd], [], [], 0)[0]:
    try:
        chunk = os.read(fd, 65536)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(status))
`;

  // unzip reads an encrypted file's password from the terminal itself, past
  // its empty input. The command gives it no terminal, so it gives up at once
  // and never reads what the owner types (po111, merge condition 6).
  it(
    "ends an encrypted AAB in a terminal at once, as Not checked, reading nothing that is typed",
    () => {
      const tree = join(folder, "bundle");
      mkdirSync(join(tree, "base", "manifest"), { recursive: true });
      writeFileSync(join(tree, "base", "manifest", "AndroidManifest.xml"), "made up");
      writeFileSync(join(tree, "base", "resources.pb"), "made up");
      const aab = join(folder, "app-release-bundle.aab");
      execFileSync("zip", ["-q", "-r", "-P", "made-up-password", aab, "."], { cwd: tree });
      const started = Date.now();
      // Isolated (-I): no site packages, user settings or PYTHON* names, only its standard library.
      const ran = spawnSync("python3", ["-I", "-c", IN_A_TERMINAL, "20", process.execPath, SCRIPT, aab], {
        encoding: "utf8",
        cwd: folder,
        env: { PATH: `${tools}:${process.env.PATH ?? ""}`, HOME: folder, TMPDIR: temp, NODE_ENV: "test", STAND_IN_DIR: tools },
      });
      // Without python3 the test fails here; it never skips.
      expect(ran.error).toBeUndefined();
      expect({ status: ran.status, said: ran.stdout.replaceAll("\r\n", "\n") }).toEqual({
        status: 2,
        said: expect.stringMatching(/^Not checked: Reading base\/manifest\/AndroidManifest\.xml and base\/resources\.pb from the AAB failed \(exit \d+: .*unable to get password.*\)\.\n$/),
      });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(readFileSync(join(tools, "calls.jsonl"), "utf8")).toBe("");
      expect(readdirSync(temp)).toEqual([]);
    },
    30_000,
  );

  it("checks nothing in a bundle without the manifest, and exits 2", () => {
    const aab = makeBundle({ "base/resources.pb": "made up" });
    const { status, out, err, calls } = runCommand(aab, build());
    expect(status).toBe(2);
    expect(out).toBe("");
    expect(err).toMatch(/^Not checked: Reading base\/manifest\/AndroidManifest\.xml and base\/resources\.pb from the AAB failed \(exit 11/);
    expect(calls).toEqual([]);
  });
});
