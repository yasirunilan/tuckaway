import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { encodeCursor, isUuid, toCursorTime, type Cursor } from "@/lib/items/cursor";
import { BACKEND_TIMEOUT_MS } from "@/lib/items/list";
import { isUnreadable, openFields, readKeyOnce, type ReadKey } from "@/lib/items/sealed-read";
import { KeyStoreError } from "@/lib/keys/session";
import { isInOwnFolder } from "@/lib/storage-path";

import { windowStart, type DayCount } from "./allowance";
import { ITEMS_PAGE_BYTES, ITEMS_PAGE_ROWS, MAX_EXPORT_FILES, MAX_EXPORT_ITEMS } from "./limits";
import type { PlanItem, StoredFile } from "./plan";
import { EXPORT_COLUMNS, exportRowSchema, isDescribed, storedContentOf, toExportRow, unreadableExportRow, type ExportRow, type StoredExportRow } from "./record";

// The export's reads (USE-46). Every one is made with the caller's own
// client, so row-level security and storage's folder rule decide what exists
// for them; the `user_id` filters repeat that rule. No service key is ever
// used here. A database or storage error is never passed on or logged: it can
// quote a row or name a path.

const BUCKET = "items";
const PLAN_PAGE = 1000;

/** The database or storage could not be read, or answered in a shape the export cannot use. */
export class ExportBackendError extends Error {
  constructor() {
    super("export backend failed");
    this.name = "ExportBackendError";
  }
}

/** The library is beyond what one export plan covers (MAX_EXPORT_ITEMS, MAX_EXPORT_FILES). */
export class ExportTooLargeError extends Error {
  constructor() {
    super("export too large");
    this.name = "ExportTooLargeError";
  }
}

/** A promise that gives up after BACKEND_TIMEOUT_MS: the storage client takes no cancel signal. */
async function bounded<T>(work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ExportBackendError()), BACKEND_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Oldest first, from just after `cursor`, saved no later than `asOf`. */
function afterCursor(cursor: Cursor | null): string | null {
  // Both values have been matched against fixed shapes (see cursor.ts), so
  // neither can add a condition of its own to this filter.
  return cursor ? `created_at.gt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.gt.${cursor.id})` : null;
}

const planRow = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  file_path: z.string().nullable(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
});

/** Every item's id, kind and file path, oldest first, a thousand at a time. */
export async function readPlanItems(supabase: SupabaseClient, userId: string, asOf: string): Promise<PlanItem[]> {
  const items: PlanItem[] = [];
  let cursor: Cursor | null = null;
  for (;;) {
    let query = supabase
      .from("items")
      .select("id, kind, file_path, created_at")
      .eq("user_id", userId)
      .lte("created_at", asOf)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(PLAN_PAGE);
    const after = afterCursor(cursor);
    if (after) query = query.or(after);
    const { data, error } = await query.abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
    if (error) throw new ExportBackendError();
    const parsed = z.array(planRow).max(PLAN_PAGE).safeParse(data);
    if (!parsed.success) throw new ExportBackendError();
    for (const row of parsed.data) items.push({ id: row.id, kind: row.kind, filePath: row.file_path });
    if (items.length > MAX_EXPORT_ITEMS) throw new ExportTooLargeError();
    const last = parsed.data.at(-1);
    if (parsed.data.length < PLAN_PAGE || !last) return items;
    const time = toCursorTime(last.created_at);
    if (!time) throw new ExportBackendError();
    cursor = { createdAt: time, id: last.id };
  }
}

const listed = z.object({
  name: z.string(),
  // Null for a folder: only files are counted.
  id: z.string().nullable(),
  metadata: z.object({ size: z.number() }).passthrough().nullable(),
});

/** The files in the owner's own storage folder and the size storage recorded for each, a thousand at a time. */
export async function readStoredFiles(supabase: SupabaseClient, userId: string): Promise<StoredFile[]> {
  const files: StoredFile[] = [];
  for (let offset = 0; ; offset += PLAN_PAGE) {
    const { data, error } = await bounded(supabase.storage.from(BUCKET).list(userId, { limit: PLAN_PAGE, offset, sortBy: { column: "name", order: "asc" } }));
    if (error) throw new ExportBackendError();
    const parsed = z.array(listed).max(PLAN_PAGE).safeParse(data);
    if (!parsed.success) throw new ExportBackendError();
    for (const entry of parsed.data) {
      if (entry.id === null || !entry.metadata) continue;
      const path = `${userId}/${entry.name}`;
      if (isInOwnFolder(userId, path)) files.push({ path, bytes: entry.metadata.size });
    }
    if (files.length > MAX_EXPORT_FILES) throw new ExportTooLargeError();
    if (parsed.data.length < PLAN_PAGE) return files;
  }
}

const usageRow = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), export_images: z.number().int().nonnegative() });

/** The images counted for export on each of the last seven UTC days. */
export async function readExportWeek(supabase: SupabaseClient, userId: string, today: string): Promise<DayCount[]> {
  const { data, error } = await supabase
    .from("usage")
    .select("day, export_images")
    .eq("user_id", userId)
    .gte("day", windowStart(today))
    .lte("day", today)
    .abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
  if (error) throw new ExportBackendError();
  const parsed = z.array(usageRow).safeParse(data);
  if (!parsed.success) throw new ExportBackendError();
  return parsed.data.filter((row) => row.export_images > 0).map((row) => ({ day: row.day, images: row.export_images }));
}

export type ItemsPage = { items: ExportRow[]; nextCursor: string | null };

/**
 * One row as the export writes it, each field it writes in its one form
 * (src/lib/items/sealed-read.ts): a link's address and final address, the
 * note; the AI's five fields when the item is described and not marked
 * "don't analyze"; the owner's three when the owner changed something, the
 * removed tags not for "don't analyze". A row that can't be read is written
 * as such, never left out.
 */
async function exportRow(row: StoredExportRow, key: ReadKey, writeLine: (line: string) => void): Promise<ExportRow> {
  const stored = storedContentOf(row);
  const link = row.kind === "link";
  const ai = !row.skip_ai && isDescribed(stored);
  const edited = stored !== null && stored.owner_changed_at !== null;
  const opened = await openFields(
    row.id,
    {
      sourceUrl: { field: "items.source_url", readable: link ? row.source_url : null, sealed: link ? row.source_url_sealed : null },
      finalUrl: { field: "items.final_url", readable: link ? row.final_url : null, sealed: link ? row.final_url_sealed : null },
      note: { field: "items.user_note", readable: row.user_note, sealed: row.user_note_sealed },
      title: { field: "item_content.title", readable: ai ? stored?.title : null, sealed: ai ? stored?.title_sealed : null },
      summary: { field: "item_content.summary", readable: ai ? stored?.summary : null, sealed: ai ? stored?.summary_sealed : null },
      type: { field: "item_content.item_type", readable: ai ? stored?.item_type : null, sealed: ai ? stored?.item_type_sealed : null },
      tags: { field: "item_content.tags", readable: ai ? stored?.tags : null, sealed: ai ? stored?.tags_sealed : null },
      text: { field: "item_content.extracted_text", readable: ai ? stored?.extracted_text : null, sealed: ai ? stored?.extracted_text_sealed : null },
      ownerTitle: { field: "item_content.owner_title", readable: edited ? stored?.owner_title : null, sealed: edited ? stored?.owner_title_sealed : null },
      ownerTagsAdded: { field: "item_content.owner_tags_added", readable: edited ? stored?.owner_tags_added : null, sealed: edited ? stored?.owner_tags_added_sealed : null },
      ownerTagsRemoved: {
        field: "item_content.owner_tags_removed",
        readable: edited && !row.skip_ai ? stored?.owner_tags_removed : null,
        sealed: edited && !row.skip_ai ? stored?.owner_tags_removed_sealed : null,
      },
    },
    key,
    writeLine,
  );
  if (isUnreadable(opened)) return unreadableExportRow(row);
  return toExportRow({
    id: row.id,
    kind: row.kind,
    status: row.status,
    source_url: opened.sourceUrl,
    final_url: opened.finalUrl,
    user_note: opened.note,
    skip_ai: row.skip_ai,
    created_at: row.created_at,
    updated_at: row.updated_at,
    item_content:
      stored === null
        ? null
        : {
            title: opened.title,
            summary: opened.summary,
            item_type: opened.type,
            tags: opened.tags ?? [],
            extracted_text: opened.text,
            model: stored.model,
            updated_at: stored.updated_at,
            owner_title: opened.ownerTitle,
            owner_tags_added: opened.ownerTagsAdded,
            owner_tags_removed: opened.ownerTagsRemoved,
            owner_changed_at: stored.owner_changed_at,
          },
  });
}

/**
 * One page of the owner's items for items.json, oldest first. At most
 * ITEMS_PAGE_ROWS rows, and no more once the written reply passes
 * ITEMS_PAGE_BYTES, always at least one: the largest item is about 650 KB,
 * so a reply stays below the host's 4.5 MB limit. A row that can't be read
 * is written to the log on a line of its own with `writeLine`.
 */
export async function readItemsPage(
  supabase: SupabaseClient,
  userId: string,
  asOf: string,
  cursor: Cursor | null,
  writeLine: (line: string) => void = (line) => console.log(line),
): Promise<ItemsPage> {
  let query = supabase
    .from("items")
    .select(EXPORT_COLUMNS)
    .eq("user_id", userId)
    .lte("created_at", asOf)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(ITEMS_PAGE_ROWS + 1);
  const after = afterCursor(cursor);
  if (after) query = query.or(after);
  const { data, error } = await query.abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
  if (error) throw new ExportBackendError();
  const parsed = z.array(exportRowSchema).max(ITEMS_PAGE_ROWS + 1).safeParse(data);
  if (!parsed.success) throw new ExportBackendError();

  const items: ExportRow[] = [];
  let bytes = 0;
  let taken = 0;
  // The account's key is read only if a row holds a sealed value, once for
  // the page. A key that can't be read fails the page, which the page's own
  // retry asks for again.
  const key = readKeyOnce(supabase, userId);
  try {
    for (const row of parsed.data.slice(0, ITEMS_PAGE_ROWS)) {
      if (taken > 0 && bytes > ITEMS_PAGE_BYTES) break;
      const item = await exportRow(row, key, writeLine);
      items.push(item);
      bytes += new TextEncoder().encode(JSON.stringify(item)).byteLength;
      taken += 1;
    }
  } catch (error) {
    if (error instanceof KeyStoreError) throw new ExportBackendError();
    throw error;
  }
  const more = taken < parsed.data.length;
  const last = parsed.data[taken - 1];
  const lastTime = last ? toCursorTime(last.created_at) : null;
  return { items, nextCursor: more && last && lastTime ? encodeCursor({ createdAt: lastTime, id: last.id }) : null };
}

const imageRow = z.object({ id: z.string().refine(isUuid), file_path: z.string().nullable() });

/** Of `ids`, the caller's own image items and their recorded paths. Everything else is simply not there. */
export async function readOwnImages(supabase: SupabaseClient, userId: string, ids: readonly string[]): Promise<{ id: string; path: string }[]> {
  const { data, error } = await supabase
    .from("items")
    .select("id, file_path")
    .eq("user_id", userId)
    .eq("kind", "image")
    .in("id", [...ids])
    .abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
  if (error) throw new ExportBackendError();
  const parsed = z.array(imageRow).max(ids.length).safeParse(data);
  if (!parsed.success) throw new ExportBackendError();
  const asked = new Set(ids);
  return parsed.data.flatMap((row) => (asked.has(row.id) && row.file_path && isInOwnFolder(userId, row.file_path) ? [{ id: row.id, path: row.file_path }] : []));
}

/**
 * Add `count` to the caller's own export counter for today, only if the last
 * seven UTC days stay within `cap`. The check and the addition are one locked
 * step in the database, so batches sent at the same moment cannot pass the
 * cap together. True when it was added.
 */
export async function recordExportImages(supabase: SupabaseClient, count: number, cap: number): Promise<boolean> {
  const { data, error } = await supabase.rpc("record_export_images", { p_count: count, p_cap: cap }).abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
  if (error || typeof data !== "boolean") throw new ExportBackendError();
  return data;
}
