import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createWorkerLogger } from "./log";
import { createQueue, QueueError, type BackupObjectPut } from "./queue";

// The daily backup's calls through the service-key client (USE-47), against a
// pretend database and storage service. The real functions are tested in
// tests/db/backup.test.ts.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const ITEM = "00000000-0000-4000-8000-0000000000a1";
const RPC = "http://127.0.0.1:9/rest/v1/rpc/";
const HEX = "ab".repeat(32);

type Answer = (body: Record<string, unknown>) => Response | Promise<Response>;

function service(answers: Record<string, Answer>, storage: (url: string) => Response = () => new Response(null, { status: 404 })) {
  const calls: { name: string; body: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(RPC)) {
      const name = url.slice(RPC.length).split("?")[0];
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      calls.push({ name, body });
      const answer = answers[name];
      return answer ? answer(body) : Response.json({ message: "not here" }, { status: 404 });
    }
    reads.push(url);
    return storage(url);
  };
  const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
  return { queue: createQueue(client, { fileTimeoutMs: 2000, timeoutMs: 2000, log: createWorkerLogger(() => {}) }), calls, reads };
}

const row = (index: number) => ({
  kind: "item",
  item_id: ITEM,
  name: `o/${String(index).padStart(52, "a").replace(/[0-9]/g, (digit) => "abcdefghij"[Number(digit)])}`,
  fingerprint: HEX,
  content_sha256: HEX,
  version_id: `4_z${index}`,
  size: index,
  checked_at: null,
});

const put = (index: number): BackupObjectPut => ({ kind: "item", itemId: ITEM, name: row(index).name, fingerprint: HEX, contentSha256: HEX, versionId: `4_z${index}`, size: index });

describe("the backup's bookkeeping calls", () => {
  it("read every page of the account's rows, naming the account in each call", async () => {
    const all = Array.from({ length: 1500 }, (_, index) => row(index));
    const { queue, calls } = service({
      backup_objects_of: ({ p_after }) => {
        const start = p_after === null ? 0 : all.findIndex((entry) => entry.name === p_after) + 1;
        return Response.json(all.slice(start, start + 1000));
      },
    });

    const rows = await queue.backupObjectsOf({ userId: A });

    expect(rows).toHaveLength(1500);
    expect(rows[0]).toEqual({ kind: "item", itemId: ITEM, name: all[0].name, fingerprint: HEX, contentSha256: HEX, versionId: "4_z0", size: 0, checkedAt: null });
    expect(calls.map((call) => call.body)).toEqual([
      { p_user_id: A, p_after: null, p_limit: 1000 },
      { p_user_id: A, p_after: all[999].name, p_limit: 1000 },
    ]);
  });

  it("refuse a row that is not one of theirs in shape", async () => {
    for (const bad of [{ ...row(1), name: "o/../x" }, { ...row(1), fingerprint: "zz" }, { ...row(1), checked_at: "not a time" }, { ...row(1), kind: "other" }]) {
      const { queue } = service({ backup_objects_of: () => Response.json([bad]) });
      await expect(queue.backupObjectsOf({ userId: A })).rejects.toThrow(QueueError);
    }
  });

  it("record in pieces of 1000, and mark the account finished only with the last piece", async () => {
    const { queue, calls } = service({ backup_record: () => new Response(null, { status: 204 }) });
    const puts = Array.from({ length: 2001 }, (_, index) => put(index));

    await queue.backupRecord({ userId: B }, puts, ["o/old"], true);

    expect(calls.map((call) => [call.body.p_user_id, (call.body.p_put as unknown[]).length, call.body.p_forget, call.body.p_checked])).toEqual([
      [B, 1000, ["o/old"], false],
      [B, 1000, [], false],
      [B, 1, [], true],
    ]);
    expect((calls[0].body.p_put as Record<string, unknown>[])[5]).toEqual({ kind: "item", item_id: ITEM, name: row(5).name, fingerprint: HEX, content_sha256: HEX, version_id: "4_z5", size: "5" });
  });

  it("send one call when there is nothing to record but the finish", async () => {
    const { queue, calls } = service({ backup_record: () => new Response(null, { status: 204 }) });
    await queue.backupRecord({ userId: B }, [], [], true);
    expect(calls.map((call) => call.body)).toEqual([{ p_user_id: B, p_put: [], p_forget: [], p_checked: true }]);
  });

  it("count what was read for the account and answer the cycle's estimate", async () => {
    const { queue, calls } = service({ count_backup_read: () => Response.json(123456) });

    expect(await queue.countBackupRead({ userId: A }, 1000.2)).toBe(123456);
    expect(calls).toEqual([{ name: "count_backup_read", body: { p_user_id: A, p_bytes: 1001 } }]);

    const broken = service({ count_backup_read: () => Response.json("lots") });
    await expect(broken.queue.countBackupRead({ userId: A }, 1)).rejects.toThrow(QueueError);
  });
});

describe("the backup's image read", () => {
  it("reads only inside the account's folder, and asks storage nothing otherwise", async () => {
    const { queue, reads } = service({});
    const heard: number[] = [];

    expect(await queue.readFileForBackup({ userId: A }, `${B}/${ITEM}.png`, { maxBytes: 100, tally: (bytes) => heard.push(bytes) })).toEqual({ status: "refused" });
    expect(await queue.readFileForBackup({ userId: A }, `${A}/../${B}/${ITEM}.png`, { maxBytes: 100, tally: (bytes) => heard.push(bytes) })).toEqual({ status: "refused" });
    expect(reads).toEqual([]);
    expect(heard).toEqual([]);
  });

  it("hands every byte to the tally, and neither counts the read itself nor asks for the person's image allowance", async () => {
    const { queue, reads, calls } = service({}, () => new Response(new Uint8Array([1, 2, 3, 4, 5])));
    const heard: number[] = [];

    const read = await queue.readFileForBackup({ userId: A }, `${A}/${ITEM}.png`, { maxBytes: 100, tally: (bytes) => heard.push(bytes) });

    expect(read).toEqual({ status: "ok", data: new Uint8Array([1, 2, 3, 4, 5]) });
    expect(heard.reduce((sum, bytes) => sum + bytes, 0)).toBe(5);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain(`${A}/${ITEM}.png`);
    // count_file_read and file_read_budget are the person's (USE-108, USE-166): never called here.
    expect(calls).toEqual([]);
  });

  it("stops at the size limit, having told the tally what it took", async () => {
    const { queue } = service({}, () => new Response(new Uint8Array(300)));
    const heard: number[] = [];

    expect(await queue.readFileForBackup({ userId: A }, `${A}/${ITEM}.png`, { maxBytes: 100, tally: (bytes) => heard.push(bytes) })).toEqual({ status: "too_large" });
    expect(heard.reduce((sum, bytes) => sum + bytes, 0)).toBeGreaterThan(100);
  });

  it("answers missing for a file storage does not have", async () => {
    const { queue } = service({}, () => Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 400 }));
    expect(await queue.readFileForBackup({ userId: A }, `${A}/${ITEM}.png`, { maxBytes: 100, tally: () => {} })).toEqual({ status: "missing" });
  });
});
