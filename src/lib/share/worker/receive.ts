import { fileKey, MAX_ENTRIES, MAX_FIELD_LENGTH, metaKey, pruneShares, SHARE_CACHE, type ShareProblem } from "../store";
import { offlinePage } from "./offline-page";
import type { WorkerScope } from "./scope";

// The share target's two navigations (USE-22): a share posted to
// /share-target is kept on the device and the window is sent to /share?id=…,
// and the share page itself is fetched as usual.

export const SHARE_TARGET_PATH = "/share-target";
export const SHARE_PAGE_PATH = "/share";

// What the page's shrinking step will try to decode. Past this it is not a screenshot.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const IMAGE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];
const TEXT_FIELDS = ["title", "text", "url"] as const;

type Shared = { title: string; text: string; url: string; problem: ShareProblem | null; fileType: string | null; fileSize: number | null; fileCount: number };

/** Drops held shares past their time and keeps the newest `keep` (../store.ts). */
export function prune(cache: Cache, now: number, keep: number): Promise<void> {
  return pruneShares(cache, now, keep, (description) => (typeof description === "object" && description !== null && "receivedAt" in description ? Number(description.receivedAt) : NaN));
}

/**
 * What a share carried, checked, and the one file if it may be kept. A
 * problem replaces the content: the page then says why nothing was saved.
 */
async function read(request: Request): Promise<{ entry: Shared; file: File | null }> {
  const entry: Shared = { title: "", text: "", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 };
  const refuse = (code: ShareProblem) => {
    if (entry.problem === null) entry.problem = code;
  };
  let file: File | null = null;
  try {
    const form = await request.formData();
    for (const name of TEXT_FIELDS) {
      const [value = "", ...more] = form.getAll(name);
      if (more.length > 0 || typeof value !== "string") refuse("unreadable");
      else if (value.length > MAX_FIELD_LENGTH) refuse("too_long");
      else entry[name] = value;
    }
    // A form's empty file field is sent as a nameless, empty file, which some
    // parsers turn into an empty string: either way nothing was chosen.
    const values = form.getAll("file").filter((value) => value !== "" && !(typeof value !== "string" && value.size === 0 && value.name === ""));
    if (values.some((value) => typeof value === "string")) refuse("unreadable");
    const files = values.filter((value) => typeof value !== "string");
    entry.fileCount = files.length;
    if (files.length > 1) refuse("several_files");
    else if (files.length === 1) {
      const [only] = files;
      entry.fileType = only.type;
      entry.fileSize = only.size;
      if (!IMAGE_TYPES.includes(only.type)) refuse("unsupported_type");
      else if (only.size > MAX_FILE_BYTES) refuse("too_large");
      else file = only;
    }
  } catch {
    refuse("unreadable");
  }
  if (entry.problem !== null) {
    entry.title = "";
    entry.text = "";
    entry.url = "";
    file = null;
  }
  return { entry, file };
}

/**
 * A share: keep it on the device and send the window to the page that saves
 * it. `picture` is called once there is a picture to keep, which the page
 * will upload.
 */
export async function receive(scope: WorkerScope, request: Request, picture: () => void): Promise<Response> {
  const now = Date.now();
  const id = scope.crypto.randomUUID();
  const { entry, file } = await read(request);
  if (file) picture();
  try {
    const cache = await scope.caches.open(SHARE_CACHE);
    await prune(cache, now, MAX_ENTRIES - 1);
    if (file) await cache.put(fileKey(id), new Response(file, { headers: { "content-type": file.type } }));
    await cache.put(metaKey(id), new Response(JSON.stringify({ id, receivedAt: now, ...entry }), { headers: { "content-type": "application/json" } }));
  } catch {
    // Nothing could be kept. The page finds no entry and says nothing was saved.
  }
  return Response.redirect(new URL(`${SHARE_PAGE_PATH}?id=${id}`, scope.location.origin).href, 303);
}

/** The share page, from the server as usual; only a network failure is answered here. */
export async function passOn(request: Request, url: URL): Promise<Response> {
  try {
    return await fetch(request);
  } catch {
    return offlinePage(url.searchParams.get("id"));
  }
}
