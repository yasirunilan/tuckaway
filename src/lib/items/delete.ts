import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { isObjectNotFound } from "@/lib/storage-errors";
import { isInOwnFolder, SMALL_IMAGE_EXTENSIONS, smallImagePath } from "@/lib/storage-path";

import { loadItemRef } from "./detail";
import { check, MESSAGES as ITEM_MESSAGES, NO_STORE, type ItemEditDeps, type Who } from "./detail-handlers";
import { BACKEND_TIMEOUT_MS } from "./list";
import { itemLogLine } from "./log";

// `DELETE /api/items/[id]`, body `{}`: delete one item of the signed-in
// user's, with its stored file and everything made from it. Every step runs
// with the caller's own session; the service key is not used on this path.
//
// The file goes first, then the row. If the file cannot be removed the item
// is still there and the owner can try again; the other way round would leave
// a file that nothing on screen points to (threat 46). The database function
// `delete_item` refuses to delete an item whose file is still in storage, so
// no caller can leave one behind. Since USE-115 an item with a file has two
// more names, its small copy's (`.small.jpg` and `.small.webp`, attached or
// not), removed in the same call and checked by `delete_item` alike.

const BUCKET = "items";

const MESSAGES = {
  ...ITEM_MESSAGES,
  server_error: "The item could not be deleted. It is still saved. Try again.",
} as const;

type Code = keyof typeof MESSAGES;

function refuse(status: number, code: Code): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

/**
 * Remove the item's files in one call with the caller's own session, so
 * storage's folder rule applies too. True when they are gone, whether this
 * call removed them or they were missing already. Never throws.
 */
async function removeFiles(supabase: Who["supabase"], paths: string[]): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The storage client takes no abort signal: the wait is bounded here instead.
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), BACKEND_TIMEOUT_MS);
  });
  try {
    const answer = await Promise.race([supabase.storage.from(BUCKET).remove(paths), timeout]);
    if (answer === null) return false;
    // A missing file is answered with an empty list on the local stack; some
    // versions answer it with an error instead. Either way it is gone.
    if (answer.error) return isObjectNotFound(answer.error);
    return Array.isArray(answer.data);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The function's answer, or null when there was none that can be used. Never throws. */
async function askDatabase(supabase: Who["supabase"], id: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("delete_item", { p_item_id: id }).abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
    // The error is dropped, not passed on: it can quote a row.
    if (error || typeof data !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

export async function handleDelete(request: Request, id: unknown, deps: ItemEditDeps): Promise<Response> {
  return signedOutIfEnded(await deleteItem(request, id, deps), deps.sessionEnded);
}

async function deleteItem(request: Request, id: unknown, deps: ItemEditDeps): Promise<Response> {
  const started = deps.now();
  const log = (outcome: string, itemId?: string, kind?: string) => deps.log(itemLogLine({ event: "delete", itemId, kind, outcome, ms: Math.max(0, deps.now() - started) }));
  try {
    // Session, origin, account, no query parameter, JSON, size, an empty object: in that order.
    const checked = await check(request, deps, "DELETE");
    if ("response" in checked) {
      log(checked.outcome);
      return checked.response;
    }
    if ("code" in checked) {
      log(checked.code);
      return refuse(checked.status, checked.code);
    }
    const { who } = checked;
    // Null for an id that is not a lower-case UUID (the database is not
    // asked), one that never existed, a deleted item and another account's.
    // Nothing from the request is logged: the id is the caller's own text.
    // Its id, kind and file only: deleting opens no content, so an item
    // that can't be read deletes like any other (USE-136).
    const item = await loadItemRef(who.supabase, who.userId, id);
    if (!item) {
      log("not_found");
      return refuse(404, "not_found");
    }

    // A recorded path outside the caller's folder is never handed to storage.
    // The database refuses such paths since USE-30, so this is defence only.
    // The small copy's two names are made here from the caller's own id and
    // the item's, never read from the row (USE-115).
    const files = item.file_path && isInOwnFolder(who.userId, item.file_path) ? [item.file_path, ...SMALL_IMAGE_EXTENSIONS.map((extension) => smallImagePath(who.userId, item.id, extension))] : [];
    if (files.length > 0 && !(await removeFiles(who.supabase, files))) {
      log("storage_error", item.id, item.kind);
      return refuse(500, "server_error");
    }

    const answer = await askDatabase(who.supabase, item.id);
    if (answer === "not_found") {
      // Deleted by another request between the read and now: the same answer
      // as for any item that is not there.
      log("not_found");
      return refuse(404, "not_found");
    }
    if (answer === "file_present") {
      log("file_present", item.id, item.kind);
      return refuse(500, "server_error");
    }
    if (answer !== "deleted") {
      // Any word the function is not known to say is a fault, not an answer.
      log("server_error", item.id, item.kind);
      return refuse(500, "server_error");
    }
    log("deleted", item.id, item.kind);
    // `owner` lets the page check, once more, that the reply is for the
    // account it is showing. It is the caller's own id and nothing else.
    return Response.json({ result: "deleted", owner: who.userId }, { status: 200, headers: NO_STORE });
  } catch {
    // The error is not logged: a database error can quote a row.
    log("server_error");
    return refuse(500, "server_error");
  }
}
