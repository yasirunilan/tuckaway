import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// Runs the project's real ESLint configuration over small pieces of source,
// as if they were saved at the given path. This is the rule that keeps every
// test file that claims through the queue on the list of files that run alone
// on a shared local stack (tests/db/stack-alone.json, USE-44).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const LISTED = Object.keys(JSON.parse(readFileSync(path.join(root, "tests/db/stack-alone.json"), "utf8")));
const UNLISTED = "tests/db/not-on-the-list.test.ts";
let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: root });
});

// What a test file would have imported, so each form below parses as it would there.
const PRELUDE = `declare const admin: { rpc: (name: string, args?: unknown) => unknown };
declare const queue: { claimJobs: (options: unknown) => unknown; claimEmbedJobs: (options: unknown) => unknown; claimCleanups: (options: unknown) => unknown; orphanOwners: (limit: number) => unknown };
declare const worker: { runWorker: (...args: unknown[]) => unknown; startWorkerRun: () => unknown; runCleanupLane: (...args: unknown[]) => unknown; runOrphanLane: (...args: unknown[]) => unknown };
declare function claim(options?: unknown): unknown;
declare function claimed(): unknown;
declare function runWorker(...args: unknown[]): unknown;
declare function startWorkerRun(): unknown;
declare function runCleanupLane(...args: unknown[]): unknown;
declare function runOrphanLane(...args: unknown[]): unknown;
declare const sql: (strings: TemplateStringsArray, ...values: unknown[]) => unknown;
declare const unsafe: (text: string) => unknown;
`;

const probe = (...lines: string[]) => `${PRELUDE}export async function probe() {\n  ${lines.join("\n  ")}\n}\n`;

async function refusals(file: string, source: string): Promise<string[]> {
  const [result] = await eslint.lintText(source, { filePath: path.join(root, file) });
  // A parse error would make "no refusals" meaningless.
  expect(result.messages.filter((message) => message.fatal)).toEqual([]);
  return result.messages.filter((message) => message.ruleId === "no-restricted-syntax").map((message) => message.message);
}

const REFUSED: [name: string, line: string][] = [
  ["claim_jobs through the database API", `admin.rpc("claim_jobs", {});`],
  ["claim_image_cleanups through the database API", `admin.rpc("claim_image_cleanups", {});`],
  ["claim_embed_jobs through the database API (USE-51)", `admin.rpc("claim_embed_jobs", {});`],
  ["the queue's embed-only claim", "queue.claimEmbedJobs({});"],
  ["claim_embed_jobs in SQL", "sql`select * from public.claim_embed_jobs(1, 1, 1)`;"],
  ["record_ai_credit through the database API", `admin.rpc("record_ai_credit", {});`],
  ["a function name written as a template", "admin.rpc(`claim_jobs`, {});"],
  ["a worker run", "runWorker({});"],
  ["a worker run as the app starts one", "startWorkerRun();"],
  ["the clean-up lane on its own", "runCleanupLane({}, {}, {});"],
  ["a worker run through a module object", "worker.runWorker({});"],
  ["startWorkerRun through a module object", "worker.startWorkerRun();"],
  ["runCleanupLane through a module object", "worker.runCleanupLane({}, {}, {});"],
  ["claim() from queue-helpers.ts", "claim();"],
  ["the queue's claim of jobs", "queue.claimJobs({});"],
  ["the queue's claim of clean-ups", "queue.claimCleanups({});"],
  ["orphan_file_owners through the database API (USE-28)", `admin.rpc("orphan_file_owners", {});`],
  ["orphan_file_owners in SQL", "sql`select * from public.orphan_file_owners(20)`;"],
  ["the queue's list of accounts with uploads to sweep", "queue.orphanOwners(20);"],
  ["the sweep on its own", "runOrphanLane({}, {}, {});"],
  ["the sweep through a module object", "worker.runOrphanLane({}, {}, {});"],
  ["claim_jobs in SQL", "sql`select * from public.claim_jobs(1, 1, 1, 300, array['note'])`;"],
  ["claim_image_cleanups in SQL", "sql`select * from public.claim_image_cleanups(1, 300)`;"],
  ["record_ai_credit in SQL", "sql`select public.record_ai_credit(${'x'}, true)`;"],
  ["the claim lock", "sql`select pg_advisory_lock(hashtext('tuckaway.claim_jobs'))`;"],
  ["SQL in a plain string", `unsafe("select * from claim_jobs(1)");`],
];

const ALLOWED: [name: string, line: string][] = [
  ["the functions' names in a list", `void ["claim_jobs", "claim_embed_jobs", "claim_image_cleanups", "record_ai_credit", "startWorkerRun", "runCleanupLane"];`],
  ["the end of an embed-only job", `admin.rpc("finish_embed_job", {});`],
  ["a catalog query that names them", "sql`select proname from pg_proc where proname in ('claim_jobs', 'claim_image_cleanups')`;"],
  ["another function through the database API", `admin.rpc("release_job", {});`],
  ["one account's uploads to sweep, which names one account", `admin.rpc("list_orphan_files", {});`],
  ["a function whose name only starts like claim", "claimed();"],
];

describe("a test file that is not on the list", () => {
  it.each(REFUSED)("is refused %s", async (_name, line) => {
    const found = await refusals(UNLISTED, probe(line));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("tests/db/stack-alone.json");
  }, 60_000);

  it.each(ALLOWED)("may use %s", async (_name, line) => {
    expect(await refusals(UNLISTED, probe(line))).toEqual([]);
  }, 60_000);
});

describe("where the rule does not apply", () => {
  const everything = probe(...REFUSED.map(([, line]) => line));

  it.each(LISTED)("%s, which is on the list", async (file) => {
    expect(await refusals(file, everything)).toEqual([]);
  }, 60_000);

  it.each([
    // The helpers that define the claims, which test files then call.
    "tests/db/queue-helpers.ts",
    // The app's own unit tests, which run no database.
    "src/lib/worker/start.test.ts",
  ])("%s", async (file) => {
    expect(await refusals(file, everything)).toEqual([]);
  }, 60_000);
});
