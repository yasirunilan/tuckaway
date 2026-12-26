// `pnpm db:reset` (USE-247, threat 291, decision 230): empties the local
// stack's database and applies the migrations, with `supabase db reset`.
//
//   pnpm db:reset [--no-seed] [--sql-paths <path>]... [--version <version>] [--last <n>] [--local] [--debug]
//
// Before anything else, it runs scripts/stack-guard.mjs's check: it stops,
// running nothing, while a setting in the checkout's .env files or in the
// shell could point the CLI at another stack, which a reset would empty, as
// one did the shared local stack on 10 December. It resets only this
// checkout's local stack, so it takes only RESET_FLAGS and refuses every
// other word (USE-298): CLI 3.7.0's `db reset` goes to a hosted database
// with `--remote` in any form, `--linked`, `--db-url` or `--project-ref`, and
// to another stack with `--workdir` or `--stack`. Then it runs the
// repository's own CLI (USE-146), never one installed some other way, such
// as Homebrew's, with the shell's environment less the names the check
// leaves out.
//
// Node's standard library only, like db-start.mjs.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { checkStack, flagLine, leftOutLine, refusal, untakenWords } from "./stack-guard.mjs";

/**
 * The flags `pnpm db:reset` passes on, and whether each takes a value: `db
 * reset`'s own, in CLI 3.7.0, and `--local`, which is the default anyway,
 * `--debug` and `--help`. Review it with every CLI upgrade.
 */
export const RESET_FLAGS = Object.freeze({
  "--no-seed": false,
  "--sql-paths": true,
  "--version": true,
  "--last": true,
  "--local": false,
  "--debug": false,
  "--help": false,
  "-h": false,
});

/**
 * @param {string[]} [argv] the flags passed on, from RESET_FLAGS
 * @param {{ root?: string, env?: { [name: string]: string | undefined }, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(argv = process.argv.slice(2), { root = process.cwd(), env = process.env, log = console.log, error = console.error } = {}) {
  const checked = checkStack(root, env);
  const refused = refusal(
    checked.problems,
    flagLine("`pnpm db:reset` resets only this checkout's local stack", untakenWords(argv, RESET_FLAGS), ["--no-seed", "--sql-paths", "--version", "--last", "--local", "--debug", "--help"]),
  );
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
  const reset = spawnSync(cli, ["db", "reset", ...argv], { cwd: root, stdio: "inherit", env: checked.env });
  if (reset.error) {
    error(`The Supabase CLI didn't run (${reset.error.message}). Run \`pnpm install\` first.`);
    return 1;
  }
  return reset.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
