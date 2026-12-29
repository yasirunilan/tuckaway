import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { bytesForDatabase, newWrappedCandidate, openAccountKey, sealFile } from "@/lib/crypto";

import { withMainKey, wrongMainKeys } from "../../../tests/content-key-env";
import { A as PATH_OWNER, FILE as PATH_FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";

import { createQueue, QueueError, type ClaimedCleanup } from "./queue";

// The clean-up's calls (USE-58) against a pretend database and storage
// service. The real ones are used in tests/db/image-cleanup.test.ts.

const claim: ClaimedCleanup = { itemId: "00000000-0000-4000-8000-000000000003", userId: PATH_OWNER, lockToken: "00000000-0000-4000-8000-000000000004", attempts: 1 };
const PATH = `${PATH_OWNER}/${PATH_FILE}`;
const RECORDED = { cacheControl: "public, max-age=31536000" };
// A sealed file (USE-140): the only thing the write takes.
const KEY = openAccountKey(PATH_OWNER, newWrappedCandidate(PATH_OWNER));
const sealed = (bytes: Uint8Array) => sealFile(KEY, claim.itemId, bytes);

type Seen = { method: string; url: string; headers: Headers; body: Uint8Array | null };
type Answer = (seen: Seen) => Response | Promise<Response>;

function service(answer: Answer, { timeoutMs = 2000, fileTimeoutMs = 2000 } = {}) {
  const requests: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body;
    const seen: Seen = {
      method: init?.method ?? "GET",
      url,
      headers: new Headers(init?.headers),
      body: body instanceof Uint8Array ? body : typeof body === "string" ? new TextEncoder().encode(body) : null,
    };
    requests.push(seen);
    return answer(seen);
  };
  const client = createClient("http://127.0.0.1:9", "not-a-real-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
  return { queue: createQueue(client, { timeoutMs, fileTimeoutMs }), requests };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const notFound = () => json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400);

describe("every storage call of a clean-up stays in the owner's folder", () => {
  it.each(REFUSED_PATHS)("refuses %s for a look-up, a write and a removal without asking storage", async (_name, path) => {
    const { queue, requests } = service(() => json({}));
    expect(await queue.fileInfo(claim, path)).toEqual({ status: "refused" });
    expect(await queue.replaceFile(claim, path, sealed(Uint8Array.of(1, 2, 3)), RECORDED)).toBe("refused");
    expect(await queue.removeFile(claim, path)).toBe("refused");
    expect(await queue.readFile(claim, path, { maxBytes: 100 })).toEqual({ status: "refused" });
    expect(requests).toEqual([]);
  });

  it("does ask storage for a file in the owner's own folder, so the refusals above are the rule", async () => {
    const { queue, requests } = service(({ method }) => (method === "GET" ? json({ version: "v1", content_type: "image/png", cache_control: "max-age=3600" }) : json([{ name: PATH }])));
    expect((await queue.fileInfo(claim, PATH)).status).toBe("ok");
    expect(await queue.removeFile(claim, PATH)).toBe("removed");
    expect(requests).toHaveLength(2);
  });
});

describe("looking a file up", () => {
  it("reads the version, the type and the cache setting storage recorded", async () => {
    const { queue, requests } = service(() => json({ id: "x", name: PATH, version: "a1b2", content_type: "image/jpeg", cache_control: "max-age=3600", size: 12, metadata: {} }));
    expect(await queue.fileInfo(claim, PATH)).toEqual({ status: "ok", version: "a1b2", contentType: "image/jpeg", cacheControl: "max-age=3600" });
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([`GET http://127.0.0.1:9/storage/v1/object/info/items/${PATH}`]);
  });

  it("tells a missing file apart from a storage error", async () => {
    expect(await service(notFound).queue.fileInfo(claim, PATH)).toEqual({ status: "missing" });
    await expect(service(() => json({ statusCode: "404", message: "Bucket not found" }, 400)).queue.fileInfo(claim, PATH)).rejects.toBeInstanceOf(QueueError);
  });

  it.each([
    ["no version", { content_type: "image/png", cache_control: "max-age=3600" }],
    ["a type with a line break", { version: "v", content_type: "image/png\r\nx-evil: 1", cache_control: "max-age=3600" }],
    ["no cache setting", { version: "v", content_type: "image/png" }],
  ])("refuses an answer with %s rather than send it back", async (_name, body) => {
    await expect(service(() => json(body)).queue.fileInfo(claim, PATH)).rejects.toBeInstanceOf(QueueError);
  });
});

describe("writing the clean copy", () => {
  it("sends exactly the sealed bytes, labelled as every sealed file is, with the cache setting storage recorded, over the same path", async () => {
    const { queue, requests } = service(() => json({ Id: "x", Key: `items/${PATH}` }));
    const data = sealed(new Uint8Array(64).fill(7).subarray(8, 40));
    expect(await queue.replaceFile(claim, PATH, data, RECORDED)).toBe("replaced");
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(`${request.method} ${request.url}`).toBe(`PUT http://127.0.0.1:9/storage/v1/object/items/${PATH}`);
    expect(request.headers.get("content-type")).toBe("application/octet-stream");
    expect(request.headers.get("cache-control")).toBe(RECORDED.cacheControl);
    expect(Buffer.from(request.body!).equals(Buffer.from(data))).toBe(true);
  });

  it("turns a refusal into a QueueError that carries nothing from storage", async () => {
    const { queue } = service(() => json({ statusCode: "413", error: "Payload too large", message: `SENTINEL ${PATH}` }, 400));
    const error = await queue.replaceFile(claim, PATH, sealed(Uint8Array.of(1)), RECORDED).catch((caught) => caught);
    expect(error).toBeInstanceOf(QueueError);
    expect(error.message).toBe("queue replace_file failed");
    expect(`${error.message} ${error.stack}`).not.toMatch(/SENTINEL|\.png/);
  });

  it("gives up after the file timeout when storage never answers", async () => {
    const { queue } = service(() => new Promise<Response>(() => {}), { fileTimeoutMs: 60 });
    const started = Date.now();
    await expect(queue.replaceFile(claim, PATH, sealed(Uint8Array.of(1)), RECORDED)).rejects.toBeInstanceOf(QueueError);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("removing a file the owner deleted meanwhile", () => {
  it("asks storage to remove that one path", async () => {
    const { queue, requests } = service(() => json([]));
    expect(await queue.removeFile(claim, PATH)).toBe("removed");
    expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual(["DELETE http://127.0.0.1:9/storage/v1/object/items"]);
    expect(JSON.parse(new TextDecoder().decode(requests[0].body!))).toEqual({ prefixes: [PATH] });
  });

  // Its own limit is part of the test: with the 60 ms ignored, the call would
  // still give up, after its usual 5 seconds (USE-234).
  it("gives up after the short time limit, with a QueueError", async () => {
    const { queue } = service(() => new Promise<Response>(() => {}), { timeoutMs: 60 });
    await expect(queue.removeFile(claim, PATH)).rejects.toBeInstanceOf(QueueError);
  }, 3_000);
});

describe("the clean-up's database calls", () => {
  it("claims with a limit and a visibility timeout, and keeps each row's own user", async () => {
    const row = { item_id: claim.itemId, user_id: claim.userId, lock_token: claim.lockToken, attempts: 3 };
    const { queue, requests } = service(() => json([row]));
    expect(await queue.claimCleanups({ limit: 1, visibilitySeconds: 300 })).toEqual([{ ...claim, attempts: 3 }]);
    expect(requests[0].url).toBe("http://127.0.0.1:9/rest/v1/rpc/claim_image_cleanups");
    expect(JSON.parse(new TextDecoder().decode(requests[0].body!))).toEqual({ p_limit: 1, p_visibility_seconds: 300 });
  });

  it("refuses a claim answer it cannot read", async () => {
    await expect(service(() => json([{ item_id: "not a uuid" }])).queue.claimCleanups({ limit: 1, visibilitySeconds: 300 })).rejects.toBeInstanceOf(QueueError);
  });

  it("finishes with the claim's own user and token, the item's path and the outcome", async () => {
    const { queue, requests } = service(() => json("retry"));
    expect(await queue.finishCleanup(claim, PATH, { code: "file_changed", retryable: true })).toBe("retry");
    expect(JSON.parse(new TextDecoder().decode(requests[0].body!))).toEqual({
      p_item_id: claim.itemId,
      p_user_id: claim.userId,
      p_lock_token: claim.lockToken,
      p_file_path: PATH,
      p_error_code: "file_changed",
      p_retryable: true,
    });
    const done = service(() => json("done"));
    expect(await done.queue.finishCleanup(claim, null, null)).toBe("done");
    expect(JSON.parse(new TextDecoder().decode(done.requests[0].body!))).toMatchObject({ p_file_path: null, p_error_code: null, p_retryable: false });
  });

  it("asks for the clean-up's key with the claim's own item, user and token, and opens it for that user only (USE-140)", async () => {
    const wrapped = newWrappedCandidate(PATH_OWNER);
    const { queue, requests } = service(() => json([{ kek_id: wrapped.kekId, wrapped: bytesForDatabase(wrapped.wrapped) }]));
    const key = await queue.cleanupKey(claim);
    expect(key).not.toBeNull();
    // The key that came back is the one wrapped for this owner.
    const file = sealFile(openAccountKey(PATH_OWNER, wrapped), claim.itemId, Uint8Array.of(1, 2, 3));
    expect(key!.open("storage.items", claim.itemId, file)).toEqual(Buffer.of(1, 2, 3));
    expect(requests[0].url).toBe("http://127.0.0.1:9/rest/v1/rpc/cleanup_account_key");
    expect(JSON.parse(new TextDecoder().decode(requests[0].body!))).toEqual({ p_item_id: claim.itemId, p_user_id: claim.userId, p_lock_token: claim.lockToken });
  });

  it("answers null when no row comes back, and never offers a key", async () => {
    const { queue, requests } = service(() => json([]));
    expect(await queue.cleanupKey(claim)).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it("refuses another account's key, a row it can't read and a database error", async () => {
    const theirs = newWrappedCandidate("00000000-0000-4000-8000-0000000000bb");
    await expect(service(() => json([{ kek_id: theirs.kekId, wrapped: bytesForDatabase(theirs.wrapped) }])).queue.cleanupKey(claim)).rejects.toMatchObject({ name: "AccountKeyError" });
    await expect(service(() => json([{ kek_id: "k0", wrapped: "\\x01" }])).queue.cleanupKey(claim)).rejects.toMatchObject({ name: "AccountKeyError" });
    await expect(service(() => json({ message: "SENTINEL" }, 500)).queue.cleanupKey(claim)).rejects.toBeInstanceOf(QueueError);
  });

  it.each(wrongMainKeys().map(({ name, settings }) => [name, settings] as const))("asks the database nothing with %s", async (_name, settings) => {
    const { queue, requests } = service(() => json([]));
    await expect(withMainKey(settings, () => queue.cleanupKey(claim))).rejects.toMatchObject({ name: "ContentKeyError" });
    expect(requests).toEqual([]);
  });

  it.each(["done", "retry", "failed", "stale", "gone"])("takes %s from finish_image_cleanup", async (word) => {
    expect(await service(() => json(word)).queue.finishCleanup(claim, PATH, null)).toBe(word);
  });

  it("refuses a word it does not know", async () => {
    await expect(service(() => json("cleaned")).queue.finishCleanup(claim, PATH, null)).rejects.toBeInstanceOf(QueueError);
  });

  it.each([
    ["claimCleanups", (queue: ReturnType<typeof createQueue>) => queue.claimCleanups({ limit: 1, visibilitySeconds: 300 })],
    ["finishCleanup", (queue: ReturnType<typeof createQueue>) => queue.finishCleanup(claim, PATH, null)],
    ["fileInfo", (queue: ReturnType<typeof createQueue>) => queue.fileInfo(claim, PATH)],
  ])("%s gives up after the database timeout when nothing answers", async (_name, call) => {
    const { queue } = service(() => new Promise<Response>(() => {}), { timeoutMs: 60 });
    const started = Date.now();
    await expect(call(queue)).rejects.toBeInstanceOf(QueueError);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
