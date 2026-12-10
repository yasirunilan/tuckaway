import { isOwnImagePath } from "@/lib/storage-path";

// The only module that reads a stored picture's bytes for a browser (USE-130,
// decision 118). It asks storage with the signed-in session's own access
// token, never the service key, so storage's folder rule and the session
// guard (`items_files_guard`) apply as well as the checks here. It asks for
// the one object and follows no redirect.
//
// A raw request and not supabase-js's `download()`: that cannot send
// If-None-Match, and the browser's revalidation is what keeps a library view
// from downloading every picture again (a 304 carries no bytes).
//
// Nothing is logged here, and nothing from storage's answer is passed on but
// the status, a checked ETag, the length and the body: an error can name a
// path.

const BUCKET = "items";
/** Storage's answer to the request must start within this. The body then runs within the route's own time. */
export const READ_TIMEOUT_MS = 5000;

// A single strong or weak entity tag, as storage writes them. Anything else
// is not sent on, and is not sent to storage.
const ETAG = /^(?:W\/)?"[^"\r\n]{1,200}"$/;

/** An ETag in the one shape this module passes on, or null. */
export function checkedEtag(value: string | null | undefined): string | null {
  return typeof value === "string" && ETAG.test(value) ? value : null;
}

export type OwnImage =
  /** The file. `length` is storage's Content-Length, which a caller must not let the body pass. */
  | { status: 200; etag: string | null; length: number; body: ReadableStream<Uint8Array> }
  /** The browser's copy, named by `If-None-Match`, is still the file. */
  | { status: 304; etag: string | null }
  /** Storage has no such file for this session. */
  | "missing"
  /** The path is not one this module reads. Storage was not asked. */
  | "refused"
  /** Storage did not answer in time, or answered with something unusable. */
  | "failed";

export type ReadOwnImageInput = {
  /** The deployment's Supabase address (NEXT_PUBLIC_SUPABASE_URL). */
  storageUrl: string;
  publishableKey: string;
  /** The session's access token, after the session has been checked. Never logged. */
  accessToken: string;
  userId: string;
  path: string;
  /** The browser's If-None-Match, as it came. Sent on only when it is one checked ETag. */
  ifNoneMatch: string | null;
  fetcher?: typeof fetch;
  timeoutMs?: number;
};

/** Read one of the session's own pictures. Never throws. */
export async function readOwnImage(input: ReadOwnImageInput): Promise<OwnImage> {
  if (!isOwnImagePath(input.userId, input.path)) return "refused";
  let base: URL;
  try {
    base = new URL(input.storageUrl);
  } catch {
    return "failed";
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return "failed";
  // Every segment encoded on its own: the checks above leave none that needs
  // it, and this keeps it so if they change.
  const address = new URL(`/storage/v1/object/authenticated/${BUCKET}/${input.path.split("/").map(encodeURIComponent).join("/")}`, base.origin);

  const headers: Record<string, string> = { authorization: `Bearer ${input.accessToken}`, apikey: input.publishableKey };
  const ifNoneMatch = checkedEtag(input.ifNoneMatch);
  if (ifNoneMatch) headers["if-none-match"] = ifNoneMatch;

  // Bounds the wait for storage's answer, not the body: a large picture to a
  // slow phone is still read within the route's own maxDuration.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? READ_TIMEOUT_MS);
  let response: Response;
  try {
    response = await (input.fetcher ?? fetch)(address, { method: "GET", headers, redirect: "error", cache: "no-store", signal: controller.signal });
  } catch {
    clearTimeout(timer);
    return "failed";
  }
  clearTimeout(timer);

  const etag = checkedEtag(response.headers.get("etag"));
  if (response.status === 304) {
    await response.body?.cancel().catch(() => {});
    return { status: 304, etag };
  }
  if (response.status === 200) {
    const declared = response.headers.get("content-length");
    const length = declared !== null && /^\d{1,10}$/.test(declared.trim()) ? Number(declared.trim()) : Number.NaN;
    if (!response.body || !Number.isSafeInteger(length)) {
      await response.body?.cancel().catch(() => {});
      return "failed";
    }
    return { status: 200, etag, length, body: response.body };
  }
  // Storage says "not found" as a 400 whose body names 404 (v1.48), or as a 404.
  const missing = response.status === 404 || (response.status === 400 && (await notFoundBody(response)));
  await response.body?.cancel().catch(() => {});
  return missing ? "missing" : "failed";
}

/** The most of an error body that is read: storage's own are under 100 bytes. */
const ERROR_BODY_BYTES = 1024;

/** Whether an error body is storage's "not found". Reads at most ERROR_BODY_BYTES of it. */
async function notFoundBody(response: Response): Promise<boolean> {
  if (!response.body) return false;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ERROR_BODY_BYTES) return false;
      chunks.push(value);
    }
    const body = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as { statusCode?: unknown; error?: unknown } | null;
    return body?.statusCode === "404" || body?.statusCode === 404 || body?.error === "not_found";
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
