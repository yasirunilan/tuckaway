import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestProject } from "vitest/node";

import { REFUSED } from "../scripts/stack-guard.mjs";
import { ODD_CHARACTERS, oddName, onlyPrintable, type PrintedName } from "./odd-names";

// The first global setup of `pnpm test:db`, `pnpm test:built` and
// `pnpm test:live` (USE-298): stack-guard's check runs before the CLI is
// asked for the stack's status. The checkout is made up, and the CLI is never
// run: node:child_process's execFileSync is a mock, which fails as a stopped
// stack does.

const execFileSync = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({ ...(await original<typeof import("node:child_process")>()), execFileSync }));

const { default: setup } = await import("./db/global-setup");

// In made-up values, which no message may show.
const MARKER = "made-up-marker";
const NOT_RUNNING = "The local Supabase stack is not running. Run `pnpm db:start` first.";

let root: string;
/** A project whose folder is the made-up checkout, not the one vitest runs in. */
const project = () => ({ config: { root } }) as unknown as TestProject;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tuckaway-global-setup-"));
  mkdirSync(path.join(root, "supabase"));
  mkdirSync(path.join(root, "node_modules", ".bin"), { recursive: true });
  writeFileSync(path.join(root, "node_modules", ".bin", "supabase"), "never run\n");
  // The shell this runs in may set names the check refuses: none here.
  for (const name of Object.keys(process.env)) if (/^supabase_/i.test(name) || name === "BUN_OPTIONS") vi.stubEnv(name, undefined);
  execFileSync.mockReset();
  execFileSync.mockImplementation(() => {
    throw new Error("made-up: no stack");
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("the stack's test runs", () => {
  it("ask the checkout's own CLI for the status once, in the checkout, without the names the check leaves out", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", MARKER);
    vi.stubEnv("SUPABASE_ACCESS_TOKEN", MARKER);
    writeFileSync(path.join(root, ".env.local"), `SUPABASE_SECRET_KEY=${MARKER}\nCONTENT_KEY=${MARKER}\n`);

    await expect(setup(project())).rejects.toThrow(NOT_RUNNING);
    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [cli, args, options] = execFileSync.mock.calls[0];
    expect(cli).toBe(path.join(root, "node_modules", ".bin", "supabase"));
    expect(args).toEqual(["status", "-o", "env"]);
    expect(options.cwd).toBe(root);
    expect(options.env.PATH).toBe(process.env.PATH);
    expect(Object.keys(options.env).filter((name) => /^(supabase_|node_env$|bun_env$|node_options$)/i.test(name))).toEqual([]);
  });

  it.each([
    ["a SUPABASE_* name in the checkout's .env.local", { ".env.local": `SUPABASE_DB_PORT=${MARKER}\n` }, {}, ".env.local sets SUPABASE_DB_PORT."],
    ["Docker's name in supabase/.env", { "supabase/.env": `DOCKER_HOST=${MARKER}\n` }, {}, "supabase/.env sets DOCKER_HOST."],
    ["a bunfig.toml in the checkout", { "bunfig.toml": "" }, {}, "bunfig.toml is in this checkout's folder"],
    ["a SUPABASE_* name in the shell", {}, { SUPABASE_PROJECT_ID: MARKER }, "Your shell sets SUPABASE_PROJECT_ID."],
    ["a BUN_OPTIONS in the shell", {}, { BUN_OPTIONS: MARKER }, "Your shell sets BUN_OPTIONS."],
  ])(
    "stop before the status call when there is %s, and run no test",
    async (_, files: Record<string, string>, variables: Record<string, string>, said) => {
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text);
      for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value);

      const failed = await setup(project()).then(
        () => expect.unreachable("the setup went on"),
        (problem: unknown) => problem as Error,
      );
      expect(execFileSync).not.toHaveBeenCalled();
      const lines = failed.message.split("\n");
      expect(lines[0]).toBe(REFUSED);
      expect(failed.message).toContain(said);
      expect(lines.at(-1)).toBe("No test was run.");
      expect(failed.message).not.toContain(MARKER);
    },
  );

  // USE-304: a name that holds a control character or a direction mark is
  // printed in quotes, escaped, and a plain one as it was.
  it.each<[string, PrintedName, PrintedName]>([
    ["only plain characters", { name: ".env.local", printed: ".env.local" }, { name: "SUPABASE_PROJECT_ID", printed: "SUPABASE_PROJECT_ID" }],
    ...ODD_CHARACTERS.map((kind, index): [string, PrintedName, PrintedName] => [kind[0], oddName(index % 2 === 0 ? ".env.local" : "supabase/.env", kind), oddName("SUPABASE_", kind)]),
  ])(
    "stop before the status call for an .env file and a variable in the shell whose names hold %s, and print each name so that nothing in it acts on the terminal",
    async (_, file, variable) => {
      writeFileSync(path.join(root, file.name), `SUPABASE_DB_PORT=${MARKER}\n`);
      vi.stubEnv(variable.name, MARKER);

      const failed = await setup(project()).then(
        () => expect.unreachable("the setup went on"),
        (problem: unknown) => problem as Error,
      );
      expect(execFileSync).not.toHaveBeenCalled();
      expect(failed.message).toBe(
        [
          REFUSED,
          `  ${file.printed} sets SUPABASE_DB_PORT. The Supabase CLI takes every name in this file, so this could point it at another stack, or at another Docker or Podman. Remove it from the file.`,
          `  Your shell sets ${variable.printed}. Unset it, then run this again. The Supabase CLI would take it in place of supabase/config.toml's settings, and this never drops it and carries on: a command meant for another stack would then run on the one this checkout names.`,
          "No test was run.",
        ].join("\n"),
      );
      expect(onlyPrintable(failed.message)).toBe(true);
    },
  );

  it("say to run `pnpm install` when the checkout has no CLI, and run none", async () => {
    rmSync(path.join(root, "node_modules"), { recursive: true });
    await expect(setup(project())).rejects.toThrow("The repository's Supabase CLI isn't installed in this checkout. Run `pnpm install` first.");
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
