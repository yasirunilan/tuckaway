# Contributing

Tuckaway is at an early stage and is developed by its author. Bug reports and ideas are welcome as issues.

## Code contributions

Outside pull requests are not accepted yet.

The project is licensed under AGPL-3.0, and the author intends to keep the option of offering it under other terms later. That requires every contributor to sign a contributor agreement. The agreement has not been written yet. Pull requests will open once it is in place.

## Security problems

Do not report these as issues. Follow [SECURITY.md](SECURITY.md).

## Working on the code

Setup is described in the [README](README.md). Before you push:

```sh
pnpm check     # lint, type check, unit and page tests
pnpm test:db   # cross-account isolation tests; needs `pnpm db:start`
pnpm build && pnpm test:built   # security headers on every reply of the built app, and its pages in Chrome; needs `pnpm db:start` and Chrome
```

`pnpm check` compares the word cutter's `versions.txt` with `origin/main`, as CI's secret scan job does with a pull request's base, so run `git fetch origin main` first ([README, "Checks"](README.md#checks)).

About once a week, Supabase CLI 3 suggests switching `supabase/config.toml` to its experimental local stack, and asks coding agents to offer that switch. Don't take it or offer it: CI and the tests rely on the fixed ports in `config.toml`.

**Page tests.** A file named `*.page.test.ts` runs on a simulated page (happy-dom), where a test can mount a component, press and type as a person does, and see where focus is. `docs/ARCHITECTURE.md`, "How behaviour is tested", says what belongs there and what stays a check by hand. `tests/page-setup.ts` prepares each file:

- It unmounts what a test drew.
- It refuses the network: `fetch`, `XMLHttpRequest` and `WebSocket` throw, and a test that reached them fails. Each test passes its own fetch with `vi.stubGlobal("fetch", …)`, and the refusing stubs are put back after every test.
- It lets Testing Library move fake timers. A test with `vi.useFakeTimers()` also passes `advanceTimers: vi.advanceTimersByTime` to `userEvent.setup`.

Assert the cause, not only `document.activeElement`. happy-dom does not move focus off a control that becomes disabled, so a test of a busy button also checks that the focused button is the same element and has no `disabled` attribute. Module state, such as `src/lib/items/opened.ts`, lasts for the whole file: reset it before each test.

Several test runs can share one local stack. Every database and built-app test file holds a lock on the stack while it runs. Most hold it shared and run beside other runs' files. The files in `tests/db/stack-alone.json` hold it alone: they claim from the job or clean-up queue, take the queue's claim lock, change the AI-credit record or time requests, and `pnpm lint` fails if a test file outside the list claims, takes the claim lock or changes that record. A file that has to wait prints "waiting for another test run on this stack", and `pg_stat_activity` names each file that holds the lock or waits for it, as in `tuckaway-tests-stack-lock exclusive db/queue`. When a file that runs alone starts, it sets aside the queued and running work of test accounts (addresses ending `@example.test`) left by runs that stopped, and it stops if any other account has work running or due within a day; the run's later files that run alone are then skipped, without waiting. Every run keeps one object, `tuckaway-tests-keep.png`, at the top of the stack's `items` bucket, and no test deletes it: the local Storage service removes the folders that a delete leaves empty, so without it one run's last delete could remove the bucket's folder while another run uploads. The app's own worker, started by a dev server after a save or by `pnpm worker:run`, does not hold the lock, so running it on the same stack can still fail tests that claim.

Rules that every change must keep:

1. **Every new table has a non-null `user_id` and row-level security.** The catalog tests fail otherwise.
2. **Every new table or file path gets cross-account tests** in `tests/db/`.
3. **No provider-specific AI code outside `src/lib/ai/`.**
4. **No secrets, personal data or item content in the repository or in logs.**
5. **This is an independent implementation.** Do not copy code, text or assets from other bookmarking or read-later products.

## Merging

A pull request is merged only when its branch contains the current main, that is when `gh api repos/yasirunilan/tuckaway/compare/main...<head sha> --jq .behind_by` prints `0`. If it prints more, merge main into the branch, without force-pushing (for a Dependabot pull request, comment `@dependabot rebase`), and wait for CI to pass again. The files CI checked are then the files that land on main, so a push to main runs only the secret scan. If a branch that did not contain main is merged, the push to main runs every check.

One kind of pull request may be merged without the current main: one that changes only tests or documents, once CI is green at its head and it has no conflict with main. That means only files in `tests/`, files named `*.test.ts` or `*.test.tsx`, Markdown files and `docs/`, and nothing in `.github/`, `scripts/` or `supabase/`. With any other file in it, the pull request takes in the current main first, as above. After such a merge, CI runs every check on main, the database and built-app tests included, and a later merge doesn't cancel that run. Nothing else is merged until it is green. If it is red, nothing is merged except what puts main right.

## Dependency updates

Dependabot opens pull requests every week: one grouped pull request for minor and patch npm updates, one for each major npm update, and one for each GitHub Actions update. It does not offer major updates of `@types/node`, which follows the Node version in `.nvmrc` and moves with it. Nor does it update the Node.js that pnpm downloads for the scripts (`engines.runtime` in `package.json`, pinned in `pnpm-lock.yaml`): to take a newer release, raise the version there and run `pnpm install`. A Node.js major moves `.nvmrc`, `engines.node`, `engines.runtime` and `@types/node` together; `tests/tool-versions.test.ts` fails until they agree. Keep the runtime out of `devEngines`: npm stops every command in the checkout, `npx` included, when the shell's Node.js does not match a `devEngines` entry. A minor or patch release of the Supabase CLI, the `supabase` devDependency, comes in the grouped pull request like any other. CI installs the version that `pnpm-lock.yaml` pins for it, so the update needs no other change, and CI's database tests run on the local services that the new CLI starts. Of the lockfile's integrity entries, CI checks only the one for the `supabase` package, a small launcher, not the one for the `@supabase/cli-<platform>` package that holds the program. The team reviews open dependency pull requests once a week. The owner decides only when an update needs a choice (decision 97). A grouped minor and patch update is merged when CI passes on a branch that contains current main. A major update gets a Linear issue and goes through the developer and QA like any other change, in one pull request that may cover several updates; the Dependabot pull requests it replaces are then closed with a one-line reason.

## What CI runs

Each run does only what its change needs, which saved GitHub Actions minutes while the repository was private. Each run's summary page says which checks ran and why. `gh pr checks` and the run page show it by name: the code checks run in a job named `Code checks`, the built-app tests in four jobs, `Built-app tests (1 of 4)` to `Built-app tests (4 of 4)`, the database tests in two, `Database tests (1 of 2)` and `Database tests (2 of 2)`, and a job that did not run shows as skipped. GitHub's code scanning is a workflow of its own and not part of the list below: it runs on every pull request into main and on every push to main, whatever changed.

- **Every run:** the secret scan, over the full history, and in the same job the check that no version line of the word cutter's `versions.txt` changes, against the pull request's base or, for a push, main before it.
- **A pull request that changes only documentation that no test reads:** nothing else. That is Markdown other than `README.md`, `CONTRIBUTING.md`, `SECURITY.md` and what is in `docs/`, and `.github/ISSUE_TEMPLATE/`, but not a file that lint or the type check reads (`.ts`, `.tsx`, `.js`, `.mjs` and the like), and not anything in the places listed below.
- **A pull request that changes `README.md`, `CONTRIBUTING.md`, `SECURITY.md` or anything in `docs/`, pictures included:** lint, type check, unit and page tests, build, and `pnpm test:db` against a local Supabase, because some of these tests read those documents. `pnpm test:built` doesn't, so it doesn't run for them (USE-292).
- **Any other pull request:** lint, type check, unit and page tests, and build. Also `pnpm test:db` and `pnpm test:built`, against a local Supabase, when it changes anything they depend on:
  - `src/`, `supabase/`, `tests/`, `scripts/` and `public/`;
  - `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc` and `.nvmrc`;
  - the Next.js, TypeScript and Vitest configuration, and what else Next.js reads at the root: Babel, PostCSS and browserslist configuration, and `.env` files;
  - `.github/workflows/` and `.github/actions/`.
- **A pull request while main or its branch has any symlink:** every check runs. A symlink can lead to any file, through another link or out of the checkout and back in, so the plan does not work out where one leads. The repository has none today.
- **A push to main:** the secret scan only, when the files on main are those of the merged pull request's branch. Otherwise every check runs.
- **When the changed files cannot be worked out, or the plan takes more than 3 minutes:** every check runs.

The built-app tests don't run for a change in `docs/`, so keep anything that the app itself needs out of `docs/`.

The rules are in `scripts/ci-plan.mjs`, and `scripts/ci-plan.test.ts` tests each case. When the database or built-app tests start to depend on a file outside these places, add it to both. For documents, `tests/documents.test.ts` fails when a test names one that its change wouldn't run, and says what to add; the comment at its top says what it can't see. A pull request is planned with main's copy of the script, run on its own from a temporary folder. So a change to the rules applies from the next pull request on, and the script may import nothing but Node's own modules; its tests run a copy the same way.

Renaming the repository needs no change to the plan, which asks GitHub under the name each run is given. A push whose run was already under way at the rename asks under the old name. GitHub answers with a redirect, which the plan does not follow, so that push runs every check. This is safe, but it costs minutes. After a rename, update the repository name in the merge rule above and in step 7 of the team skill (`.claude/skills/team/SKILL.md`), the only two places that name it.

Before it starts anything else, each job that starts a local Supabase (the four `Built-app tests` jobs and the two `Database tests` jobs) reserves the local stack's ports (54320 to 54329), so that no connection or test server takes one while the stack starts in the background. If you give a port in `supabase/config.toml` a number outside that range but inside the one Linux hands out (32768 to 60999), the plan tests fail until the workflow reserves it too.

### The jobs and their time limits

Every job runs on GitHub's standard Linux runner, which costs nothing for a public repository. The other jobs that a run needs start together when `Secret scan` ends, and none of them waits for another. GitHub's free plan runs at most 20 of an account's jobs at a time. A run with every check has seven at once, and GitHub's code scanning adds two. When several pull requests run together, the jobs beyond 20 queue, and each starts when another one ends.

- **`Secret scan`**, on every run, with a limit of 10 minutes. It works out which checks the change needs, scans the full history with gitleaks, and checks the word cutter's `versions.txt`. Working out the plan stops after 3 minutes, and then every check runs; the job's limit leaves the scan its time after that. The job usually takes under a minute.
- **`Code checks`**, on every run that does more than the secret scan, with a limit of 20 minutes. It runs lint, the type check and the unit and page tests, and builds the app when the built-app tests don't run. On 26 December 2026 these took 4 to 6 minutes, and the build under one more. The job usually takes about 5 minutes: from 4:16 to 5:44 in this split's five runs of 26 December 2026 (51919925607, 51922821301, 51924703553, 51930111021 and 51933331524).
- **`Built-app tests (1 of 4)`** to **`Built-app tests (4 of 4)`**, when the plan asks for the built-app tests, with a limit of 40 minutes each. Each starts a local Supabase in the background, checks that it answers only on the runner, builds the app against it and runs its part of `pnpm test:built` (`--shard=1/4` to `--shard=4/4`). The jobs usually take about 13 minutes: from 12:00 to 13:06 in this split's first run (52729473104, 30 December 2026), and 1.5 to 2 minutes of that were before the first file started. In two jobs, the built-app tests took 16 to 27 minutes in that day's runs, about twice as long as the database tests, and every pull request waited for them (USE-414).
- **`Database tests (1 of 2)`** and **`Database tests (2 of 2)`**, beside the jobs above, whenever the built-app tests run and also for a change to the documents that tests read, with a limit of 40 minutes each. Each starts a local Supabase of its own, checks that it answers only on the runner, and runs its part of `pnpm test:db` (`--shard=1/2` and `--shard=2/2`). The jobs took 8:41 and 7:17 in this split's first run (52851608982, 30 December 2026), and 1 to 1.5 minutes of that were before the first file started. In one job, the database tests took 11 to 18 minutes on 30 December 2026, and were the last to end once the built-app tests ran in four parts (USE-418).
- **`Analyze (javascript-typescript)`** and **`Analyze (actions)`**, on every pull request into main, on every push to main and once a week, with a limit of 20 minutes. They are GitHub's code scanning, in a workflow of its own (`.github/workflows/codeql.yml`), and don't wait for `Secret scan`. What they find shows as `Code scanning results / CodeQL`. They leave out the tests, by the list in `.github/codeql/codeql-config.yml`; `tests/code-scan-files.test.ts` says when a line has to be added or removed.

The aim is a usual time under 40% of each job's limit, for two reasons. A slow runner, and the tests added in the weeks after, still fit inside it. And a hung test still stops the run, so it holds a pull request for under an hour: at most 10 minutes of the secret scan, then at most 45 of the longest job. The database tests have jobs of their own because, in one job with the other checks, they took it to more than its 20-minute limit, and runs were cancelled with no test failed (USE-294), and two of them so that a pull request has its results sooner (USE-418). The built-app tests have jobs of their own because, in one job with the code checks, they took it past 60% of its 45 minutes (USE-345), and four of them so that a pull request has its results sooner (USE-414); the next two sections say how the jobs share the files. A fifth part of the built-app tests would be one more job with the same steps, the jobs renamed and their parts numbered `1/5` to `5/5` in `BUILT_PART`, one more file in `builtFirst`, and the jobs, parts and files that `scripts/ci-plan.test.ts`, `scripts/db-ports.test.ts` and `tests/built-shards.test.ts` expect. When a job's usual time passes 60% of its limit, raise the limit or split the job. Keep every limit at 45 minutes or less; `scripts/ci-plan.test.ts` fails on a job with no limit or a longer one.

### How the built-app tests are split

Each built-app job works out the same split for itself, and runs its own part. `vitest.config.mts` hands vitest the split in `tests/built-shards.mjs` for `--shard`: each file goes, slowest first, to the part with the fewest seconds so far, by the times in `tests/built-times.mjs`. Files of the same time go by name, so every job splits them alike, whatever order its vitest lists them in. Each job starts with its own file in `builtFirst`, in the same file: job 1 with `page-change.test.ts`, job 2 with `page-policy.test.ts`, job 3 with `beside-line.test.ts` and job 4 with `section-labels.test.ts`. Each job then runs the rest of its part slowest first, by the same times. A job's first file meets a runner whose local stack has only just started, and a check timed in milliseconds can miss then. Left to itself, with no record of earlier runs, vitest would run the largest file first. That put `frame-touch.test.ts`, which times a tap in milliseconds, first in its job, and the tap took 65.7 ms of its 50 (run 51922821301). In one job it had always run after `page-change.test.ts`. The files in `builtFirst` start the built app and Chrome and have no limit under a second on real time: `page-change.test.ts` holds each change still while it reads it, `page-policy.test.ts` waits for each page and for a late violation, seconds each, and times nothing, and `beside-line.test.ts` and `section-labels.test.ts` open pages, wait until each stands still and measure it. Each job's log lists its part's files in the order they run, and says when each one starts. A file with no entry counts as the average of the files that have one, about 37 seconds, and still runs in exactly one part. An entry for a file that no longer exists changes nothing in the split. Splitting by file size instead gave the parts 654 and 467 seconds of tests in run 51919925607, because a file's size says little about its time.

- **When you add a built-app test file that takes more than about a minute,** add its time to `tests/built-times.mjs`. Take it from the line vitest prints for the file in a built-app job's log, `✓ built tests/built/<name>.test.ts (<n> tests) <ms>ms`, in whole seconds. A shorter file needs no entry.
- **When you delete or rename a built-app test file,** take its entry out too. `tests/built-shards.test.ts` fails while the table names a file that doesn't exist.
- **When you change one of the files in `builtFirst`,** keep it free of limits under a second on real time: no elapsed-time check, and no real timer that must fire inside a set window. If one needs such a limit, put another file that has none in its place in `builtFirst`, and in the list of each job's first file in `tests/built-shards.test.ts`, which fails until both agree. A file there must start the built app and Chrome.
- **When a built-app job's usual time nears 40% of its limit, or the four jobs' times differ by more than about two minutes,** bring every entry up to date from the four built-app job logs of one green run.

### How the database tests are split

The two database jobs share their files in the same way, by the times in `tests/db-times.mjs`. Job 1 starts with `delete-account.test.ts` and job 2 with `account-bounds.test.ts`, the files in `databaseFirst` there, which have no limit under a second on real time. `sign-up.test.ts` compares the times of two answers to within 250 ms, so it runs later. Without these times the split would give each job about the same number of files: 330 and 446 seconds of tests, by the times of run 52794581845.

A database test file may run after any of the others, or first on a new stack: which files share a stack, and in which order, changes with the recorded times. So each file makes the accounts and rows it needs, and doesn't count on what another left.

- **When you add a database test file that takes more than about 20 seconds,** add its time to `tests/db-times.mjs`, from the line vitest prints for it in a database job's log, `✓ db tests/db/<name>.test.ts (<n> tests) <ms>ms`, in whole seconds. A shorter file needs no entry: it counts as the average of the others, about 9 seconds.
- **When you delete or rename a database test file,** take its entry out too. `tests/built-shards.test.ts` fails while the table names a file that doesn't exist.
- **When you change one of the files in `databaseFirst`,** keep it free of limits under a second on real time, or put another file in its place there and in `tests/built-shards.test.ts`.
- **When a database job's usual time nears 40% of its limit, or the two jobs' times differ by more than about two minutes,** bring every entry up to date from the two database job logs of one green run.
