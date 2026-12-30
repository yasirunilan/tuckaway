import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { newWrappedCandidate, openAccountKey, sealList, sealText } from "@/lib/crypto";
import { KeyStoreError } from "@/lib/keys/session";

import { A as FOLDER_OWNER, FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";
import { contentStamps, loadItem, loadItemRef, openItem, readTextOf, takeCodePoints, TEXT_START_CODE_POINTS, toItemDetail, unreadableItemDetail, type ReadableItem, type StoredItem } from "./detail";
import { fakeSupabase, ID, itemKey, openedRow, storedRow, USER } from "./detail-testing";
import { ItemsBackendError } from "./list";
import type { KeyAnswer } from "./sealed-read";

const stored = (change: Record<string, unknown> = {}) => openedRow(change) as unknown as ReadableItem;
const raw = (change: Record<string, unknown> = {}) => storedRow(change) as unknown as StoredItem;

describe("loadItem", () => {
  it("reads one item with the id and the session's user as filters, by named columns", async () => {
    const { supabase, calls } = fakeSupabase();
    const item = await loadItem(supabase, USER, ID);
    expect(item?.id).toBe(ID);
    expect(calls.reads).toBe(1);
    expect(calls.filters).toEqual([`id=${ID}`, `user_id=${USER}`]);
    expect(calls.limit).toBe(1);
    expect(calls.columns[0]).not.toContain("*");
    // Of the token, the label only: never its hash, its id or its times.
    expect(calls.columns[0]).toContain("capture_tokens(label)");
    expect(calls.columns[0]).not.toMatch(/token_hash|revoked_at|last_used_at|capture_token_id/);
  });

  it("answers null for no row: never existed, deleted and another account's are the same read", async () => {
    const { supabase, calls } = fakeSupabase({ rows: [] });
    expect(await loadItem(supabase, USER, ID)).toBeNull();
    expect(calls.reads).toBe(1);
  });

  it.each([
    ["empty", ""],
    ["upper case", ID.toUpperCase()],
    ["in braces", `{${ID}}`],
    ["35 characters", ID.slice(1)],
    ["37 characters", `${ID}0`],
    ["without hyphens", ID.replace(/-/g, "")],
    ["with a space after", `${ID} `],
    ["with a line break after", `${ID}\n`],
    ["an SQL fragment", "' or 1=1 --"],
    ["a filter in the database API's syntax", `eq.${ID}`],
    ["a list of ids", `${ID},${ID}`],
    ["a climb", ".."],
    ["a percent escape", "%2e%2e"],
    ["a NUL", `${ID.slice(0, 35)}\0`],
    ["10,000 characters", "a".repeat(10_000)],
    ["not text: a number", 7],
    ["not text: a list", [ID]],
    ["not text: nothing", undefined],
    ["not text: an object", { id: ID }],
  ])("answers null for an id that is not a lower-case UUID, and does not ask the database: %s", async (_what, id) => {
    const { supabase, calls } = fakeSupabase();
    expect(await loadItem(supabase, USER, id)).toBeNull();
    expect(calls.reads).toBe(0);
  });

  it("turns a database error into ItemsBackendError that carries nothing from it, never into not-found", async () => {
    const { supabase } = fakeSupabase({ rows: new Error("row holds secret-note-text") });
    const failure = await loadItem(supabase, USER, ID).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ItemsBackendError);
    expect(String((failure as Error).message)).not.toContain("secret");
  });

  it.each([
    ["a row of the wrong shape", [{ id: ID }]],
    ["a row with another id", [storedRow({ id: "00000000-0000-4000-8000-000000000000" })]],
    ["more than one row", [storedRow(), storedRow()]],
    ["a kind that does not exist", [storedRow({ kind: "video" })]],
    ["not a list", { id: ID }],
  ])("refuses %s from the database", async (_what, rows) => {
    const { supabase } = fakeSupabase({ rows: rows as unknown[] });
    await expect(loadItem(supabase, USER, ID)).rejects.toBeInstanceOf(ItemsBackendError);
  });
});

describe("takeCodePoints", () => {
  it("takes whole code points and says whether anything is left", () => {
    expect(takeCodePoints("abc", 5)).toEqual({ start: "abc", more: false });
    expect(takeCodePoints("abc", 3)).toEqual({ start: "abc", more: false });
    expect(takeCodePoints("abcd", 3)).toEqual({ start: "abc", more: true });
    expect(takeCodePoints("", 3)).toEqual({ start: "", more: false });
  });

  it("never splits a pair of surrogates, and counts a lone one as one", () => {
    expect(takeCodePoints("a😀b", 2)).toEqual({ start: "a😀", more: true });
    expect(takeCodePoints("😀😀😀", 2).start).toBe("😀😀");
    expect(takeCodePoints("\ud83dab", 2)).toEqual({ start: "\ud83da", more: true });
    expect(takeCodePoints("ab\ude00", 3)).toEqual({ start: "ab\ude00", more: false });
  });

  it("cuts a 200,000 character text at 1,200 code points", () => {
    const text = "ස".repeat(200_000);
    const cut = takeCodePoints(text, TEXT_START_CODE_POINTS);
    expect(Array.from(cut.start)).toHaveLength(1200);
    expect(cut.more).toBe(true);
  });
});

describe("toItemDetail", () => {
  it("sends what the page shows", () => {
    expect(toItemDetail(stored())).toEqual({
      id: ID,
      kind: "link",
      status: "ready",
      readFailure: null,
      createdAt: "2026-11-12T14:05:09.500000Z",
      skipAi: false,
      title: "A title",
      sharedTitle: null,
      titleChanged: false,
      tagsChanged: false,
      url: "https://example.com/page",
      finalUrl: null,
      note: "my note",
      summary: "A summary",
      tags: ["one", "two"],
      text: { start: "page text", more: false },
      tokenLabel: null,
      image: null,
      unreadable: false,
    });
  });

  it("never sends the file path, the owner, the model or more of the text than its start", () => {
    const row = stored({
      kind: "image",
      source_url: null,
      file_path: `${USER}/${FILE}`,
      user_id: USER,
      item_content: { title: "t", summary: "s", tags: [], extracted_text: "x".repeat(5000), model: "secret-model", item_type: "receipt", search_text: "'x':1" },
    });
    const detail = toItemDetail(row, USER);
    const sent = JSON.stringify(detail);
    expect(sent).not.toContain(FILE);
    expect(sent).not.toContain(USER);
    expect(sent).not.toContain("secret-model");
    expect(sent).not.toContain("receipt");
    expect(sent).not.toContain("file_path");
    expect(detail.text).toEqual({ start: "x".repeat(1200), more: true });
    expect(detail.image).toEqual({ url: `/api/items/${ID}/image`, small: false });
    expect(Object.keys(detail).sort()).toEqual(["createdAt", "finalUrl", "id", "image", "kind", "note", "readFailure", "sharedTitle", "skipAi", "status", "summary", "tags", "tagsChanged", "text", "title", "titleChanged", "tokenLabel", "unreadable", "url"]);
  });

  // USE-207: why a failed item couldn't be read, as one of the fixed values.
  it.each(["refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"] as const)("sends a failed item's value %s as it is", (value) => {
    expect(toItemDetail(stored({ status: "failed", read_failure: value })).readFailure).toBe(value);
  });

  it.each([null, undefined, "", "Refused", "http_refused", "made_up_value"])("sends a stored value it does not know, %j, as none, so the page offers Try again and the database decides", (value) => {
    expect(toItemDetail(stored({ status: "failed", read_failure: value })).readFailure).toBeNull();
  });

  it("sends only the value: no code, no number and nothing from the address", () => {
    const sent = JSON.stringify(toItemDetail(stored({ status: "failed", read_failure: "refused", source_url: "https://403.example/404" })));
    expect(sent).toContain('"readFailure":"refused"');
    expect(sent.replace("https://403.example/404", "")).not.toMatch(/403|404|http_/);
  });

  it("sends the address a link led to only when it differs from the saved one (USE-57)", () => {
    expect(toItemDetail(stored({ final_url: "https://www.example.com/landing" })).finalUrl).toBe("https://www.example.com/landing");
    // The same page, with or without a fragment, is no second address.
    expect(toItemDetail(stored({ final_url: "https://example.com/page" })).finalUrl).toBeNull();
    expect(toItemDetail(stored({ final_url: "https://example.com/page#top" })).finalUrl).toBeNull();
    expect(toItemDetail(stored({ final_url: null })).finalUrl).toBeNull();
    expect(toItemDetail(stored({ final_url: undefined })).finalUrl).toBeNull();
    // Links only, whatever a row holds.
    expect(toItemDetail(stored({ kind: "note", final_url: "https://www.example.com/landing" })).finalUrl).toBeNull();
    // Found by the fetcher, not written by a model: "don't analyze" does not hide it.
    expect(toItemDetail(stored({ skip_ai: true, final_url: "https://www.example.com/landing" })).finalUrl).toBe("https://www.example.com/landing");
  });

  it("reads the address a link led to with the item, by name", async () => {
    const { supabase, calls } = fakeSupabase({ rows: [storedRow({ final_url: "https://www.example.com/landing" })] });
    const row = await loadItem(supabase, USER, ID);
    expect(calls.columns[0].split(", ")).toContain("final_url_sealed");
    const opened = row && (await openItem(row, async () => itemKey(), () => {}));
    expect(opened && "id" in opened && toItemDetail(opened).finalUrl).toBe("https://www.example.com/landing");
  });

  it("gives an image item its picture entry even when it has no address, and no other kind one", () => {
    expect(toItemDetail(stored({ kind: "image", file_path: `${USER}/x.png` })).image).toEqual({ url: null, small: false });
    expect(toItemDetail(stored({ kind: "note" }), USER).image).toBeNull();
    expect(toItemDetail(stored({ kind: "link" }), USER).image).toBeNull();
  });

  it("sends the label of the token that added the item, revoked or not, and none when there is no token", () => {
    expect(toItemDetail(stored({ capture_tokens: { label: "Phone shortcut" } })).tokenLabel).toBe("Phone shortcut");
    expect(toItemDetail(stored({ capture_tokens: [{ label: "Phone shortcut" }] })).tokenLabel).toBe("Phone shortcut");
    // A session saved it, or the token row is gone.
    for (const none of [null, undefined, [], { label: null }, { label: "" }, { label: "   " }]) {
      expect(toItemDetail(stored({ capture_tokens: none })).tokenLabel).toBeNull();
    }
    // Shown also on an item marked don't analyze: it is not part of a description.
    expect(toItemDetail(stored({ skip_ai: true, capture_tokens: { label: "Phone shortcut" } })).tokenLabel).toBe("Phone shortcut");
  });

  it("sends the address for a link only", () => {
    expect(toItemDetail(stored({ kind: "note", source_url: "https://example.com/" })).url).toBeNull();
  });

  it("hides what a description left behind on an item marked don't analyze", () => {
    const detail = toItemDetail(stored({ skip_ai: true }));
    expect(detail).toMatchObject({ skipAi: true, title: null, summary: null, tags: [], text: null, note: "my note", url: "https://example.com/page" });
    expect(readTextOf(stored({ skip_ai: true }))).toBeNull();
  });

  it("reads the joined content as one object or as a list of one, and treats none as empty", () => {
    const content = { title: "T", summary: null, tags: null, extracted_text: "" };
    expect(toItemDetail(stored({ item_content: [content] }))).toMatchObject({ title: "T", summary: null, tags: [], text: null });
    expect(toItemDetail(stored({ item_content: null }))).toMatchObject({ title: null, summary: null, tags: [], text: null });
    expect(toItemDetail(stored({ item_content: [] }))).toMatchObject({ title: null, text: null });
  });
});

describe("the picture's address (USE-130)", () => {
  const image = (path: string | null = `${USER}/${FILE}`) => stored({ kind: "image", source_url: null, file_path: path });

  it("is the item's own image route, for its owner, and storage is never asked", () => {
    expect(toItemDetail(image(), USER).image).toEqual({ url: `/api/items/${ID}/image`, small: false });
  });

  it("is none without the caller, for an image with no path, and for a path in another folder", () => {
    expect(toItemDetail(image()).image).toEqual({ url: null, small: false });
    expect(toItemDetail(image(null), USER).image).toEqual({ url: null, small: false });
    expect(toItemDetail(image(`${FOLDER_OWNER}/${FILE}`), "22222222-2222-4222-8222-222222222222").image).toEqual({ url: null, small: false });
  });

  // The folder rule shared with the worker: the same spellings its own test refuses.
  it.each(REFUSED_PATHS)("is none when the recorded path is %s", (_name, path) => {
    expect(toItemDetail(image(path), FOLDER_OWNER).image).toEqual({ url: null, small: false });
  });

  it.each(["x.png", "33333333-3333-4333-8333-333333333333.gif", "33333333-3333-4333-8333-333333333333.png.html", "sub/33333333-3333-4333-8333-333333333333.png"])(
    "is none for a name the app does not give a picture: %s",
    (name) => {
      expect(toItemDetail(image(`${FOLDER_OWNER}/${name}`), FOLDER_OWNER).image).toEqual({ url: null, small: false });
    },
  );

  it("says whether the picture has a small copy for the list, and never sends its name (USE-115)", () => {
    const small = stored({ kind: "image", source_url: null, file_path: `${USER}/${FILE}`, small_file_path: `${USER}/${ID}.small.webp` });
    const detail = toItemDetail(small, USER);
    expect(detail.image).toEqual({ url: `/api/items/${ID}/image`, small: true });
    expect(JSON.stringify(detail)).not.toContain(".small.");
    expect(toItemDetail(image(), USER).image?.small).toBe(false);
  });

  it("is the route for a path in the user's own folder, so the cases above are not refused for some other reason", () => {
    expect(toItemDetail(image(`${FOLDER_OWNER}/${FILE}`), FOLDER_OWNER).image).toEqual({ url: `/api/items/${ID}/image`, small: false });
  });
});

// The item path reads with the owner's own session and nothing else. Lint
// already refuses the service client outside the worker; this also keeps the
// worker (but for the retry and analyze routes' one import that starts a run
// after their reply), the fetcher and the AI adapter out of everything the
// page loads.
describe("the item code", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const under = (directory: string) =>
    readdirSync(join(root, directory), { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name));
  const files = [...under("src/lib/items"), ...under("src/app/api/items"), ...under("src/app/(app)"), join(root, "src/lib/storage-path.ts")];
  const codeOf = (file: string) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line))
      .join("\n");
  // The exceptions (USE-26, USE-61): an accepted retry or analyze starts a
  // worker run once its reply is on its way. Those two routes may name the
  // worker in this one import and nowhere else; the module it names loads the
  // worker only after the reply (src/lib/worker/after-reply.test.ts).
  const RUN_ROUTES = ["src/app/api/items/[id]/analyze/route.ts", "src/app/api/items/[id]/retry/route.ts"];
  const RUN_AFTER_REPLY = 'import { startRunAfterReply } from "@/lib/worker/after-reply";';
  const withoutRunAfterReply = (name: string, code: string) => (RUN_ROUTES.includes(name) ? code.replace(RUN_AFTER_REPLY, "") : code);

  it("is found by this test", () => {
    const names = files.map((file) => file.slice(root.length));
    expect(names).toEqual(
      expect.arrayContaining([
        "src/lib/items/detail.ts",
        "src/lib/items/detail-handlers.ts",
        "src/lib/items/deps.ts",
        "src/app/api/items/[id]/route.ts",
        "src/app/api/items/[id]/text/route.ts",
        "src/app/api/items/[id]/image/route.ts",
        "src/app/(app)/items/[id]/page.tsx",
        "src/app/(app)/items/[id]/item-view.tsx",
      ]),
    );
  });

  it.each([
    ["the page fetcher", /lib\/fetcher/],
    ["the AI adapter", /lib\/ai\b/],
    ["the worker", /lib\/worker/],
    ["the service-key client", /supabase\/service/],
    ["the service key", /SUPABASE_SECRET_KEY|service_role/],
    ["markup made from a string", /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write/],
    ["next/image", /from "next\/image"/],
    ["a new window opened by script", /window\.open/],
  ] as [string, RegExp][])("does not use %s", (_what, pattern) => {
    for (const file of files) {
      const name = file.slice(root.length);
      expect(pattern.test(withoutRunAfterReply(name, codeOf(file))), name).toBe(false);
    }
  });

  it("starts a worker run from the retry and analyze routes only, through the one after-reply import", () => {
    const users = files.filter((file) => /lib\/worker/.test(codeOf(file))).map((file) => file.slice(root.length));
    expect(users.sort()).toEqual(RUN_ROUTES);
    for (const route of RUN_ROUTES) expect(codeOf(join(root, route))).toContain(RUN_AFTER_REPLY);
  });
});

describe("toItemDetail with the owner's corrections (USE-50)", () => {
  const content = (change: Record<string, unknown>) => ({ title: "AI title", summary: "S", tags: ["ai one", "ai two"], extracted_text: "text", owner_title: null, owner_tags_added: null, owner_tags_removed: null, ...change });

  it("shows the owner's title over the AI's, and the AI's tags without the removed ones, then the added ones", () => {
    const detail = toItemDetail(stored({ item_content: content({ owner_title: "Mine", owner_tags_added: ["mine"], owner_tags_removed: ["ai one"] }) }));
    expect(detail).toMatchObject({ title: "Mine", titleChanged: true, tagsChanged: true, tags: ["ai two", "mine"], summary: "S" });
    // Which tags were removed is never sent.
    expect(JSON.stringify(detail)).not.toContain("ai one");
  });

  it("says nothing changed when the owner has not corrected the item", () => {
    expect(toItemDetail(stored({ item_content: content({}) }))).toMatchObject({ title: "AI title", titleChanged: false, tagsChanged: false, tags: ["ai one", "ai two"] });
  });

  it("says the tags changed when every tag was removed", () => {
    expect(toItemDetail(stored({ item_content: content({ owner_tags_added: [], owner_tags_removed: ["ai one", "ai two"] }) }))).toMatchObject({ tagsChanged: true, tags: [] });
  });

  it("for an item marked don't analyze, shows only the owner's title and added tags, never the AI's", () => {
    const detail = toItemDetail(stored({ skip_ai: true, item_content: content({ owner_title: "Mine", owner_tags_added: ["mine"], owner_tags_removed: [] }) }));
    expect(detail).toMatchObject({ title: "Mine", tags: ["mine"], summary: null, text: null });
    expect(JSON.stringify(detail)).not.toMatch(/AI title|ai one|ai two/);
    expect(toItemDetail(stored({ skip_ai: true, item_content: content({}) }))).toMatchObject({ title: null, tags: [], titleChanged: false });
  });

  it("shows a content row that holds only the owner's columns, for an item not yet described", () => {
    const row = { title: null, summary: null, tags: [], extracted_text: null, owner_title: "Named", owner_tags_added: ["x"], owner_tags_removed: [] };
    expect(toItemDetail(stored({ status: "pending", item_content: row }))).toMatchObject({ title: "Named", tags: ["x"], summary: null, text: null });
  });
});

describe("an item with sealed content (USE-136)", () => {
  const key = itemKey();
  const keyGives = (answer: KeyAnswer = key) => async () => answer;
  const noKey = () => Promise.reject(new Error("no key is asked for"));
  const content = (change: Record<string, unknown> = {}) => ({ title: null, summary: null, tags: [], extracted_text: null, owner_title: null, owner_tags_added: null, owner_tags_removed: null, ...change });
  const sealedRow = (change: Record<string, unknown> = {}, contentChange: Record<string, unknown> = {}) =>
    raw({
      source_url: null,
      source_url_sealed: sealText(key, "items.source_url", ID, "https://example.com/page"),
      final_url: null,
      final_url_sealed: sealText(key, "items.final_url", ID, "https://www.example.com/landing"),
      user_note: null,
      user_note_sealed: sealText(key, "items.user_note", ID, "my note"),
      item_content: content({
        title_sealed: sealText(key, "item_content.title", ID, "A title"),
        summary_sealed: sealText(key, "item_content.summary", ID, "A summary"),
        tags_sealed: sealList(key, "item_content.tags", ID, ["one", "two"]),
        extracted_text_sealed: sealText(key, "item_content.extracted_text", ID, "page text"),
        ...contentChange,
      }),
      ...change,
    });
  const SEALED_COLUMNS = [
    "source_url_sealed",
    "final_url_sealed",
    "user_note_sealed",
    "shared_title_sealed",
    "title_sealed",
    "summary_sealed",
    "tags_sealed",
    "extracted_text_sealed",
    "owner_title_sealed",
    "owner_tags_added_sealed",
    "owner_tags_removed_sealed",
  ];

  it("reads every sealed column with the item, by name", async () => {
    const { supabase, calls } = fakeSupabase();
    await loadItem(supabase, USER, ID);
    const named = calls.columns[0].split(/[\s,()]+/);
    for (const column of SEALED_COLUMNS) expect(named).toContain(column);
  });

  it("shows exactly what the same item shows stored readable", async () => {
    const lines: string[] = [];
    const opened = await openItem(sealedRow(), keyGives(), (line) => lines.push(line));
    expect(opened).not.toHaveProperty("unreadable");
    expect(toItemDetail(opened as ReadableItem, USER)).toEqual(toItemDetail(stored({ final_url: "https://www.example.com/landing" }), USER));
    expect(readTextOf(opened as ReadableItem)).toBe("page text");
    expect(lines).toEqual([]);
  });

  it("opens the owner's sealed corrections beside a sealed description", async () => {
    const row = raw({
      item_content: content({
        title_sealed: sealText(key, "item_content.title", ID, "AI title"),
        summary_sealed: sealText(key, "item_content.summary", ID, "S"),
        tags_sealed: sealList(key, "item_content.tags", ID, ["ai one", "ai two"]),
        owner_title_sealed: sealText(key, "item_content.owner_title", ID, "Mine"),
        owner_tags_added_sealed: sealList(key, "item_content.owner_tags_added", ID, ["mine"]),
        owner_tags_removed_sealed: sealList(key, "item_content.owner_tags_removed", ID, ["ai one"]),
      }),
    });
    const opened = (await openItem(row, keyGives(), () => {})) as ReadableItem;
    expect(toItemDetail(opened)).toMatchObject({ title: "Mine", titleChanged: true, tagsChanged: true, tags: ["ai two", "mine"], summary: "S" });
  });

  it("asks for no key when nothing is sealed, and shows nothing of a readable value a row still carries (USE-143)", async () => {
    const bare = { id: ID, kind: "note", status: "ready", skip_ai: false, created_at: "2026-11-12T14:05:09.5+00:00", file_path: null, item_content: null };
    const opened = await openItem({ ...bare, user_note: "readable note" } as unknown as StoredItem, noKey, () => {});
    expect(opened).not.toHaveProperty("unreadable");
    expect(toItemDetail(opened as ReadableItem).note).toBeNull();
  });

  it("parses a row that still carries readable columns as its sealed columns only (USE-143)", async () => {
    // As before the push: the readable columns set and the sealed ones null.
    const readable = { ...storedRow({ source_url: null, user_note: null, item_content: null }), source_url: "https://readable.example/", user_note: "readable note", final_url: "https://readable.example/final", item_content: { title: "readable title", summary: "readable summary", tags: ["readable"], extracted_text: "readable text", owner_title: "readable owner title" } };
    const { supabase, calls } = fakeSupabase({ rows: [readable] });
    const row = await loadItem(supabase, USER, ID);
    expect(JSON.stringify(row)).not.toContain("readable");
    for (const column of ["source_url", "final_url", "user_note", "title", "summary", "tags", "extracted_text", "owner_title", "owner_tags_added", "owner_tags_removed"]) {
      expect(calls.columns[0].split(/[\s,()]+/)).not.toContain(column);
    }
    const opened = await openItem(row!, noKey, () => {});
    expect(JSON.stringify(toItemDetail(opened as ReadableItem))).not.toMatch(/readable (note|title|summary|text|owner)|readable\.example|"readable"/);
  });

  it.each([
    ["its address, sealed for the user's id in place of the item's", { source_url_sealed: sealText(key, "items.source_url", USER, "https://example.com/page") }, {}],
    ["its final address, cut short", { final_url_sealed: "\\x01" }, {}],
    ["its note, with another first byte", { user_note_sealed: sealText(key, "items.user_note", ID, "x").replace("\\x01", "\\x02") }, {}],
    ["its title, sealed as a summary", {}, { title_sealed: sealText(key, "item_content.summary", ID, "A title") }],
    ["its summary, sealed for another item", {}, { summary_sealed: sealText(key, "item_content.summary", "00000000-0000-4000-8000-000000000000", "A summary") }],
    ["its tags, not a list", {}, { tags_sealed: sealText(key, "item_content.title", ID, "not a list") }],
    ["its text, readable text in the sealed column", {}, { extracted_text_sealed: "a readable text in the sealed column" }],
    ["the owner's title, sealed with another key", {}, { owner_title_sealed: sealText(openAccountKey(USER, newWrappedCandidate(USER)), "item_content.owner_title", ID, "x") }],
    ["the owner's added tags, sealed as removed ones", {}, { owner_tags_added_sealed: sealList(key, "item_content.owner_tags_removed", ID, ["x"]) }],
    ["the owner's removed tags, zeros", {}, { owner_tags_removed_sealed: "\\x01" + "00".repeat(40) }],
  ])("is the fixed state when %s, and writes one line", async (_what, change, contentChange) => {
    const lines: string[] = [];
    expect(await openItem(sealedRow(change, contentChange), keyGives(), (line) => lines.push(line))).toEqual({ unreadable: "unreadable" });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "content", event: "unreadable", itemId: ID, code: "unreadable" }]);
  });

  it("does not open what the page does not show: a note's address, and the AI's fields of an item marked don't analyze", async () => {
    const lines: string[] = [];
    const note = await openItem(sealedRow({ kind: "note", source_url_sealed: "\\x01", final_url_sealed: null }), keyGives(), (line) => lines.push(line));
    expect(note).not.toHaveProperty("unreadable");
    const notAnalyzed = await openItem(sealedRow({ skip_ai: true }, { title_sealed: "\\x01", summary_sealed: "\\x01", tags_sealed: "\\x01", extracted_text_sealed: "\\x01" }), keyGives(), (line) => lines.push(line));
    expect(toItemDetail(notAnalyzed as ReadableItem)).toMatchObject({ title: null, summary: null, tags: [], text: null, note: "my note", url: "https://example.com/page" });
    expect(lines).toEqual([]);
  });

  it.each(["account_key", "content_key"] as const)("is the fixed state, %s, when the key can't be had", async (code) => {
    const lines: string[] = [];
    expect(await openItem(sealedRow(), keyGives(code), (line) => lines.push(line))).toEqual({ unreadable: code });
    expect(lines).toHaveLength(1);
  });

  it("fails as a read, never as the fixed state, when the key can't be read", async () => {
    await expect(openItem(sealedRow(), () => Promise.reject(new KeyStoreError("read")), () => {})).rejects.toBeInstanceOf(ItemsBackendError);
  });

  it("sends of an item that can't be read only what is not content, and not the label of the token that added it", () => {
    const row = sealedRow({ kind: "image", status: "failed", skip_ai: true, file_path: `${USER}/${FILE}`, capture_tokens: { label: " Phone " } });
    const detail = unreadableItemDetail(row);
    expect(detail).toEqual({
      id: ID,
      kind: "image",
      status: "failed",
      readFailure: null,
      createdAt: "2026-11-12T14:05:09.500000Z",
      skipAi: true,
      title: null,
      sharedTitle: null,
      titleChanged: false,
      tagsChanged: false,
      url: null,
      finalUrl: null,
      note: null,
      summary: null,
      tags: [],
      text: null,
      tokenLabel: null,
      image: null,
      unreadable: true,
    });
    expect(JSON.stringify(detail)).not.toContain("Phone");
    // Not content (USE-207): it goes with the item, as its status does.
    expect(unreadableItemDetail(sealedRow({ kind: "image", status: "failed", read_failure: "missing" })).readFailure).toBe("missing");
    expect(unreadableItemDetail(sealedRow({ kind: "image", status: "failed", read_failure: "made_up_value" })).readFailure).toBeNull();
  });

  it("reads why a failed item couldn't be read with the item, and carries it through opening (USE-207)", async () => {
    const { supabase, calls } = fakeSupabase({ rows: [storedRow({ status: "failed", read_failure: "gone" })] });
    const row = await loadItem(supabase, USER, ID);
    expect(calls.columns[0].split(/[\s,()]+/)).toContain("read_failure");
    expect(row?.read_failure).toBe("gone");
    const opened = (await openItem(row!, keyGives(), () => {})) as ReadableItem;
    expect(toItemDetail(opened, USER).readFailure).toBe("gone");
  });

  it("reads a row with a value this app does not know, never turning the item away (USE-207)", async () => {
    // A later migration may add a value before the app that knows it is deployed.
    const { supabase } = fakeSupabase({ rows: [storedRow({ status: "failed", read_failure: "made_up_value" })] });
    const row = await loadItem(supabase, USER, ID);
    expect(row?.read_failure).toBe("made_up_value");
    const opened = (await openItem(row!, keyGives(), () => {})) as ReadableItem;
    expect(toItemDetail(opened, USER).readFailure).toBeNull();
  });

  describe("the title a sharing app sent with a link (USE-209)", () => {
    const sharedTitle = sealText(key, "items.shared_title", ID, "A shared page");
    // Sealed with another account's key: opening it would make the item unreadable.
    const neverOpened = sealText(openAccountKey(USER, newWrappedCandidate(USER)), "items.shared_title", ID, "x");
    const failedLink = (change: Record<string, unknown> = {}, contentChange: Record<string, unknown> = {}) =>
      sealedRow({ status: "failed", read_failure: "gone", final_url_sealed: null, shared_title_sealed: sharedTitle, ...change }, { title_sealed: null, summary_sealed: null, tags_sealed: null, extracted_text_sealed: null, ...contentChange });

    it("is read with the item, and shown in place of the address once the page couldn't be read", async () => {
      const { supabase, calls } = fakeSupabase({ rows: [storedRow({ status: "failed", read_failure: "gone", item_content: null, shared_title: "A shared page" })] });
      const row = await loadItem(supabase, USER, ID);
      expect(calls.columns[0].split(/[\s,()]+/)).toContain("shared_title_sealed");
      const opened = (await openItem(row!, keyGives(), () => {})) as ReadableItem;
      expect(toItemDetail(opened, USER)).toMatchObject({ title: null, sharedTitle: "A shared page", url: "https://example.com/page", titleChanged: false });
      expect(toItemDetail((await openItem(failedLink(), keyGives(), () => {})) as ReadableItem)).toMatchObject({ title: null, sharedTitle: "A shared page" });
    });

    it("is shown for a link marked don't analyze, with no reason stored and no content row (USE-261)", async () => {
      const link = { status: "ready", skip_ai: true, read_failure: null };
      const { supabase } = fakeSupabase({ rows: [storedRow({ ...link, item_content: null, shared_title: "A shared page" })] });
      const opened = (await openItem((await loadItem(supabase, USER, ID))!, keyGives(), () => {})) as ReadableItem;
      expect(toItemDetail(opened, USER)).toMatchObject({ status: "ready", skipAi: true, title: null, sharedTitle: "A shared page", url: "https://example.com/page", titleChanged: false });
      // A corrected tag makes a content row with neither title, which changes nothing here.
      expect(toItemDetail((await openItem(failedLink(link), keyGives(), () => {})) as ReadableItem).sharedTitle).toBe("A shared page");
    });

    it.each([
      ["while the link waits to be read", { status: "pending", read_failure: null }, {}],
      ["when it failed with no stored reason", { read_failure: null }, {}],
      ["when it failed with no stored reason and is marked don't analyze", { read_failure: null, skip_ai: true }, {}],
      ["when it was read and has no title", { status: "ready", read_failure: null }, {}],
      ["when it is marked don't analyze and the owner gave a title", { status: "ready", skip_ai: true, read_failure: null }, { owner_title_sealed: sealText(key, "item_content.owner_title", ID, "Mine") }],
      ["once the reading gave a title", {}, { title_sealed: sealText(key, "item_content.title", ID, "A title") }],
      ["once the owner gave a title", {}, { owner_title_sealed: sealText(key, "item_content.owner_title", ID, "Mine") }],
      // From what is stored, as search decides: "don't analyze" hides the reading's title, which still counts.
      ["for an item marked don't analyze whose reading gave a title", { skip_ai: true }, { title_sealed: sealText(key, "item_content.title", ID, "A title") }],
    ])("is neither opened nor sent %s", async (_when, change, contentChange) => {
      const lines: string[] = [];
      const opened = await openItem(failedLink({ shared_title_sealed: neverOpened, ...change }, contentChange), keyGives(), (line) => lines.push(line));
      expect(opened).not.toHaveProperty("unreadable");
      expect(toItemDetail(opened as ReadableItem).sharedTitle).toBeNull();
      expect(lines).toEqual([]);
    });

    it("is shown for an item marked don't analyze with no title, and makes an item unreadable as any field when it won't open", async () => {
      expect(toItemDetail((await openItem(failedLink({ skip_ai: true }), keyGives(), () => {})) as ReadableItem).sharedTitle).toBe("A shared page");
      const lines: string[] = [];
      expect(await openItem(failedLink({ shared_title_sealed: neverOpened }), keyGives(), (line) => lines.push(line))).toEqual({ unreadable: "unreadable" });
      expect(lines).toHaveLength(1);
    });

    it("is never a note's or an image's", async () => {
      for (const kind of ["note", "image"]) {
        const opened = await openItem(failedLink({ kind, shared_title_sealed: neverOpened }), keyGives(), () => {});
        expect(toItemDetail(opened as ReadableItem).sharedTitle).toBeNull();
      }
      expect(toItemDetail({ ...stored({ kind: "note" }), shared_title: "A shared page" } as ReadableItem).sharedTitle).toBeNull();
    });

    it("is not the title, so a correction's words never hold it", async () => {
      const detail = toItemDetail((await openItem(failedLink(), keyGives(), () => {})) as ReadableItem);
      expect(detail.title).toBeNull();
      expect(detail.titleChanged).toBe(false);
    });
  });

  it("gives a content row's two stamps as the exact text the database sent, and none without a row", () => {
    const stamps = { updated_at: "2026-12-11T10:00:00.123456+00:00", owner_changed_at: "2026-12-11T10:00:01.654321+00:00" };
    const wanted = { updatedAt: stamps.updated_at, ownerChangedAt: stamps.owner_changed_at };
    expect(contentStamps(raw({ item_content: content(stamps) }))).toEqual(wanted);
    expect(contentStamps(raw({ item_content: [content(stamps)] }))).toEqual(wanted);
    expect(contentStamps(raw({ item_content: content({ updated_at: stamps.updated_at, owner_changed_at: null }) }))).toEqual({ ...wanted, ownerChangedAt: null });
    expect(contentStamps(raw({ item_content: null }))).toEqual({ updatedAt: null, ownerChangedAt: null });
  });
});

describe("loadItemRef", () => {
  it("reads the item's id, kind and file paths only, with the id and the session's user as filters", async () => {
    const row = { id: ID, kind: "image", file_path: `${USER}/${FILE}`, small_file_path: `${USER}/${ID}.small.webp` };
    const { supabase, calls } = fakeSupabase({ rows: [row] });
    expect(await loadItemRef(supabase, USER, ID)).toEqual(row);
    // The small copy's name too (USE-115): the image route and the endpoint decide by it.
    expect(calls.columns).toEqual(["id, kind, file_path, small_file_path"]);
    expect(calls.filters).toEqual([`id=${ID}`, `user_id=${USER}`]);
    expect(calls.limit).toBe(1);
  });

  it("answers null for no row, and for an id that is not a lower-case UUID without asking", async () => {
    expect(await loadItemRef(fakeSupabase({ rows: [] }).supabase, USER, ID)).toBeNull();
    const { supabase, calls } = fakeSupabase();
    expect(await loadItemRef(supabase, USER, ID.toUpperCase())).toBeNull();
    expect(calls.reads).toBe(0);
  });

  it.each([
    ["a database error", new Error("row holds secret-note-text")],
    ["a row of the wrong shape", [{ id: ID }]],
    ["a row with another id", [{ id: "00000000-0000-4000-8000-000000000000", kind: "note", file_path: null }]],
    ["more than one row", [
      { id: ID, kind: "note", file_path: null },
      { id: ID, kind: "note", file_path: null },
    ]],
  ])("throws ItemsBackendError for %s, never not-found", async (_what, rows) => {
    await expect(loadItemRef(fakeSupabase({ rows: rows as unknown[] | Error }).supabase, USER, ID)).rejects.toBeInstanceOf(ItemsBackendError);
  });
});
