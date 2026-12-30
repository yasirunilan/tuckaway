import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// The app run on a computer answers only on that computer (USE-220, threat
// 276). Next.js answers on every network interface unless it is given an
// address. tests/built/local-address.test.ts asks the running app.

const { scripts } = JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> };

/**
 * One `next` command and nothing after it, ending with the address. Next.js
 * takes the last address it is given, so no earlier one counts, and one typed
 * after `pnpm dev` wins for that run. Not `localhost`, which can mean `::1`
 * alone, where http://127.0.0.1:3000 doesn't open. The only step that may come
 * first is the share worker's build, by name: another script could itself
 * answer on the network, as scripts/share-check.mjs does on purpose.
 */
const closed = (command: "dev" | "start") =>
  new RegExp(`^(node scripts/build-share-worker\\.mjs (development|production) && )?next ${command}( [\\w.:-]+)* -H 127\\.0\\.0\\.1$`);

describe.each(["dev", "start"] as const)("pnpm %s", (command) => {
  it("answers only on this computer unless it is told otherwise", () => {
    expect(scripts[command]).toMatch(closed(command));
  });

  it.each([
    `next ${command}`,
    `next ${command} -H 0.0.0.0`,
    `next ${command} -H localhost`,
    `next ${command} -H 127.0.0.1 -H 0.0.0.0`,
    `next ${command} -H 127.0.0.1 -p 3000 --hostname ::`,
    `next ${command} -H 0.0.0.0 & next ${command} -H 127.0.0.1`,
    `next ${command} -H 0.0.0.0 && next ${command} -H 127.0.0.1`,
    `next ${command} -p 3000\nnext ${command} -H 127.0.0.1`,
    `node scripts/build-share-worker.mjs development && next ${command}`,
    `node scripts/build-share-worker.mjs development && next ${command} -H 0.0.0.0`,
    `node scripts/build-share-worker.mjs development && next ${command} -H 0.0.0.0 & next ${command} -H 127.0.0.1`,
    `node scripts/share-check.mjs && next ${command} -H 127.0.0.1`,
  ])("would fail this check as `%s`", (script) => {
    expect(script).not.toMatch(closed(command));
  });
});
