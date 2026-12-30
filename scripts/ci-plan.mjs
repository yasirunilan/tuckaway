// Works out which CI checks a change needs (USE-63). The secret scan job in
// .github/workflows/ci.yml runs it before the scan:
//
//   node scripts/ci-plan.mjs
//
// GitHub bills each job rounded up to a whole minute, so a run does only what
// its change needs. When in doubt, every check runs: the workflow skips a
// check only when this script answers `false` for it.
//
// It reads the runner's GITHUB_* variables, and BASE_SHA and HEAD_SHA for a
// pull request. It writes `code` and `database` to GITHUB_OUTPUT, and the
// reasons to the run's summary page. File names go to the summary only, never
// to the log. The rules are tested by scripts/ci-plan.test.ts.
//
// CI plans a pull request with main's copy of this file, run on its own from a
// temporary folder, so that a slip in a branch's copy cannot skip the tests
// that would catch it. It must therefore import nothing but Node's own modules
// (the tests run a copy on its own to check), and a change to the rules
// applies to the pull requests after the one that makes it.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// What test:db and test:built depend on.
const TESTED = [
  // The app, the schema, the tests and the scripts they run.
  /^(src|supabase|tests|scripts|public)\//,
  // The workflows and any action they use.
  /^\.github\/(workflows|actions)\//,
  // What installs the app.
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.nvmrc)$/,
  // What builds or tests it, including the files Next.js reads at the root.
  /^(next\.config\.[a-z]+|tsconfig[^/]*\.json|jsconfig\.json|vitest\.config\.[a-z]+)$/,
  /^(babel\.config\.[a-z]+|\.babelrc(\.[a-z]+)?|postcss\.config\.[a-z]+|\.postcssrc(\.[a-z]+)?|\.browserslistrc|browserslist)$/,
  /^\.env(\.(local|development|production|test)(\.local)?)?$/,
];
// Documentation: Markdown, docs/ and the issue templates...
const DOCS = /\.md$|^docs\/|^\.github\/ISSUE_TEMPLATE\//;
// ...but never a file that lint and the type check read, wherever it is.
const LINTED = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** What a changed file asks for: "tested" (every check), "code" (all but the database tests) or "docs" (none). */
export function kindOf(file) {
  // The tested folders come first, so Markdown in them counts as tested.
  if (TESTED.some((rule) => rule.test(file))) return "tested";
  if (DOCS.test(file) && !LINTED.test(file)) return "docs";
  return "code";
}

/** Every check runs. */
function everything(why, warning = false) {
  return { code: true, database: true, whyCode: why, whyDatabase: why, warning, files: [] };
}

/** The plan for a list of changed files, in a repository without symlinks. */
export function decide(changed) {
  if (changed.length === 0) return everything("No changed file was found, so every check runs to be safe.");
  const files = changed.map((file) => ({ file, kind: kindOf(file) }));
  const notDocs = files.filter(({ kind }) => kind !== "docs").length;
  const tested = files.filter(({ kind }) => kind === "tested").length;
  if (notDocs === 0) {
    return { code: false, database: false, whyCode: "Only documentation changed.", whyDatabase: "Only documentation changed.", warning: false, files };
  }
  return {
    code: true,
    database: tested > 0,
    whyCode: `Changed files that are not documentation: ${notDocs} of ${files.length}.`,
    whyDatabase: tested > 0 ? `Changed files they depend on: ${tested}.` : "No changed file is one they depend on.",
    warning: false,
    files,
  };
}

/**
 * The files a pull request changes: what its branch changed since it left
 * main. Null when that cannot be worked out: a commit missing from the clone, a
 * shallow history, no merge base, or several (criss-cross merges can hide a
 * file that the merge changes).
 */
export function changedFiles(git, base, head) {
  if (!base || !head) return null;
  try {
    const bases = git(["merge-base", "--all", base, head]).split("\n").filter(Boolean);
    if (bases.length !== 1) return null;
    // -z: each name exactly as it is; git quotes a name with ", \ or a control
    // character otherwise. --no-renames: a file moved from src/ to docs/ still
    // changes src/.
    // --ignore-submodules=none: a committed .gitmodules cannot hide a submodule.
    return git(["diff", "-z", "--name-only", "--no-renames", "--ignore-submodules=none", bases[0], head]).split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

/** The symlinks in a commit. */
export function symlinks(git, rev) {
  return git(["ls-tree", "-r", "-z", rev])
    .split("\0")
    .filter((entry) => entry.startsWith("120000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
}

/** The plan for a pull request. */
export function pullRequestPlan(git, base, head) {
  const changed = changedFiles(git, base, head);
  let linked = null;
  try {
    // Main's as well as the branch's: either can reach a changed file once merged.
    linked = symlinks(git, base).length + symlinks(git, head).length > 0;
  } catch {
    // Handled below with the rest.
  }
  if (changed === null || linked === null) return everything("The changed files could not be worked out, so every check runs.", true);
  // A symlink can lead to any file: within the repository, through another
  // link, or out of the checkout and back in through its folder's own name. So
  // where a change reaches is not worked out while there is one. The repository
  // has none today.
  if (linked) return everything("Main or this branch has a symlink, which can lead to any file, so every check runs.");
  return decide(changed);
}

/**
 * The plan for a push to main. Its pull request ran the checks its files
 * needed, and when its branch contained the current main, those are the files
 * on main now. When it did not (CONTRIBUTING.md, "Merging"), the files on main
 * differ from the branch's, and every check runs here.
 */
export async function pushPlan(git, sha, api, { attempts = 3, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  try {
    let pull;
    // GitHub may take a moment to link a new commit to its pull request.
    for (let attempt = 1; attempt <= attempts && !pull; attempt++) {
      if (attempt > 1) await wait(5000);
      const pulls = await api(`commits/${sha}/pulls`);
      pull = pulls.find((candidate) => candidate.merged_at && candidate.merge_commit_sha === sha);
    }
    if (!pull) return everything("No merged pull request brought this commit to main, so every check runs.");
    // GitHub's squash, rebase and merge-commit merges always make a new commit.
    // The branch's own head on main was pushed there directly.
    if (pull.head.sha === sha) return everything(`This commit is the branch of #${pull.number} itself, pushed to main directly, so every check runs.`);
    const branchTree = (await api(`git/commits/${pull.head.sha}`)).tree.sha;
    const tree = git(["rev-parse", `${sha}^{tree}`]).trim();
    if (tree === branchTree) {
      const why = `A push to main from #${pull.number}, with the same files as its branch. Its pull request ran the checks they needed.`;
      return { code: false, database: false, whyCode: why, whyDatabase: why, warning: false, files: [] };
    }
    return everything(`The files on main differ from the branch of #${pull.number}, which did not contain main when it was merged, so every check runs.`);
  } catch {
    // The reply is not shown: it could repeat details of the request.
    return everything("The pull request behind this push could not be checked, so every check runs.", true);
  }
}

/** A reader of this repository's GitHub API, with the job's read-only token. */
export function githubApi(env, timeoutMs = 20_000) {
  return async (route) => {
    if (!env.GITHUB_API_URL || !env.GITHUB_REPOSITORY || !env.GITHUB_TOKEN) throw new Error("no API");
    const reply = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/${route}`, {
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}`, "x-github-api-version": "2022-11-28" },
      // A reply that never comes would hold the job, and the scan, to its time limit.
      signal: AbortSignal.timeout(timeoutMs),
      // The answer must come from the API itself: a reply from anywhere else is
      // not believed, and every check runs.
      redirect: "error",
    });
    if (!reply.ok) throw new Error(`GitHub API ${reply.status}`);
    return reply.json();
  };
}

function gitIn(cwd) {
  return (args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
}

const runs = (yes) => (yes ? "runs" : "skipped");
// A name is shown as code in the summary: control characters and backticks
// would break out of it.
const shown = (file) => file.replace(/[\p{Cc}`]/gu, "?");
const LISTED = 500;

/** The summary page's text for a plan. */
export function summary(plan) {
  const lines = [
    "### What this run checks",
    "",
    "| Check | This run | Why |",
    "|---|---|---|",
    "| Secret scan of the full history | runs | Every run. |",
    `| Lint, type check, unit tests, build | ${runs(plan.code)} | ${plan.whyCode} |`,
    `| \`test:db\` and \`test:built\`, against a local Supabase | ${runs(plan.database)} | ${plan.whyDatabase} |`,
  ];
  if (plan.files.length > 0) {
    lines.push(
      "",
      `<details><summary>Changed files: ${plan.files.length} (docs: documentation only; tested: a file test:db and test:built depend on)</summary>`,
      "",
      "```",
      ...plan.files.slice(0, LISTED).map(({ file, kind }) => `${kind.padEnd(7)} ${shown(file)}`),
      ...(plan.files.length > LISTED ? [`... and ${plan.files.length - LISTED} more`] : []),
      "```",
      "",
      "</details>",
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function main(env = process.env, cwd = process.cwd()) {
  const git = gitIn(cwd);
  let plan;
  if (env.GITHUB_EVENT_NAME === "pull_request") plan = pullRequestPlan(git, env.BASE_SHA, env.HEAD_SHA);
  else if (env.GITHUB_EVENT_NAME === "push") plan = await pushPlan(git, env.GITHUB_SHA, githubApi(env));
  else plan = everything(`This workflow does not expect a "${env.GITHUB_EVENT_NAME}" event, so every check runs.`, true);

  const outputs = `code=${plan.code}\ndatabase=${plan.database}\n`;
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, outputs);
  else process.stdout.write(outputs);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary(plan));

  console.log(`Lint, type check, unit tests, build: ${runs(plan.code)}. ${plan.whyCode}`);
  console.log(`test:db and test:built: ${runs(plan.database)}. ${plan.whyDatabase}`);
  if (plan.warning) console.log(`::warning title=Every check runs::${plan.whyCode}`);
  else if (!plan.code) console.log(`::notice title=Only the secret scan runs::${plan.whyCode}`);
  else if (!plan.database) console.log(`::notice title=Database tests skipped::test:db and test:built are skipped. ${plan.whyDatabase}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
