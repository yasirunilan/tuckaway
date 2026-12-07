import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { encodeCursor, isUuid, toCursorTime, type Cursor } from "./cursor";
import { toListItem, type ItemsPage } from "./summary";
import { safeStorageUrl } from "./url";

export const PAGE_SIZE = 30;
// The home list is one indexed read. A database that has not answered by now
// gets the "could not load" screen instead of a page that never arrives.
export const BACKEND_TIMEOUT_MS = 5000;
// Long enough to scroll one page of rows, short enough that a copied link is
// soon useless (threat 50).
export const THUMBNAIL_LINK_SECONDS = 600;

const BUCKET = "items";

/** Thrown when the database answers in a way the list cannot use. Carries nothing from the answer. */
export class ItemsBackendError extends Error {
  constructor() {
    super("items backend failed");
    this.name = "ItemsBackendError";
  }
}

/**
 * Thrown when the database refuses the cursor's values as a date or an id.
 * `decodeCursor` should have refused them first; this is the second line.
 */
export class ItemsCursorError extends Error {
  constructor() {
    super("items cursor refused");
    this.name = "ItemsCursorError";
  }
}

// The database's own codes for "this text is not a date" (22007, 22008), "not
// a time zone offset" (22009) and "not a value of that type" (22P02). They
// describe the request, not the stored data, and only the code is read: the
// message can quote a row.
const BAD_VALUE_CODES = new Set(["22007", "22008", "22009", "22P02"]);

// The joined title arrives as one object or as a list of at most one,
// depending on how the database API reads the relationship.
const content = z.object({ title: z.string().nullable(), owner_title: z.string().nullish() });

const rowSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  source_url: z.string().nullable(),
  user_note: z.string().nullable(),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  file_path: z.string().nullable(),
  item_content: z.union([content, z.array(content)]).nullable(),
});

type Row = z.infer<typeof rowSchema>;

function titleOf(row: Row): string | null {
  const joined = Array.isArray(row.item_content) ? row.item_content[0] : row.item_content;
  // The owner's title when they gave one (USE-50).
  return joined?.owner_title ?? joined?.title ?? null;
}

/**
 * Short-lived links for the images on one page, made with the user's own
 * rights. A page without thumbnails is still a page, so any failure here
 * means placeholders, not an error.
 */
export async function signThumbnails(
  supabase: SupabaseClient,
  userId: string,
  rows: Pick<Row, "kind" | "file_path">[],
  storageBase: string,
): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  // Storage applies the folder rule when it signs. This filter only keeps a
  // row that could never be signed from spoiling the request for the others.
  const paths = rows.flatMap((row) => (row.kind === "image" && row.file_path?.startsWith(`${userId}/`) ? [row.file_path] : []));
  if (paths.length === 0) return links;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), BACKEND_TIMEOUT_MS);
    });
    const signed = await Promise.race([supabase.storage.from(BUCKET).createSignedUrls(paths, THUMBNAIL_LINK_SECONDS), timeout]);
    clearTimeout(timer);
    for (const entry of signed?.data ?? []) {
      const link = entry.error ? null : safeStorageUrl(entry.signedUrl, storageBase);
      if (link && entry.path) links.set(entry.path, link);
    }
  } catch {
    // Not logged: a storage error can name a file path.
  }
  return links;
}

/**
 * One page of the user's items, newest first. `supabase` must be the caller's
 * own client, so row-level security decides which rows exist for this read;
 * the `user_id` filter repeats that rule and lets the index be used. Nothing
 * in `cursor` can widen the read: it only moves the starting point.
 */
export async function listItems(
  supabase: SupabaseClient,
  userId: string,
  cursor: Cursor | null,
  storageBase: string,
  pageSize: number = PAGE_SIZE,
): Promise<ItemsPage> {
  let query = supabase
    .from("items")
    .select("id, kind, status, source_url, user_note, skip_ai, created_at, file_path, item_content(title, owner_title)")
    .eq("user_id", userId)
    // Imported images waiting to be read are folded into home's one import
    // row (USE-24), so hundreds of them do not push everything else down.
    // Each joins the list as its own row once it is read or has failed.
    .or("import_id.is.null,status.neq.pending")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    // One more than a page, to learn whether there is a next one.
    .limit(pageSize + 1);
  if (cursor) {
    // Both values have been matched against fixed shapes (see cursor.ts), so
    // neither can add a condition of its own to this filter.
    query = query.or(`created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.lt.${cursor.id})`);
  }

  const { data, error } = await query.abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
  // The error is dropped, not passed on: it can quote a row.
  if (error) throw cursor && BAD_VALUE_CODES.has(String((error as { code?: unknown }).code)) ? new ItemsCursorError() : new ItemsBackendError();
  const parsed = z.array(rowSchema).safeParse(data);
  if (!parsed.success) throw new ItemsBackendError();

  const rows = parsed.data.slice(0, pageSize);
  const last = rows.at(-1);
  const lastTime = last ? toCursorTime(last.created_at) : null;
  const nextCursor = parsed.data.length > pageSize && last && lastTime ? encodeCursor({ createdAt: lastTime, id: last.id }) : null;

  const thumbnails = await signThumbnails(supabase, userId, rows, storageBase);
  const items = rows.map((row) =>
    toListItem(
      {
        id: row.id,
        kind: row.kind,
        status: row.status,
        sourceUrl: row.source_url,
        note: row.user_note,
        skipAi: row.skip_ai,
        createdAt: row.created_at,
        title: titleOf(row),
      },
      row.file_path ? (thumbnails.get(row.file_path) ?? null) : null,
    ),
  );
  return { items, nextCursor };
}
