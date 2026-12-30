import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import { runOrder, splitFiles, weighFiles } from "./tests/built-shards.mjs";
import { builtFirst, builtSeconds } from "./tests/built-times.mjs";
import { databaseFirst, databaseSeconds } from "./tests/db-times.mjs";
import { FAR_ZONES, farZoneTests, literalGlob } from "./tests/far-zones.mjs";

const alias = {
  "@": fileURLToPath(new URL("./src", import.meta.url)),
  // `server-only` throws unless the bundler sets the "react-server" condition,
  // which Next.js does and vitest does not. Tests run on the server side only,
  // so they get the package's own empty module.
  "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
};

// What a unit or page test may take, in every time zone it runs in. Vitest's
// own 5 s was too close to real work: on a busy machine at the lowest
// priority, tests that take under a second otherwise took over 3 s, and some
// over 5 (USE-234). This limit is there to stop a test that hangs, not to
// time the code. A test that is there to catch slow code says so itself, with
// a bound it checks or a limit of its own. The hook limit stays vitest's 10 s.
const TEST_LIMIT_MS = 30_000;

// scripts/: the rules that decide which CI checks a change runs.
// android/: the example manifest of the Android app (USE-74).
// tests/*.test.ts: checks of the test set-up itself that need no
// stack. The folders below tests/ are not theirs: tests/db,
// tests/built, tests/live and tests/live-describe belong to the
// projects further down, and tests/stack-runner-check is run only by
// tests/stack-runner.test.ts.
// Setting `exclude` replaces vitest's own list, so that list is kept.
const unit = {
  name: "unit",
  include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "android/*.test.ts", "tests/*.test.ts"],
  exclude: [...configDefaults.exclude, "src/**/*.page.test.ts"],
  environment: "node",
  // A made-up content main key (USE-134) for every file.
  setupFiles: ["tests/next-globals.ts", "tests/content-key-setup.ts"],
  testTimeout: TEST_LIMIT_MS,
};

// A simulated page: focus, presses, typing and live regions in one
// component (USE-35). docs/ARCHITECTURE.md, "How behaviour is tested".
const page = {
  name: "page",
  include: ["src/**/*.page.test.ts"],
  environment: "happy-dom",
  environmentOptions: {
    happyDOM: {
      url: "http://tuckaway.test/",
      // Nothing in a test page runs, loads or navigates by itself.
      // Components are mounted through React, which never inserts markup.
      settings: {
        disableJavaScriptEvaluation: true,
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
        disableIframePageLoading: true,
        navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true },
      },
    },
  },
  setupFiles: ["tests/page-setup.ts"],
  testTimeout: TEST_LIMIT_MS,
};

const root = fileURLToPath(new URL(".", import.meta.url));

// The files CI runs in parts: their recorded times, and those that open a part.
const seconds = { ...builtSeconds, ...databaseSeconds };
const openers = [...builtFirst, ...databaseFirst];

/**
 * Vitest's own order, and for `--shard=<index>/<count>` a split by each
 * file's recorded time (tests/built-shards.mjs), which CI's jobs for the
 * built-app tests (USE-345) and the database tests (USE-418) use, with each
 * part opened by its own file (tests/built-times.mjs, tests/db-times.mjs) and
 * the rest run slowest first. No other run names a part, so this changes
 * nothing else.
 */
export class TimeShards extends BaseSequencer {
  async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    const ids = files.map((spec) => path.relative(root, spec.moduleId));
    const kept = new Set(splitFiles(weighFiles(ids, seconds), index, count, openers));
    return files.filter((spec) => kept.has(path.relative(root, spec.moduleId)));
  }

  // A part opens with the file named for it and runs the rest slowest
  // first, so that no file with a limit under a second on real time meets a
  // runner whose stack has only just started. With no record of earlier runs,
  // vitest would run the largest first: that put frame-touch.test.ts first
  // in its job, and a tap it times took 65.7 ms of its 50 (run 51922821301).
  // In one job it had always run after page-change.test.ts.
  async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    if (!this.ctx.config.shard) return sorted;
    // vitest runs one project's files after another's, in that order.
    const projects: TestSpecification[][] = [];
    for (const spec of sorted) {
      const last = projects.at(-1);
      if (last?.[0]?.project === spec.project) last.push(spec);
      else projects.push([spec]);
    }
    const ordered = projects.flatMap((specs) => {
      const byName = new Map(specs.map((spec) => [path.relative(root, spec.moduleId), spec]));
      return runOrder(weighFiles([...byName.keys()], seconds), openers).flatMap((name) => byName.get(name) ?? []);
    });
    // The job's log then shows each file's place, and tests/stack-runner.ts
    // when each starts. Straight to stdout, so every reporter shows it.
    const { index, count } = this.ctx.config.shard;
    process.stdout.write(
      `Part ${index} of ${count} runs ${ordered.length} files in this order, the file that opens it and then the rest slowest first, by their recorded times:\n` +
        ordered.map((spec, at) => `  ${at + 1}. ${path.relative(root, spec.moduleId)}\n`).join(""),
    );
    return ordered;
  }
}

export default defineConfig({
  resolve: { alias },
  test: {
    sequence: { sequencer: TimeShards },
    projects: [
      { resolve: { alias }, test: unit },
      { resolve: { alias }, test: page },
      // The unit and page tests that draw or check a date, again at UTC−12
      // and at UTC+14, so that none passes only in the machine's own zone
      // (USE-231). tests/far-zones.mjs picks them, and `pnpm test` runs these.
      ...FAR_ZONES.flatMap((zone) =>
        [unit, page].map((project) => ({
          resolve: { alias },
          test: { ...project, name: `${project.name}-${zone.name}`, include: farZoneTests(root, project).map(literalGlob), env: { TZ: zone.timeZone } },
        })),
      ),
      {
        resolve: { alias },
        test: {
          // Runs against the local Supabase stack: `pnpm db:start` first.
          name: "db",
          include: ["tests/db/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/db/global-setup.ts"],
          // Holds the lock on the stack for each file, shared or alone
          // (tests/db/stack-lock.ts), so test runs that share a stack keep
          // out of each other's queues.
          setupFiles: ["tests/next-globals.ts", "tests/content-key-setup.ts", "tests/stack-setup.ts"],
          // Vitest's own runner, which also skips the files that run alone
          // once one of them stopped for other accounts' work.
          runner: "tests/stack-runner.ts",
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
          // The endpoints' tests send far more requests in a minute than a
          // person does, so each account's request limits (USE-116) are set
          // out of their way here. tests/db/request-limits.test.ts sets its
          // own, low, limits and tests them, and tests/db/image-route.test.ts
          // its own image limit.
          env: {
            REQUEST_LIMIT_SEARCH: "9999999/9999999",
            REQUEST_LIMIT_EXPORT: "9999999/9999999",
            REQUEST_LIMIT_ITEM: "9999999/9999999",
            REQUEST_LIMIT_CAPTURE: "9999999/9999999",
            REQUEST_LIMIT_IMAGE: "9999999/9999999",
            REQUEST_LIMIT_STATUS: "9999999/9999999",
          },
        },
      },
      {
        resolve: { alias },
        test: {
          // Runs against the built app and the local Supabase stack:
          // `pnpm build` and `pnpm db:start` first.
          name: "built",
          include: ["tests/built/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/db/global-setup.ts", "tests/built/global-setup.ts"],
          setupFiles: ["tests/next-globals.ts", "tests/content-key-setup.ts", "tests/stack-setup.ts"],
          runner: "tests/stack-runner.ts",
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        resolve: { alias },
        test: {
          // Checks with a real AI model, run by hand once the owner approves
          // their spend (`pnpm test:live`, USE-42). No other script names
          // this project, so `pnpm check`, `pnpm test:db` and
          // `pnpm test:built` never make a live call. Needs a private local
          // Supabase stack: `pnpm db:start` first.
          name: "live",
          include: ["tests/live/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/db/global-setup.ts"],
          setupFiles: ["tests/next-globals.ts", "tests/content-key-setup.ts", "tests/stack-setup.ts"],
          runner: "tests/stack-runner.ts",
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
      {
        resolve: { alias },
        test: {
          // The live check of descriptions (`pnpm test:live:describe`,
          // USE-65): the describe model on a fixed set of made-up items, run
          // by hand once the owner approves its spend. No other script names
          // this project. It needs no stack, so it has no global setup and no
          // stack runner. Its free parts run in the unit project, as
          // tests/live-describe-*.test.ts.
          name: "live-describe",
          include: ["tests/live-describe/**/*.test.ts"],
          environment: "node",
          setupFiles: ["tests/next-globals.ts", "tests/content-key-setup.ts"],
          // 29 calls, one at a time, each with its own deadline of a minute.
          testTimeout: 900_000,
        },
      },
    ],
  },
});
