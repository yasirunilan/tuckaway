// `pnpm db:stop` (USE-298, threat 291, decision 230): stops this checkout's
// local stack, with `supabase stop`.
//
//   pnpm db:stop [--no-backup] [--debug]
//
// Before anything else, it runs scripts/stack-guard.mjs's check, as
// `pnpm db:start` does: it stops, running nothing, while a setting in the
// checkout's .env files or in the shell could point the CLI at another
// stack, which it would stop, or delete with `--no-backup`. It stops only
// this checkout's stack, so it takes only STOP_FLAGS and refuses every other
// word: CLI 3.7.0's `supabase stop` also takes `--project-id` and `--all`,
// and every command takes `--workdir`, each of which can stop another
// checkout's stack, the agents' shared one included. Then it runs the
// repository's own CLI (USE-146), with the shell's environment less the
// names the check leaves out.
//
// Node's standard library only, like db-start.mjs.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { checkStack, flagLine, leftOutLine, refusal, untakenWords } from "./stack-guard.mjs";

/**
 * The flags `pnpm db:stop` passes on, none of which takes a value. Review it
 * with every CLI upgrade.
 */
export const STOP_FLAGS = Object.freeze({ "--no-backup": false, "--debug": false, "--help": false, "-h": false });

/**
 * @param {string[]} [argv] the flags passed on, from STOP_FLAGS
 * @param {{ root?: string, env?: { [name: string]: string | undefined }, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(argv = process.argv.slice(2), { root = process.cwd(), env = process.env, log = console.log, error = console.error } = {}) {
  const checked = checkStack(root, env);
  const refused = refusal(checked.problems, flagLine("`pnpm db:stop` stops only this checkout's local stack", untakenWords(argv, STOP_FLAGS), ["--no-backup", "--debug", "--help"]));
  if (refused !== null) {
    error(refused);
    return 1;
  }
  const cli = path.join(root, "node_modules", ".bin", "supabase");
  if (!existsSync(cli)) {
    error("The repository's Supabase CLI isn't installed in this checkout. Run `pnpm install` first.");
    return 1;
  }
  if (checked.removed.length > 0) log(leftOutLine(checked.removed));
  const stopped = spawnSync(cli, ["stop", ...argv], { cwd: root, stdio: "inherit", env: checked.env });
  if (stopped.error) {
    error(`The Supabase CLI didn't run (${stopped.error.message}). Run \`pnpm install\` first.`);
    return 1;
  }
  return stopped.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
