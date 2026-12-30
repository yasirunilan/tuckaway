import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { A as OWNER, FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";

import { createQueue, DEFAULT_ORPHAN_REMOVE_TIMEOUT_MS, QueueError } from "./queue";

// The sweep's calls (USE-28) against a pretend database and storage service.
// The real ones are used in tests/db/orphan-files.test.ts.

const owner = { userId: OWNER };
const PATH = `${OWNER}/${FILE}`;

type Seen = { method: string; url: string; body: unknown };
type Answer = (seen: Seen) => Response | Promise<Response>;

function service(answer: Answer, { timeoutMs = 2000, orphanRemoveTimeoutMs = 2000 } = {}) {
  const requests: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const seen: Seen = { method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null };
    requests.push(seen);
    return answer(seen);
  };
  const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
  return { queue: createQueue(client, { timeoutMs, orphanRemoveTimeoutMs }), requests };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

describe("removing a page of unconfirmed uploads", () => {
  it.each(REFUSED_PATHS)("refuses %s without asking storage", async (_name, path) => {
    const { queue, requests } = service(() => json([]));
    expect(await queue.removeFiles(owner, [path])).toEqual({ removed: 0, refused: 1 });
    expect(requests).toEqual([]);
  });

  it("sends only the paths in the owner's folder, in one call, and counts what storage reports deleted", async () => {
    const other = `${OWNER}/44444444-4444-4444-8444-444444444444.png`;
    const { queue, requests } = service(() => json([{ name: PATH }, { name: other }]));
    const refused = REFUSED_PATHS.map(([, path]) => path);
    expect(await queue.removeFiles(owner, [refused[0], PATH, refused[1], other])).toEqual({ removed: 2, refused: 2 });
    expect(requests).toEqual([{ method: "DELETE", url: "http://127.0.0.1:9/storage/v1/object/items", body: { prefixes: [PATH, other] } }]);
  });

  it("counts a file storage did not report as not removed", async () => {
    const { queue } = service(() => json([]));
    expect(await queue.removeFiles(owner, [PATH])).toEqual({ removed: 0, refused: 0 });
  });

  it("never counts more than it sent", async () => {
    const { queue } = service(() => json([{}, {}, {}]));
    expect(await queue.removeFiles(owner, [PATH])).toEqual({ removed: 1, refused: 0 });
  });

  it("throws a QueueError that names no path when storage fails", async () => {
    const { queue } = service(() => json({ statusCode: "500", error: "x", message: `failed ${PATH}` }, 500));
    const error = await queue.removeFiles(owner, [PATH]).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(QueueError);
    expect(String((error as Error).message)).toBe("queue remove_orphans failed");
  });

  // The test's limit is part of it: with the 20 ms ignored, the removal would
  // still give up, after its usual 10 seconds (USE-234).
  it("gives up at its own time limit, 10 seconds by default", async () => {
    expect(DEFAULT_ORPHAN_REMOVE_TIMEOUT_MS).toBe(10_000);
    const { queue } = service(() => new Promise<Response>(() => {}), { orphanRemoveTimeoutMs: 20 });
    await expect(queue.removeFiles(owner, [PATH])).rejects.toBeInstanceOf(QueueError);
  }, 3_000);
});

describe("listing", () => {
  it("asks for the owners with the cap and reads ids only", async () => {
    const { queue, requests } = service(() => json([OWNER]));
    expect(await queue.orphanOwners(20)).toEqual([OWNER]);
    expect(requests).toEqual([{ method: "POST", url: "http://127.0.0.1:9/rest/v1/rpc/orphan_file_owners", body: { p_limit: 20 } }]);
  });

  it("refuses an owners answer that is not a list of ids", async () => {
    await expect(service(() => json(["not-an-id"])).queue.orphanOwners(20)).rejects.toBeInstanceOf(QueueError);
  });

  it("lists one owner's files after a name, with the owner's id", async () => {
    const { queue, requests } = service(() => json([PATH]));
    expect(await queue.listOrphans(owner, "x", 50)).toEqual([PATH]);
    expect(requests).toEqual([{ method: "POST", url: "http://127.0.0.1:9/rest/v1/rpc/list_orphan_files", body: { p_user_id: OWNER, p_after: "x", p_limit: 50 } }]);
  });

  it("throws a QueueError when the database fails", async () => {
    const failing = () => json({ code: "22023", message: "bad" }, 400);
    await expect(service(failing).queue.orphanOwners(1)).rejects.toBeInstanceOf(QueueError);
    await expect(service(failing).queue.listOrphans(owner, null, 1)).rejects.toBeInstanceOf(QueueError);
  });
});
