import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ODD_CHARACTERS, oddName, onlyPrintable } from "../tests/odd-names";
import { envFileProblems, listBunConfigs as drillBunConfigs, listEnvFiles as drillEnvFiles } from "./backup-drill.mjs";
import {
  bunConfigProblems,
  checkStack,
  cliEnvironment,
  DOCKER_NAMES,
  fileProblems,
  flagLine,
  flagName,
  JOINED,
  LEFT_OUT,
  leftOutLine,
  lineShown,
  listBunConfigs,
  listEnvFiles,
  main,
  namesSet,
  NOTHING_RUN,
  plainName,
  PODMAN_NAMES,
  REFUSED,
  refusal,
  shellProblems,
  shown,
  untakenWords,
} from "./stack-guard.mjs";

// `pnpm db:start` and `pnpm db:reset`'s check (USE-247). Every checkout here
// is made up, in a temporary folder, and every value holds a marker that must
// never reach a message. Nothing starts a stack, runs Docker or runs the CLI.

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const MARKER = "made-up-marker";
const SHELL = { PATH: "/usr/bin:/bin", HOME: "/home/made-up" };

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A made-up checkout holding `files`, with supabase/ and supabase/functions/, and a folder beside it for what a link leads to. */
function checkout(files: Record<string, string> = {}) {
  const outside = mkdtempSync(path.join(tmpdir(), "tuckaway-stack-guard-"));
  folders.push(outside);
  const root = path.join(outside, "checkout");
  mkdirSync(path.join(root, "supabase", "functions"), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text);
  return { root, outside };
}

/** Every problem the check finds in a checkout, for a shell with nothing else in it. */
const problems = (root: string, env: Record<string, string> = SHELL) => checkStack(root, env).problems;

const inFile = (file: string, names: string) =>
  `${file} sets ${names}. The Supabase CLI takes every name in this file, so ${names.includes(" and ") ? "these" : "this"} could point it at another stack, or at another Docker or Podman. Remove ${names.includes(" and ") ? "them" : "it"} from the file.`;

/** Every line set with a made-up value that holds the marker. */
const withValues = (names: string[]) => names.map((name) => `${name}=${MARKER}-${name.toLowerCase()}\n`).join("");

describe("what the check allows (line 3)", () => {
  it("passes a fresh checkout, with no .env file", () => {
    expect(problems(checkout().root)).toEqual([]);
  });

  it("passes the committed .env.example, copied in, which the CLI never reads", () => {
    const { root } = checkout();
    copyFileSync(new URL("../.env.example", import.meta.url), path.join(root, ".env.example"));
    expect(listEnvFiles(root)).toEqual([]);
    expect(problems(root)).toEqual([]);
  });

  // The names a working checkout has: every name .env.example documents, the
  // README's local setup fills in, and the local Google pair.
  it("passes a working checkout's .env.local, with every name .env.example documents, and supabase/.env with the local Google pair", () => {
    const documented = namesSet(read(".env.example"));
    // The content key's two names are in it too; only main-key.ts may spell them out.
    expect(documented).toEqual(expect.arrayContaining(["SUPABASE_SECRET_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]));
    expect(documented.length).toBeGreaterThan(40);
    const { root } = checkout({
      ".env.local": withValues(documented),
      "supabase/.env": withValues(["LOCAL_GOOGLE_CLIENT_ID", "LOCAL_GOOGLE_SECRET"]),
    });

    expect(problems(root)).toEqual([]);
    expect(main({ root, env: SHELL, log: (line) => expect(line).toBe("No setting in this checkout or shell would point the Supabase CLI at another stack."), error: () => expect.fail() })).toBe(0);
  });

  it("passes a comment that names a refused variable, and a refused name used as a value", () => {
    const { root } = checkout({ ".env.local": `# SUPABASE_PROJECT_ID=${MARKER}\nNOTE=SUPABASE_PROJECT_ID\nOTHER="DOCKER_HOST"\n` });
    expect(problems(root)).toEqual([]);
  });
});

describe("a refused name in a file (line 1)", () => {
  const REFUSED_NAMES = [
    "SUPABASE_PROJECT_ID",
    "SUPABASE_DB_PORT",
    "SUPABASE_AUTH_SECRET_KEY",
    "SUPABASE_WORKDIR",
    "SUPABASE_SERVICES_HOSTNAME",
    "SUPABASE_NETWORK_ID",
    "SUPABASE_ENV",
    "SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET",
    // The exception is exact.
    "supabase_secret_key",
    "Supabase_Secret_Key",
    "SUPABASE_SECRET_KEYS",
    "DOCKER_HOST",
    "DOCKER_TLS_VERIFY",
    "DOCKER_CERT_PATH",
    "DOCKER_CONTEXT",
    "DOCKER_API_VERSION",
    "DOCKER_CONFIG",
    "docker_host",
    // Podman's two, which CLI 3.7.0 uses when Docker doesn't answer (USE-247, 6f5e8e9e).
    "CONTAINER_HOST",
    "CONTAINER_CONNECTION",
    "container_host",
    "Container_Connection",
  ];

  it("is every name of Docker's own, the CLI's list of six, and Podman's two", () => {
    expect([...DOCKER_NAMES].sort()).toEqual(["DOCKER_API_VERSION", "DOCKER_CERT_PATH", "DOCKER_CONFIG", "DOCKER_CONTEXT", "DOCKER_HOST", "DOCKER_TLS_VERIFY"]);
    expect([...PODMAN_NAMES].sort()).toEqual(["CONTAINER_CONNECTION", "CONTAINER_HOST"]);
  });

  it.each(REFUSED_NAMES.flatMap((name) => [".env.local", "supabase/.env"].map((file) => [name, file])))("refuses %s in %s, naming both and never the value", (name, file) => {
    const { root } = checkout({ [file]: `SUPABASE_SECRET_KEY=${MARKER}-key\n${name}=${MARKER}-value\n` });
    const found = problems(root);

    expect(found).toEqual([inFile(file, name)]);
    expect(found.join("\n")).not.toContain(MARKER);
  });

  it("names every refused name in a file once, in the file's order", () => {
    const { root } = checkout({ ".env": `SUPABASE_DB_PORT=1\nDOCKER_HOST=2\nSUPABASE_DB_PORT=3\nDOCKER_CONTEXT=4\n` });
    expect(problems(root)).toEqual([inFile(".env", "SUPABASE_DB_PORT, DOCKER_HOST and DOCKER_CONTEXT")]);
  });

  it.each([
    ["export and a space", `export SUPABASE_PROJECT_ID=${MARKER}\n`],
    ["export and a tab", `export\tSUPABASE_PROJECT_ID=${MARKER}\n`],
    ["leading spaces", `   SUPABASE_PROJECT_ID=${MARKER}\n`],
    ["a quoted name", `"SUPABASE_PROJECT_ID"=${MARKER}\n`],
    ["a byte-order mark first", `\ufeffSUPABASE_PROJECT_ID=${MARKER}\n`],
    ["a no-break space after export", `export\u00a0SUPABASE_PROJECT_ID=${MARKER}\n`],
    ["a vertical tab after export", `export\vSUPABASE_PROJECT_ID=${MARKER}\n`],
    ["Windows line ends", `CONTENT_KEY=${MARKER}\r\nSUPABASE_PROJECT_ID=${MARKER}\r\n`],
    ["old Mac line ends, a lone CR", `CONTENT_KEY=${MARKER}\rSUPABASE_PROJECT_ID=${MARKER}\r`],
    ["a colon in place of =", `SUPABASE_PROJECT_ID: ${MARKER}\n`],
  ])("refuses a name after %s", (_, text) => {
    const { root } = checkout({ ".env.local": text });
    expect(problems(root)).toEqual([inFile(".env.local", "SUPABASE_PROJECT_ID")]);
  });

  it("passes a name that only starts with export", () => {
    expect(namesSet(`exportSUPABASE_DB_PORT=${MARKER}\n`)).toEqual(["exportSUPABASE_DB_PORT"]);
    expect(problems(checkout({ ".env.local": `exportSUPABASE_DB_PORT=${MARKER}\n` }).root)).toEqual([]);
  });
});

describe("the files the check reads", () => {
  it.each([".env", ".env.development", ".env.test", ".env.production.local", ".ENV.LOCAL", "supabase/.env.example", "supabase/.env.staging"])("reads %s", (file) => {
    const { root } = checkout({ [file]: `SUPABASE_PROJECT_ID=${MARKER}\n` });
    expect(listEnvFiles(root)).toEqual([file]);
    expect(problems(root)).toEqual([inFile(file, "SUPABASE_PROJECT_ID")]);
  });

  // Only the committed one in the checkout's folder is left out (po111,
  // USE-260's acceptance): the CLI reads supabase/'s files itself.
  it("lists every .env file in both folders, sorted, supabase/.env.example included, and leaves out only the checkout folder's .env.example", () => {
    const { root } = checkout({ ".env.example": "", ".env.local": "", ".envrc": "", "env.local": "", "supabase/.env.example": "", "supabase/.env": "", "supabase/functions/.env": "" });
    mkdirSync(path.join(root, ".env.d"));
    expect(listEnvFiles(root)).toEqual([".env.local", ".envrc", "supabase/.env", "supabase/.env.example"]);
  });

  // .env.example reaches the CLI only as .env.<NODE_ENV> with NODE_ENV=example,
  // or as the CLI's .env.<SUPABASE_ENV>; the CLI runs without NODE_ENV, and a
  // shell or file that sets SUPABASE_ENV is refused.
  it("doesn't read the checkout folder's .env.example, which neither NODE_ENV nor SUPABASE_ENV can make the CLI load", () => {
    const { root } = checkout({ ".env.example": `SUPABASE_PROJECT_ID=${MARKER}\n` });
    expect(problems(root)).toEqual([]);
    expect(cliEnvironment({ ...SHELL, NODE_ENV: "example" }).env).not.toHaveProperty("NODE_ENV");
    expect(shellProblems({ ...SHELL, SUPABASE_ENV: "example" })).toHaveLength(1);
  });

  it("reads a symbolic link to a file that sets a refused name, and passes one that leads nowhere", () => {
    const { root, outside } = checkout();
    writeFileSync(path.join(outside, "another-checkout.env"), `SUPABASE_DB_PORT=${MARKER}\n`);
    symlinkSync(path.join(outside, "another-checkout.env"), path.join(root, ".env.local"));
    symlinkSync(path.join(outside, "gone.env"), path.join(root, "supabase", ".env"));

    expect(problems(root)).toEqual([inFile(".env.local", "SUPABASE_DB_PORT")]);
  });

  it("refuses a listed file that can't be read, naming it", () => {
    const { root } = checkout({ ".env.local": `SUPABASE_PROJECT_ID=${MARKER}\n` });
    const unread = `.env.local can't be read, so this can't tell what it sets, and the Supabase CLI may read it. Make it readable, or move it out of this checkout.`;

    expect(checkStack(root, SHELL, { read: () => null }).problems).toEqual([unread]);
    expect(fileProblems(["supabase/.env"], () => null)).toEqual([unread.replace(".env.local", "supabase/.env")]);
    // On disk too, where the account running the tests can be refused a file.
    if (process.getuid?.() !== 0) {
      chmodSync(path.join(root, ".env.local"), 0o000);
      expect(problems(root)).toEqual([unread]);
    }
  });
});

describe("a bunfig.toml", () => {
  const refused = (file: string) =>
    `${file} is in this checkout's folder: the Bun the Supabase CLI is built with reads it, and its preload could set variables inside the CLI. Move it out of this checkout.`;

  it.each(["bunfig.toml", "BUNFIG.TOML"])("is refused as %s in the checkout's folder", (file) => {
    const { root } = checkout({ [file]: `preload = ["./${MARKER}.js"]\n` });
    expect(listBunConfigs(root)).toEqual([file]);
    expect(problems(root)).toEqual([refused(file)]);
    expect(bunConfigProblems([file])).toEqual([refused(file)]);
  });

  it("isn't refused in supabase/, where the CLI reads none", () => {
    expect(problems(checkout({ "supabase/bunfig.toml": "" }).root)).toEqual([]);
  });
});

describe("the shell (line 2)", () => {
  const supabase = (names: string) =>
    `Your shell sets ${names}. Unset ${names.includes(" and ") ? "them" : "it"}, then run this again. The Supabase CLI would take ${names.includes(" and ") ? "them" : "it"} in place of supabase/config.toml's settings, and this never drops ${names.includes(" and ") ? "them" : "it"} and carries on: a command meant for another stack would then run on the one this checkout names.`;
  const BUN = "Your shell sets BUN_OPTIONS. Unset it, then run this again: the Bun the Supabase CLI is built with would take its options, such as another .env file or a preload.";

  it.each(["SUPABASE_PROJECT_ID", "supabase_project_id", "SUPABASE_CLI_BINARY_OVERRIDE", "SUPABASE_DB_PASSWORD", "supabase_access_token"])("refuses %s, naming it and never its value", (name) => {
    const found = shellProblems({ ...SHELL, [name]: MARKER });
    expect(found).toEqual([supabase(name)]);
    expect(found.join("\n")).not.toContain(MARKER);
  });

  it("names every refused name together, sorted", () => {
    expect(shellProblems({ ...SHELL, SUPABASE_WORKDIR: MARKER, SUPABASE_DB_PORT: MARKER })).toEqual([supabase("SUPABASE_DB_PORT and SUPABASE_WORKDIR")]);
  });

  it("refuses a BUN_OPTIONS that isn't empty", () => {
    expect(shellProblems({ ...SHELL, BUN_OPTIONS: `--env-file=/${MARKER}.env` })).toEqual([BUN]);
  });

  it("passes SUPABASE_SECRET_KEY, SUPABASE_ACCESS_TOKEN, the app's own names, Docker's and Podman's names and an empty BUN_OPTIONS", () => {
    const env = {
      ...SHELL,
      SUPABASE_SECRET_KEY: MARKER,
      SUPABASE_ACCESS_TOKEN: MARKER,
      NEXT_PUBLIC_SUPABASE_URL: MARKER,
      DOCKER_HOST: `unix:///${MARKER}.sock`,
      DOCKER_CONTEXT: MARKER,
      CONTAINER_HOST: MARKER,
      CONTAINER_CONNECTION: MARKER,
      BUN_OPTIONS: "",
      NODE_OPTIONS: "--no-warnings",
    };
    expect(shellProblems(env)).toEqual([]);
  });

  it("refuses a shell's setting with the checkout's own problems, in one list", () => {
    const { root } = checkout({ ".env.local": `SUPABASE_DB_PORT=${MARKER}\n`, "bunfig.toml": "" });
    expect(problems(root, { ...SHELL, SUPABASE_PROJECT_ID: MARKER, BUN_OPTIONS: MARKER })).toEqual([
      inFile(".env.local", "SUPABASE_DB_PORT"),
      `bunfig.toml is in this checkout's folder: the Bun the Supabase CLI is built with reads it, and its preload could set variables inside the CLI. Move it out of this checkout.`,
      supabase("SUPABASE_PROJECT_ID"),
      BUN,
    ]);
  });

  it("is printed under one heading when run on its own, and exits 1", () => {
    const { root } = checkout({ ".env.local": `DOCKER_HOST=${MARKER}\n` });
    const said: string[] = [];
    expect(main({ root, env: SHELL, log: () => expect.fail(), error: (line) => said.push(line) })).toBe(1);
    expect(said.join("\n")).toBe(`${REFUSED}\n  ${inFile(".env.local", "DOCKER_HOST")}`);
  });
});

describe("the CLI's environment", () => {
  it("is the shell's without the five names, in any letter case, which it lists sorted", () => {
    expect([...LEFT_OUT]).toEqual(["SUPABASE_SECRET_KEY", "SUPABASE_ACCESS_TOKEN", "NODE_ENV", "BUN_ENV", "NODE_OPTIONS"]);
    const env = {
      ...SHELL,
      DOCKER_HOST: "unix:///made-up/docker.sock",
      DO_NOT_TRACK: "1",
      HTTPS_PROXY: "http://proxy.example.com:3128",
      CONTAINER_HOST: "unix:///made-up/podman.sock",
      SUPABASE_SECRET_KEY: MARKER,
      SUPABASE_ACCESS_TOKEN: MARKER,
      NODE_ENV: "test",
      bun_env: "production",
      NODE_OPTIONS: "--no-warnings",
    };
    expect(cliEnvironment(env)).toEqual({
      env: { ...SHELL, DOCKER_HOST: "unix:///made-up/docker.sock", DO_NOT_TRACK: "1", HTTPS_PROXY: "http://proxy.example.com:3128", CONTAINER_HOST: "unix:///made-up/podman.sock" },
      removed: ["NODE_ENV", "NODE_OPTIONS", "SUPABASE_ACCESS_TOKEN", "SUPABASE_SECRET_KEY", "bun_env"],
    });
    expect(leftOutLine(["NODE_ENV"])).toBe("Left out of the Supabase CLI's environment, which doesn't need them: NODE_ENV.");
  });

  it("is what checkStack gives, with nothing left out under the drill's four names", () => {
    const drill = { ...SHELL, DO_NOT_TRACK: "1", DOCKER_HOST: "unix:///made-up/docker.sock" };
    expect(checkStack(checkout().root, drill)).toEqual({ problems: [], env: drill, removed: [] });
  });
});

// The exception SUPABASE_SECRET_KEY is safe only while the CLI doesn't take
// that name as a setting (USE-247, 84a6ed37 on the issue).
describe("what the exception rests on", () => {
  it("is Supabase CLI 3.7.0 exactly", () => {
    const pinned = JSON.parse(read("package.json")).devDependencies.supabase;
    expect(
      pinned,
      "Before changing the CLI's version, re-read its list of SUPABASE_* names that aren't settings, the .env files it and Bun load, and Docker's own names, then update scripts/stack-guard.mjs (USE-247).",
    ).toBe("3.7.0");
  });

  it("is a supabase/config.toml that never reads SUPABASE_SECRET_KEY, in any letter case", () => {
    const config = read("supabase/config.toml");
    expect(config).toMatch(/env\(/);
    expect(config).not.toMatch(/env\(\s*supabase_secret_key\s*\)/i);
  });

  it("is the three commands going through the check", () => {
    const { scripts } = JSON.parse(read("package.json"));
    expect(scripts["db:start"]).toBe("node scripts/db-start.mjs");
    expect(scripts["db:stop"]).toBe("node scripts/db-stop.mjs");
    expect(scripts["db:reset"]).toBe("node scripts/db-reset.mjs");
  });

  // USE-298: tests/db/global-setup.ts runs the check before it asks for the
  // stack's status, so each project that has a stack runs it first.
  it("is the stack's test runs going through the check first", () => {
    const setups = Array.from(read("vitest.config.mts").matchAll(/globalSetup: \[([^\]]*)\]/g), (match) => match[1].split(",")[0].trim());
    expect(setups).toEqual(['"tests/db/global-setup.ts"', '"tests/db/global-setup.ts"', '"tests/db/global-setup.ts"']);
    const { scripts } = JSON.parse(read("package.json"));
    for (const name of ["test:db", "test:built", "test:live"]) expect(scripts[name]).toMatch(/vitest(\.mjs)? run --project (db|built|live)$/);
  });
});

// USE-298: the words a command's flags are given as, and the line that
// refuses them. Each value holds the marker, which no line may show.
describe("a command's flags", () => {
  const TAKES = { "--no-seed": false, "--sql-paths": true, "--version": true, "-h": false };

  it.each([
    ["--remote", "--remote"],
    [`--remote=postgres://user:${MARKER}@example.com/postgres`, "--remote"],
    [`--db-url=${MARKER}`, "--db-url"],
    ["--REMOTE", "--REMOTE"],
    ["--no-verify", "--no-verify"],
    ["--", "--"],
    ["-o", "-o"],
    ["-ojson", "-o"],
    [`-o=${MARKER}`, "-o"],
  ])("names %s as %s", (word, name) => {
    expect(flagName(word)).toBe(name);
  });

  it.each([MARKER, `postgres://user:${MARKER}@example.com/postgres`, "-1", "-", "---remote", "--remote_x", `--remote:${MARKER}`, "--=x", "=x", ""])("never names %j", (word) => {
    expect(flagName(word)).toBeNull();
  });

  it("takes the listed flags, with a value as `=value` or as the next word", () => {
    expect(untakenWords([], TAKES)).toEqual({ flags: [], words: false });
    expect(untakenWords(["--no-seed", "--sql-paths", "a.sql", "--sql-paths=b.sql", "--version", "1", "-h"], TAKES)).toEqual({ flags: [], words: false });
  });

  it("refuses every other flag once, sorted, whatever follows it, and notes other words without showing them", () => {
    const argv = ["--remote", "true", "--linked", `--db-url=${MARKER}`, "--remote", MARKER, "--", "--no-seed"];
    expect(untakenWords(argv, TAKES)).toEqual({ flags: ["--", "--db-url", "--linked", "--remote"], words: true });
  });

  it("checks a word after a flag that takes a value as a flag of its own when it starts with -", () => {
    expect(untakenWords(["--version", "--remote"], TAKES)).toEqual({ flags: ["--remote"], words: false });
    expect(untakenWords(["--version", "-1"], TAKES)).toEqual({ flags: [], words: true });
  });

  it("refuses a flag that takes no value given one, and a word with no flag before it", () => {
    expect(untakenWords([`--no-seed=${MARKER}`], TAKES)).toEqual({ flags: ["--no-seed with a value"], words: false });
    expect(untakenWords(["--no-seed", MARKER], TAKES)).toEqual({ flags: [], words: true });
  });

  // qa47f's finding 3 on USE-298: `-hx` was named "-h", a flag the command takes.
  it("names short flags written together by the first one and an ellipsis, never the rest", () => {
    expect(untakenWords(["-hx"], TAKES)).toEqual({ flags: ["-h\u2026"], words: false });
    expect(untakenWords([`-o${MARKER}`, "-h"], TAKES)).toEqual({ flags: ["-o\u2026"], words: false });
    expect(untakenWords(["-h=1"], TAKES)).toEqual({ flags: ["-h with a value"], words: false });
  });

  it("matches a flag's name exactly, never by letter case or a prefix", () => {
    expect(untakenWords(["--NO-SEED", "--no-se", "--no-seeds", "--sql-path=a.sql"], TAKES).flags).toEqual(["--NO-SEED", "--no-se", "--no-seeds", "--sql-path"]);
  });

  it("is refused in one line that says what the command takes, and shows no other word", () => {
    const only = "`pnpm db:made-up` acts only on this checkout's local stack";
    const taken = ["--no-seed", "--version"];
    expect(flagLine(only, { flags: [], words: false }, taken)).toBeNull();
    expect(flagLine(only, { flags: ["--remote"], words: false }, taken)).toBe(`${only}, so it doesn't take --remote. It takes --no-seed and --version.`);
    expect(flagLine(only, { flags: ["--", "--remote", "--workdir"], words: true }, taken)).toBe(
      `${only}, so it doesn't take --, --remote or --workdir, or other words, which aren't shown here. It takes --no-seed and --version.`,
    );
    expect(flagLine(only, { flags: [], words: true }, taken)).toBe(`${only}, so it doesn't take words other than its flags, which aren't shown here. It takes --no-seed and --version.`);
  });

  it("says short flags written together aren't taken, and that each goes on its own", () => {
    const only = "`pnpm db:made-up` acts only on this checkout's local stack";
    const taken = ["--no-seed", "--help"];
    const joined = "It doesn't take short flags written together; each flag goes on its own.";
    expect(flagLine(only, { flags: ["-h\u2026"], words: false }, taken)).toBe(`${only}, so it doesn't take -h\u2026 ${joined} It takes --no-seed and --help.`);
    expect(flagLine(only, { flags: ["-h\u2026", "-x"], words: false }, taken)).toBe(`${only}, so it doesn't take -h\u2026 or -x. ${joined} It takes --no-seed and --help.`);
    expect(flagLine(only, { flags: ["--remote", "-h\u2026"], words: true }, taken)).toBe(
      `${only}, so it doesn't take --remote or -h\u2026, or other words, which aren't shown here. ${joined} It takes --no-seed and --help.`,
    );
  });

  it("is refused after the settings' lines, and the refusal ends with its last line", () => {
    expect(refusal([])).toBeNull();
    expect(refusal([], "Flags.")).toBe(`Flags.\n${NOTHING_RUN}`);
    expect(refusal(["A file."])).toBe(`${REFUSED}\n  A file.\n${NOTHING_RUN}`);
    expect(refusal(["A file.", "The shell."], "Flags.", "No test was run.")).toBe(`${REFUSED}\n  A file.\n  The shell.\nFlags.\nNo test was run.`);
  });
});

// USE-304: a file's or a variable's name that isn't plain is printed in
// quotes, with each character outside printable ASCII escaped, so that a
// control character or a direction mark in it can't act on the terminal.
describe("a name that isn't plain", () => {
  const unread = (file: string) => `${file} can't be read, so this can't tell what it sets, and the Supabase CLI may read it. Make it readable, or move it out of this checkout.`;
  const bunfig = (file: string) =>
    `${file} is in this checkout's folder: the Bun the Supabase CLI is built with reads it, and its preload could set variables inside the CLI. Move it out of this checkout.`;
  const inShell = (name: string) =>
    `Your shell sets ${name}. Unset it, then run this again. The Supabase CLI would take it in place of supabase/config.toml's settings, and this never drops it and carries on: a command meant for another stack would then run on the one this checkout names.`;
  const c = (point: number) => String.fromCodePoint(point);

  // Line 2: every name the earlier tests print, and the rest of the set.
  it.each([".env", ".env.local", ".ENV.LOCAL", ".envrc", ".env.production.local", "supabase/.env", "supabase/.env.example", "bunfig.toml", "BUNFIG.TOML", "SUPABASE_PROJECT_ID", "supabase_workdir", ".env.qa-1:2$x"])(
    "prints the plain name %s as it is",
    (name) => {
      expect(shown(name)).toBe(name);
    },
  );

  it.each(ODD_CHARACTERS)("prints a name holding %s in quotes, with the character escaped", (...kind) => {
    const { name, printed } = oddName(".env.local", kind);
    expect(shown(name)).toBe(printed);
    expect(onlyPrintable(printed)).toBe(true);
  });

  it("escapes a quote and a backslash, and quotes a name with a space or with a character outside ASCII", () => {
    expect(shown(`.env${c(0x1b)}[2J`)).toBe('".env\\u001b[2J"');
    expect(shown('.env"x')).toBe('".env\\"x"');
    expect(shown(".env\\x")).toBe('".env\\\\x"');
    expect(shown(".env copy")).toBe('".env copy"');
    expect(shown(`.env.caf${c(0xe9)}`)).toBe('".env.caf\\u00e9"');
    expect(shown(`.env${c(0x1f600)}`)).toBe('".env\\ud83d\\ude00"');
    expect(shown(`.env${c(0x7f)}`)).toBe('".env\\u007f"');
  });

  it.each(ODD_CHARACTERS)("names an .env file whose name holds %s by its printed name, in both folders and in each line that names a file", (...kind) => {
    const inRoot = oddName(".env.local", kind);
    const inSupabase = oddName("supabase/.env", kind);
    const { root } = checkout({ [inRoot.name]: `SUPABASE_PROJECT_ID=${MARKER}\n`, [inSupabase.name]: `DOCKER_HOST=${MARKER}\n` });

    expect(listEnvFiles(root)).toEqual([inRoot.name, inSupabase.name]);
    const found = problems(root);
    expect(found).toEqual([inFile(inRoot.printed, "SUPABASE_PROJECT_ID"), inFile(inSupabase.printed, "DOCKER_HOST")]);
    expect(found.every(onlyPrintable)).toBe(true);
    expect(fileProblems([inSupabase.name], () => null)).toEqual([unread(inSupabase.printed)]);
    const config = oddName("bunfig.toml", kind);
    expect(bunConfigProblems([config.name])).toEqual([bunfig(config.printed)]);
  });

  it.each(ODD_CHARACTERS)("names a variable in the shell whose name holds %s by its printed name", (...kind) => {
    const { name, printed } = oddName("SUPABASE_", kind);
    const found = shellProblems({ ...SHELL, [name]: MARKER });
    expect(found).toEqual([inShell(printed)]);
    expect(found.every(onlyPrintable)).toBe(true);
  });

  // Line 4: a name read from a file stops at the first character that can't
  // be in one, so it is always plain.
  it.each(ODD_CHARACTERS)("reads only plain names from a file, even from a line that holds %s", (...kind) => {
    const odd = c(kind[1]);
    const names = namesSet(`SUPABASE_DB${odd}PORT=${MARKER}\n${odd}DOCKER_HOST=${MARKER}\nexport ${odd}CONTAINER_HOST=${MARKER}\n`);
    expect(names).toContain("SUPABASE_DB");
    expect(names.every((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && shown(name) === name)).toBe(true);
  });

  // Line 4: a flag is named by ASCII letters, digits and hyphens alone, and
  // any other word is never shown.
  it.each(ODD_CHARACTERS)("never prints %s from a command's words", (...kind) => {
    const odd = c(kind[1]);
    const takes = { "--no-seed": false, "--version": true, "-h": false };
    const argv = [`--remote${odd}`, `--re${odd}mote`, `-h${odd}`, `-${odd}`, `--${odd}`, `${odd}--remote`, `--remote=${odd}`, `--no-seed=${odd}`, odd, "--version"];
    const untaken = untakenWords(argv, takes);

    expect(untaken).toEqual({ flags: ["--no-seed with a value", "--remote", `-h${JOINED}`], words: true });
    const line = flagLine("`pnpm db:made-up` acts only on this checkout's local stack", untaken, ["--no-seed", "--version"]);
    expect(onlyPrintable(String(line).replaceAll(JOINED, "..."))).toBe(true);
  });

  it("is how the check prints a name when run on its own, and it still exits 1", () => {
    const [kind] = ODD_CHARACTERS;
    const { name, printed } = oddName(".env.local", kind);
    const { root } = checkout({ [name]: `DOCKER_HOST=${MARKER}\n` });
    const said: string[] = [];

    expect(main({ root, env: SHELL, log: () => expect.fail(), error: (line) => said.push(line) })).toBe(1);
    expect(said.join("\n")).toBe(`${REFUSED}\n  ${inFile(printed, "DOCKER_HOST")}`);
  });
});

// USE-307: a line another program wrote, such as one of Docker's, isn't a
// name. It is repeated with only its control characters and bidi marks
// escaped, never in quotes, so the rest of it prints as it came.
describe("a line from another program", () => {
  const c = (point: number) => String.fromCodePoint(point);
  // Unicode's control characters (C0, DEL, C1) and its Bidi_Control marks.
  const ESCAPED = [
    ...Array.from({ length: 0x20 }, (_, point) => point),
    ...Array.from({ length: 0x21 }, (_, n) => 0x7f + n),
    0x061c,
    0x200e,
    0x200f,
    0x202a,
    0x202b,
    0x202c,
    0x202d,
    0x202e,
    0x2066,
    0x2067,
    0x2068,
    0x2069,
  ];

  it.each([
    "Error response from daemon: network supabase_network_tuckaway-qa9 not found",
    "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
    'Error response from daemon: error while removing network: network "supabase_network_x" has active endpoints (id: f00d)',
    "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: dial unix /var/run/docker.sock: connect: permission denied",
    `Error: r${c(0xe9)}seau introuvable \\ C:\\docker ~ \\u001b ${c(0xa0)}${c(0x65e5)}${c(0x672c)} ${c(0x1f600)} ${c(0x2028)}`,
    "",
  ])("repeats %j exactly as it came", (line) => {
    expect(lineShown(line)).toBe(line);
  });

  it.each(ODD_CHARACTERS)("escapes %s in place, and nothing else, with no quotes", (...[, point, hex]) => {
    const line = `Error response from daemon: network "x${c(point)}[2J" not found`;
    const repeated = lineShown(line);
    expect(repeated).toBe(`Error response from daemon: network "x\\u${hex}[2J" not found`);
    expect(onlyPrintable(repeated)).toBe(true);
  });

  it("escapes exactly the control characters and bidi marks, in the whole of the Basic Multilingual Plane", () => {
    const found: number[] = [];
    for (let point = 0; point <= 0xffff; point++) {
      if (point >= 0xd800 && point <= 0xdfff) continue;
      const repeated = lineShown(c(point));
      if (repeated !== c(point)) {
        expect(repeated).toBe(`\\u${point.toString(16).padStart(4, "0")}`);
        found.push(point);
      }
    }
    expect(found).toEqual(ESCAPED);
  });

  it("escapes every one in a line, however many", () => {
    expect(lineShown(`a${c(0x1b)}${c(0x1b)}b${c(0x202e)}c${c(0x9b)}`)).toBe("a\\u001b\\u001bb\\u202ec\\u009b");
  });
});

describe("a plain name", () => {
  it.each([".env", ".env.local", "supabase/.env.qa-1:2$x", "bunfig.toml", "BUNFIG.TOML", "tuckaway", "-tuckaway", "Tuckaway", "SUPABASE_PROJECT_ID"])("is %s", (name) => {
    expect(plainName(name)).toBe(true);
    expect(shown(name)).toBe(name);
  });

  it.each([" tuckaway", ".env copy", ".env~", `.env.caf${String.fromCodePoint(0xe9)}`, '.env"x', ".env\\x", "", ...ODD_CHARACTERS.map(([, point]) => `.env${String.fromCodePoint(point)}`)])(
    "isn't %j",
    (name) => {
      expect(plainName(name)).toBe(false);
    },
  );
});

// Line 4: the drill refuses every .env file and any bunfig.toml (USE-260), so
// it refuses at least what these commands refuse in files.
describe("the restore drill's own check", () => {
  it.each([
    [".env.local", `SUPABASE_PROJECT_ID=${MARKER}\n`],
    ["supabase/.env", `DOCKER_HOST=${MARKER}\n`],
    [".ENV.LOCAL", `export\tSUPABASE_DB_PORT=${MARKER}\n`],
    ["supabase/.env.example", `SUPABASE_WORKDIR=${MARKER}\n`],
    [".env", `SUPABASE_SECRET_KEY=${MARKER}\n`],
    [".env.local", `CONTAINER_HOST=${MARKER}\n`],
    ["supabase/.env", `export CONTAINER_CONNECTION=${MARKER}\n`],
    ["bunfig.toml", ""],
  ])("refuses %s too", (file, text) => {
    const { root } = checkout({ [file]: text });
    const drill = [...envFileProblems(drillEnvFiles(root)), ...drillBunConfigs(root)];
    expect(drill.length).toBeGreaterThan(0);
  });

  it("lists the same files as this check, from the one module", () => {
    expect(drillEnvFiles).toBe(listEnvFiles);
    expect(drillBunConfigs).toBe(listBunConfigs);
  });
});
