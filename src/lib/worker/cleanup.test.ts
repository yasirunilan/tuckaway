import { describe, expect, it } from "vitest";

import { AccountKeyError, ContentKeyError, newWrappedCandidate, openAccountKey, openFile, sealFile, type AccountKey } from "@/lib/crypto";

import { withMainKey, wrongMainKeys } from "../../../tests/content-key-env";
import { cleanOne, runCleanupLane, type CleanupOutcome } from "./cleanup";
import { MAX_IMAGE_BYTES } from "./enrichers/image";
import { cleanStoredImage } from "@/lib/images/image-bytes";
import { cameraJpeg, NOT_IMAGES, PNG_SAMPLE } from "./enrichers/image-samples";
import type { LogFields } from "./log";
import { QueueError, type ClaimedCleanup, type CleanupFinish, type CleanupQueue, type FileInfo, type FileRead } from "./queue";

// One stored image's clean-up (USE-58), against a queue in memory. The real
// queue, database and storage are in tests/db/image-cleanup.test.ts.

const USER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const ITEM = "00000000-0000-4000-8000-000000000003";
const OTHER_ITEM = "00000000-0000-4000-8000-000000000005";
const PATH = `${USER}/${ITEM}.jpg`;
const MARKER = "SENTINEL-51.5072N";
const claim: ClaimedCleanup = { itemId: ITEM, userId: USER, lockToken: "00000000-0000-4000-8000-000000000004", attempts: 2 };
const RECORDED = { contentType: "application/octet-stream", cacheControl: "max-age=3600" } as const;
// The account's own made-up key (USE-140): files are stored sealed with it, bound to their item.
const KEY = openAccountKey(USER, newWrappedCandidate(USER));

type Call = [operation: string, ...details: unknown[]];

/**
 * A queue in memory for one image. Every call is recorded in order; `change`
 * replaces a step. `file` is the picture, stored sealed with `KEY` for the
 * claim's own item, as the app stores it; `stored` replaces what storage
 * holds with these bytes as they are.
 */
function memory({
  file = cameraJpeg({ marker: MARKER }),
  stored = undefined as Uint8Array | undefined,
  key = KEY as AccountKey | null,
  finish = "done" as CleanupFinish,
  change = {} as Partial<CleanupQueue>,
} = {}) {
  const calls: Call[] = [];
  let version = 1;
  const queue: CleanupQueue = {
    async claimCleanups() {
      return [];
    },
    async loadItem(owner) {
      calls.push(["load", owner.itemId, owner.userId]);
      return { id: owner.itemId, userId: owner.userId, kind: "image", sourceUrl: null, filePath: PATH, userNote: null, skipAi: false };
    },
    async cleanupKey(asked) {
      calls.push(["key", asked.itemId, asked.userId, asked.lockToken]);
      return key;
    },
    async fileInfo(owner, path): Promise<FileInfo> {
      calls.push(["info", owner.userId, path]);
      return { status: "ok", version: `v${version}`, ...RECORDED };
    },
    async readFile(owner, path, options): Promise<FileRead> {
      calls.push(["read", owner.userId, path, options.maxBytes]);
      return { status: "ok", data: stored ?? sealFile(KEY, (owner as ClaimedCleanup).itemId, file) };
    },
    async replaceFile(owner, path, data, recorded) {
      calls.push(["replace", owner.userId, path, data, recorded]);
      version++;
      return "replaced";
    },
    async removeFile(owner, path) {
      calls.push(["remove", owner.userId, path]);
      return "removed";
    },
    async finishCleanup(_claim, filePath, failure) {
      calls.push(["finish", filePath, failure]);
      return finish;
    },
    ...change,
  };
  const lines: LogFields[] = [];
  return { queue, calls, lines, deps: { queue, log: (line: LogFields) => void lines.push(line), now: Date.now } };
}

const operations = (calls: Call[]) => calls.map(([operation]) => operation);
const finishOf = (calls: Call[]) => calls.find(([operation]) => operation === "finish")!.slice(1);

describe("cleaning one stored image", () => {
  it("reads the file with its claim's key, opens it, writes its clean copy over it sealed, and records it done", async () => {
    const { calls, deps, lines } = memory();
    expect(await cleanOne(claim, deps, 1000)).toBe("cleaned");
    expect(operations(calls)).toEqual(["load", "key", "info", "read", "info", "replace", "finish"]);
    // The key is asked for this claim only, before storage is asked anything (USE-140).
    expect(calls[1]).toEqual(["key", ITEM, USER, claim.lockToken]);
    // Every storage call is for the clean-up's own user, at the item's path, and the read is capped at the bucket's limit.
    for (const [operation, user, path] of calls.filter(([operation]) => ["info", "read", "replace"].includes(operation))) {
      expect([operation, user, path]).toEqual([operation, USER, PATH]);
    }
    expect(calls[3][3]).toBe(MAX_IMAGE_BYTES);
    const [, , , written, recorded] = calls[5];
    const expected = cleanStoredImage(cameraJpeg({ marker: MARKER }));
    if (expected.status !== "ok") throw new Error("the sample must clean");
    // Sealed: the clean copy opens with the account's key for this item, and nothing of it is plain.
    const sealed = Buffer.from(written as Uint8Array);
    expect(sealed.length).toBe(expected.data.length + 29);
    expect(sealed[0]).toBe(0x01);
    expect(openFile(KEY, ITEM, sealed).equals(Buffer.from(expected.data))).toBe(true);
    expect(sealed.includes(Buffer.from(expected.data.subarray(0, 64)))).toBe(false);
    expect(sealed.toString("latin1")).not.toContain(MARKER);
    // Only the cache setting storage recorded is sent back; the label is the sealed one.
    expect(recorded).toEqual({ cacheControl: RECORDED.cacheControl });
    expect(finishOf(calls)).toEqual([PATH, null]);
    expect(lines).toEqual([{ event: "image_cleanup", itemId: ITEM, outcome: "cleaned", errorCode: undefined, attempt: 2, ms: expect.any(Number) }]);
  });

  it("writes nothing for a file that is clean already, and does not look it up twice", async () => {
    const { calls, deps } = memory({ file: PNG_SAMPLE });
    expect(await cleanOne(claim, deps, 1000)).toBe("already_clean");
    expect(operations(calls)).toEqual(["load", "key", "info", "read", "finish"]);
    expect(finishOf(calls)).toEqual([PATH, null]);
  });

  it("asks storage nothing when the item is gone, and lets the database say what that means", async () => {
    for (const answer of ["gone", "stale"] as const) {
      const { calls, deps } = memory({ finish: answer, change: { loadItem: async () => null } });
      expect(await cleanOne(claim, deps, 1000)).toBe(answer);
      expect(operations(calls)).toEqual(["finish"]);
      expect(finishOf(calls)).toEqual([null, null]);
    }
  });

  it.each([
    ["the item is not an image", { loadItem: async () => ({ id: ITEM, userId: USER, kind: "note" as const, sourceUrl: null, filePath: null, userNote: "n", skipAi: false }) }, "missing_file", false],
    ["the item has no file", { loadItem: async () => ({ id: ITEM, userId: USER, kind: "image" as const, sourceUrl: null, filePath: null, userNote: null, skipAi: false }) }, "missing_file", false],
    ["the item can't be read", { loadItem: async () => Promise.reject(new QueueError("load")) }, "database_error", true],
    ["storage says the path is outside the folder", { fileInfo: async (): Promise<FileInfo> => ({ status: "refused" }) }, "file_outside_folder", false],
    ["the file is gone", { fileInfo: async (): Promise<FileInfo> => ({ status: "missing" }) }, "file_missing", false],
    ["storage can't be asked", { fileInfo: async () => Promise.reject(new QueueError("file_info")) }, "file_unreadable", true],
    ["the read is refused", { readFile: async (): Promise<FileRead> => ({ status: "refused" }) }, "file_outside_folder", false],
    ["the file is gone when it is read", { readFile: async (): Promise<FileRead> => ({ status: "missing" }) }, "file_missing", false],
    ["the file is larger than the bucket allows", { readFile: async (): Promise<FileRead> => ({ status: "too_large" }) }, "file_too_large", false],
    ["the read fails", { readFile: async () => Promise.reject(new QueueError("read_file")) }, "file_unreadable", true],
    // USE-166: nothing was read; the database holds it to the next UTC day with its attempt given back.
    ["the owner is at their image allowance", { readFile: async (): Promise<FileRead> => ({ status: "over_budget", resetsAt: "2027-01-24T00:00:00.000Z" }) }, "data_budget", true],
    ["the key can't be read", { cleanupKey: async () => Promise.reject(new QueueError("cleanup_key")) }, "database_error", true],
    ["the account's stored key won't open", { cleanupKey: async () => Promise.reject(new AccountKeyError("unwrap_failed")) }, "account_key", false],
    ["the main key is refused", { cleanupKey: async () => Promise.reject(new ContentKeyError("check_failed")) }, "content_key", true],
  ] as const)("ends without a write when %s", async (_name, change, code, retryable) => {
    const { calls, deps } = memory({ finish: retryable ? "retry" : "failed", change });
    expect(await cleanOne(claim, deps, 1000)).toBe(retryable ? "retry" : "failed");
    expect(operations(calls)).not.toContain("replace");
    expect(operations(calls)).not.toContain("remove");
    expect(finishOf(calls)[1]).toEqual({ code, retryable });
  });

  it("asks storage nothing when no key comes back for the claim: the account has none, or the claim was lost", async () => {
    const { calls, deps } = memory({ key: null, finish: "failed" });
    expect(await cleanOne(claim, deps, 1000)).toBe("failed");
    expect(operations(calls)).toEqual(["load", "key", "finish"]);
    expect(finishOf(calls)).toEqual([PATH, { code: "account_key", retryable: false }]);
  });

  it.each([
    ["sealed for another item", () => sealFile(KEY, OTHER_ITEM, cameraJpeg({ marker: MARKER }))],
    ["sealed with another account's key", () => sealFile(openAccountKey(OTHER, newWrappedCandidate(OTHER)), ITEM, cameraJpeg({ marker: MARKER }))],
    ["stored as a plain picture, as before USE-140", () => cameraJpeg({ marker: MARKER })],
  ])("leaves a file %s exactly as it is, for good: unreadable (USE-140)", async (_name, make) => {
    const { calls, deps, lines } = memory({ stored: make(), finish: "failed" });
    expect(await cleanOne(claim, deps, 1000)).toBe("failed");
    expect(operations(calls)).toEqual(["load", "key", "info", "read", "finish"]);
    expect(finishOf(calls)).toEqual([PATH, { code: "unreadable", retryable: false }]);
    expect(lines[0]).toMatchObject({ outcome: "failed", errorCode: "unreadable" });
  });

  it("refuses a path outside the owner's folder before storage is asked anything", async () => {
    const { calls, deps } = memory({
      finish: "failed",
      change: { loadItem: async () => ({ id: ITEM, userId: USER, kind: "image", sourceUrl: null, filePath: `${OTHER}/${ITEM}.jpg`, userNote: null, skipAi: false }) },
    });
    expect(await cleanOne(claim, deps, 1000)).toBe("failed");
    // The load is the stand-in's; after it, nothing but the outcome.
    expect(operations(calls)).toEqual(["finish"]);
    expect(finishOf(calls)).toEqual([`${OTHER}/${ITEM}.jpg`, { code: "file_outside_folder", retryable: false }]);
  });

  it.each(Object.entries(NOT_IMAGES))("never changes a file that is not an image: %s", async (_name, bytes) => {
    const { calls, deps } = memory({ file: bytes, finish: "failed" });
    await cleanOne(claim, deps, 1000);
    expect(operations(calls)).toEqual(["load", "key", "info", "read", "finish"]);
    expect(finishOf(calls)[1]).toEqual({ code: "not_an_image", retryable: false });
  });

  it("never writes a copy that did not pass the check", async () => {
    const { calls, deps } = memory({ finish: "failed" });
    await cleanOne(claim, { ...deps, clean: () => ({ status: "unverified" }) }, 1000);
    expect(operations(calls)).not.toContain("replace");
    expect(finishOf(calls)[1]).toEqual({ code: "clean_unverified", retryable: false });
  });

  it("never writes a copy larger than the bucket takes once sealed", async () => {
    const { calls, deps } = memory({ finish: "failed" });
    // 29 bytes short of the limit: sealed, it is one byte over.
    const big = new Uint8Array(MAX_IMAGE_BYTES - 28);
    await cleanOne(claim, { ...deps, clean: () => ({ status: "ok", mediaType: "image/webp", data: big, changed: true }) }, 1000);
    expect(operations(calls)).not.toContain("replace");
    expect(finishOf(calls)[1]).toEqual({ code: "file_too_large", retryable: false });
  });

  it("writes nothing when the file changed after it was read, and tries again later", async () => {
    let looks = 0;
    const { calls, deps } = memory({
      finish: "retry",
      change: { fileInfo: async (): Promise<FileInfo> => ({ status: "ok", version: `v${++looks}`, ...RECORDED }) },
    });
    expect(await cleanOne(claim, deps, 1000)).toBe("retry");
    expect(operations(calls)).not.toContain("replace");
    expect(finishOf(calls)[1]).toEqual({ code: "file_changed", retryable: true });
  });

  it("writes nothing when the file was deleted after it was read", async () => {
    let looks = 0;
    const { calls, deps } = memory({
      finish: "failed",
      change: { fileInfo: async (): Promise<FileInfo> => (++looks === 1 ? { status: "ok", version: "v1", ...RECORDED } : { status: "missing" }) },
    });
    await cleanOne(claim, deps, 1000);
    expect(operations(calls)).not.toContain("replace");
    expect(finishOf(calls)[1]).toEqual({ code: "file_missing", retryable: false });
  });

  it("tries again when the write fails", async () => {
    const { calls, deps } = memory({ finish: "retry", change: { replaceFile: async () => Promise.reject(new QueueError("replace_file")) } });
    expect(await cleanOne(claim, deps, 1000)).toBe("retry");
    expect(finishOf(calls)[1]).toEqual({ code: "file_write_failed", retryable: true });
    expect(operations(calls)).not.toContain("remove");
  });

  describe("racing the owner's delete (threat 136)", () => {
    it("removes the file its write put back when the database answers gone", async () => {
      const { calls, deps, lines } = memory({ finish: "gone" });
      expect(await cleanOne(claim, deps, 1000)).toBe("gone");
      expect(operations(calls)).toEqual(["load", "key", "info", "read", "info", "replace", "finish", "remove"]);
      expect(calls.at(-1)).toEqual(["remove", USER, PATH]);
      expect(lines[0]).toMatchObject({ outcome: "gone", errorCode: undefined });
    });

    it("removes it too when the write failed or was given up: it may have landed", async () => {
      const { calls, deps } = memory({ finish: "gone", change: { replaceFile: async () => Promise.reject(new QueueError("replace_file")) } });
      await cleanOne(claim, deps, 1000);
      expect(operations(calls).slice(-2)).toEqual(["finish", "remove"]);
    });

    it("removes nothing when it wrote nothing, or when the answer is not gone", async () => {
      const clean = memory({ file: PNG_SAMPLE, finish: "gone" });
      await cleanOne(claim, clean.deps, 1000);
      expect(operations(clean.calls)).not.toContain("remove");
      for (const answer of ["done", "stale", "retry", "failed"] as const) {
        const { calls, deps } = memory({ finish: answer });
        await cleanOne(claim, deps, 1000);
        expect(operations(calls)).not.toContain("remove");
      }
    });

    it("says in the log when that removal fails", async () => {
      const { deps, lines } = memory({ finish: "gone", change: { removeFile: async () => Promise.reject(new QueueError("remove_file")) } });
      expect(await cleanOne(claim, deps, 1000)).toBe("gone");
      expect(lines[0]).toMatchObject({ outcome: "gone", errorCode: "file_remove_failed" });
    });
  });

  it("is cut off at its time limit, stops the read, and tries again later", async () => {
    let aborted = false;
    const { calls, deps } = memory({
      finish: "retry",
      change: {
        readFile: (_owner, _path, options) =>
          new Promise((_resolve, reject) =>
            options.signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new QueueError("read_file"));
            }),
          ),
      },
    });
    const started = Date.now();
    expect(await cleanOne(claim, deps, 40)).toBe("retry");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(aborted).toBe(true);
    expect(finishOf(calls)[1]).toEqual({ code: "timeout", retryable: true });
  });

  it("writes nothing once it has been cut off, even when a slow read comes back afterwards", async () => {
    const { calls, deps } = memory({
      finish: "retry",
      change: {
        // Ignores the signal and answers after the cut-off.
        readFile: async () => {
          await new Promise((resolve) => setTimeout(resolve, 80));
          return { status: "ok", data: cameraJpeg({ marker: MARKER }) };
        },
      },
    });
    expect(await cleanOne(claim, deps, 40)).toBe("retry");
    expect(finishOf(calls)[1]).toEqual({ code: "timeout", retryable: true });
    // Long enough for the read to come back and the work to go on, if it would.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(operations(calls)).not.toContain("replace");
  });

  it("is cut off even when a step ignores the signal", async () => {
    const { calls, deps } = memory({ finish: "retry", change: { fileInfo: () => new Promise(() => {}) } });
    expect(await cleanOne(claim, deps, 40)).toBe("retry");
    expect(finishOf(calls)[1]).toEqual({ code: "timeout", retryable: true });
  });

  it("counts an outcome it could not record as an error", async () => {
    const { deps, lines } = memory({ change: { finishCleanup: async () => Promise.reject(new QueueError("finish_cleanup")) } });
    expect(await cleanOne(claim, deps, 1000)).toBe("error");
    expect(lines[0]).toMatchObject({ outcome: "error" });
  });

  it("never logs a path, the bytes, or anything storage or the database said", async () => {
    const outcomes: CleanupOutcome[] = [];
    const lines: LogFields[] = [];
    const runs = [
      memory(),
      memory({ finish: "retry", change: { readFile: async () => Promise.reject(new Error(`storage said ${PATH} ${MARKER}`)) } }),
      memory({ change: { finishCleanup: async () => Promise.reject(new Error(`row ${PATH} ${MARKER}`)) } }),
    ];
    for (const run of runs) outcomes.push(await cleanOne(claim, { ...run.deps, log: (line) => void lines.push(line) }, 1000));
    expect(outcomes).toEqual(["cleaned", "retry", "error"]);
    expect(lines.map((line) => line.errorCode)).toEqual([undefined, "file_unreadable", undefined]);
    const text = JSON.stringify(lines);
    for (const secret of [PATH, `${ITEM}.jpg`, USER, MARKER]) expect(text).not.toContain(secret);
  });
});

describe("the clean-up lane", () => {
  const claims = (count: number) => Array.from({ length: count }, (_, index) => ({ ...claim, itemId: `00000000-0000-4000-8000-${String(100 + index).padStart(12, "0")}` }));

  it("claims one at a time until none is due", async () => {
    const pending = claims(3);
    const limits: number[] = [];
    const { deps } = memory({
      file: PNG_SAMPLE,
      change: {
        claimCleanups: async ({ limit }) => {
          limits.push(limit);
          return pending.splice(0, limit);
        },
      },
    });
    const counts = { cleaned: 0, cleanupFailed: 0 };
    await runCleanupLane(deps, { open: () => true, timeoutMs: 1000, visibilitySeconds: 300 }, counts);
    expect(limits).toEqual([1, 1, 1, 1]);
    expect(counts).toEqual({ cleaned: 3, cleanupFailed: 0 });
  });

  it.each(wrongMainKeys().map(({ name, settings }) => [name, settings] as const))("claims nothing with %s, so no clean-up loses an attempt (USE-140)", async (_name, settings) => {
    let asked = 0;
    // One due clean-up: a lane that claimed would take it once, then find none.
    const { deps } = memory({ change: { claimCleanups: async () => (asked++ === 0 ? claims(1) : []) } });
    const counts = { cleaned: 0, cleanupFailed: 0 };
    await withMainKey(settings, () => runCleanupLane(deps, { open: () => true, timeoutMs: 1000, visibilitySeconds: 300 }, counts));
    expect(asked).toBe(0);
    expect(counts).toEqual({ cleaned: 0, cleanupFailed: 0 });
  });

  it("claims nothing once the run's window is closed", async () => {
    let asked = 0;
    const { deps } = memory({ change: { claimCleanups: async () => (asked++, claims(1)) } });
    await runCleanupLane(deps, { open: () => false, timeoutMs: 1000, visibilitySeconds: 300 }, { cleaned: 0, cleanupFailed: 0 });
    expect(asked).toBe(0);
  });

  it("stops, and says so, when it cannot claim", async () => {
    const { deps, lines } = memory({ change: { claimCleanups: async () => Promise.reject(new QueueError("claim_cleanups")) } });
    await runCleanupLane(deps, { open: () => true, timeoutMs: 1000, visibilitySeconds: 300 }, { cleaned: 0, cleanupFailed: 0 });
    expect(lines).toEqual([{ event: "image_cleanup", outcome: "claim_failed" }]);
  });

  it("never throws, even when its logger does", async () => {
    const pending = claims(1);
    const { deps } = memory({ change: { claimCleanups: async () => pending.splice(0, 1) } });
    const failing = {
      ...deps,
      log: () => {
        throw new Error("log failed");
      },
    };
    await expect(runCleanupLane(failing, { open: () => true, timeoutMs: 1000, visibilitySeconds: 300 }, { cleaned: 0, cleanupFailed: 0 })).resolves.toBeUndefined();
  });
});
