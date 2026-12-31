import { dismissRecord, isShareId, MAX_ENTRIES, MAX_FIELD_LENGTH, pruneShares, rememberedAccount, type ShareNow, shareNow, type ShareProblem, storeShare } from "../store";
import type { WorkerContext } from "./context";
import { offlinePage } from "./offline-page";
import type { Queue } from "./queue";

// The share target's two navigations (USE-22): a share posted to
// /share-target is kept on the device and the window is sent to /share?id=…,
// and the share page itself is fetched as usual. When it can't be, the worker
// shows a page of its own, which says what the phone knows of the share
// (./offline-page.ts, USE-404).

export const SHARE_TARGET_PATH = "/share-target";
export const SHARE_PAGE_PATH = "/share";

// What the page's shrinking step will try to decode. Past this it is not a screenshot.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const IMAGE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];
const TEXT_FIELDS = ["title", "text", "url"] as const;
/** How long an arriving share waits for its turn. */
const TURN_WAIT_MS = 2000;

type Shared = { title: string; text: string; url: string; problem: ShareProblem | null; fileType: string | null; fileSize: number | null; fileCount: number };

/** Drops held shares past their time and keeps the newest `keep` (../store.ts). */
export function prune(cache: Cache, clock: () => number, keep: number): Promise<void> {
  return pruneShares(cache, clock, keep, (description) => (typeof description === "object" && description !== null && "receivedAt" in description ? Number(description.receivedAt) : NaN));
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

/** Works in a turn, or without one if none has come in time: what was shared must not wait for work that hangs. */
function inTurnSoon(inTurn: Queue, work: () => Promise<void>): Promise<void> {
  let started: Promise<void> | null = null;
  const start = () => (started ??= work());
  return Promise.race([inTurn(start), new Promise((resolve) => setTimeout(resolve, TURN_WAIT_MS)).then(start)]);
}

/**
 * A share: keep it on the device and send the window to the page that saves
 * it. It is for the account that this phone remembers as signed in, if it
 * remembers one: only then can it be kept to be saved later (./keep.ts).
 * `picture` is called once there is a picture to keep, which the page will
 * upload.
 */
export async function receive({ scope, inTurn, cache: open }: WorkerContext, request: Request, picture: () => void): Promise<Response> {
  const receivedAt = Date.now();
  const id = scope.crypto.randomUUID();
  const { entry, file } = await read(request);
  if (file) picture();
  try {
    // In a turn, because it makes room: not in the middle of a share being kept for later (./keep.ts).
    await inTurnSoon(inTurn, async () => {
      const cache = await open();
      // By a time of its own: reading a large picture takes a while, and another share may have arrived since (USE-400).
      await prune(cache, Date.now, MAX_ENTRIES - 1);
      const account = await rememberedAccount(cache);
      await storeShare(cache, id, { id, receivedAt, ...entry, ...(account === null ? {} : { account }) }, file);
    });
  } catch {
    // Nothing could be kept. The page finds no entry and says nothing was saved.
  }
  return Response.redirect(new URL(`${SHARE_PAGE_PATH}?id=${id}`, scope.location.origin).href, 303);
}

/** What the worker's page says of the share at an address: read from the phone, and changed by nothing here. */
async function known(context: WorkerContext, id: string | null): Promise<ShareNow> {
  if (!isShareId(id)) return { state: "asks" };
  try {
    const cache = await context.cache();
    return await shareNow(cache, id, await rememberedAccount(cache), Date.now());
  } catch {
    return { state: "asks" };
  }
}

/**
 * The share page, from the server as usual; only a network failure is
 * answered here. `told`: the page says why a share that was kept wasn't saved,
 * so home needs no line about it any more. Called with what does that, which
 * the page doesn't wait for.
 */
export async function passOn(context: WorkerContext, request: Request, url: URL, told: (work: () => Promise<void>) => void): Promise<Response> {
  try {
    return await fetch(request);
  } catch {
    const id = url.searchParams.get("id");
    const { onLine } = context.scope.navigator;
    const now = await known(context, id);
    if (now.state === "ended" && id !== null) told(async () => dismissRecord(await context.cache(), id));
    // Only a phone that says it is offline keeps a share (USE-404). With a connection, the page is as it always was.
    return offlinePage(id, now.state === "new" && onLine ? { state: "asks" } : now, onLine ? "failed" : "offline");
  }
}
