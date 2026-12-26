import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import { type Chrome, findChrome, launchChrome } from "./chrome";

// launchChrome's second start (USE-340), with the installed Chrome and the
// built tests' own time limits. CHROME_PATH names a launcher that starts the
// real Chrome every time, but at every other start hands it a pipe that no
// one writes to, and keeps the real one open beside it: that Chrome starts,
// helpers and all, and never hears Browser.getVersion, as CI's Chrome hung
// twice on 26 December 2026. While it waits, the test notes every process
// under it. One launch is in a hook and one in a case, each with the
// project's own limit (60 and 30 seconds), and each must leave none of those
// processes and none of that profile, say so in one line, and give a Chrome
// that works. Needs Google Chrome or Chromium (README, "Checks"); the built
// app and the stack aren't used.

const LIMIT_S = 15;

let folder = "";
let log = "";
let caseChrome: Chrome | undefined;
const saved = process.env.CHROME_PATH;
// Every line written with console.warn, still written: not a spy, whose calls vitest clears before each case.
const warned: string[] = [];
const warn = console.warn;

type Watched = { chrome: Chrome; hung: { pid: number; profile: string }; seen: Set<number> };
let fromHook: Watched;

beforeAll(async () => {
  const real = findChrome();
  folder = mkdtempSync(path.join(tmpdir(), "tuckaway-start-built-"));
  log = path.join(folder, "starts");
  const launcher = path.join(folder, "chrome");
  // Odd starts: Chrome's commands come on a FIFO no one writes to, its
  // answers go nowhere, and the driver's pipe stays open on descriptors 5 and
  // 6, so the driver hears neither an answer nor an end.
  writeFileSync(
    launcher,
    `#!/bin/sh
[ "$1" = --warm ] && exit 0
for one in "$@"; do case "$one" in --user-data-dir=*) dir=\${one#--user-data-dir=};; esac; done
echo "$$ $dir" >> '${log}'
if [ $(( $(wc -l < '${log}') % 2 )) -eq 1 ]; then
  mkfifo "$dir/quiet"
  exec '${real}' "$@" 5<&3 6>&4 3<>"$dir/quiet" 4>/dev/null
fi
exec '${real}' "$@"
`,
    { mode: 0o755 },
  );
  // Run once here: macOS checks a newly written program the first time it runs (USE-200).
  spawnSync(launcher, ["--warm"], { timeout: 15_000 });
  process.env.CHROME_PATH = launcher;
  console.warn = (...args: unknown[]) => {
    warned.push(args.join(" "));
    warn(...args);
  };
  fromHook = await watchedLaunch();
});

afterEach(async () => {
  await caseChrome?.close();
  caseChrome = undefined;
});

afterAll(async () => {
  await fromHook?.chrome.close();
  console.warn = warn;
  if (saved === undefined) delete process.env.CHROME_PATH;
  else process.env.CHROME_PATH = saved;
  if (folder) rmSync(folder, { recursive: true, force: true });
});

const starts = () =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ pid: Number(line.split(" ")[0]), profile: line.slice(line.indexOf(" ") + 1) }));

/** Every process under `root`, `root` itself included. */
function tree(root: number): number[] {
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5_000 }).stdout;
  const children = new Map<number, number[]>();
  for (const line of listed.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found = [root];
  for (let at = 0; at < found.length; at++) found.push(...(children.get(found[at]) ?? []));
  return found;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Launches Chrome, noting every process under the start that hangs while it waits. */
async function watchedLaunch(): Promise<Watched> {
  const before = existsSync(log) ? starts().length : 0;
  let done = false;
  const launched = launchChrome().finally(() => (done = true));
  const seen = new Set<number>();
  let hung: { pid: number; profile: string } | undefined;
  while (!done) {
    hung ??= existsSync(log) ? starts()[before] : undefined;
    // Only while the hung start is the newest: from the next start on, its processes are gone.
    if (hung && starts().length === before + 1) for (const pid of tree(hung.pid)) seen.add(pid);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const chrome = await launched;
  if (!hung) throw new Error("The launcher wrote down no start.");
  return { chrome, hung, seen };
}

/** What every launch here must show: one retry, said once, nothing of the hung start left, and a Chrome that works. */
async function expectRetried({ chrome, hung, seen }: Watched, count: number) {
  // Chrome itself and at least one helper were running while it hung.
  expect(seen.size).toBeGreaterThan(1);
  expect([...seen].filter(alive)).toEqual([]);
  expect(existsSync(hung.profile)).toBe(false);
  const tab = await chrome.newTab();
  expect(await tab.run("6 * 7")).toBe(42);
  const lines = warned.filter((line) => line.includes("gave no answer"));
  expect(lines).toHaveLength(count);
  expect(lines[count - 1]).toBe(`tests/built/chrome-start.test.ts: Chrome gave no answer within ${LIMIT_S} seconds of its start, so it was stopped; starting it once more, with a new profile.`);
}

it("starts Chrome once more within a hook's limit, when its first start gave no answer", async () => {
  await expectRetried(fromHook, 1);
});

it("starts Chrome once more within a case's own limit, when its first start gave no answer", async () => {
  const watched = await watchedLaunch();
  caseChrome = watched.chrome;
  await expectRetried(watched, 2);
});
