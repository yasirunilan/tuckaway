import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestSpecification } from "vitest/node";

import { builtFirst } from "../tests/built-times.mjs";
import { databaseFirst } from "../tests/db-times.mjs";
import config from "../vitest.config.mjs";

import { changedFiles, decide, githubApi, kindOf, pullRequestPlan, pushPlan, summary, symlinks } from "./ci-plan.mjs";

// The rules that decide which CI checks a change runs (USE-63). The scenarios
// come from the developer's and QA's harnesses on pull request #55. Each is a
// change and what it must run: nothing but the secret scan, the code checks,
// the code checks and the database tests, or those and the built-app tests.

const NOTHING = { code: false, database: false, built: false };
const CODE = { code: true, database: false, built: false };
const READ = { code: true, database: true, built: false };
const ALL = { code: true, database: true, built: true };

type Runs = typeof NOTHING | typeof CODE | typeof READ | typeof ALL;

const SCENARIOS: [string, string[], Runs][] = [
  // Documentation that no test reads: Markdown but the documents further down,
  // and the issue templates.
  ["CLAUDE.md", ["CLAUDE.md"], NOTHING],
  ["an issue template", [".github/ISSUE_TEMPLATE/bug.yml"], NOTHING],
  ["Markdown anywhere else", [".claude/agents/qa.md"], NOTHING],
  ["several of them", ["CLAUDE.md", "AGENTS.md", ".github/ISSUE_TEMPLATE/bug.yml"], NOTHING],
  ["another README, in a folder of its own", ["android/README.md"], NOTHING],

  // The documents that a unit or database test reads, and no built-app test
  // (USE-292): these three and everything under docs/.
  ["README.md", ["README.md"], READ],
  ["CONTRIBUTING.md", ["CONTRIBUTING.md"], READ],
  ["SECURITY.md", ["SECURITY.md"], READ],
  ["docs/ARCHITECTURE.md", ["docs/ARCHITECTURE.md"], READ],
  ["an image under docs/", ["docs/design/home.png"], READ],
  ["a text under docs/", ["docs/design/fonts/LICENSE.txt"], READ],
  ["several documents", ["README.md", "CONTRIBUTING.md", "docs/ARCHITECTURE.md", "docs/new.md"], READ],
  ["a non-ASCII name", ["docs/naïve.md"], READ],
  ["a name with a space", ["docs/my notes.md"], READ],
  ["a name with a quote, under docs/", ['docs/quote"name.md'], READ],
  ["TypeScript under docs/", ["docs/qa-probe.ts"], READ],
  ["a module under docs/", ["docs/examples/capture.mjs"], READ],
  ["README.md and eslint.config.mjs", ["README.md", "eslint.config.mjs"], READ],

  // Code that lint, the type check, the unit tests or the build read, but
  // that test:db and test:built do not depend on.
  ["eslint.config.mjs", ["eslint.config.mjs"], CODE],
  ["a lint rule", ["eslint-rules/rule.ts"], CODE],
  ["a nested package.json", ["eslint-rules/package.json"], CODE],
  [".github/dependabot.yml", [".github/dependabot.yml"], CODE],
  ["vercel.json", ["vercel.json"], CODE],
  ["LICENSE", ["LICENSE"], CODE],
  [".env.example, which Next.js does not load", [".env.example"], CODE],
  ["an .env file Next.js does not load", [".env.custom"], CODE],
  [".gitignore", [".gitignore"], CODE],
  [".gitattributes", [".gitattributes"], CODE],
  [".mcp.json", [".mcp.json"], CODE],
  [".claude/settings.json", [".claude/settings.json"], CODE],
  ["notes.mdx is not Markdown", ["notes.mdx"], CODE],
  ["docs.txt at the root is not docs/", ["docs.txt"], CODE],
  ["proxy.ts at the root, which Next.js does not read beside src/", ["proxy.ts"], CODE],
  ["CLAUDE.md and eslint.config.mjs", ["CLAUDE.md", "eslint.config.mjs"], CODE],
  // Lint and the type check read these, wherever they are.
  ["TypeScript in the issue templates", [".github/ISSUE_TEMPLATE/helper.ts"], CODE],

  // What test:db and test:built depend on.
  ...[
    "src/a.ts",
    "src/lib/x.ts",
    "supabase/config.toml",
    "supabase/migrations/2_new.sql",
    "supabase/.env",
    "tests/db/a.test.ts",
    "tests/built/b.test.ts",
    "tests/label-cases.ts",
    "scripts/create-owner.mjs",
    "public/manifest.webmanifest",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".npmrc",
    ".nvmrc",
    "next.config.ts",
    "next.config.mjs",
    "tsconfig.json",
    "tsconfig.build.json",
    "jsconfig.json",
    "vitest.config.mts",
    "babel.config.js",
    ".babelrc",
    "postcss.config.mjs",
    ".postcssrc.json",
    ".browserslistrc",
    "browserslist",
    ".env",
    ".env.local",
    ".env.production",
    ".env.development.local",
    ".github/workflows/ci.yml",
    ".github/workflows/other.yml",
    ".github/actions/setup/action.yml",
  ].map((file): [string, string[], Runs] => [file, [file], ALL]),
  // Names that git quotes unless asked for them as they are.
  ['a quote in src/', ['src/lib/quote"name.ts'], ALL],
  ["a quote in a migration", ['supabase/migrations/2_quote"name.sql'], ALL],
  ["a backslash in src/", ["src/lib/back\\slash.ts"], ALL],
  ["a tab in src/", ["src/lib/tab\tname.ts"], ALL],
  ["a newline in tests/", ["tests/db/new\nline.test.ts"], ALL],
  ["a carriage return in a migration", ["supabase/migrations/3_cr\r.sql"], ALL],
  // Markdown in the tested folders: nothing reads one today, but a test or the
  // app could, so it runs everything.
  ["Markdown in src/", ["src/lib/NOTES.md"], ALL],
  ["Markdown in src/lib/ai/", ["src/lib/ai/prompt.md"], ALL],
  ["Markdown in tests/", ["tests/db/fixtures/page.md"], ALL],
  ["Markdown in public/, which the app serves", ["public/notes.md"], ALL],
  ["Markdown in supabase/", ["supabase/templates/magic_link.md"], ALL],
  // Mixes and moves. A move lists both of its ends.
  ["README.md and src/a.ts", ["README.md", "src/a.ts"], ALL],
  ["moving src/b.ts to docs/b.ts", ["docs/b.ts", "src/b.ts"], ALL],
  ["moving src/lib/x.ts to docs/x.md", ["docs/x.md", "src/lib/x.ts"], ALL],
  ["moving a doc into src/", ["docs/ARCHITECTURE.md", "src/lib/arch.md"], ALL],
  ["renaming a migration to .md", ["supabase/migrations/1_init.md", "supabase/migrations/1_init.sql"], ALL],
  ["400 files under src/", Array.from({ length: 400 }, (_, i) => `src/gen-${i}.ts`), ALL],
];

describe("what a change runs", () => {
  it.each(SCENARIOS)("%s", (_, files, runs) => {
    expect(decide(files)).toMatchObject(runs);
  });

  it("runs every check, with no warning, when no file changed", () => {
    expect(decide([])).toMatchObject({ ...ALL, warning: false });
  });

  it("tells documentation, documents that tests read, code and tested files apart", () => {
    expect([kindOf("CLAUDE.md"), kindOf("README.md"), kindOf("eslint.config.mjs"), kindOf("src/a.ts")]).toEqual(["docs", "read", "code", "tested"]);
  });
});

// A throwaway repository, without the user's or the system's git settings.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const folder = mkdtempSync(path.join(tmpdir(), "ci-plan-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function repository(name: string) {
  const dir = path.join(folder, name);
  mkdirSync(dir);
  const git = (args: string[]) => execFileSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init", "-q", "-b", "main"]);
  const write = (file: string, text = `${file}\n`) => {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "-q", "--allow-empty", "-m", message]);
    return git(["rev-parse", "HEAD"]).trim();
  };
  const branch = (from: string) => git(["checkout", "-q", "-B", "work", from]);
  return { dir, git, write, commit, branch };
}

describe("the changed files of a pull request", () => {
  const repo = repository("pull");
  let base = "";
  beforeAll(() => {
    for (const file of ["src/a.ts", "src/b.ts", "src/lib/x.ts", "docs/ARCHITECTURE.md", "README.md", "scripts/s.mjs", "supabase/migrations/1_init.sql"]) repo.write(file);
    base = repo.commit("base");
  });

  const plan = (head: string, from = base) => pullRequestPlan(repo.git, from, head);

  it("reads every name exactly, including ones git would quote", () => {
    repo.branch(base);
    const names = ['src/lib/quote"name.ts', "src/lib/back\\slash.ts", "src/lib/tab\tname.ts", "tests/db/new\nline.test.ts", "supabase/migrations/3_cr\r.sql", "src/lib/naïve.ts"];
    for (const name of names) repo.write(name);
    const head = repo.commit("names");
    expect(changedFiles(repo.git, base, head)?.sort()).toEqual([...names].sort());
    expect(plan(head)).toMatchObject(ALL);
  });

  it("lists both ends of a move, so moving code into docs/ is a code change", () => {
    repo.branch(base);
    repo.git(["mv", "src/b.ts", "docs/b.md"]);
    const head = repo.commit("move");
    expect(changedFiles(repo.git, base, head)?.sort()).toEqual(["docs/b.md", "src/b.ts"]);
    expect(plan(head)).toMatchObject(ALL);
  });

  it("sees a change of mode", () => {
    repo.branch(base);
    chmodSync(path.join(repo.dir, "scripts/s.mjs"), 0o755);
    const head = repo.commit("mode");
    expect(changedFiles(repo.git, base, head)).toEqual(["scripts/s.mjs"]);
    expect(plan(head)).toMatchObject(ALL);
  });

  it("counts what the branch changed, not what main changed since", () => {
    repo.branch(base);
    repo.write("README.md", "branch\n");
    const docsOnly = repo.commit("docs on the branch");
    repo.git(["checkout", "-q", "-B", "main-later", base]);
    repo.write("src/b.ts", "main moved\n");
    const mainLater = repo.commit("main moves on");
    expect(plan(docsOnly, mainLater)).toMatchObject(READ);
    // An event that still names the older main.
    expect(plan(docsOnly, base)).toMatchObject(READ);
    // The branch merges the new main, as CONTRIBUTING.md asks.
    repo.git(["checkout", "-q", "work"]);
    repo.git(["merge", "-q", "--no-edit", "main-later"]);
    const merged = repo.git(["rev-parse", "HEAD"]).trim();
    expect(plan(merged, mainLater)).toMatchObject(READ);
    // With the older main named, the merge's src/ change counts too: more, never less.
    expect(plan(merged, base)).toMatchObject(ALL);
  });

  it("counts a change made inside a merge commit", () => {
    repo.git(["checkout", "-q", "-B", "main-later", base]);
    repo.write("src/a.ts", "main moved\n");
    const mainLater = repo.commit("main moves on");
    repo.branch(base);
    repo.write("README.md", "docs\n");
    repo.commit("docs");
    repo.git(["merge", "-q", "--no-commit", "main-later"]);
    repo.write("src/lib/x.ts", "slipped into the merge\n");
    const head = repo.commit("merge main, with a src/ change");
    expect(plan(head, mainLater)).toMatchObject(ALL);
  });

  it("runs every check, with a warning, when the changed files cannot be worked out", () => {
    const fallback = { ...ALL, warning: true };
    // No base or head in the event.
    expect(plan(base, "")).toMatchObject(fallback);
    expect(plan("", base)).toMatchObject(fallback);
    // A base that is not in the clone, as after a force-push of main.
    expect(plan(base, "0123456789abcdef0123456789abcdef01234567")).toMatchObject(fallback);
    // Unrelated histories: no merge base.
    repo.git(["checkout", "-q", "--orphan", "orphan"]);
    repo.git(["rm", "-rqf", "."]);
    repo.write("src.ts");
    expect(plan(repo.commit("orphan"))).toMatchObject(fallback);
  });

  it("runs every check, with a warning, when the symlinks cannot be listed", () => {
    // The diff works and only the listing fails, as it hardly ever would.
    const git = (args: string[]) => {
      if (args[0] === "ls-tree") throw new Error("ls-tree failed");
      return repo.git(args);
    };
    repo.branch(base);
    repo.write("README.md", "docs only\n");
    expect(pullRequestPlan(git, base, repo.commit("docs only"))).toMatchObject({ ...ALL, warning: true });
  });

  it("runs every check when the branch and main have several merge bases", () => {
    // Criss-cross merges: each side merged the other's first commit.
    repo.git(["checkout", "-q", "-B", "cc-main", base]);
    repo.write("src/lib/x.ts", "v1\n");
    const a1 = repo.commit("main changes src/lib/x.ts");
    repo.branch(base);
    repo.write("README.md", "d1\n");
    const b1 = repo.commit("branch changes docs");
    repo.git(["merge", "-q", "--no-edit", a1]);
    repo.git(["checkout", "-q", "cc-main"]);
    repo.git(["merge", "-q", "--no-edit", b1]);
    const ccMain = repo.git(["rev-parse", "HEAD"]).trim();
    repo.git(["checkout", "-q", "work"]);
    repo.write("src/lib/x.ts", "src/lib/x.ts\n");
    repo.write("README.md", "d2\n");
    const ccHead = repo.commit("branch puts src/lib/x.ts back");
    expect(repo.git(["merge-base", "--all", ccMain, ccHead]).trim().split("\n")).toHaveLength(2);
    expect(changedFiles(repo.git, ccMain, ccHead)).toBeNull();
    expect(plan(ccHead, ccMain)).toMatchObject({ ...ALL, warning: true });
  });

  it("runs every check in a shallow clone", () => {
    // Main moves on, and a clone one commit deep no longer holds the base.
    repo.git(["checkout", "-q", "main"]);
    repo.write("src/c.ts");
    repo.commit("main moves on");
    const shallow = path.join(folder, "shallow");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${repo.dir}`, shallow], { env: GIT_ENV, stdio: "ignore" });
    const git = (args: string[]) => execFileSync("git", args, { cwd: shallow, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const head = git(["rev-parse", "HEAD"]).trim();
    expect(pullRequestPlan(git, base, head)).toMatchObject({ ...ALL, warning: true });
  });
});

describe("what a pull request changes through symlinks and submodules", () => {
  // A symlink can lead to any file: within the repository, through another
  // link, or out of the checkout and back in through its folder's own name
  // (the runner's is .../tuckaway/tuckaway). So while main or the branch has
  // one, every check runs, however it is written.
  const SYMLINK = { ...ALL, warning: false, whyCode: "Main or this branch has a symlink, which can lead to any file, so every check runs." };
  type Link = [at: string, pointsTo: (dir: string) => string];

  // Each case adds its links to a repository with none, beside a change only
  // to docs/.
  it.each<[string, string, Link[]]>([
    ["a link from src/ into docs/", "into-docs", [["src/content", () => "../docs/content"]]],
    ["a link to a file", "file", [["src/data.json", () => "../docs/content/data.json"]]],
    ["a link out of the checkout and back in through its folder's own name", "out-and-in", [["src/content", (dir) => `../../${path.basename(dir)}/docs/content`]]],
    ["an absolute link into the checkout", "absolute", [["src/content", (dir) => path.join(dir, "docs/content")]]],
    ["a link to the repository's root", "root", [["src/root", () => ".."]]],
    ["a link to the folder that holds the checkout", "parent", [["src/up", () => "../.."]]],
    ["a link that leaves through another link", "through", [["docs/up", () => "../.."], ["src/content", (dir) => `../docs/up/${path.basename(dir)}/docs/content`]]],
    ["a chain of links", "chain", [["docs/b", () => "c"], ["docs/c", () => "content"], ["src/a", () => "../docs/b"]]],
    ["a link only in docs/", "docs-only", [["docs/up", () => "../.."]]],
    ["a link at the top of the repository", "top", [["here", () => "."]]],
    ["a link to nowhere", "nowhere", [["src/nowhere", () => "/nowhere"]]],
  ])("runs every check when the branch adds %s", (_, name, links) => {
    const repo = repository(`adds-${name}`);
    repo.write("src/a.ts");
    repo.write("docs/content/data.json");
    const base = repo.commit("base");
    repo.branch(base);
    repo.write("docs/content/data.json", "changed\n");
    // Without the links, the same change doesn't run the built-app tests.
    expect(pullRequestPlan(repo.git, base, repo.commit("edit docs/ only"))).toMatchObject(READ);
    for (const [at, pointsTo] of links) {
      mkdirSync(path.dirname(path.join(repo.dir, at)), { recursive: true });
      symlinkSync(pointsTo(repo.dir), path.join(repo.dir, at));
    }
    const head = repo.commit("add the links");
    expect(symlinks(repo.git, head)).toEqual(links.map(([at]) => at));
    expect(pullRequestPlan(repo.git, base, head)).toMatchObject(SYMLINK);
  });

  it("runs every check while main has a symlink, even when the branch removes it", () => {
    const repo = repository("main-has-a-link");
    repo.write("src/a.ts");
    repo.write("docs/notes.md");
    symlinkSync("../..", path.join(repo.dir, "docs/up"));
    const base = repo.commit("base");
    repo.branch(base);
    repo.git(["rm", "-q", "docs/up"]);
    repo.write("docs/notes.md", "changed\n");
    const head = repo.commit("remove the link, edit docs/ only");
    expect([symlinks(repo.git, base), symlinks(repo.git, head)]).toEqual([["docs/up"], []]);
    // The changed files alone are documents.
    expect(decide(changedFiles(repo.git, base, head) ?? [])).toMatchObject(READ);
    expect(pullRequestPlan(repo.git, base, head)).toMatchObject(SYMLINK);
  });

  it("runs every check when a branch adds many links beside a chain that main has", () => {
    // QA's case against the link follower this rule replaces: links enough to
    // push a chain past the paths it visited.
    const repo = repository("crowded");
    repo.write("src/main.ts");
    repo.write("docs/d/x.json");
    symlinkSync("d", path.join(repo.dir, "docs/c"));
    symlinkSync("c", path.join(repo.dir, "docs/b"));
    symlinkSync("../docs/b", path.join(repo.dir, "src/a"));
    const base = repo.commit("base");
    repo.branch(base);
    for (let i = 0; i < 50; i++) symlinkSync(`/nowhere/${i}`, path.join(repo.dir, `docs/a${String(i).padStart(2, "0")}`));
    repo.write("docs/d/x.json", "changed\n");
    expect(readFileSync(path.join(repo.dir, "src/a/x.json"), "utf8")).toBe("changed\n");
    expect(pullRequestPlan(repo.git, base, repo.commit("links in docs/, and a change src/a reads"))).toMatchObject(SYMLINK);
  });

  it("sees a submodule move that a committed .gitmodules tells git to ignore", () => {
    const repo = repository("submodule");
    repo.write("src/a.ts");
    repo.write("README.md");
    repo.write(".gitmodules", '[submodule "vendor"]\n\tpath = src/vendor\n\turl = https://example.com/vendor.git\n\tignore = all\n');
    repo.git(["add", "-A"]);
    // The submodule is only an entry in the index: nothing is cloned.
    repo.git(["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},src/vendor`]);
    repo.git(["commit", "-q", "-m", "base"]);
    const base = repo.git(["rev-parse", "HEAD"]).trim();
    repo.git(["checkout", "-q", "-b", "move"]);
    repo.write("README.md", "more\n");
    repo.git(["add", "README.md"]);
    repo.git(["update-index", "--cacheinfo", `160000,${"2".repeat(40)},src/vendor`]);
    repo.git(["commit", "-q", "-m", "move the submodule, edit the README"]);
    const head = repo.git(["rev-parse", "HEAD"]).trim();
    expect(changedFiles(repo.git, base, head)?.sort()).toEqual(["README.md", "src/vendor"]);
    expect(pullRequestPlan(repo.git, base, head)).toMatchObject(ALL);
  });
});

describe("a push to main", () => {
  const repo = repository("push");
  let merged = "";
  let tree = "";
  beforeAll(() => {
    repo.write("src/a.ts");
    merged = repo.commit("squashed pull request");
    tree = repo.git(["rev-parse", `${merged}^{tree}`]).trim();
  });

  const noWait = { wait: async () => {} };
  const api = (pulls: unknown[][], headTree: string) => {
    let call = 0;
    return async (route: string) => {
      if (route.startsWith("commits/")) return pulls[Math.min(call++, pulls.length - 1)];
      if (route === "git/commits/branch-head") return { tree: { sha: headTree } };
      throw new Error(`unexpected route ${route}`);
    };
  };
  const pull = (sha: string) => ({ number: 7, merged_at: "2026-12-07T00:00:00Z", merge_commit_sha: sha, head: { sha: "branch-head" } });

  it("runs the secret scan only when the files on main are its branch's", async () => {
    expect(await pushPlan(repo.git, merged, api([[pull(merged)]], tree), noWait)).toMatchObject(NOTHING);
  });

  it("runs every check when the branch did not contain main", async () => {
    expect(await pushPlan(repo.git, merged, api([[pull(merged)]], "another-tree"), noWait)).toMatchObject({ ...ALL, warning: false });
  });

  it("runs every check for a commit that no merged pull request brought", async () => {
    let attempts = 0;
    const counting = async (route: string) => {
      attempts++;
      return api([[{ ...pull("someone-else"), number: 8 }, { ...pull(merged), merged_at: null }]], tree)(route);
    };
    expect(await pushPlan(repo.git, merged, counting, noWait)).toMatchObject(ALL);
    expect(attempts).toBe(3);
  });

  it("waits for GitHub to link the commit to its pull request", async () => {
    expect(await pushPlan(repo.git, merged, api([[], [pull(merged)]], tree), noWait)).toMatchObject(NOTHING);
  });

  it("runs every check, with a warning, when GitHub cannot be asked", async () => {
    const failing = async () => {
      throw new Error("GitHub API 500");
    };
    expect(await pushPlan(repo.git, merged, failing, noWait)).toMatchObject({ ...ALL, warning: true });
  });

  it("runs every check when the commit is the branch's own head, pushed to main directly", async () => {
    // GitHub's own merges always make a new commit. Were it to mark the pull
    // request merged by such a push, the files would match trivially.
    const own = { ...pull(merged), head: { sha: merged } };
    const answers = async (route: string) => (route.startsWith("commits/") ? [own] : { tree: { sha: tree } });
    expect(await pushPlan(repo.git, merged, answers, noWait)).toMatchObject({ ...ALL, warning: false });
  });
});

describe("the GitHub API reader", () => {
  const token = ["test", "only"].join("-");
  let server: Server;
  let origin = "";
  let handle: (request: IncomingMessage, response: ServerResponse) => void = () => {};
  beforeAll(async () => {
    server = createServer((request, response) => handle(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const read = (timeoutMs: number) => githubApi({ GITHUB_API_URL: origin, GITHUB_REPOSITORY: "owner/repo", GITHUB_TOKEN: token }, timeoutMs)("commits/abc/pulls");
  const json = (response: ServerResponse, body: unknown) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };

  it("reads an answer from the API", async () => {
    let asked = "";
    handle = (request, response) => {
      asked = `${request.url} ${request.headers.authorization}`;
      json(response, [{ number: 1 }]);
    };
    expect(await read(2000)).toEqual([{ number: 1 }]);
    expect(asked).toBe(`/repos/owner/repo/commits/abc/pulls Bearer ${token}`);
  });

  // Its own limit is part of the test: with the 200 ms ignored, the read would
  // still give up, after its usual 20 seconds (USE-234).
  it("gives up on an answer that never comes", async () => {
    handle = () => {};
    await expect(read(200)).rejects.toThrow();
  }, 3_000);

  it("does not believe an answer from wherever a redirect points", async () => {
    handle = (request, response) => {
      if (request.url === "/elsewhere") return json(response, []);
      response.writeHead(302, { location: `${origin}/elsewhere` });
      response.end();
    };
    await expect(read(2000)).rejects.toThrow();
  });
});

describe("the script as the workflow runs it", () => {
  // CI plans a pull request with main's copy of the script, run on its own from
  // a temporary folder, so every test here runs a copy too: one that imports
  // anything from the repository cannot start. By its real path, because the
  // script runs only when started by its own path, and macOS reaches its
  // temporary folder through a link.
  const SCRIPT = path.join(realpathSync(folder), "alone", "ci-plan-main.mjs");
  mkdirSync(path.dirname(SCRIPT));
  copyFileSync(fileURLToPath(new URL("./ci-plan.mjs", import.meta.url)), SCRIPT);
  // Never a real token, not even a made-up one that looks like it.
  const token = ["test", "only"].join("-");
  const repo = repository("cli");
  let base = "";
  let head = "";
  let tree = "";
  let server: Server;
  let api = "";
  let reply: (route: string) => [number, unknown] = () => [404, {}];

  beforeAll(async () => {
    repo.write("src/a.ts");
    repo.write("README.md");
    base = repo.commit("base");
    repo.branch(base);
    repo.write("src/lib/distinctive-name.ts");
    repo.write("docs/notes.md");
    head = repo.commit("change");
    tree = repo.git(["rev-parse", `${head}^{tree}`]).trim();
    server = createServer((request, response) => {
      const [status, body] = reply(request.url ?? "");
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    api = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  let runs = 0;
  async function run(env: Record<string, string>) {
    const output = path.join(folder, `output-${runs}`);
    const summaryFile = path.join(folder, `summary-${runs++}`);
    writeFileSync(output, "");
    writeFileSync(summaryFile, "");
    // Only what the step would have: none of this process's own GITHUB_*
    // variables when the tests themselves run in CI.
    const { stdout } = await promisify(execFile)(process.execPath, [SCRIPT], {
      cwd: repo.dir,
      env: {
        PATH: process.env.PATH ?? "",
        NODE_ENV: "test",
        HOME: folder,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        ...env,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summaryFile,
      },
    });
    return { stdout, output: readFileSync(output, "utf8"), summary: readFileSync(summaryFile, "utf8") };
  }

  it("imports nothing from the repository", async () => {
    // Every import the source names, including one on a path no run here takes.
    const imported = ts.preProcessFile(readFileSync(SCRIPT, "utf8"), true, true).importedFiles.map(({ fileName }) => fileName);
    expect(imported).toContain("node:child_process");
    expect(imported.filter((name) => !isBuiltin(name))).toEqual([]);
    // And the copy, with nothing of the repository beside it, starts and answers.
    expect((await run({ GITHUB_EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: head })).output).toBe("code=true\ndatabase=true\nbuilt=true\n");
  });

  it("writes the outputs and the summary, and keeps file names out of the log", async () => {
    const result = await run({ GITHUB_EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: head });
    expect(result.output).toBe("code=true\ndatabase=true\nbuilt=true\n");
    expect(result.summary).toContain("| Database tests (`test:db`), against a local Supabase | runs | Changed files they depend on, or documents that a test reads: 2. `docs/notes.md`, `src/lib/distinctive-name.ts` |");
    expect(result.summary).toContain("| Built-app tests (`test:built`), against a local Supabase | runs | Changed files they depend on: 1. `src/lib/distinctive-name.ts` |");
    expect(result.summary).toContain("tested  src/lib/distinctive-name.ts");
    expect(result.summary).toContain("read    docs/notes.md");
    expect(result.stdout).not.toContain("distinctive-name");
    expect(result.stdout).not.toContain("notes.md");
  });

  it("runs every check, with a warning, when the plan cannot be made", async () => {
    const result = await run({ GITHUB_EVENT_NAME: "pull_request", BASE_SHA: "", HEAD_SHA: head });
    expect(result.output).toBe("code=true\ndatabase=true\nbuilt=true\n");
    expect(result.stdout).toContain("::warning title=Every check runs::");
    const unexpected = await run({ GITHUB_EVENT_NAME: "workflow_dispatch" });
    expect(unexpected.output).toBe("code=true\ndatabase=true\nbuilt=true\n");
  });

  it("asks GitHub which pull request a push came from", async () => {
    const env = { GITHUB_EVENT_NAME: "push", GITHUB_SHA: head, GITHUB_API_URL: api, GITHUB_REPOSITORY: "owner/repo", GITHUB_TOKEN: token };
    reply = (route) => {
      if (route === `/repos/owner/repo/commits/${head}/pulls`) return [200, [{ number: 55, merged_at: "2026-12-07T00:00:00Z", merge_commit_sha: head, head: { sha: "branch" } }]];
      if (route === "/repos/owner/repo/git/commits/branch") return [200, { tree: { sha: tree } }];
      return [404, {}];
    };
    const scanOnly = await run(env);
    expect(scanOnly.output).toBe("code=false\ndatabase=false\nbuilt=false\n");
    expect(scanOnly.stdout).toContain("::notice title=Only the secret scan runs::A push to main from #55");

    reply = () => [500, {}];
    const failed = await run(env);
    expect(failed.output).toBe("code=true\ndatabase=true\nbuilt=true\n");
    expect(failed.stdout).toContain("::warning title=Every check runs::");
    // Without a token, it does not ask at all.
    let asked = false;
    reply = () => {
      asked = true;
      return [500, {}];
    };
    expect((await run({ ...env, GITHUB_TOKEN: "" })).output).toBe("code=true\ndatabase=true\nbuilt=true\n");
    expect(asked).toBe(false);
  });

  it("writes database=false and built=false for a change that neither the database nor the built-app tests depend on", async () => {
    repo.branch(base);
    repo.write("eslint.config.mjs");
    const codeOnly = repo.commit("lint configuration only");
    const result = await run({ GITHUB_EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: codeOnly });
    expect(result.output).toBe("code=true\ndatabase=false\nbuilt=false\n");
    expect(result.stdout).toContain("::notice title=Database tests skipped::test:db and test:built are skipped. No changed file is one they depend on.");
  });

  it("writes built=false for a change to documents that the built-app tests do not read", async () => {
    repo.branch(base);
    repo.write("README.md", "more\n");
    const readme = repo.commit("the README only");
    const result = await run({ GITHUB_EVENT_NAME: "pull_request", BASE_SHA: base, HEAD_SHA: readme });
    expect(result.output).toBe("code=true\ndatabase=true\nbuilt=false\n");
    expect(result.stdout).toContain("::notice title=Built-app tests skipped::test:built is skipped. No changed file is one they depend on.");
    expect(result.summary).toContain("| Database tests (`test:db`), against a local Supabase | runs | Changed files they depend on, or documents that a test reads: 1. `README.md` |");
    expect(result.summary).toContain("| Built-app tests (`test:built`), against a local Supabase | skipped | No changed file is one they depend on. |");
  });
});

describe("the summary page", () => {
  it("shows a name that could break the listing with its characters replaced", () => {
    const text = summary(decide(["src/a`b\nc.ts", "README.md", "CLAUDE.md"]));
    expect(text).toContain("tested  src/a?b?c.ts");
    expect(text).toContain("read    README.md");
    expect(text).toContain("docs    CLAUDE.md");
  });

  // USE-292: the table names the files behind each check, so nobody has to work
  // out which one made it run.
  it("names the first files behind each check in the summary's table, and how many more", () => {
    const row = (files: string[], check: string) => summary(decide(files)).split("\n").find((line) => line.startsWith(`| ${check}`));
    const files = ["eslint.config.mjs", "README.md", "src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"];
    expect(row(files, "Built-app tests")).toMatch(/ \| Changed files they depend on: 4\. `src\/a\.ts`, `src\/b\.ts`, `src\/c\.ts` and 1 more \|$/);
    expect(row(files, "Database tests")).toMatch(/ \| Changed files they depend on, or documents that a test reads: 5\. `README\.md`, `src\/a\.ts`, `src\/b\.ts` and 2 more \|$/);
    expect(row(files, "Lint")).toMatch(/: 6 of 6\. `eslint\.config\.mjs`, `README\.md`, `src\/a\.ts` and 3 more \|$/);
    expect(row(["src/a.ts"], "Database tests")).toMatch(/ \| Changed files they depend on: 1\. `src\/a\.ts` \|$/);
    // A name can't end its cell or its code.
    expect(row(["src/a|b`c\nd.ts"], "Built-app tests")).toMatch(/: 1\. `src\/a\?b\?c\?d\.ts` \|$/);
  });

  it("lists at most 500 files", () => {
    const text = summary(decide(Array.from({ length: 501 }, (_, i) => `src/f${i}.ts`)));
    expect(text).toContain("src/f499.ts");
    expect(text).not.toContain("src/f500.ts");
    expect(text).toContain("... and 1 more");
  });
});

// How .github/workflows/ci.yml acts on the plan (USE-64), read from its text:
// the jobs are the keys indented two spaces under `jobs:`, their settings four.
describe("the workflow", () => {
  const read = (file: string) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
  const workflow = read(".github/workflows/ci.yml");
  const jobs = new Map(
    workflow
      .slice(workflow.indexOf("\njobs:\n"))
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1)
      .map((text): [string, string] => [text.slice(2, text.indexOf(":")), text]),
  );
  const setting = (job: string, key: string) => jobs.get(job)?.match(new RegExp(`^ {4}${key}: (.*)$`, "m"))?.[1];
  // A job's steps, each from its `- ` line to the next one. A job whose steps
  // are an alias has the steps of the job that holds the anchor.
  function steps(job: string): string[] {
    const own = setting(job, "steps");
    const holder = own?.startsWith("*") ? [...jobs.keys()].find((other) => setting(other, "steps") === `&${own.slice(1)}`) : job;
    const text = jobs.get(holder ?? "") ?? "";
    return text.slice(text.indexOf("\n    steps:")).split(/\n(?= {6}- )/).slice(1);
  }
  // USE-345 and USE-414: the jobs of the built-app tests, in the order of
  // their parts, and the parts they must name.
  const BUILT_JOBS = ["built-app-tests-1", "built-app-tests-2", "built-app-tests-3", "built-app-tests-4"];
  const BUILT_PARTS = ["1/4", "2/4", "3/4", "4/4"];
  // USE-294 and USE-418: the same for the database tests.
  const DATABASE_JOBS = ["database-tests-1", "database-tests-2"];
  const DATABASE_PARTS = ["1/2", "2/2"];
  // A step's `if:`, or undefined when it has none.
  const stepCondition = (step: string) => step.match(/^ {8}if: (.*)$/m)?.[1];

  it("names every job that can be skipped in plain text", () => {
    // GitHub does not work out the name of a job it skips: it showed the raw
    // expression (run 47718992952).
    expect([...jobs.keys()]).toEqual(["secrets", "checks", ...BUILT_JOBS, ...DATABASE_JOBS]);
    expect(setting("checks", "name")).toBe("Code checks");
    for (const [at, job] of BUILT_JOBS.entries()) expect(setting(job, "name")).toBe(`Built-app tests (${at + 1} of ${BUILT_JOBS.length})`);
    for (const [at, job] of DATABASE_JOBS.entries()) expect(setting(job, "name")).toBe(`Database tests (${at + 1} of ${DATABASE_JOBS.length})`);
    for (const job of jobs.keys()) {
      if (setting(job, "if")) expect(setting(job, "name"), job).not.toContain("${{");
    }
  });

  // A code job's `if:`, worked out for the plan's outputs. It knows only the
  // terms the workflow uses, and fails on any other.
  type Outputs = { code: string; database: string; built: string };
  function runs(job: string, outputs: Outputs) {
    const condition = setting(job, "if")?.match(/^\$\{\{ (.*) \}\}$/)?.[1];
    if (!condition) throw new Error(`${job} has no condition`);
    return holds(condition, outputs, job);
  }
  function holds(condition: string, outputs: Outputs, where: string) {
    return condition.split(" && ").every((term) => {
      if (term === "!cancelled()") return true;
      const [, output, operator, value] = term.match(/^needs\.secrets\.outputs\.(code|database|built) (==|!=) '(\w+)'$/) ?? [];
      if (!output) throw new Error(`${where} has a condition this test does not know: ${term}`);
      return (outputs[output as keyof Outputs] === value) === (operator === "==");
    });
  }

  // The plan's answers, and what the workflow makes of one that is missing: a
  // check is skipped only when the plan said 'false'.
  const PLANS: [string, Outputs][] = [
    ["every check", { code: "true", database: "true", built: "true" }],
    ["no built-app tests", { code: "true", database: "true", built: "false" }],
    ["no database or built-app tests", { code: "true", database: "false", built: "false" }],
    ["the secret scan only", { code: "false", database: "false", built: "false" }],
    ["no answer, as when the plan step failed", { code: "", database: "", built: "" }],
    ["no answer about the database tests", { code: "true", database: "", built: "false" }],
    // As from a copy of the plan that is older than that answer.
    ["no answer about the built-app tests", { code: "true", database: "true", built: "" }],
    ["no answer about the built-app tests, and no database tests", { code: "true", database: "false", built: "" }],
    ["no answer about the code checks", { code: "", database: "false", built: "false" }],
  ];

  // USE-345: one job runs the code checks for every plan but the secret scan
  // only's. USE-294 and USE-292: each part of the database tests and of the
  // built-app tests has a job of its own, which runs when the plan asks for
  // them.
  it.each(PLANS)("runs each job when a plan of %s asks for it", (_, plan) => {
    expect(runs("checks", plan)).toBe(plan.code !== "false");
    for (const job of DATABASE_JOBS) expect(runs(job, plan), job).toBe(plan.code !== "false" && plan.database !== "false");
    for (const job of BUILT_JOBS) expect(runs(job, plan), job).toBe(plan.code !== "false" && plan.built !== "false");
    // For any plan, the same condition word for word.
    for (const job of BUILT_JOBS) expect(setting(job, "if"), job).toBe(setting("built-app-tests-1", "if"));
    for (const job of DATABASE_JOBS) expect(setting(job, "if"), job).toBe(setting("database-tests-1", "if"));
  });

  // USE-294 and USE-345: splitting the work between jobs checks nothing less.
  // For each plan, the checks that run, in whichever job and after each step's
  // own `if:`, are those it asks for, each once. The database tests and the
  // built-app tests run in parts, each part once and together every part. Each
  // built-app part's job builds the app before it, so the build runs once for
  // each part, or once on its own when they don't run. The database and
  // built-app tests each run after their job's local stack has started and been
  // waited for.
  const CHECKS = ["pnpm lint", "pnpm typecheck", "pnpm test", "pnpm build", "pnpm test:db", "pnpm test:built"];
  const PART_OF = { "pnpm test:built": "BUILT_PART", "pnpm test:db": "DATABASE_PART" };
  const partOf = (job: string, command: keyof typeof PART_OF) => jobs.get(job)?.match(new RegExp(`^ {6}${PART_OF[command]}: (.*)$`, "m"))?.[1];
  it.each(PLANS)("runs each check a plan of %s asks for once, in one job or another", (_, plan) => {
    const tested = plan.code !== "false" && plan.built !== "false";
    const ran: string[] = [];
    const parts = { "pnpm test:built": [] as string[], "pnpm test:db": [] as string[] };
    for (const job of [...jobs.keys()].filter((job) => job !== "secrets" && runs(job, plan))) {
      const list = steps(job);
      const wait = list.findIndex((step) => /^ {6}- name: Wait for local Supabase\n {8}wait-all:$/m.test(step));
      let built = -1;
      for (const [at, step] of list.entries()) {
        const [, command, args] = step.match(/^ {6}- run: (pnpm [\w:]+)(?: (.*))?$/m) ?? [];
        if (!command || !CHECKS.includes(command)) continue;
        const condition = stepCondition(step);
        if (condition && !holds(condition, plan, `${job}'s ${command}`)) continue;
        ran.push(command);
        if (command === "pnpm build") built = at;
        // Only the tests that run in parts take an argument: the job's part.
        if (command === "pnpm test:built") expect(built, `${job} runs ${command} without building the app first`).toBeGreaterThan(-1);
        if (command !== "pnpm test:db" && command !== "pnpm test:built") expect(args, `${job}'s ${command}`).toBeUndefined();
        else {
          expect(args, job).toBe(`--shard="$${PART_OF[command]}"`);
          parts[command].push(partOf(job, command) ?? `${job} names no part`);
          expect(wait, `${job} runs ${command} without waiting for its stack`).toBeGreaterThan(-1);
          expect(at, `${job} runs ${command} before its stack is up`).toBeGreaterThan(wait);
        }
      }
    }
    // Every part of each kind of tests once, and the parts are 1 to n of n.
    expect(parts["pnpm test:built"].toSorted()).toEqual(tested ? BUILT_PARTS : []);
    expect(parts["pnpm test:db"].toSorted()).toEqual(plan.code !== "false" && plan.database !== "false" ? DATABASE_PARTS : []);
    const expected = plan.code === "false" ? [] : ["pnpm lint", "pnpm typecheck", "pnpm test"];
    const builds = plan.code === "false" ? 0 : Math.max(parts["pnpm test:built"].length, 1);
    const inParts = Object.entries(parts).flatMap(([command, named]) => named.map(() => command));
    expect(ran.toSorted()).toEqual([...expected, ...Array(builds).fill("pnpm build"), ...inParts].toSorted());
  });

  // USE-345 and USE-418: the parts that the built-app tests' jobs name, and
  // those that the database tests' jobs name, each split as vitest splits it
  // with the sequencer the configuration gives it, run every test file of their
  // kind once between them: none is left out, and none runs in two jobs. Each
  // part has its own file to start with, from builtFirst
  // (tests/built-times.mjs) or databaseFirst (tests/db-times.mjs): with more
  // parts than that, a job would start with whichever file was next.
  it.each([
    ["built-app", "pnpm test:built", BUILT_PARTS, builtFirst, "../tests/built/"],
    ["database", "pnpm test:db", DATABASE_PARTS, databaseFirst, "../tests/db/"],
  ] as const)("runs every %s test file in exactly one of the jobs that run them", async (_, command, named, first, where) => {
    const parts = [...jobs.keys()].flatMap((job) => partOf(job, command) ?? []);
    expect(parts).toEqual(named);
    expect(first).toHaveLength(parts.length);
    const folder = fileURLToPath(new URL(where, import.meta.url));
    const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".test.ts"))
      .map((name) => path.join(folder, name));
    expect(files.length).toBeGreaterThan(parts.length);
    const Sequencer = config.test?.sequence?.sequencer;
    if (!Sequencer) throw new Error("vitest.config.mts gives vitest no sequencer");
    const ran: string[] = [];
    for (const part of parts) {
      const [index, count] = part.split("/").map(Number);
      const sequencer = new Sequencer({ config: { root: path.resolve(folder, "../.."), shard: { index, count } } } as ConstructorParameters<typeof Sequencer>[0]);
      const kept = await sequencer.shard(files.map((moduleId) => ({ moduleId }) as TestSpecification));
      expect(kept.length, part).toBeGreaterThan(0);
      ran.push(...kept.map((spec) => spec.moduleId));
    }
    expect(ran.toSorted()).toEqual(files.toSorted());
  });

  // USE-414: after a merge without the current main, the run on main is the
  // only one that checked those files together, so no later push may cancel it.
  it("lets a new push cancel a pull request's run before it, and never a run on main", () => {
    expect(workflow.match(/^\s*concurrency:/gm)).toHaveLength(1);
    const [, expression] = workflow.match(/\nconcurrency:\n {2}group: ci-\$\{\{ (.*) \}\}\n {2}cancel-in-progress: true\n/) ?? [];
    // For strings, GitHub's ==, && and || give what JavaScript's give.
    const group = (event_name: string, ref: string, sha: string) => String(runInNewContext(expression ?? "''", { github: { event_name, ref, sha } }));
    const [first, second] = ["1", "2"].map((digit) => digit.repeat(40)) as [string, string];
    expect(group("pull_request", "refs/pull/7/merge", first)).toBe(group("pull_request", "refs/pull/7/merge", second));
    expect(group("pull_request", "refs/pull/7/merge", first)).not.toBe(group("pull_request", "refs/pull/8/merge", first));
    expect(group("push", "refs/heads/main", first)).not.toBe(group("push", "refs/heads/main", second));
    expect(group("push", "refs/heads/main", first)).not.toBe(group("pull_request", "refs/pull/7/merge", first));
  });

  // USE-294: every job keeps a limit, so a hung step stops the run, and none
  // holds a pull request for more than 45 minutes.
  it("gives every job a time limit of at most 45 minutes", () => {
    for (const job of jobs.keys()) {
      const limit = setting(job, "timeout-minutes");
      expect(limit, job).toMatch(/^[1-9]\d*$/);
      expect(Number(limit), job).toBeLessThanOrEqual(45);
    }
  });

  // QA (USE-294): a failure in any check fails the run, so nothing in the
  // workflow, job or step, lets one pass with a failure. And every job runs
  // on GitHub's standard runner, free for a public repository, not a larger
  // one that is billed.
  it("lets no failure pass and runs every job on the standard runner", () => {
    expect(workflow).not.toMatch(/^\s*continue-on-error:/m);
    for (const job of jobs.keys()) expect(setting(job, "runs-on"), job).toBe("ubuntu-latest");
  });

  // USE-294: the first database tests' job starts its stack with copies of the
  // steps of the first built-app tests' job (the workflow says why they are
  // not aliases). Each copy is its step without the comments, and with the
  // plan's answer for the database tests in place of the one for the built-app
  // tests, so the two cannot drift. USE-345 and USE-418: the other jobs of each
  // kind run the first one's steps, an alias, so nothing there can drift either.
  it("starts the database tests' stack with the same steps as the built-app tests' jobs", () => {
    const bare = (step: string) =>
      step
        .split("\n")
        .filter((line) => !/^\s*#/.test(line))
        .join("\n")
        .trimEnd();
    expect(BUILT_JOBS.map((job) => setting(job, "steps"))).toEqual(["&built-app-tests", ...BUILT_JOBS.slice(1).map(() => "*built-app-tests")]);
    expect(DATABASE_JOBS.map((job) => setting(job, "steps"))).toEqual(["&database-tests", ...DATABASE_JOBS.slice(1).map(() => "*database-tests")]);
    const code = steps("built-app-tests-1").map((step) => bare(step).replaceAll("needs.secrets.outputs.built", "needs.secrets.outputs.database"));
    const database = steps("database-tests-1").map(bare);
    const last = database.at(-1);
    expect(last).toBe("      - run: pnpm test:db --shard=\"$DATABASE_PART\"\n        if: needs.secrets.outputs.database != 'false'");
    const copies = database.slice(0, -1);
    expect(copies.map((step) => step.split("\n")[0])).toEqual([
      "      - name: Reserve the local stack's ports",
      "      - uses: actions/checkout@v7",
      "      - uses: pnpm/action-setup@v6",
      "      - uses: actions/setup-node@v7",
      "      - uses: supabase/setup-cli@v3",
      "      - name: Check that the Supabase CLI is the locked one",
      "      - name: Start local Supabase and apply migrations (in the background)",
      "      - run: pnpm install --frozen-lockfile",
      "      - name: Wait for local Supabase",
      "      - name: Check that the local stack answers only on this computer",
    ]);
    // Each is its step in `checks`, word for word, and in the same order.
    const at = copies.map((copy) => code.indexOf(copy));
    for (const [i, copy] of copies.entries()) expect(at[i], copy.split("\n")[0]).toBeGreaterThan(-1);
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    // test:db runs only here, and test:built only in the built-app tests' jobs.
    expect(code.filter((step) => step.includes("pnpm test:db"))).toEqual([]);
    expect(database.filter((step) => step.includes("pnpm test:built"))).toEqual([]);
    expect(steps("checks").map(bare).filter((step) => /pnpm test:(db|built)|db-start/.test(step))).toEqual([]);
  });

  // QA (USE-64): what keeps a failed plan from skipping checks. Without
  // !cancelled() a failed secret scan job skips the code jobs; without needs,
  // the plan's outputs are empty and the job without database tests never runs.
  it("QA: runs the code jobs after the secret scan job even when it failed, and the scan even when the plan failed", () => {
    for (const job of ["checks", ...BUILT_JOBS, ...DATABASE_JOBS]) {
      expect(setting(job, "needs"), job).toBe("secrets");
      expect(setting(job, "if"), job).toMatch(/^\$\{\{ !cancelled\(\) && /);
    }
    expect(jobs.get("secrets")).toMatch(/\n {6}- name: Scan the full history with gitleaks\n {8}if: \$\{\{ !cancelled\(\) \}\}\n/);
    // Every step that depends on the database or built-app tests skips only on
    // an exact 'false' for them. Since USE-294, test:db's step is in the
    // database tests' jobs, with the steps that start their own stacks, and
    // since USE-345 test:built's is in the built-app tests' jobs. The steps of
    // each kind's other jobs are the first one's.
    for (const [job, count, output] of [["built-app-tests-1", 8, "built"], ["database-tests-1", 6, "database"]] as const) {
      const conditions = [...(jobs.get(job) ?? "").matchAll(/^ {8}if: (.*)$/gm)].map(([, condition]) => condition);
      expect(conditions, job).toHaveLength(count);
      for (const condition of conditions) expect(condition, job).toBe(`needs.secrets.outputs.${output} != 'false'`);
    }
    // The code checks' job builds the app only on an exact 'false', the one
    // answer that skips the built-app tests' jobs, which build it otherwise.
    const own = [...(jobs.get("checks") ?? "").matchAll(/^ {8}if: (.*)$/gm)].map(([, condition]) => condition);
    expect(own).toEqual(["needs.secrets.outputs.built == 'false'"]);
    expect(steps("checks").find((step) => stepCondition(step) !== undefined)?.split("\n")[0]).toBe("      - run: pnpm build");
    for (const job of BUILT_JOBS) expect(setting(job, "if"), job).toContain("needs.secrets.outputs.built != 'false'");
    // The secret scan's job hands on each answer under its own name.
    for (const output of ["code", "database", "built"]) expect(jobs.get("secrets")).toContain(`\n      ${output}: \${{ steps.plan.outputs.${output} }}\n`);
  });

  // USE-202: with `latest`, a new gitleaks release could fail main with no
  // change in the repository, so the scan runs one release, pinned by its
  // digest, with the flags that make a finding fail the job.
  it("scans with one exact gitleaks release, pinned by its digest", () => {
    expect(jobs.get("secrets")).toMatch(
      /\n {10}docker run --rm -v "\$PWD:\/repo" ghcr\.io\/gitleaks\/gitleaks:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64} \\\n {12}git \/repo --redact --no-banner --exit-code 1\n/,
    );
  });

  // A line without its commit ignores the finding in every commit, a new real
  // secret at the same place included. So each line names one finding in full.
  it("ignores only whole fingerprints, one finding each", () => {
    const lines = read(".gitleaksignore").split("\n").filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/^[0-9a-f]{40}:[^:\s]+:[a-z0-9-]+:\d+$/);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("stops a slow plan before it can hold up the secret scan", () => {
    const secrets = jobs.get("secrets") ?? "";
    const start = secrets.indexOf("\n      - name: Work out which checks this change needs\n");
    expect(start).toBeGreaterThan(-1);
    const step = secrets.slice(start, secrets.indexOf("\n      - ", start + 1));
    expect(step.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1]).toBe("3");
    // The job's own limit leaves the scan time after a plan that timed out.
    expect(Number(setting("secrets", "timeout-minutes"))).toBeGreaterThanOrEqual(10);
  });

  it("reserves every port of the local stack that Linux could hand out, before anything else runs", () => {
    // The built-app tests' jobs share their steps, and this is the first.
    const checks = jobs.get("built-app-tests-1") ?? "";
    expect(checks.slice(checks.indexOf("steps: &built-app-tests")).match(/^ {6}- (.*)$/m)?.[1]).toBe("name: Reserve the local stack's ports");
    for (const job of BUILT_JOBS.slice(1)) expect(setting(job, "steps"), job).toBe("*built-app-tests");
    // It runs whenever the local stack starts.
    const condition = (step: string) => {
      const start = checks.indexOf(`\n      - name: ${step}\n`);
      return start === -1 ? undefined : checks.slice(start, checks.indexOf("\n      - ", start + 1)).match(/^ {8}if: (.*)$/m)?.[1];
    };
    expect(condition("Reserve the local stack's ports")).toBe("needs.secrets.outputs.built != 'false'");
    expect(condition("Start local Supabase and apply migrations (in the background)")).toBe("needs.secrets.outputs.built != 'false'");
    // USE-294: each of the database tests' jobs starts a stack of its own, so
    // it reserves the ports first too.
    for (const job of DATABASE_JOBS) {
      expect(steps(job)[0]?.split("\n")[0], job).toBe("      - name: Reserve the local stack's ports");
      expect(stepCondition(steps(job)[0] ?? ""), job).toBe("needs.secrets.outputs.database != 'false'");
    }
    expect(workflow).toContain('sudo sysctl -w "net.ipv4.ip_local_reserved_ports=$first-$last"');
    const [first, last] = (workflow.match(/^ +first=(\d+) last=(\d+)$/m) ?? []).slice(1).map(Number);
    expect(first).toBeLessThanOrEqual(last);
    // Every port the stack's configuration sets, commented-out ones aside.
    const ports = [...read("supabase/config.toml").matchAll(/^[ \t]*\w*port[ \t]*=[ \t]*(\d+)/gm)].map(([, port]) => Number(port));
    expect(ports).toContain(54321);
    // Linux's local range on the runner (Ubuntu's default).
    const handedOut = ports.filter((port) => port >= 32768 && port <= 60999);
    expect(handedOut.filter((port) => port < first || port > last)).toEqual([]);
  });

  // USE-135: the secret scan job, which has the history, fails a change to a
  // line of the word cutter's versions.txt that was there before. The step's
  // script runs here as GitHub runs it (`bash -e`, and with pipefail, as
  // `shell: bash` would), in throwaway repositories.
  describe("the check that no version line of the word cutter changes", () => {
    const VERSIONS_FILE = "src/lib/search/words/versions.txt";
    const secrets = jobs.get("secrets") ?? "";
    const start = secrets.indexOf("\n      - name: Check that no version line of the word cutter changes\n");
    const next = secrets.indexOf("\n      - ", start + 1);
    const step = start === -1 ? "" : secrets.slice(start + 1, next === -1 ? undefined : next);
    // The lines under `run: |`, indented by ten spaces.
    const body = step.slice(step.indexOf("        run: |\n") + "        run: |\n".length).split("\n");
    const end = body.findIndex((line) => line !== "" && !line.startsWith(" ".repeat(10)));
    const script = body
      .slice(0, end === -1 ? undefined : end)
      .map((line) => line.slice(10))
      .join("\n");

    let repositories = 0;
    /** The script's exit status, with versions.txt as `before` in the base commit and as `after` in the files checked out. */
    function check(before: string | null, after: string | null, { base = true } = {}) {
      const repo = repository(`versions-${++repositories}`);
      if (before !== null) repo.write(VERSIONS_FILE, before);
      const sha = repo.commit("base");
      if (after === null) rmSync(path.join(repo.dir, VERSIONS_FILE));
      else repo.write(VERSIONS_FILE, after);
      const env = { ...GIT_ENV, BEFORE_SHA: base ? sha : "" };
      const [plain, pipefail] = [["-e"], ["--noprofile", "--norc", "-eo", "pipefail"]].map(
        (flags) => spawnSync("bash", [...flags, "-c", script], { cwd: repo.dir, env, encoding: "utf8" }).status,
      );
      expect(pipefail).toBe(plain);
      return plain;
    }

    it("runs on every pull request and push, whatever failed before it, against the base or main before the push", () => {
      expect(step).toMatch(/^ {8}if: \$\{\{ !cancelled\(\) \}\}$/m);
      expect(step).toContain("BEFORE_SHA: ${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.event.before }}");
      expect(script).toMatch(new RegExp(`^file=${VERSIONS_FILE}$`, "m"));
      expect(read(VERSIONS_FILE)).toMatch(/^1 [0-9a-f]{64}$/m);
    });

    const COMMENTS = "# Lines are only added.\n\n";
    it.each([
      ["a line is added", 0, `${COMMENTS}1 aaa\n`, `${COMMENTS}1 aaa\n2 bbb\n`],
      ["only the comments and blank lines change", 0, `${COMMENTS}1 aaa\n`, "# Other words.\n1 aaa\n\n2 bbb\n"],
      ["the file is new", 0, null, "1 aaa\n"],
      ["the file held no version yet", 0, COMMENTS, "1 bbb\n"],
      ["version 1's digest is changed in place, in both lists", 1, `${COMMENTS}1 aaa\n`, `${COMMENTS}1 bbb\n`],
      ["an older version's digest is changed", 1, "1 aaa\n2 bbb\n", "1 aaa\n2 ccc\n3 ddd\n"],
      ["a line is removed", 1, "1 aaa\n2 bbb\n", "1 aaa\n"],
      ["a line is put before the old ones", 1, "1 aaa\n", "0 zzz\n1 aaa\n"],
      ["the file is removed", 1, "1 aaa\n", null],
    ])("when %s, exits %i", (_, status, before, after) => {
      expect(check(before, after)).toBe(status);
    });

    it("passes when there is no commit to compare with", () => {
      expect(check("1 aaa\n", "1 bbb\n", { base: false })).toBe(0);
    });

    // USE-152: while GitHub Actions has no minutes, a pull request is merged
    // on QA's local runs of `pnpm check` and the other checks (CLAUDE.md), so
    // `pnpm check` runs the step too, on this checkout's versions.txt against
    // origin/main. CI's code jobs check out one commit, so this checks
    // nothing there: a pull request's checkout has no origin/main and skips
    // it, and a push to main's makes origin/main that commit. The secret scan
    // job runs the step against the base, or main before the push, instead.
    const root = fileURLToPath(new URL("../", import.meta.url));
    const originMain = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"], { cwd: root, encoding: "utf8" });
    const main = originMain.status === 0 ? originMain.stdout.trim() : null;
    it.skipIf(main === null && Boolean(process.env.CI))("keeps every version line that origin/main has, on this checkout", () => {
      expect(main, "There is no origin/main to compare versions.txt with: run `git fetch origin main`.").not.toBeNull();
      const run = spawnSync("bash", ["-e", "-c", script], { cwd: root, env: { ...process.env, BEFORE_SHA: main ?? "" }, encoding: "utf8" });
      expect(
        run.status,
        `${run.stdout}${run.stderr}Compared with origin/main at ${main}. If main has a version line this branch lacks, merge origin/main into it.`,
      ).toBe(0);
    });
  });
});
