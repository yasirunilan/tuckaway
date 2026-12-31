import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { searchItems } from "@/lib/search/search";
import { row as searchRow, stubClient } from "@/lib/search/testing";

import { toItemDetail, unreadableItemDetail, type ReadableItem, type StoredItem } from "./detail";
import { itemKey, keysTable, OTHER, sealRow, USER } from "./detail-testing";
import { detailTitle } from "./detail-view";
import { listItems } from "./list";
import { showsSharedTitle } from "./shared-title";
import { MAX_TITLE_LENGTH, UNREADABLE_TITLE, type ItemKind } from "./summary";

// The heading a row hands the item page at a tap (USE-313) is the heading
// the page draws once its answer comes: the same words, worked out by the
// same rule on the server, for a row on home and in search alike. Where they
// are longer than a title may be, the row hands nothing and the first frame
// draws the title bar.

type Case = {
  kind: ItemKind;
  status?: "pending" | "ready" | "failed";
  url?: string | null;
  note?: string | null;
  ownerTitle?: string | null;
  aiTitle?: string | null;
  skipAi?: boolean;
  /** `items.read_failure` (USE-207), and the title a sharing app sent (USE-209). */
  readFailure?: string | null;
  sharedTitle?: string | null;
  /** What both rows hand over: the page's own heading, or null. */
  heading: string | null;
};

const LONG_AI = "a".repeat(MAX_TITLE_LENGTH + 1);
// 300 code points that are 600 UTF-16 units: within the bound, which counts code points.
const WIDE_AI = "\u{1F600}".repeat(MAX_TITLE_LENGTH);

const CASES: [string, Case][] = [
  ["the owner's title", { kind: "link", url: "https://example.com/a", ownerTitle: "Mine", heading: "Mine" }],
  ["the AI's title", { kind: "link", url: "https://example.com/a", aiTitle: "From the page", heading: "From the page" }],
  ["the owner's title over the AI's", { kind: "note", note: "the note's words", ownerTitle: "Mine", aiTitle: "From the model", heading: "Mine" }],
  ["no AI title for an item marked don't analyze", { kind: "link", url: "https://example.com/a", aiTitle: "Left from before", skipAi: true, heading: "example.com" }],
  ["the owner's title on an item marked don't analyze", { kind: "note", note: "n", ownerTitle: "Mine", aiTitle: "Left from before", skipAi: true, heading: "Mine" }],
  ["a title with runs of spaces and a line break, trimmed at its ends only", { kind: "image", ownerTitle: "  Two   spaces\nand a line  ", heading: "Two   spaces\nand a line" }],
  ["a title of only spaces, which is none", { kind: "link", url: "https://example.com/a", ownerTitle: "   ", heading: "example.com" }],
  ["an AI title of 300 code points", { kind: "link", url: "https://example.com/a", aiTitle: WIDE_AI, heading: WIDE_AI }],
  ["an AI title of 301 characters, which is handed as nothing", { kind: "link", url: "https://example.com/a", aiTitle: LONG_AI, heading: null }],
  ["an untitled link's host", { kind: "link", url: "https://example.com/some/path?q=1", heading: "example.com" }],
  ["an untitled http link's host", { kind: "link", url: "http://example.org/x", heading: "example.org" }],
  ["the host with www.", { kind: "link", url: "https://www.example.com/blog", heading: "www.example.com" }],
  ["the host with its port", { kind: "link", url: "https://example.com:8443/x", heading: "example.com:8443" }],
  ["a host in its xn-- form", { kind: "link", url: "https://bücher.example/", heading: "xn--bcher-kva.example" }],
  ["the kind's word for an address that is not the web's", { kind: "link", url: "ftp://example.com/file", heading: "Link" }],
  ["the host, never the reading words, while a link waits", { kind: "link", status: "pending", url: "https://example.com/a", heading: "example.com" }],
  ["the kind's word for an untitled note, never its words", { kind: "note", note: "the note's own private words", heading: "Note" }],
  ["the kind's word for an untitled image", { kind: "image", heading: "Image" }],
  // USE-209: a link's shared title is its heading exactly when its row shows it.
  ["a link's shared title while its page can't be read", { kind: "link", status: "failed", readFailure: "gone", url: "https://example.com/a", sharedTitle: "Sent by the app", heading: "Sent by the app" }],
  ["the AI's title over a shared title", { kind: "link", status: "failed", readFailure: "gone", url: "https://example.com/a", aiTitle: "From the page", sharedTitle: "Sent by the app", heading: "From the page" }],
  // USE-261: and on one marked "don't analyze".
  ["a link's shared title when it is marked don't analyze", { kind: "link", skipAi: true, url: "https://example.com/a", sharedTitle: "Sent by the app", heading: "Sent by the app" }],
  ["the owner's title over a shared title on a link marked don't analyze", { kind: "link", skipAi: true, url: "https://example.com/a", ownerTitle: "Mine", sharedTitle: "Sent by the app", heading: "Mine" }],
  ["the host, never a shared title, while a link waits to be read", { kind: "link", status: "pending", url: "https://example.com/a", sharedTitle: "Sent by the app", heading: "example.com" }],
];

/**
 * The row as stored, opened. For the page, `asPageOpensIt` leaves out the
 * shared title unless the page's read opens it (`loadItem`, by the same
 * rule); the list and search apply the rule themselves.
 */
function opened(id: string, item: Case, asPageOpensIt = false) {
  const shown =
    !asPageOpensIt ||
    showsSharedTitle({
      kind: item.kind,
      status: item.status ?? "ready",
      skipAi: item.skipAi ?? false,
      readFailure: item.readFailure,
      titleSealed: item.aiTitle,
      ownerTitleSealed: item.ownerTitle,
    });
  return {
    id,
    kind: item.kind,
    status: item.status ?? "ready",
    source_url: item.kind === "link" ? (item.url ?? null) : null,
    user_note: item.kind === "note" ? (item.note ?? null) : null,
    skip_ai: item.skipAi ?? false,
    created_at: "2026-12-05T09:00:00.000000+00:00",
    file_path: item.kind === "image" ? `${USER}/${id}.webp` : null,
    small_file_path: null,
    read_failure: item.readFailure ?? null,
    shared_title: item.kind === "link" && shown ? (item.sharedTitle ?? null) : null,
    item_content: { title: item.aiTitle ?? null, owner_title: item.ownerTitle ?? null, summary: null, tags: null, extracted_text: null },
  };
}

/** A database client for the home list that answers with `rows`, and the account's key. */
function listClient(rows: unknown[]): SupabaseClient {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    limit: () => query,
    or: () => query,
    abortSignal: async () => ({ data: rows, error: null }),
  };
  return { from: (table: string) => (table === "account_keys" ? keysTable() : query) } as unknown as SupabaseClient;
}

async function listHeading(row: Record<string, unknown>): Promise<string | null> {
  const page = await listItems(listClient([row]), USER, null, 25, () => {});
  expect(page.items).toHaveLength(1);
  return page.items[0].heading;
}

async function searchHeading(row: Record<string, unknown>): Promise<string | null> {
  const { client } = stubClient({ usage: { data: [], error: null }, search: [{ data: [row], error: null }] });
  const run = await searchItems(client, USER, "made up query", { meaning: { state: "off" }, today: "2026-12-05", defer() {}, writeLine() {} });
  expect(run.page.items).toHaveLength(1);
  return run.page.items[0].heading;
}

describe("the heading a row hands the item page (USE-313)", () => {
  it.each(CASES)("is the page's own heading: %s", async (_what, item) => {
    const id = crypto.randomUUID();
    const page = detailTitle(toItemDetail(opened(id, item, true) as ReadableItem));
    if (item.heading === null) expect(Array.from(page).length).toBeGreaterThan(MAX_TITLE_LENGTH);
    else expect(page).toBe(item.heading);

    expect(await listHeading(sealRow(opened(id, item)))).toBe(item.heading);
    const { item_content: content, ...fields } = opened(id, item);
    const found = searchRow({ ...fields, owner_title: content.owner_title, ai_title: content.title, matched: ["note"] }, USER);
    expect(await searchHeading(found)).toBe(item.heading);
  });

  it("is the fixed words for a row that can't be read, as on the page", async () => {
    const id = crypto.randomUUID();
    const item: Case = { kind: "note", note: "words sealed for another account", ownerTitle: "Their title", heading: UNREADABLE_TITLE };
    expect(detailTitle(unreadableItemDetail(sealRow(opened(id, item)) as unknown as StoredItem))).toBe(UNREADABLE_TITLE);
    // Sealed with another account's key, so this account's key can't open it.
    expect(await listHeading(sealRow(opened(id, item), itemKey(OTHER)))).toBe(UNREADABLE_TITLE);
    const { item_content: content, ...fields } = opened(id, item);
    expect(await searchHeading(searchRow({ ...fields, owner_title: content.owner_title, matched: ["note"] }, OTHER))).toBe(UNREADABLE_TITLE);
  });

  it("is never the note's words or the address", async () => {
    const note = opened(crypto.randomUUID(), { kind: "note", note: "private words of the note", heading: "Note" });
    const link = opened(crypto.randomUUID(), { kind: "link", url: "https://example.com/private/path", heading: "example.com" });
    for (const row of [note, link]) {
      const heading = await listHeading(sealRow(row));
      expect(heading).not.toContain("private");
    }
  });
});
