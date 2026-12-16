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

  it("fails with only the operation's name on a database error or a timeout", async () => {
    const failed = service(() => Response.json({ code: "22023", message: "check_capacity: invalid arguments" }, { status: 400 }));
    await expect(failed.queue.checkCapacity(ARGS)).rejects.toThrow("queue capacity failed");
    const slow = service(() => new Promise<Response>(() => {}), 50);
    await expect(slow.queue.checkCapacity(ARGS)).rejects.toThrow("queue capacity failed");
  });
});
