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

`pnpm check` compares the word cutter's `versions.txt` with `origin/main`, as CI's secret scan job does with a pull request's base, so run `git fetch origin main` first (README, "Checks").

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

A pull request is merged only when its branch contains the current main, that is when `gh api repos/yasirunilan/tuckaway/compare/main...<head sha> --jq .behind_by` prints `0`. If it prints more, merge main into the branch, without force-pushing (for a Dependabot pull request, comment `@dependabot rebase`), and wait for CI to pass again. The files CI checked are then the files that land on main, so a push to main runs only the secret scan. If a branch that did not contain main is merged anyway, the push to main runs every check.

## Dependency updates

Dependabot opens pull requests every week: one grouped pull request for minor and patch npm updates, one for each major npm update, and one for each GitHub Actions update. It does not offer major updates of `@types/node`, which follows the Node version in `.nvmrc` and moves with it. Nor does it update the Node.js that pnpm downloads for the scripts (`engines.runtime` in `package.json`, pinned in `pnpm-lock.yaml`): to take a newer release, raise the version there and run `pnpm install`. A Node.js major moves `.nvmrc`, `engines.node`, `engines.runtime` and `@types/node` together; `tests/tool-versions.test.ts` fails until they agree. Keep the runtime out of `devEngines`: npm stops every command in the checkout, `npx` included, when the shell's Node.js does not match a `devEngines` entry. A minor or patch release of the Supabase CLI, the `supabase` devDependency, comes in the grouped pull request like any other. CI installs the version that `pnpm-lock.yaml` pins for it, so the update needs no other change, and CI's database tests run on the local services that the new CLI starts. Of the lockfile's integrity entries, CI checks only the one for the `supabase` package, a small launcher, not the one for the `@supabase/cli-<platform>` package that holds the program. The team reviews open dependency pull requests once a week. The owner decides only when an update needs a choice (decision 97). A grouped minor and patch update is merged when CI passes on a branch that contains current main. A major update gets a Linear issue and goes through the developer and QA like any other change, in one pull request that may cover several updates; the Dependabot pull requests it replaces are then closed with a one-line reason.

## What CI runs

Each run does only what its change needs, which saved GitHub Actions minutes while the repository was private. Each run's summary page says which checks ran and why. `gh pr checks` and the run page show it by name: the code checks run in a job named `Code checks and built-app tests` or in one named `Code checks (no database tests)`, the database tests run in `Database tests`, and a job that did not run shows as skipped.

- **Every run:** the secret scan, over the full history, and in the same job the check that no version line of the word cutter's `versions.txt` changes, against the pull request's base or, for a push, main before it.
- **A pull request that changes only documentation:** nothing else. Documentation is Markdown, `docs/` and `.github/ISSUE_TEMPLATE/`, but not a file that lint or the type check reads (`.ts`, `.tsx`, `.js`, `.mjs` and the like), and not anything in the places listed next.
- **Any other pull request:** lint, type check, unit and page tests, and build. Also `pnpm test:db` and `pnpm test:built`, against a local Supabase, when it changes anything they depend on:
  - `src/`, `supabase/`, `tests/`, `scripts/` and `public/`;
  - `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc` and `.nvmrc`;
  - the Next.js, TypeScript and Vitest configuration, and what else Next.js reads at the root: Babel, PostCSS and browserslist configuration, and `.env` files;
  - `.github/workflows/` and `.github/actions/`.
- **A pull request while main or its branch has any symlink:** every check runs. A symlink can lead to any file, through another link or out of the checkout and back in, so the plan does not work out where one leads. The repository has none today.
- **A push to main:** the secret scan only, when the files on main are those of the merged pull request's branch. Otherwise every check runs.
- **When the changed files cannot be worked out, or the plan takes more than 3 minutes:** every check runs.

A file under `docs/` that code imports or reads is not covered by these rules, so keep anything the code needs out of `docs/`.

The rules are in `scripts/ci-plan.mjs`, and `scripts/ci-plan.test.ts` tests each case. When the database tests start to depend on a file outside these places, add it to both. A pull request is planned with main's copy of the script, run on its own from a temporary folder. So a change to the rules applies from the next pull request on, and the script may import nothing but Node's own modules; its tests run a copy the same way.

Renaming the repository needs no change to the plan, which asks GitHub under the name each run is given. A push whose run was already under way at the rename asks under the old name. GitHub answers with a redirect, which the plan does not follow, so that push runs every check. This is safe, but it costs minutes. After a rename, update the repository name in the merge rule above and in step 7 of the team skill (`.claude/skills/team/SKILL.md`), the only two places that name it.

Before it starts anything else, each job that starts a local Supabase (`Code checks and built-app tests` and `Database tests`) reserves the local stack's ports (54320 to 54329), so that no connection or test server takes one while the stack starts in the background. If you give a port in `supabase/config.toml` a number outside that range but inside the one Linux hands out (32768 to 60999), the plan tests fail until the workflow reserves it too.

### The jobs and their time limits

Every job runs on GitHub's standard Linux runner, which costs nothing for a public repository. The other jobs that a run needs start together when `Secret scan` ends, and none of them waits for another.

- **`Secret scan`**, on every run, with a limit of 10 minutes. It works out which checks the change needs, scans the full history with gitleaks, and checks the word cutter's `versions.txt`. Working out the plan stops after 3 minutes, and then every check runs; the job's limit leaves the scan its time after that. The job usually takes under a minute.
- **`Code checks and built-app tests`**, when the plan asks for the database tests, with a limit of 45 minutes. It starts a local Supabase in the background, then runs lint, the type check and the unit and page tests, checks that the stack answers only on the runner, builds the app against the stack and runs `pnpm test:built`. These steps took 7 to 10 minutes from 22 to 24 December 2026, in the one job that then ran every check, and 20 to 25 minutes on a pull request on 26 December, most of it `pnpm test:built`. Two runs were then cancelled at the job's old limit of 25 minutes with no test failed (#188 and #286), so the limit is now 45, the most that `scripts/ci-plan.test.ts` allows.
- **`Database tests`**, beside the job above and whenever it runs, with a limit of 40 minutes. It starts a local Supabase of its own, checks that it answers only on the runner, and runs `pnpm test:db`. Starting the stack adds a minute or two to `pnpm test:db`, which took about 8 minutes on 22 December 2026 and about 11 on 24 December. The job took 9 to 15 minutes on 25 and 26 December.
- **`Code checks (no database tests)`**, when the plan asks for the code checks but not the database tests, with a limit of 20 minutes. It runs lint, the type check, the unit and page tests and the build, which take about 6 minutes in the job above.

The aim is a usual time under 40% of each job's limit, for two reasons. A slow runner, and the tests added in the weeks after, still fit inside it. And a hung test still stops the run, so it holds a pull request for under an hour: at most 10 minutes of the secret scan, then at most 45 of the longest job. `Code checks and built-app tests` is over that aim for now: its 20 to 25 minutes on 26 December 2026 are 44 to 56% of its 45. USE-345 brings it back under, by giving the built-app tests a job of their own. The database tests have a job of their own because, in one job with the other checks, they took it to more than its 20-minute limit, and runs were cancelled with no test failed (USE-294). When a job's usual time passes 60% of its limit, raise the limit or split the job. Keep every limit at 45 minutes or less; `scripts/ci-plan.test.ts` fails on a job with no limit or a longer one.
