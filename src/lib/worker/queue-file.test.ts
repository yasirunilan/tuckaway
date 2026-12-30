import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createWorkerLogger } from "./log";
import { createQueue, DEFAULT_FILE_TIMEOUT_MS, QueueError, type ClaimedJob } from "./queue";
import { WORKER_LIMITS } from "./run";

// The worker's one read from file storage, against a pretend storage service.
// The real one is used in tests/db/image.test.ts.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const job: ClaimedJob = {
  jobId: "00000000-0000-4000-8000-000000000001",
  userId: A,
  itemId: "00000000-0000-4000-8000-000000000003",
  kind: "enrich",
  attempts: 1,
  maxAttempts: 5,
  lockToken: "00000000-0000-4000-8000-000000000004",
  priority: 0,
};
const PATH = `${A}/file.png`;

type Answer = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

const COUNT_URL = "http://127.0.0.1:9/rest/v1/rpc/count_file_read";
const BUDGET_URL = "http://127.0.0.1:9/rest/v1/rpc/file_read_budget";

/** The database's answer while the account is under its image allowance (USE-166): no time. */
const underBudget = () => Response.json(null);

/**
 * A pretend storage service, and a pretend database that takes the egress
 * count of each read (USE-108) and answers whether the account is at its
 * image allowance (USE-166): `counts` and `budgets` hold what each call
 * sent, `order` which was asked when, `lines` what the worker logged.
 */
function storage(
  answer: Answer,
  fileTimeoutMs = 2000,
  {
    count = () => new Response(null, { status: 204 }),
    budget = underBudget,
    timeoutMs = 2000,
  }: { count?: () => Response | Promise<Response>; budget?: () => Response | Promise<Response>; timeoutMs?: number } = {},
) {
  const requests: { url: string; authorization: string | null }[] = [];
  const counts: unknown[] = [];
  const budgets: unknown[] = [];
  const order: string[] = [];
  const lines: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === COUNT_URL) {
      order.push("count");
      counts.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      return count();
    }
    if (url === BUDGET_URL) {
      order.push("budget");
      budgets.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      return budget();
    }
    order.push("storage");
    requests.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    return answer(url, init);
  };
  const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
  return { queue: createQueue(client, { fileTimeoutMs, timeoutMs, log: createWorkerLogger((line) => lines.push(line)) }), requests, counts, budgets, order, lines };
}

/** A body sent in pieces, counting how many pieces were taken. */
function pieces(count: number, size: number) {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled === count) return controller.close();
        pulled++;
        controller.enqueue(new Uint8Array(size).fill(pulled));
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, state: () => ({ pulled, cancelled }) };
}

describe("readFile", () => {
  it("reads a file from the job owner's folder in the items bucket", async () => {
    const { body } = pieces(3, 4);
    const { queue, requests } = storage(() => new Response(body));
    const result = await queue.readFile(job, PATH, { maxBytes: 100 });
    expect(result).toEqual({ status: "ok", data: Uint8Array.of(1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3) });
    expect(requests.map((request) => request.url)).toEqual([`http://127.0.0.1:9/storage/v1/object/items/${PATH}`]);
  });

  it.each([
    ["another user's folder", `${B}/file.png`],
    ["a climb into another user's folder", `${A}/../${B}/file.png`],
    ["a folder that only starts with the owner's id", `${A}b/file.png`],
    ["an absolute path", `/${B}/file.png`],
    ["an empty path", ""],
  ])("refuses %s without asking storage anything", async (_name, path) => {
    const { queue, requests } = storage(() => new Response("secret bytes of another user"));
    expect(await queue.readFile(job, path, { maxBytes: 100 })).toEqual({ status: "refused" });
    expect(requests).toEqual([]);
  });

  it("stops at the size limit and never holds more than that", async () => {
    const { body, state } = pieces(1000, 10);
    const { queue } = storage(() => new Response(body));
    expect(await queue.readFile(job, PATH, { maxBytes: 25 })).toEqual({ status: "too_large" });
    // Three pieces crossed the limit; the other 997 were never taken.
    expect(state().pulled).toBeLessThanOrEqual(4);
    expect(state().cancelled).toBe(true);
  });

  it("accepts a file of exactly the limit", async () => {
    const { queue } = storage(() => new Response(pieces(5, 5).body));
    expect((await queue.readFile(job, PATH, { maxBytes: 25 })).status).toBe("ok");
  });

  it.each([
    ["with the HTTP status", () => Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 404 })],
    ["with the status in the body only", () => Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 400 })],
  ])("reports a missing file, answered %s", async (_name, answer) => {
    const { queue } = storage(answer);
    expect(await queue.readFile(job, PATH, { maxBytes: 100 })).toEqual({ status: "missing" });
  });

  it.each([
    ["with the HTTP status", 404],
    ["with the status in the body only", 400],
  ])("does not take a missing bucket for a missing file, answered %s: it is a storage error", async (_name, status) => {
    const { queue } = storage(() => Response.json({ statusCode: "404", error: "Bucket not found", message: "Bucket not found" }, { status }));
    await expect(queue.readFile(job, PATH, { maxBytes: 100 })).rejects.toBeInstanceOf(QueueError);
  });

  it.each([
    ["the error code alone, with a message worded differently", { statusCode: "404", code: "NoSuchKey", message: "The resource does not exist" }, 404],
    ["the error code and an unexpected status", { statusCode: "400", code: "NoSuchKey", message: "gone" }, 400],
    ["the message in other letters", { statusCode: "404", message: "object not found" }, 400],
    ["a longer message about the object", { statusCode: "404", message: "The requested object was not found" }, 404],
  ])("reports a missing file from %s", async (_name, body, status) => {
    const { queue } = storage(() => Response.json(body, { status }));
    expect(await queue.readFile(job, PATH, { maxBytes: 100 })).toEqual({ status: "missing" });
  });

  it.each([
    ["a missing bucket by its error code", { statusCode: "404", code: "NoSuchBucket", message: "Object not found" }],
    ["another error code beside a not-found message", { statusCode: "404", code: "AccessDenied", message: "Object not found" }],
    ["a message that names the bucket and the object", { statusCode: "404", message: "Bucket for this object not found" }],
  ])("treats %s as a storage error", async (_name, body) => {
    const { queue } = storage(() => Response.json(body, { status: 404 }));
    await expect(queue.readFile(job, PATH, { maxBytes: 100 })).rejects.toBeInstanceOf(QueueError);
  });

  it("does not take a 404 it does not recognise for a missing file", async () => {
    for (const body of [{ statusCode: "404", message: "Not Found" }, { statusCode: "404" }, { message: "Object not found" }]) {
      const { queue } = storage(() => Response.json(body, { status: body.statusCode ? 404 : 500 }));
      await expect(queue.readFile(job, PATH, { maxBytes: 100 })).rejects.toBeInstanceOf(QueueError);
    }
  });

  it.each([
    ["a server error", () => Response.json({ statusCode: "500", error: "internal", message: `SENTINEL ${PATH}` }, { status: 500 })],
    ["a refusal", () => Response.json({ statusCode: "403", error: "Unauthorized", message: `SENTINEL ${PATH}` }, { status: 400 })],
    [
      "a dropped connection",
      () => {
        throw new TypeError(`fetch failed SENTINEL ${PATH}`);
      },
    ],
    [
      "a download that breaks half way",
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new Error(`socket closed SENTINEL ${PATH}`));
            },
          }),
        ),
    ],
  ])("turns %s into a QueueError that carries nothing from storage", async (_name, answer) => {
    const { queue } = storage(answer as Answer);
    const error = await queue.readFile(job, PATH, { maxBytes: 100 }).catch((caught) => caught);
    expect(error).toBeInstanceOf(QueueError);
    expect(error.message).toBe("queue read_file failed");
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toMatch(/SENTINEL|file\.png/);
    expect(error.cause).toBeUndefined();
  });

  it.each([
    ["never answers", (_url: string, init: RequestInit | undefined) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))],
    ["never answers and ignores the cancel signal", () => new Promise<Response>(() => {})],
    ["starts the download and then stalls", () => new Response(new ReadableStream({ pull: () => new Promise(() => {}) }))],
  ])("gives up after the file timeout when storage %s", async (_name, answer) => {
    const { queue } = storage(answer as Answer, 60);
    const started = Date.now();
    await expect(queue.readFile(job, PATH, { maxBytes: 100 })).rejects.toBeInstanceOf(QueueError);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("stops when the job's own signal fires", async () => {
    let aborted = false;
    const { queue } = storage(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          }),
        ),
    );
    const controller = new AbortController();
    const read = queue.readFile(job, PATH, { maxBytes: 100, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(read).rejects.toBeInstanceOf(QueueError);
    expect(aborted).toBe(true);
  });

  it("has a default timeout that fits well inside one job", () => {
    expect(DEFAULT_FILE_TIMEOUT_MS).toBeGreaterThanOrEqual(5000);
    expect(DEFAULT_FILE_TIMEOUT_MS).toBeLessThanOrEqual(WORKER_LIMITS.jobTimeoutMs / 2);
  });
});

// USE-108, threat 235: every byte the worker takes from storage left
// Supabase, so it is counted in the egress estimate, for the job's user.
describe("readFile's egress count", () => {
  const FAILED = JSON.stringify({ source: "worker", event: "capacity", outcome: "count_failed" });

  it("counts exactly the bytes read, for the job's user, once", async () => {
    const { queue, counts, lines } = storage(() => new Response(pieces(3, 4).body));
    expect((await queue.readFile(job, PATH, { maxBytes: 100 })).status).toBe("ok");
    expect(counts).toEqual([{ p_user_id: A, p_bytes: 12 }]);
    expect(lines).toEqual([]);
  });

  it("counts what was read before a file proved too large", async () => {
    const { queue, counts } = storage(() => new Response(pieces(1000, 10).body));
    expect(await queue.readFile(job, PATH, { maxBytes: 25 })).toEqual({ status: "too_large" });
    // Three pieces of 10 crossed the limit of 25.
    expect(counts).toEqual([{ p_user_id: A, p_bytes: 30 }]);
  });

  it("counts what was read before a download broke off, and still fails the read", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled++ === 0) return controller.enqueue(new Uint8Array(7));
          controller.error(new Error("socket closed"));
        },
      },
      { highWaterMark: 0 },
    );
    const { queue, counts } = storage(() => new Response(body));
    await expect(queue.readFile(job, PATH, { maxBytes: 100 })).rejects.toBeInstanceOf(QueueError);
    expect(counts).toEqual([{ p_user_id: A, p_bytes: 7 }]);
  });

  it("counts nothing when nothing was read: refused, missing, or an empty file", async () => {
    const refused = storage(() => new Response("bytes"));
    expect(await refused.queue.readFile(job, `${B}/file.png`, { maxBytes: 100 })).toEqual({ status: "refused" });
    expect(refused.counts).toEqual([]);

    const missing = storage(() => Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 404 }));
    expect(await missing.queue.readFile(job, PATH, { maxBytes: 100 })).toEqual({ status: "missing" });
    expect(missing.counts).toEqual([]);

    const empty = storage(() => new Response(new Uint8Array(0)));
    expect(await empty.queue.readFile(job, PATH, { maxBytes: 100 })).toEqual({ status: "ok", data: new Uint8Array(0) });
    expect(empty.counts).toEqual([]);
  });

  // The limit is part of the last case: with its 50 ms ignored, the count would
  // still be given up, after its usual 5 seconds (USE-234).
  it.each([
    ["a database error", { count: () => Response.json({ code: "22023", message: `SENTINEL ${PATH} ${A}` }, { status: 400 }) }],
    [
      "a dropped connection",
      {
        count: () => {
          throw new TypeError(`fetch failed SENTINEL ${PATH}`);
        },
      },
    ],
    ["no answer within the database time limit", { count: () => new Promise<Response>(() => {}), timeoutMs: 50 }],
  ])("leaves the read's result as it was after %s, and logs one fixed line", async (_name, options) => {
    const { queue, counts, lines } = storage(() => new Response(pieces(2, 5).body), 2000, options);
    expect(await queue.readFile(job, PATH, { maxBytes: 100 })).toEqual({ status: "ok", data: Uint8Array.of(1, 1, 1, 1, 1, 2, 2, 2, 2, 2) });
    expect(counts).toHaveLength(1);
    expect(lines).toEqual([FAILED]);
    expect(lines.join("")).not.toMatch(/SENTINEL|file\.png|00000000-/);
  }, 3_000);

  it("is the queue's own countFileRead, which sends nothing for 0 bytes and never throws", async () => {
    const { queue, counts, lines } = storage(() => new Response(""), 2000, { count: () => Response.json({ code: "42501" }, { status: 401 }) });
    await queue.countFileRead(job, 0);
    expect(counts).toEqual([]);
    await expect(queue.countFileRead(job, 5)).resolves.toBeUndefined();
    expect(counts).toEqual([{ p_user_id: A, p_bytes: 5 }]);
    expect(lines).toEqual([FAILED]);
  });
});

// USE-166: each read asks first whether its own account is at its image
// allowance, and reads nothing when it is.
describe("readFile and the image allowance", () => {
  it("asks for the job's own user before the download, and counts after it", async () => {
    const { body } = pieces(2, 5);
    const { queue, budgets, counts, order } = storage(() => new Response(body));
    expect((await queue.readFile(job, PATH, { maxBytes: 100 })).status).toBe("ok");
    expect(budgets).toEqual([{ p_user_id: A }]);
    expect(counts).toEqual([{ p_user_id: A, p_bytes: 10 }]);
    expect(order).toEqual(["budget", "storage", "count"]);
  });

  it("answers over_budget with the time, and neither downloads nor counts", async () => {
    const { queue, requests, counts, order } = storage(() => new Response("bytes"), 2000, { budget: () => Response.json("2027-01-24T00:00:00+00:00") });
    expect(await queue.readFile(job, PATH, { maxBytes: 100 })).toEqual({ status: "over_budget", resetsAt: "2027-01-24T00:00:00.000Z" });
    expect(requests).toEqual([]);
    expect(counts).toEqual([]);
    expect(order).toEqual(["budget"]);
  });

  it("asks nothing, not even the allowance, for a path outside the owner's folder", async () => {
    const { queue, order } = storage(() => new Response("bytes"));
    expect(await queue.readFile(job, `${B}/file.png`, { maxBytes: 100 })).toEqual({ status: "refused" });
    expect(order).toEqual([]);
  });

  // The limit is part of the last case: with the 50 ms ignored, the check would
  // still be given up, after its usual 5 seconds (USE-234).
  it.each([
    ["an error", () => Response.json({ code: "XX000", message: "boom" }, { status: 500 })],
    ["an answer that is not a time", () => Response.json("soon")],
    ["no answer in time", () => new Promise<Response>(() => {})],
  ])("fails closed on %s from the check, with no download and no count", async (_name, budget) => {
    const { queue, requests, counts } = storage(() => new Response("bytes"), 2000, { budget, timeoutMs: 50 });
    await expect(queue.readFile(job, PATH, { maxBytes: 100 })).rejects.toBeInstanceOf(QueueError);
    expect(requests).toEqual([]);
    expect(counts).toEqual([]);
  }, 3_000);
});
