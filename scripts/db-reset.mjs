// `pnpm db:reset` (USE-247, threat 291, decision 230): empties the local
// stack's database and applies the migrations, with `supabase db reset`.
//
//   pnpm db:reset [supabase db reset's flags]
//
// Before anything else, it runs scripts/stack-guard.mjs's check: it stops,
// running nothing, while a setting in the checkout's .env files or in the
// shell could point the CLI at another stack, which a reset would empty, as
// one did the shared local stack on 10 December. Then it runs the
// repository's own CLI (USE-146), never one installed some other way, such
// as Homebrew's, with the shell's environment less the names the check
// leaves out.
//
// Node's standard library only, like db-start.mjs.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { checkStack, leftOutLine, REFUSED } from "./stack-guard.mjs";

/**
 * @param {string[]} [argv] supabase db reset's own flags, passed on
 * @param {{ root?: string, env?: { [name: string]: string | undefined }, log?: (line: string) => void, error?: (line: string) => void }} [options]
 * @returns {number}
 */
export function main(argv = process.argv.slice(2), { root = process.cwd(), env = process.env, log = console.log, error = console.error } = {}) {
  const checked = checkStack(root, env);
  if (checked.problems.length > 0) {
    error([REFUSED, ...checked.problems.map((problem) => `  ${problem}`), "Nothing was run."].join("\n"));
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
