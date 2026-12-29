import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createQueue, QueueError } from "./queue";

// The capacity check's one call (USE-108) against a pretend database. The
// real one is used in tests/db/capacity.test.ts.

type Seen = { url: string; body: unknown };

function service(answer: () => Response | Promise<Response>, timeoutMs = 2000) {
  const requests: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    return answer();
  };
  const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
  return { queue: createQueue(client, { timeoutMs }), requests };
}

const ARGS = { share: 80, dbLimit: 500_000_000, storageLimit: 1_000_000_000, egressLimit: 5_000_000_000, otherPercent: 25 };
const ROW = { db_percent: 41, storage_percent: 12, egress_percent: 63, closed: false };

describe("checkCapacity", () => {
  it("calls check_capacity with the share and limits, names no account, and answers four numbers", async () => {
    const { queue, requests } = service(() => Response.json([ROW]));
    expect(await queue.checkCapacity(ARGS)).toEqual({ db: 41, storage: 12, egress: 63, closed: false });
    expect(requests).toEqual([
      {
        url: "http://127.0.0.1:9/rest/v1/rpc/check_capacity",
        body: { p_share: 80, p_db_limit: 500_000_000, p_storage_limit: 1_000_000_000, p_egress_limit: 5_000_000_000, p_other_percent: 25 },
      },
    ]);
  });

  it.each([
    ["no row", []],
    ["two rows", [ROW, ROW]],
    ["a field more", [{ ...ROW, user_id: "0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11" }]],
    ["a negative percent", [{ ...ROW, db_percent: -1 }]],
    ["a fraction", [{ ...ROW, egress_percent: 1.5 }]],
    ["closed as text", [{ ...ROW, closed: "false" }]],
    ["not a list", ROW],
  ])("refuses an answer with %s", async (_name, body) => {
    const { queue } = service(() => Response.json(body));
    await expect(queue.checkCapacity(ARGS)).rejects.toThrow(new QueueError("capacity"));
  });

  // Its own limit is part of the test: with the 50 ms ignored, the call would
  // still give up, after its usual 5 seconds (USE-234).
  it("fails with only the operation's name on a database error or a timeout", async () => {
    const failed = service(() => Response.json({ code: "22023", message: "check_capacity: invalid arguments" }, { status: 400 }));
    await expect(failed.queue.checkCapacity(ARGS)).rejects.toThrow("queue capacity failed");
    const slow = service(() => new Promise<Response>(() => {}), 50);
    await expect(slow.queue.checkCapacity(ARGS)).rejects.toThrow("queue capacity failed");
  }, 3_000);
});

// USE-108, threat 235: the egress estimate counts the worker's file reads, so
// a second service-key download elsewhere in the worker would read without
// being counted. Since USE-47 the one download is a helper with two callers:
// readFile, which counts what it read, and the daily backup's read, which
// hands every byte to the backup run, and the run counts them through
// count_backup_read (src/lib/worker/backup/run.test.ts checks that it does).
describe("the worker's storage downloads", () => {
  /** Every module of the worker, tests left out, with its source. */
  function workerSources(): { file: string; source: string }[] {
    const root = fileURLToPath(new URL(".", import.meta.url));
    const found: { file: string; source: string }[] = [];
    const walk = (folder: string, path: string) => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(`${folder}/${entry.name}`, `${path}${entry.name}/`);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push({ file: `${path}${entry.name}`, source: readFileSync(`${folder}/${entry.name}`, "utf8") });
      }
    };
    walk(root, "");
    return found;
  }

  it("are one, in queue.ts's download helper, called only by readFile, which counts, and the backup's read", () => {
    const sources = workerSources();
    expect(sources.length).toBeGreaterThan(10);
    const downloads = sources.flatMap(({ file, source }) => [...source.matchAll(/\.download\s*\(/g)].map(() => file));
    expect(downloads).toEqual(["queue.ts"]);
    const queue = sources.find(({ file }) => file === "queue.ts")!.source;
    expect(queue.match(/\.storage\.from\(BUCKET\)\.download\(/g)).toHaveLength(1);
    const start = queue.indexOf("async function download(");
    expect(queue.slice(start, queue.indexOf("\n  }\n", start))).toContain(".storage.from(BUCKET).download(");
    // The helper's only callers, by name: nothing else reaches it.
    expect([...queue.matchAll(/\bdownload\(/g)].length).toBe(4);
    expect([...queue.matchAll(/\bdownload\("([a-z_]+)"/g)].map((found) => found[1])).toEqual(["read_file", "read_backup_file"]);
    const readFile = queue.slice(queue.indexOf("async readFile("), queue.indexOf("countFileRead,", queue.indexOf("async readFile(")));
    expect(readFile).toContain('download("read_file", path, maxBytes, signal, ');
    expect(readFile).toMatch(/finally \{\s*if \(size > 0\) await countFileRead\(owner, size\);/);
    const backupRead = queue.slice(queue.indexOf("async readFileForBackup("));
    expect(backupRead).toContain('return download("read_backup_file", path, maxBytes, signal, tally);');
    // In the backup, the run alone reads images, and counts every byte its tally heard.
    const reading = sources.filter(({ source }) => source.includes(".readFileForBackup(")).map(({ file }) => file);
    expect(reading).toEqual(["backup/run.ts"]);
  });
});
