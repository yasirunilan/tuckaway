import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { KeyStoreError } from "@/lib/keys/session";

import { encodeCursor, isUuid, toCursorTime, type Cursor } from "./cursor";
import { smallImageUrlOf } from "./image-url";
import { isUnreadable, openFields, readKeyOnce, type ReadKey } from "./sealed-read";
import type { SeenRow } from "./opened";
import { showsSharedTitle } from "./shared-title";
import { displayTitle, pageTitle, toListItem, unreadableListItem, type ItemsPage, type ListItem, type TitleSource } from "./summary";

export const PAGE_SIZE = 30;
// The home list is one indexed read. A database that has not answered by now
// gets the "could not load" screen instead of a page that never arrives.
export const BACKEND_TIMEOUT_MS = 5000;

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

// The joined titles arrive as one object or as a list of at most one,
// depending on how the database API reads the relationship. Content is read
// only sealed (USE-143); a sealed column is absent only in rows made up by
// unit tests.
const content = z.object({
  title_sealed: z.string().nullish(),
  owner_title_sealed: z.string().nullish(),
});

/** What a row of the list is read from: its own columns and its titles, all content sealed. */
const LIST_COLUMNS =
  "id, kind, status, source_url_sealed, user_note_sealed, read_failure, shared_title_sealed, skip_ai, created_at, file_path, small_file_path, item_content(title_sealed, owner_title_sealed)";

const rowSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  source_url_sealed: z.string().nullish(),
  user_note_sealed: z.string().nullish(),
  // USE-207 and USE-209: whether a link shows the title its sharing app sent.
  read_failure: z.string().nullish(),
  shared_title_sealed: z.string().nullish(),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  file_path: z.string().nullable(),
  // The picture's small copy (USE-115): the only picture a row asks for.
  small_file_path: z.string().nullable(),
  item_content: z.union([content, z.array(content)]).nullable(),
});

type Row = z.infer<typeof rowSchema>;

/** Where the content line goes when the caller names no place: the app's log, as every item line. */
const writeToLog = (line: string) => console.log(line);

/**
 * One row as the list shows it. The fields a row uses, each opened
 * (src/lib/items/sealed-read.ts): the owner's title and the AI's, a link's
 * address and a note's text, and a link's shared title while it shows it
 * (USE-209). A row whose fields can't be read becomes the fixed state. A
 * field the row does not show is not opened. Where its title came from goes
 * with it, for home's ask about its waiting rows (USE-336).
 */
async function listRow(row: Row, userId: string, key: ReadKey, writeLine: (line: string) => void): Promise<{ item: ListItem; titleFrom: TitleSource }> {
  const joined = (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
  const shown = showsSharedTitle({
    kind: row.kind,
    status: row.status,
    skipAi: row.skip_ai,
    readFailure: row.read_failure,
    titleSealed: joined?.title_sealed,
    ownerTitleSealed: joined?.owner_title_sealed,
  });
  const opened = await openFields(
    row.id,
    {
      ownerTitle: { field: "item_content.owner_title", sealed: joined?.owner_title_sealed },
      title: { field: "item_content.title", sealed: joined?.title_sealed },
      sourceUrl: { field: "items.source_url", sealed: row.kind === "link" ? row.source_url_sealed : null },
      note: { field: "items.user_note", sealed: row.kind === "note" ? row.user_note_sealed : null },
      sharedTitle: { field: "items.shared_title", sealed: shown ? row.shared_title_sealed : null },
    },
    key,
    writeLine,
  );
  const source = { id: row.id, kind: row.kind, status: row.status, skipAi: row.skip_ai, createdAt: row.created_at };
  if (isUnreadable(opened)) return { item: unreadableListItem(source), titleFrom: "kind" };
  const withContent = {
    ...source,
    sourceUrl: opened.sourceUrl,
    note: opened.note,
    // The owner's title when they gave one (USE-50).
    title: opened.ownerTitle ?? opened.title,
    sharedTitle: opened.sharedTitle,
    // The item page's, for its heading (USE-313).
    pageTitle: pageTitle(opened.ownerTitle, opened.title, row.skip_ai),
  };
  // A picture's address is its small copy's on the app's own image route
  // (USE-115), or none, never the original's; storage is not asked here.
  // Neither file path ever leaves the server.
  return { item: toListItem(withContent, smallImageUrlOf(userId, row)), titleFrom: displayTitle(withContent).from };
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
  pageSize: number = PAGE_SIZE,
  writeLine: (line: string) => void = writeToLog,
): Promise<ItemsPage> {
  let query = supabase
    .from("items")
    .select(LIST_COLUMNS)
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

  // The account's key is read only if a row holds a sealed value, once for
  // the page. A key that can't be read at all fails the page like any read.
  const key = readKeyOnce(supabase, userId);
  const items: ListItem[] = [];
  try {
    for (const row of rows) items.push((await listRow(row, userId, key, writeLine)).item);
  } catch (error) {
    if (error instanceof KeyStoreError) throw new ItemsBackendError();
    throw error;
  }
  return { items, nextCursor };
}

/** The most rows one ask about waiting rows may name (USE-336). */
export const MOST_STATUS_IDS = 25;

/**
 * A row's state and when it was saved, what home's ask about its waiting rows
 * answers with (USE-336). `savedAt` is the database's time in the cursor's
 * form (./cursor.ts), so the browser can work out a row's age from server
 * times alone. A finished row also carries `row`: what its row on home
 * shows, exactly as the list draws it.
 */
export type ItemStatusRow = { id: string; status: "pending" | "ready" | "failed"; savedAt: string; row?: SeenRow };

/**
 * The state of each of `ids` that is one of the user's items, for home's ask
 * about its waiting rows (USE-336). The list's own select, row check and
 * mapping, so the two can't drift: a finished row is opened as the list
 * opens it and comes back as the list would draw it, and a waiting row's
 * sealed columns are never opened. `supabase` must be the caller's own
 * client, so row-level security decides which rows exist; the `user_id`
 * filter repeats that rule. An id that is another account's, deleted or made
 * up is simply not in the answer.
 */
export async function readRows(supabase: SupabaseClient, userId: string, ids: readonly string[], writeLine: (line: string) => void = writeToLog): Promise<ItemStatusRow[]> {
  if (ids.length === 0 || ids.length > MOST_STATUS_IDS || !ids.every(isUuid)) throw new ItemsBackendError();
  const { data, error } = await supabase
    .from("items")
    .select(LIST_COLUMNS)
    .eq("user_id", userId)
    .in("id", [...ids])
    .abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
  // The error is dropped, not passed on: it can quote a row.
  if (error) throw new ItemsBackendError();
  const parsed = z.array(rowSchema).safeParse(data);
  if (!parsed.success) throw new ItemsBackendError();
  // Only rows that were asked for, each once: anything else is an answer this read cannot have.
  const asked = new Set(ids);
  const seen = new Set<string>();
  for (const row of parsed.data) {
    if (!asked.has(row.id) || seen.has(row.id)) throw new ItemsBackendError();
    seen.add(row.id);
  }

  // As for a page: the key is read only if a finished row holds a sealed value, once for the read.
  const key = readKeyOnce(supabase, userId);
  const rows: ItemStatusRow[] = [];
  try {
    for (const row of parsed.data) {
      const answer = { id: row.id, status: row.status, savedAt: toCursorTime(row.created_at) as string };
      if (row.status === "pending") {
        rows.push(answer);
        continue;
      }
      const { item, titleFrom } = await listRow(row, userId, key, writeLine);
      rows.push({ ...answer, row: { status: item.status, title: item.title, titleFrom, site: item.site, notAnalyzed: item.notAnalyzed, unreadable: item.unreadable, heading: item.heading } });
    }
  } catch (error) {
    if (error instanceof KeyStoreError) throw new ItemsBackendError();
    throw error;
  }
  return rows;
}
