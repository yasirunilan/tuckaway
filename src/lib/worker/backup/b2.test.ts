import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createB2Store, encodeFileName, REFUSED_CAPABILITIES, type B2Options } from "./b2";
import { StoreError } from "./store";

// The B2 adapter against a pretend B2: fetch is mocked, and no request
// leaves this process. Replies follow B2's v4 documentation (read 18
// December 2026).

const SETTINGS = { keyId: "005madeupkeyid0000000001", key: "K005MadeUpApplicationKeyValue0", bucket: "tuckaway-backups-test01" };
const API = "https://api005.backblazeb2.com";
const UPLOAD = "https://pod-000-1005-03.backblaze.com/b2api/v4/b2_upload_file?cvt=c005&bucket=bucket01";
const JOB_CALLS = ["b2_authorize_account", "b2_get_upload_url", "b2_upload_file", "b2_hide_file", "b2_list_file_names", "b2_list_file_versions"];

type Call = { url: URL; method: string; headers: Headers; body: unknown; redirect?: string; cache?: string; signal?: AbortSignal };
type Answer = (call: Call) => Response | Promise<Response> | undefined;

function authorizeBody(overrides: { capabilities?: string[]; buckets?: { id: string; name: string | null }[] | null; namePrefix?: string | null; apiUrl?: string } = {}) {
  return {
    accountId: "madeupaccount",
    authorizationToken: "4_made_up_account_token",
    applicationKeyExpirationTimestamp: null,
    apiInfo: {
      storageApi: {
        apiUrl: overrides.apiUrl ?? API,
        downloadUrl: "https://f005.backblazeb2.com",
        s3ApiUrl: "https://s3.us-east-005.backblazeb2.com",
        absoluteMinimumPartSize: 5000000,
        recommendedPartSize: 100000000,
        allowed: {
          buckets: overrides.buckets === undefined ? [{ id: "bucket01", name: SETTINGS.bucket }] : overrides.buckets,
          capabilities: overrides.capabilities ?? ["listFiles", "writeFiles"],
          namePrefix: overrides.namePrefix ?? null,
        },
      },
    },
  };
}

/** A pretend B2. `answer` may answer a call first; otherwise B2's ordinary replies. */
function b2(answer: Answer = () => undefined, authorize = authorizeBody(), options: B2Options = {}) {
  const calls: Call[] = [];
  let uploads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body,
      redirect: init?.redirect,
      cache: init?.cache,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    const given = answer(call);
    if (given) return given;
    const name = url.pathname.split("/").at(-1);
    if (name === "b2_authorize_account") return Response.json(authorize);
    if (name === "b2_get_upload_url") return Response.json({ bucketId: "bucket01", uploadUrl: UPLOAD, authorizationToken: `upload-token-${++uploads}` });
    if (name === "b2_upload_file") {
      const bytes = call.body as Uint8Array;
      return Response.json({
        fileId: `4_zfile${calls.length}`,
        fileName: decodeURIComponent(call.headers.get("x-bz-file-name")!),
        contentSha1: createHash("sha1").update(bytes).digest("hex"),
        contentLength: bytes.byteLength,
        action: "upload",
        uploadTimestamp: 1766020800000,
      });
    }
    if (name === "b2_hide_file") return Response.json({ action: "hide" });
    if (name === "b2_list_file_names") return Response.json({ files: [], nextFileName: null });
    if (name === "b2_list_file_versions") return Response.json({ files: [], nextFileName: null, nextFileId: null });
    return Response.json({ status: 404, code: "not_found" }, { status: 404 });
  };
  return { calls, store: createB2Store(SETTINGS, { fetchImpl, callTimeoutMs: 1000, uploadTimeoutMs: 1000, ...options }) };
}

/** A request B2 never answers, as on a stalled connection. Like fetch, it ends when its signal aborts. */
function stalled(call: Call): Promise<Response> {
  return new Promise((_, reject) => call.signal!.addEventListener("abort", () => reject(call.signal!.reason), { once: true }));
}

const callName = (call: Call) => call.url.pathname.split("/").at(-1)!;
const errorReply = (status: number, code: string) => Response.json({ status, code, message: "made up" }, { status });

async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof StoreError) return error.code;
    throw error;
  }
  throw new Error("expected a StoreError");
}

describe("the B2 store", () => {
  it("makes only the job's six calls: never a download, a delete or a lock header", async () => {
    const { calls, store } = b2();

    await store.put("o/abc", new Uint8Array([1, 2, 3]));
    await store.hide("o/abc");
    await store.list("o/");
    await store.listVersions("runs/");

    expect(new Set(calls.map(callName))).toEqual(new Set(JOB_CALLS));
    for (const call of calls) {
      expect(call.url.pathname).not.toMatch(/download|delete|retention|legal_hold|copy/);
      for (const [header] of call.headers) expect(header).not.toMatch(/retention|legal-hold|server-side-encryption/);
      expect(call.redirect).toBe("error");
      expect(call.cache).toBe("no-store");
    }
  });

  it("authorizes with the key, once, and sends the account token to the API", async () => {
    const { calls, store } = b2();

    await store.hide("o/a");
    await store.hide("o/b");

    const authorize = calls.filter((call) => callName(call) === "b2_authorize_account");
    expect(authorize).toHaveLength(1);
    expect(authorize[0].url.href).toBe("https://api.backblazeb2.com/b2api/v4/b2_authorize_account");
    expect(authorize[0].headers.get("authorization")).toBe(`Basic ${Buffer.from(`${SETTINGS.keyId}:${SETTINGS.key}`).toString("base64")}`);
    const hides = calls.filter((call) => callName(call) === "b2_hide_file");
    expect(hides.map((call) => call.headers.get("authorization"))).toEqual(["4_made_up_account_token", "4_made_up_account_token"]);
    expect(hides.map((call) => JSON.parse(call.body as string))).toEqual([
      { bucketId: "bucket01", fileName: "o/a" },
      { bucketId: "bucket01", fileName: "o/b" },
    ]);
  });

  it("uploads with the bytes' SHA-1, the name percent-encoded, and the upload address's own token", async () => {
    const { calls, store } = b2();
    const bytes = new Uint8Array([10, 20, 30, 40]);

    const { versionId } = await store.put("runs/20261218T012000Z.age", bytes);

    const upload = calls.find((call) => callName(call) === "b2_upload_file")!;
    expect(upload.url.href).toBe(UPLOAD);
    expect(upload.method).toBe("POST");
    expect(upload.headers.get("x-bz-content-sha1")).toBe(createHash("sha1").update(bytes).digest("hex"));
    expect(upload.headers.get("x-bz-file-name")).toBe("runs/20261218T012000Z.age");
    expect(upload.headers.get("content-type")).toBe("application/octet-stream");
    expect(upload.headers.get("authorization")).toBe("upload-token-1");
    expect(versionId).toMatch(/^4_zfile/);
    expect(encodeFileName("o/a b+c%é")).toBe("o/a%20b%2Bc%25%C3%A9");
  });

  it("refuses an address in a reply that is not https on Backblaze, and calls nothing there", async () => {
    for (const apiUrl of ["http://api005.backblazeb2.com", "https://api005.backblazeb2.com.evil.example", "https://evil.example", "https://user:pw@api005.backblazeb2.com"]) {
      const { calls, store } = b2(undefined, authorizeBody({ apiUrl }));
      expect(await refusedWith(store.hide("o/a"))).toBe("store_address");
      expect(calls.map(callName)).toEqual(["b2_authorize_account"]);
    }
    const { calls, store } = b2((call) => (callName(call) === "b2_get_upload_url" ? Response.json({ uploadUrl: "https://uploads.evil.example/b2_upload_file", authorizationToken: "t" }) : undefined));
    expect(await refusedWith(store.put("o/a", new Uint8Array([1])))).toBe("store_address");
    expect(calls.map(callName)).not.toContain("b2_upload_file");
  });

  it("authorizes again once when the token expired, and then gives up without a storm", async () => {
    let expired = 1;
    const once = b2((call) => (callName(call) === "b2_hide_file" && expired-- > 0 ? errorReply(401, "expired_auth_token") : undefined));
    await once.store.hide("o/a");
    expect(once.calls.map(callName)).toEqual(["b2_authorize_account", "b2_hide_file", "b2_authorize_account", "b2_hide_file"]);

    const always = b2((call) => (callName(call) === "b2_hide_file" ? errorReply(401, "expired_auth_token") : undefined));
    expect(await refusedWith(always.store.hide("o/a"))).toBe("store_auth");
    expect(always.calls.filter((call) => callName(call) === "b2_authorize_account")).toHaveLength(2);
  });

  it.each([
    ["at a storage cap", "storage_cap_exceeded"],
    ["at a transaction cap", "transaction_cap_exceeded"],
    ["for a key that may not write", "access_denied"],
  ])("answers cap_or_denied for a 403 on upload %s", async (_name, code) => {
    const { store } = b2((call) => (callName(call) === "b2_upload_file" ? errorReply(403, code) : undefined));
    expect(await refusedWith(store.put("o/a", new Uint8Array([1])))).toBe("cap_or_denied");
  });

  it("takes a new upload address after a busy or expired one, a few times", async () => {
    let busy = 2;
    const { calls, store } = b2((call) => (callName(call) === "b2_upload_file" && busy-- > 0 ? errorReply(503, "service_unavailable") : undefined));

    await store.put("o/a", new Uint8Array([1]));

    expect(calls.map(callName).filter((name) => name !== "b2_authorize_account")).toEqual(["b2_get_upload_url", "b2_upload_file", "b2_get_upload_url", "b2_upload_file", "b2_get_upload_url", "b2_upload_file"]);
    const failing = b2((call) => (callName(call) === "b2_upload_file" ? errorReply(503, "service_unavailable") : undefined));
    expect(await refusedWith(failing.store.put("o/a", new Uint8Array([1])))).toBe("store_error");
    expect(failing.calls.filter((call) => callName(call) === "b2_upload_file")).toHaveLength(3);
  });

  it("cuts a request off at the time its call was given, answers deadline, and tries no other upload address", async () => {
    // Each request's own time-out here is a second; the call is given 50 ms.
    const upload = b2((call) => (callName(call) === "b2_upload_file" ? stalled(call) : undefined));
    expect(await refusedWith(upload.store.put("o/a", new Uint8Array([1]), 50))).toBe("deadline");
    expect(upload.calls.filter((call) => callName(call) === "b2_upload_file")).toHaveLength(1);

    // The time is the call's, not each request's: a later page gets what is left.
    const pages = b2((call) => {
      if (callName(call) !== "b2_list_file_names") return undefined;
      return call.url.searchParams.has("startFileName") ? stalled(call) : Response.json({ files: [], nextFileName: "o/b" });
    });
    expect(await refusedWith(pages.store.list("o/", 50))).toBe("deadline");
  });

  it("sends nothing for a call given no time", async () => {
    const { calls, store } = b2();

    expect(await refusedWith(store.put("o/a", new Uint8Array([1]), 0))).toBe("deadline");
    expect(await refusedWith(store.hide("o/a", 0))).toBe("deadline");
    expect(await refusedWith(store.list("o/", 0))).toBe("deadline");
    expect(await refusedWith(store.listVersions("runs/", 0))).toBe("deadline");
    expect(calls).toEqual([]);
  });

  it("answers store_error for a request's own time-out, after trying other upload addresses, when the call has time left", async () => {
    const { calls, store } = b2((call) => (callName(call) === "b2_upload_file" ? stalled(call) : undefined), undefined, { uploadTimeoutMs: 20 });

    expect(await refusedWith(store.put("o/a", new Uint8Array([1]), 60_000))).toBe("store_error");
    expect(calls.filter((call) => callName(call) === "b2_upload_file")).toHaveLength(3);
  });

  it("refuses an upload reply that does not match what was sent", async () => {
    const { store } = b2((call) =>
      callName(call) === "b2_upload_file" ? Response.json({ fileId: "4_z1", fileName: "o/other", contentSha1: "0".repeat(40), contentLength: 1, action: "upload" }) : undefined,
    );
    expect(await refusedWith(store.put("o/a", new Uint8Array([1])))).toBe("store_reply");
  });

  it.each([
    ["a key that can read files", { capabilities: ["listFiles", "writeFiles", "readFiles"] }],
    ["a key that can delete versions", { capabilities: ["listFiles", "writeFiles", "deleteFiles"] }],
    ["a key that can lift a lock", { capabilities: ["listFiles", "writeFiles", "bypassGovernance"] }],
    ["a key that cannot list", { capabilities: ["writeFiles"] }],
    ["a key for every bucket", { buckets: null }],
    ["a key for another bucket", { buckets: [{ id: "x", name: "someone-elses" }] }],
    ["a key for two buckets", { buckets: [{ id: "bucket01", name: SETTINGS.bucket }, { id: "x", name: "other" }] }],
    ["a key with a name prefix", { namePrefix: "o/" }],
  ])("refuses %s (key_scope), before any other call", async (_name, overrides) => {
    const { calls, store } = b2(undefined, authorizeBody(overrides));
    expect(await refusedWith(store.list("o/"))).toBe("key_scope");
    expect(calls.map(callName)).toEqual(["b2_authorize_account"]);
  });

  it("refuses every capability that reaches past listing and writing", () => {
    expect([...REFUSED_CAPABILITIES]).toEqual(expect.arrayContaining(["readFiles", "deleteFiles", "bypassGovernance", "writeFileRetentions", "writeBuckets", "writeKeys"]));
  });

  it("answers store_auth for a key B2 refuses, and tries again on the next call", async () => {
    let refuse = 1;
    const { store, calls } = b2((call) => (callName(call) === "b2_authorize_account" && refuse-- > 0 ? errorReply(401, "bad_auth_token") : undefined));
    expect(await refusedWith(store.hide("o/a"))).toBe("store_auth");
    await store.hide("o/a");
    expect(calls.filter((call) => callName(call) === "b2_authorize_account")).toHaveLength(2);
  });

  it("treats hiding a name that is not there, or already hidden, as done", async () => {
    for (const reply of [errorReply(404, "not_found"), errorReply(400, "already_hidden"), errorReply(400, "no_such_file")]) {
      const { store } = b2((call) => (callName(call) === "b2_hide_file" ? reply.clone() : undefined));
      await expect(store.hide("o/a")).resolves.toBeUndefined();
    }
    const { store } = b2((call) => (callName(call) === "b2_hide_file" ? errorReply(500, "internal_error") : undefined));
    expect(await refusedWith(store.hide("o/a"))).toBe("store_error");
  });

  it("lists every page, keeping each visible name's newest version under the prefix", async () => {
    const pages = [
      {
        files: [
          { fileName: "o/a", fileId: "4_za", action: "upload", contentLength: 10, uploadTimestamp: 1 },
          { fileName: "o/b", fileId: "4_zb", action: "folder", contentLength: 0, uploadTimestamp: 2 },
        ],
        nextFileName: "o/c",
      },
      { files: [{ fileName: "o/c", fileId: "4_zc", action: "upload", contentLength: 30, uploadTimestamp: 3 }], nextFileName: null },
    ];
    const { calls, store } = b2((call) => (callName(call) === "b2_list_file_names" ? Response.json(pages.shift()) : undefined));

    const found = await store.list("o/");

    expect([...found]).toEqual([
      ["o/a", { versionId: "4_za", size: 10, uploadedAt: 1 }],
      ["o/c", { versionId: "4_zc", size: 30, uploadedAt: 3 }],
    ]);
    const lists = calls.filter((call) => callName(call) === "b2_list_file_names");
    expect(lists.map((call) => call.url.searchParams.get("startFileName"))).toEqual([null, "o/c"]);
    expect(lists[0].url.searchParams.get("prefix")).toBe("o/");
    expect(lists[0].url.searchParams.get("bucketId")).toBe("bucket01");
  });

  it("lists every version under the prefix, uploads and hide markers, with each upload's SHA-1, page by page", async () => {
    const sha1 = "a".repeat(40);
    const pages = [
      {
        files: [
          { fileName: "runs/20261218T030000Z.age", fileId: "4_z2", action: "hide", contentLength: 0, contentSha1: "none", uploadTimestamp: 5 },
          { fileName: "runs/20261218T030000Z.age", fileId: "4_z1", action: "upload", contentLength: 10, contentSha1: sha1, uploadTimestamp: 4 },
          // A large file's upload has no whole-file SHA-1, and an unfinished one can't be read.
          { fileName: "runs/20261218T090000Z.age", fileId: "4_z3", action: "upload", contentLength: 20, contentSha1: "none", uploadTimestamp: 6 },
          { fileName: "runs/20261218T100000Z.age", fileId: "4_z4", action: "start", contentLength: 0, contentSha1: "none", uploadTimestamp: 7 },
        ],
        nextFileName: "runs/20261218T120000Z.age",
        nextFileId: "4_z5",
      },
      { files: [{ fileName: "runs/20261218T120000Z.age", fileId: "4_z5", action: "upload", contentLength: 30, contentSha1: `unverified:${sha1}`, uploadTimestamp: 8 }], nextFileName: null, nextFileId: null },
    ];
    const { calls, store } = b2((call) => (callName(call) === "b2_list_file_versions" ? Response.json(pages.shift()) : undefined));

    const found = await store.listVersions("runs/");

    expect(found).toEqual({
      complete: true,
      versions: [
        { versionId: "4_z2", name: "runs/20261218T030000Z.age", action: "hide", size: 0, sha1: null, uploadedAt: 5 },
        { versionId: "4_z1", name: "runs/20261218T030000Z.age", action: "upload", size: 10, sha1, uploadedAt: 4 },
        { versionId: "4_z3", name: "runs/20261218T090000Z.age", action: "upload", size: 20, sha1: null, uploadedAt: 6 },
        { versionId: "4_z5", name: "runs/20261218T120000Z.age", action: "upload", size: 30, sha1: null, uploadedAt: 8 },
      ],
    });
    const lists = calls.filter((call) => callName(call) === "b2_list_file_versions");
    expect(lists.map((call) => [call.url.searchParams.get("startFileName"), call.url.searchParams.get("startFileId")])).toEqual([
      [null, null],
      ["runs/20261218T120000Z.age", "4_z5"],
    ]);
    expect(lists[0].url.searchParams.get("prefix")).toBe("runs/");
    expect(lists[0].url.searchParams.get("maxFileCount")).toBe("1000");
  });

  it("reads at most five pages of versions, and says the listing was not complete", async () => {
    let page = 0;
    const { calls, store } = b2((call) =>
      callName(call) === "b2_list_file_versions"
        ? Response.json({
            files: [{ fileName: "runs/20261218T030000Z.age", fileId: `4_z${++page}`, action: "upload", contentLength: 1, contentSha1: "b".repeat(40), uploadTimestamp: page }],
            nextFileName: "runs/20261218T030000Z.age",
            nextFileId: `4_z${page + 1}`,
          })
        : undefined,
    );

    const found = await store.listVersions("runs/");

    expect(found.complete).toBe(false);
    expect(found.versions).toHaveLength(5);
    expect(calls.filter((call) => callName(call) === "b2_list_file_versions")).toHaveLength(5);
  });

  it("refuses a version listing not in B2's form", async () => {
    for (const body of [{ files: "x", nextFileName: null }, { files: [], nextFileName: "runs/b" }, { files: [{ fileName: "runs/a", fileId: "4_z1", action: "upload", contentLength: -1, uploadTimestamp: 1 }], nextFileName: null }]) {
      const { store } = b2((call) => (callName(call) === "b2_list_file_versions" ? Response.json(body) : undefined));
      expect(await refusedWith(store.listVersions("runs/"))).toBe("store_reply");
    }
  });

  it("keeps no reply text in its errors", async () => {
    const { store } = b2((call) => (callName(call) === "b2_hide_file" ? Response.json({ status: 500, code: "x", message: "secret detail o/abc" }, { status: 500 }) : undefined));
    try {
      await store.hide("o/abc");
    } catch (error) {
      expect(String(error)).not.toContain("secret detail");
      expect(String(error)).not.toContain("o/abc");
    }
  });
});
