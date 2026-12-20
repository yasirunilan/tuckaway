import { createHash } from "node:crypto";
import { z } from "zod";

import { StoreError, VERSION_LIST_LIMIT, type BackupStore, type ListedVersion, type StoredVersion } from "./store";

// Backblaze B2's native API through `fetch` (USE-47, decision 152 as amended
// on 18 December 2026): no SDK and no signing library. The job makes six
// calls and no other: b2_authorize_account, b2_get_upload_url,
// b2_upload_file, b2_hide_file, b2_list_file_names, and
// b2_list_file_versions for runs/ only (decision 162). It never downloads,
// never deletes a version and never sends a retention or legal-hold header:
// the bucket's default retention locks every upload (the owner's answer to
// question 158).
//
// Trust boundary 11 (the app to the backup store): every address is fixed or
// comes from B2's own replies, never from a person or a page, so it needs no
// safe fetcher. A reply that names any other address stops the run
// (`store_address`): https only, on Backblaze's own domains. Redirects are
// refused. Nothing from a reply is logged; errors carry fixed codes only.
//
// The key Vercel holds may list and write in one bucket and nothing more
// (README, "Backups"). The run checks that on every authorization and
// refuses a key that could read, delete, change a lock, change the bucket or
// make keys (threat 247), so a broader key pasted by mistake is never used.

const AUTHORIZE_URL = "https://api.backblazeb2.com/b2api/v4/b2_authorize_account";

/** What the writer key must be able to do. */
export const NEEDED_CAPABILITIES = ["listFiles", "writeFiles"] as const;

/** What the writer key must not be able to do (threat 247). */
export const REFUSED_CAPABILITIES = new Set([
  "readFiles",
  "deleteFiles",
  "shareFiles",
  "bypassGovernance",
  "writeFileRetentions",
  "writeFileLegalHolds",
  "writeBuckets",
  "deleteBuckets",
  "writeBucketRetentions",
  "writeBucketEncryption",
  "writeBucketReplications",
  "writeBucketLifecycleRules",
  "writeBucketNotifications",
  "listKeys",
  "writeKeys",
  "deleteKeys",
]);

export const DEFAULT_CALL_TIMEOUT_MS = 15_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
/** Tries for one upload, each with a fresh upload address after a failure. */
const UPLOAD_TRIES = 3;

export type B2Settings = { keyId: string; key: string; bucket: string };

export type B2Options = {
  fetchImpl?: typeof fetch;
  callTimeoutMs?: number;
  uploadTimeoutMs?: number;
};

const errorSchema = z.object({ status: z.number().int().optional(), code: z.string().max(100).optional() });

const authorizeSchema = z.object({
  authorizationToken: z.string().min(1).max(4096),
  apiInfo: z.object({
    storageApi: z.object({
      apiUrl: z.string().min(1).max(2048),
      allowed: z.object({
        buckets: z.array(z.object({ id: z.string().min(1).max(200), name: z.string().max(200).nullable() })).max(1000).nullable(),
        capabilities: z.array(z.string().max(200)).max(200),
        namePrefix: z.string().max(1024).nullable().optional(),
      }),
    }),
  }),
});

const uploadUrlSchema = z.object({
  uploadUrl: z.string().min(1).max(4096),
  authorizationToken: z.string().min(1).max(4096),
});

const versionIdSchema = z.string().regex(/^[\x21-\x7e]{1,1024}$/);

const uploadSchema = z.object({
  fileId: versionIdSchema,
  fileName: z.string(),
  contentSha1: z.string(),
  contentLength: z.number().int().min(0),
  action: z.string(),
});

const listSchema = z.object({
  files: z
    .array(
      z.object({
        fileName: z.string().max(1024),
        fileId: versionIdSchema.nullable().optional(),
        action: z.string().max(40),
        contentLength: z.number().int().min(0),
        uploadTimestamp: z.number().int().min(0),
      }),
    )
    .max(10_000),
  nextFileName: z.string().max(1024).nullable(),
});

const versionsSchema = z.object({
  files: z
    .array(
      z.object({
        fileName: z.string().max(1024),
        fileId: versionIdSchema.nullable().optional(),
        action: z.string().max(40),
        contentLength: z.number().int().min(0),
        contentSha1: z.string().max(200).nullable().optional(),
        uploadTimestamp: z.number().int().min(0),
      }),
    )
    .max(10_000),
  nextFileName: z.string().max(1024).nullable(),
  nextFileId: versionIdSchema.nullable().optional(),
});

const SHA1 = /^[0-9a-f]{40}$/;
const VERSION_PAGE = 1000;

/** Whether a host is one of Backblaze's: the API on backblazeb2.com, uploads on backblaze.com. */
function isBackblazeHost(hostname: string): boolean {
  return hostname.endsWith(".backblazeb2.com") || hostname.endsWith(".backblaze.com");
}

/** A reply's address, or `store_address` for anything not https on a Backblaze host. */
export function backblazeUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new StoreError("store_address");
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "" || !isBackblazeHost(url.hostname)) {
    throw new StoreError("store_address");
  }
  return url;
}

/** A file name as B2 takes it in a header: percent-encoded UTF-8, with "/" left as it is. */
export function encodeFileName(name: string): string {
  return encodeURIComponent(name).replace(/%2F/g, "/");
}

const sha1Hex = (bytes: Uint8Array) => createHash("sha1").update(bytes).digest("hex");

type Reply = { status: number; code: string | null; body: unknown };

type Session = { token: string; apiUrl: URL; bucketId: string };
type UploadSlot = { url: URL; token: string };

const isDeadline = (error: unknown) => error instanceof StoreError && error.code === "deadline";

export function createB2Store(settings: B2Settings, { fetchImpl = fetch, callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS, uploadTimeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS }: B2Options = {}): BackupStore {
  let session: Promise<Session> | null = null;
  // An upload address takes one upload at a time (B2's auth_token_limit), so
  // uploads side by side each take their own, and give it back afterwards.
  const idleSlots: UploadSlot[] = [];
  // When a call given `withinMs` must have finished; every request it makes
  // counts against it.
  const untilOf = (withinMs: number | undefined) => (withinMs === undefined ? Infinity : Date.now() + withinMs);

  /**
   * One request. It gives up after `timeoutMs`, or at `until` (ms since the
   * epoch) when that is sooner: then it answers `deadline`, and none starts
   * once `until` has passed.
   */
  async function send(url: URL, init: RequestInit, timeoutMs: number, until: number): Promise<Reply> {
    const left = until - Date.now();
    if (left <= 0) throw new StoreError("deadline");
    const capped = left < timeoutMs;
    const signal = AbortSignal.timeout(capped ? Math.ceil(left) : timeoutMs);
    const cutOff = () => capped && signal.aborted;
    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, redirect: "error", cache: "no-store", signal });
    } catch {
      throw new StoreError(cutOff() ? "deadline" : "store_error");
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      if (cutOff()) throw new StoreError("deadline");
      body = null;
    }
    if (response.ok) return { status: response.status, code: null, body };
    const parsed = errorSchema.safeParse(body);
    return { status: response.status, code: parsed.success ? (parsed.data.code ?? null) : null, body: null };
  }

  async function authorize(until: number): Promise<Session> {
    const basic = Buffer.from(`${settings.keyId}:${settings.key}`, "utf8").toString("base64");
    const reply = await send(new URL(AUTHORIZE_URL), { method: "GET", headers: { authorization: `Basic ${basic}` } }, callTimeoutMs, until);
    if (reply.status === 401 || reply.status === 403) throw new StoreError("store_auth");
    if (reply.status !== 200) throw new StoreError("store_error");
    const parsed = authorizeSchema.safeParse(reply.body);
    if (!parsed.success) throw new StoreError("store_auth");
    const storage = parsed.data.apiInfo.storageApi;
    const apiUrl = backblazeUrl(storage.apiUrl);
    if (!apiUrl.hostname.endsWith(".backblazeb2.com")) throw new StoreError("store_address");
    const { buckets, capabilities, namePrefix } = storage.allowed;
    if (!buckets || buckets.length !== 1 || buckets[0].name !== settings.bucket) throw new StoreError("key_scope");
    if (namePrefix) throw new StoreError("key_scope");
    if (!NEEDED_CAPABILITIES.every((capability) => capabilities.includes(capability))) throw new StoreError("key_scope");
    if (capabilities.some((capability) => REFUSED_CAPABILITIES.has(capability))) throw new StoreError("key_scope");
    return { token: parsed.data.authorizationToken, apiUrl, bucketId: buckets[0].id };
  }

  function currentSession(until: number): Promise<Session> {
    if (!session) {
      const started = authorize(until);
      session = started;
      // A failed authorization is not kept: the next call tries again.
      started.catch(() => {
        if (session === started) session = null;
      });
    }
    return session;
  }

  /** One API call, authorized again once when B2 says the token expired. */
  async function call(init: (session: Session) => { url: URL; init: RequestInit }, until: number): Promise<Reply> {
    for (let attempt = 0; ; attempt++) {
      const current = await currentSession(until);
      const request = init(current);
      const reply = await send(request.url, request.init, callTimeoutMs, until);
      if (reply.status === 401 && (reply.code === "expired_auth_token" || reply.code === "bad_auth_token") && attempt === 0) {
        session = null;
        continue;
      }
      if (reply.status === 401) throw new StoreError("store_auth");
      return reply;
    }
  }

  function apiPath(current: Session, path: string): URL {
    return new URL(`/b2api/v4/${path}`, current.apiUrl);
  }

  async function newUploadSlot(until: number): Promise<UploadSlot> {
    const reply = await call((current) => {
      const url = apiPath(current, "b2_get_upload_url");
      url.searchParams.set("bucketId", current.bucketId);
      return { url, init: { method: "GET", headers: { authorization: current.token } } };
    }, until);
    if (reply.status !== 200) throw new StoreError("store_error");
    const parsed = uploadUrlSchema.safeParse(reply.body);
    if (!parsed.success) throw new StoreError("store_reply");
    return { url: backblazeUrl(parsed.data.uploadUrl), token: parsed.data.authorizationToken };
  }

  return {
    async put(name, bytes, withinMs) {
      const until = untilOf(withinMs);
      const sha1 = sha1Hex(bytes);
      // fetch takes a view of a plain ArrayBuffer.
      const body = bytes.slice();
      for (let attempt = 1; ; attempt++) {
        const slot = idleSlots.pop() ?? (await newUploadSlot(until));
        const reply = await send(
          slot.url,
          {
            method: "POST",
            headers: {
              authorization: slot.token,
              "x-bz-file-name": encodeFileName(name),
              "content-type": "application/octet-stream",
              "x-bz-content-sha1": sha1,
            },
            body,
          },
          uploadTimeoutMs,
          until,
        ).catch((error: unknown) => {
          // A failed connection: this address is dropped, and another one is
          // asked for if a try, and time, are left.
          if (attempt < UPLOAD_TRIES && !isDeadline(error)) return null;
          throw error;
        });
        if (reply === null) continue;
        if (reply.status === 200) {
          const parsed = uploadSchema.safeParse(reply.body);
          if (!parsed.success || parsed.data.fileName !== name || parsed.data.contentSha1 !== sha1 || parsed.data.contentLength !== bytes.byteLength || parsed.data.action !== "upload") {
            throw new StoreError("store_reply");
          }
          idleSlots.push(slot);
          return { versionId: parsed.data.fileId };
        }
        // At a usage cap, or for a key that may not write.
        if (reply.status === 403) throw new StoreError("cap_or_denied");
        // B2's advice for these: a new upload address, then try again.
        const again = reply.status === 401 || reply.status === 408 || reply.status === 429 || reply.status >= 500 || reply.code === "auth_token_limit";
        if (!again || attempt >= UPLOAD_TRIES) throw new StoreError(reply.status === 401 ? "store_auth" : "store_error");
      }
    },

    async hide(name, withinMs) {
      const until = untilOf(withinMs);
      const reply = await call((current) => ({
        url: apiPath(current, "b2_hide_file"),
        init: {
          method: "POST",
          headers: { authorization: current.token, "content-type": "application/json" },
          body: JSON.stringify({ bucketId: current.bucketId, fileName: name }),
        },
      }), until);
      if (reply.status === 200) return;
      // Nothing by that name, or already hidden: there is nothing to hide.
      if (reply.status === 404 || (reply.status === 400 && (reply.code === "already_hidden" || reply.code === "no_such_file" || reply.code === "file_not_present"))) return;
      throw new StoreError("store_error");
    },

    async list(prefix, withinMs) {
      const until = untilOf(withinMs);
      const found = new Map<string, StoredVersion>();
      let start: string | null = null;
      // A bound on the pages: at 1,000 names a page this is 2 million names,
      // far past what the free plans can hold.
      for (let page = 0; page < 2_000; page++) {
        const after = start;
        const reply = await call((current) => {
          const url = apiPath(current, "b2_list_file_names");
          url.searchParams.set("bucketId", current.bucketId);
          url.searchParams.set("prefix", prefix);
          url.searchParams.set("maxFileCount", "1000");
          if (after !== null) url.searchParams.set("startFileName", after);
          return { url, init: { method: "GET", headers: { authorization: current.token } } };
        }, until);
        if (reply.status !== 200) throw new StoreError("store_error");
        const parsed = listSchema.safeParse(reply.body);
        if (!parsed.success) throw new StoreError("store_reply");
        for (const file of parsed.data.files) {
          if (file.action !== "upload" || !file.fileId || !file.fileName.startsWith(prefix)) continue;
          found.set(file.fileName, { versionId: file.fileId, size: file.contentLength, uploadedAt: file.uploadTimestamp });
        }
        if (parsed.data.nextFileName === null) return found;
        start = parsed.data.nextFileName;
      }
      throw new StoreError("store_reply");
    },

    async listVersions(prefix, withinMs) {
      const until = untilOf(withinMs);
      const versions: ListedVersion[] = [];
      let start: { name: string; id: string } | null = null;
      for (let page = 0; page < VERSION_LIST_LIMIT / VERSION_PAGE; page++) {
        const after = start;
        const reply = await call((current) => {
          const url = apiPath(current, "b2_list_file_versions");
          url.searchParams.set("bucketId", current.bucketId);
          url.searchParams.set("prefix", prefix);
          url.searchParams.set("maxFileCount", String(VERSION_PAGE));
          if (after !== null) {
            url.searchParams.set("startFileName", after.name);
            url.searchParams.set("startFileId", after.id);
          }
          return { url, init: { method: "GET", headers: { authorization: current.token } } };
        }, until);
        if (reply.status !== 200) throw new StoreError("store_error");
        const parsed = versionsSchema.safeParse(reply.body);
        if (!parsed.success) throw new StoreError("store_reply");
        for (const file of parsed.data.files) {
          // An unfinished large upload ("start") can be neither read nor restored.
          if ((file.action !== "upload" && file.action !== "hide") || !file.fileId || !file.fileName.startsWith(prefix)) continue;
          const sha1 = file.action === "upload" && SHA1.test(file.contentSha1 ?? "") ? file.contentSha1! : null;
          versions.push({ versionId: file.fileId, name: file.fileName, action: file.action, size: file.contentLength, sha1, uploadedAt: file.uploadTimestamp });
        }
        if (parsed.data.nextFileName === null) return { versions, complete: true };
        if (!parsed.data.nextFileId) throw new StoreError("store_reply");
        start = { name: parsed.data.nextFileName, id: parsed.data.nextFileId };
      }
      return { versions, complete: false };
    },
  };
}
