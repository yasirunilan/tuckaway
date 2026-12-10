import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const alias = {
  "@": fileURLToPath(new URL("./src", import.meta.url)),
  // `server-only` throws unless the bundler sets the "react-server" condition,
  // which Next.js does and vitest does not. Tests run on the server side only,
  // so they get the package's own empty module.
  "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
};

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        // scripts/: the rules that decide which CI checks a change runs.
        // android/: the example manifest of the Android app (USE-74).
        // tests/*.test.ts: checks of the test set-up itself that need no
        // stack. The folders below tests/ are not theirs: tests/db and
        // tests/built belong to the projects further down, and
        // tests/stack-runner-check is run only by tests/stack-runner.test.ts.
        // Setting `exclude` replaces vitest's own list, so that list is kept.
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "scripts/**/*.test.ts", "android/*.test.ts", "tests/*.test.ts"],
          exclude: [...configDefaults.exclude, "src/**/*.page.test.ts"],
          environment: "node",
          // A made-up content main key (USE-134) for every file.
          setupFiles: ["tests/next-globals.ts", "tests/content-key-setup.ts"],
        },
      },
      {
        resolve: { alias },
        test: {
          // A simulated page: focus, presses, typing and live regions in one
          // component (USE-35). docs/ARCHITECTURE.md, "How behaviour is tested".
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
        },
      },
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
    ],
  },
});
