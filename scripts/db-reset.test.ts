import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ODD_CHARACTERS, oddName, onlyPrintable, type PrintedName } from "../tests/odd-names";
import { REFUSED } from "./stack-guard.mjs";

// `pnpm db:reset` (USE-247), run as a developer runs it, in a process of its
// own, in a made-up checkout whose node_modules/.bin/supabase is a stand-in
// that records where it ran, its arguments and its environment. No test needs
// Docker or a stack.

const SCRIPT = path.join(import.meta.dirname, "db-reset.mjs");
// Each test starts Node.js and a shell script, which can take more than
// vitest's 5 seconds on a busy computer.
const SLOW = 30_000;
// In made-up values, which no output may show.
const MARKER = "made-up-marker";

// The stand-in: records the folder it ran in, its arguments, each followed by
// \037, and its environment, then exits with the status it was given.
const fake = (state: string, status: number) => `#!/bin/sh
PATH=/usr/bin:/bin
pwd -P >"${state}/cwd"
printf '%s\\037' "$@" >"${state}/args"
env >"${state}/env"
exit ${status}
`;

let folder: string;
let state: string;
let bin: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tuckaway-db-reset-")));
  state = path.join(folder, "state");
  bin = path.join(folder, "path-bin");
  for (const made of [state, bin, path.join(folder, "checkout", "supabase")]) mkdirSync(made, { recursive: true });
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

const checkout = () => path.join(folder, "checkout");

/** Puts the stand-in at a path, relative to the made-up folder. */
function standIn(file: string, status = 0) {
  const at = path.join(folder, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, fake(state, status));
  chmodSync(at, 0o755);
}

/** Runs the script in the checkout, with PATH holding only path-bin and the system's tools, and the given variables. */
function dbReset(args: string[] = [], variables: Record<string, string> = {}) {
  const env = { ...variables, PATH: `${bin}:/usr/bin:/bin`, NODE_ENV: "test" as const };
  const ran = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: checkout(), env, encoding: "utf8", timeout: SLOW });
  const ranCli = existsSync(path.join(state, "args"));
  return {
    status: ran.status,
    out: ran.stdout,
    err: ran.stderr,
    ranCli,
    cwd: ranCli ? readFileSync(path.join(state, "cwd"), "utf8").trim() : undefined,
    args: ranCli ? readFileSync(path.join(state, "args"), "utf8").split("\x1f").slice(0, -1) : undefined,
    env: ranCli ? readFileSync(path.join(state, "env"), "utf8").split("\n") : [],
  };
}

describe("pnpm db:reset", () => {
  it(
    "runs the repository's `supabase db reset` from the checkout, with its own flags, and returns its exit code",
    () => {
      standIn("checkout/node_modules/.bin/supabase", 5);
      const run = dbReset(["--no-seed"]);
      expect(run.status).toBe(5);
      expect(run.args).toEqual(["db", "reset", "--no-seed"]);
      expect(run.cwd).toBe(checkout());
    },
    SLOW,
  );

  it(
    "runs in a working checkout, and gives the CLI the shell's environment less the names it leaves out",
    () => {
      standIn("checkout/node_modules/.bin/supabase");
      writeFileSync(path.join(checkout(), ".env.local"), `SUPABASE_SECRET_KEY=${MARKER}\nNEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nCONTENT_KEY=${MARKER}\n`);
      writeFileSync(path.join(checkout(), "supabase", ".env"), `LOCAL_GOOGLE_CLIENT_ID=${MARKER}\nLOCAL_GOOGLE_SECRET=${MARKER}\n`);
      const kept = { DO_NOT_TRACK: "1", DOCKER_HOST: "unix:///made-up/docker.sock", HOME: "/home/made-up" };
      const run = dbReset([], { ...kept, SUPABASE_SECRET_KEY: MARKER, SUPABASE_ACCESS_TOKEN: MARKER, NODE_OPTIONS: "--no-deprecation" });

      expect(run.status).toBe(0);
      for (const [name, value] of Object.entries(kept)) expect(run.env).toContain(`${name}=${value}`);
      expect(run.env.filter((line) => /^(supabase_|node_env=|bun_env=|node_options=)/i.test(line))).toEqual([]);
      expect(run.out).toBe("Left out of the Supabase CLI's environment, which doesn't need them: NODE_ENV, NODE_OPTIONS, SUPABASE_ACCESS_TOKEN, SUPABASE_SECRET_KEY.\n");
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  it.each([
    ["a SUPABASE_* name in .env.local", { ".env.local": `SUPABASE_DB_PORT=${MARKER}\n` }, {}, ".env.local sets SUPABASE_DB_PORT."],
    ["Docker's name in supabase/.env", { "supabase/.env": `DOCKER_CONTEXT=${MARKER}\n` }, {}, "supabase/.env sets DOCKER_CONTEXT."],
    ["a bunfig.toml", { "bunfig.toml": "" }, {}, "bunfig.toml is in this checkout's folder"],
    // Podman's two names (USE-247, 6f5e8e9e): db:reset has no Docker step of its own to stop first.
    ["Podman's CONTAINER_HOST in .env.local", { ".env.local": `CONTAINER_HOST=${MARKER}\n` }, {}, ".env.local sets CONTAINER_HOST."],
    ["Podman's CONTAINER_CONNECTION in supabase/.env", { "supabase/.env": `CONTAINER_CONNECTION=${MARKER}\n` }, {}, "supabase/.env sets CONTAINER_CONNECTION."],
    ["a SUPABASE_* name in the shell", {}, { SUPABASE_PROJECT_ID: MARKER }, "Your shell sets SUPABASE_PROJECT_ID."],
    ["a BUN_OPTIONS in the shell", {}, { BUN_OPTIONS: MARKER }, "Your shell sets BUN_OPTIONS."],
  ])(
    "runs nothing when there is %s",
    (_, files: Record<string, string>, variables: Record<string, string>, said) => {
      standIn("checkout/node_modules/.bin/supabase");
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(checkout(), file), text);
      const run = dbReset([], variables);

      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      expect(run.err).toContain(REFUSED);
      expect(run.err).toContain(said);
      expect(run.err.trimEnd().split("\n").at(-1)).toBe("Nothing was run.");
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  // USE-304: a name that holds a control character or a direction mark is
  // printed in quotes, escaped, and a plain one as it was.
  it.each<[string, PrintedName]>([
    ["only plain characters", { name: ".env.local", printed: ".env.local" }],
    ...ODD_CHARACTERS.map((kind, index): [string, PrintedName] => [kind[0], oddName(index % 2 === 0 ? "supabase/.env" : ".env.local", kind)]),
  ])(
    "runs nothing for an .env file whose name holds %s, and prints the name so that nothing in it acts on the terminal",
    (_, { name, printed }) => {
      standIn("checkout/node_modules/.bin/supabase");
      writeFileSync(path.join(checkout(), name), `DOCKER_HOST=${MARKER}\n`);
      const run = dbReset();

      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      expect(run.out).toBe("");
      expect(run.err).toBe(
        `${REFUSED}\n  ${printed} sets DOCKER_HOST. The Supabase CLI takes every name in this file, so this could point it at another stack, or at another Docker or Podman. Remove it from the file.\nNothing was run.\n`,
      );
      expect(onlyPrintable(run.err)).toBe(true);
    },
    SLOW,
  );

  it.each(ODD_CHARACTERS.filter(([, point]) => [0x1b, 0x0d, 0x202e].includes(point)))(
    "runs nothing for a variable in the shell whose name holds %s, and prints the name escaped",
    (...kind) => {
      standIn("checkout/node_modules/.bin/supabase");
      const { name, printed } = oddName("SUPABASE_", kind);
      const run = dbReset([], { [name]: MARKER });

      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      expect(run.err).toBe(
        `${REFUSED}\n  Your shell sets ${printed}. Unset it, then run this again. The Supabase CLI would take it in place of supabase/config.toml's settings, and this never drops it and carries on: a command meant for another stack would then run on the one this checkout names.\nNothing was run.\n`,
      );
      expect(onlyPrintable(run.err)).toBe(true);
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  // USE-298: only this checkout's local stack. CLI 3.7.0's `db reset` takes
  // a hosted database from these flags, and another stack's settings from
  // --workdir and --stack (arch207's note ef56c785 on the issue).
  const TAKES = "It takes --no-seed, --sql-paths, --version, --last, --local, --debug and --help.";
  it.each([
    [["--remote"], "--remote"],
    [[`--remote=${MARKER}`], "--remote"],
    [["--remote", "true"], "--remote, or other words, which aren't shown here"],
    [["--linked"], "--linked"],
    [["--linked=true"], "--linked"],
    [["--db-url", `postgres://postgres:${MARKER}@db.example.com:5432/postgres`], "--db-url, or other words, which aren't shown here"],
    [[`--db-url=postgres://postgres:${MARKER}@db.example.com:5432/postgres`], "--db-url"],
    [["--project-ref", MARKER], "--project-ref, or other words, which aren't shown here"],
    [["--workdir", MARKER], "--workdir, or other words, which aren't shown here"],
    [["--stack", MARKER], "--stack, or other words, which aren't shown here"],
    [["--experimental"], "--experimental"],
    [["--yes"], "--yes"],
    [["--REMOTE"], "--REMOTE"],
    [["--", "--no-seed"], "--"],
    [[`a-word-${MARKER}`], "words other than its flags, which aren't shown here"],
    [["--version", "--remote"], "--remote"],
    [[`--no-seed=${MARKER}`], "--no-seed with a value"],
    [["--no-seed", "--remote", "--workdir=x", "--linked"], "--linked, --remote or --workdir"],
  ])(
    "runs nothing for %j, naming only the flag",
    (args, said) => {
      standIn("checkout/node_modules/.bin/supabase");
      const run = dbReset(args);

      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      expect(run.out).toBe("");
      expect(run.err).toBe(`\`pnpm db:reset\` resets only this checkout's local stack, so it doesn't take ${said}. ${TAKES}\nNothing was run.\n`);
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  // qa47f's finding 3: `-hx` was named "-h", which db:reset takes.
  it(
    "runs nothing for short flags written together, naming only the first, never the rest",
    () => {
      standIn("checkout/node_modules/.bin/supabase");
      const run = dbReset(["-hqzv", "--remote"]);

      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      expect(run.out).toBe("");
      expect(run.err).toBe(`\`pnpm db:reset\` resets only this checkout's local stack, so it doesn't take --remote or -h\u2026 It doesn't take short flags written together; each flag goes on its own. ${TAKES}\nNothing was run.\n`);
      expect(run.err).not.toContain("qzv");
    },
    SLOW,
  );

  it.each([[[]], [["--no-seed"]], [["--sql-paths", "a.sql", "--sql-paths=b.sql"]], [["--version", "20261224000000"]], [["--version=20261224000000"]], [["--last", "2"]], [["--local"]], [["--debug"]], [["--help"]], [["-h"]]])(
    "passes %j on unchanged",
    (args) => {
      standIn("checkout/node_modules/.bin/supabase");
      const run = dbReset(args);
      expect(run.status).toBe(0);
      expect(run.args).toEqual(["db", "reset", ...args]);
    },
    SLOW,
  );

  it(
    "names the settings first, then the flags, in one refusal",
    () => {
      standIn("checkout/node_modules/.bin/supabase");
      writeFileSync(path.join(checkout(), ".env.local"), `SUPABASE_DB_PORT=${MARKER}\n`);
      const run = dbReset(["--linked"]);
      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      const lines = run.err.trimEnd().split("\n");
      expect(lines[0]).toBe(REFUSED);
      expect(lines[1]).toMatch(/^  \.env\.local sets SUPABASE_DB_PORT\./);
      expect(lines.slice(2)).toEqual([`\`pnpm db:reset\` resets only this checkout's local stack, so it doesn't take --linked. ${TAKES}`, "Nothing was run."]);
      expect(run.out + run.err).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "says to run `pnpm install` when the checkout has no CLI, and never runs another one on PATH",
    () => {
      standIn("path-bin/supabase");
      const run = dbReset();
      expect(run.status).toBe(1);
      expect(run.ranCli).toBe(false);
      expect(run.err).toBe("The repository's Supabase CLI isn't installed in this checkout. Run `pnpm install` first.\n");
    },
    SLOW,
  );
});
