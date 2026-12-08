import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { A as FOLDER_OWNER, FILE, REFUSED_PATHS } from "../../../tests/storage-path-cases";
import { IMAGE_LINK_SECONDS, loadItem, readTextOf, signImageLink, takeCodePoints, TEXT_START_CODE_POINTS, toItemDetail, type StoredItem } from "./detail";
import { fakeSupabase, ID, STORAGE, storedRow, USER } from "./detail-testing";
import { ItemsBackendError } from "./list";

const stored = (change: Record<string, unknown> = {}) => storedRow(change) as unknown as StoredItem;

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
      createdAt: "2026-11-12T14:05:09.500000Z",
      skipAi: false,
      title: "A title",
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
    });
  });

  it("never sends the file path, the owner, the model or more of the text than its start", () => {
    const row = stored({
      kind: "image",
      source_url: null,
      file_path: `${USER}/private-file-name.png`,
      user_id: USER,
      item_content: { title: "t", summary: "s", tags: [], extracted_text: "x".repeat(5000), model: "secret-model", item_type: "receipt", search_text: "'x':1" },
    });
    const detail = toItemDetail(row, `${STORAGE}/signed`);
    const sent = JSON.stringify(detail);
    expect(sent).not.toContain("private-file-name");
    expect(sent).not.toContain(USER);
    expect(sent).not.toContain("secret-model");
    expect(sent).not.toContain("receipt");
    expect(sent).not.toContain("file_path");
    expect(detail.text).toEqual({ start: "x".repeat(1200), more: true });
    expect(detail.image).toEqual({ url: `${STORAGE}/signed` });
    expect(Object.keys(detail).sort()).toEqual(["createdAt", "finalUrl", "id", "image", "kind", "note", "skipAi", "status", "summary", "tags", "tagsChanged", "text", "title", "titleChanged", "tokenLabel", "url"]);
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
    expect(calls.columns[0].split(", ")).toContain("final_url");
    expect(row && toItemDetail(row).finalUrl).toBe("https://www.example.com/landing");
  });

  it("gives an image item its picture entry even when no link could be made, and no other kind one", () => {
    expect(toItemDetail(stored({ kind: "image", file_path: `${USER}/x.png` })).image).toEqual({ url: null });
    expect(toItemDetail(stored({ kind: "note" }), `${STORAGE}/signed`).image).toBeNull();
    expect(toItemDetail(stored({ kind: "link" }), `${STORAGE}/signed`).image).toBeNull();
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

describe("signImageLink", () => {
  const image = (path: string | null = `${USER}/${FILE}`) => ({ kind: "image" as const, file_path: path });

  it("signs the item's recorded path, for the standard lifetime, and nothing else", async () => {
    const { supabase, calls } = fakeSupabase();
    const link = await signImageLink(supabase, USER, image(), STORAGE);
    expect(link).toBe(`${STORAGE}/storage/v1/object/sign/items/${USER}/${FILE}?token=signed-token-value`);
    expect(calls.signed).toEqual([{ path: `${USER}/${FILE}`, seconds: IMAGE_LINK_SECONDS }]);
  });

  it("makes links that stop working within five minutes", () => {
    expect(IMAGE_LINK_SECONDS).toBeGreaterThan(0);
    expect(IMAGE_LINK_SECONDS).toBeLessThanOrEqual(300);
  });

  it("takes the lifetime as an argument, so a test can sign for seconds", async () => {
    const { supabase, calls } = fakeSupabase();
    await signImageLink(supabase, USER, image(), STORAGE, 2);
    expect(calls.signed[0].seconds).toBe(2);
  });

  it.each(["link", "note"] as const)("signs nothing for a %s, even one with a path", async (kind) => {
    const { supabase, calls } = fakeSupabase();
    expect(await signImageLink(supabase, USER, { kind, file_path: `${USER}/${FILE}` }, STORAGE)).toBeNull();
    expect(calls.signed).toEqual([]);
  });

  it("signs nothing for an image with no path", async () => {
    const { supabase, calls } = fakeSupabase();
    expect(await signImageLink(supabase, USER, image(null), STORAGE)).toBeNull();
    expect(calls.signed).toEqual([]);
  });

  // The folder rule shared with the worker: the same spellings its own test refuses.
  it.each(REFUSED_PATHS)("asks storage for nothing when the recorded path is %s", async (_name, path) => {
    const { supabase, calls } = fakeSupabase();
    expect(await signImageLink(supabase, FOLDER_OWNER, image(path), STORAGE)).toBeNull();
    expect(calls.signed).toEqual([]);
  });

  it("signs a path in the user's own folder, so the cases above are not refused for some other reason", async () => {
    const { supabase, calls } = fakeSupabase();
    expect(await signImageLink(supabase, FOLDER_OWNER, image(`${FOLDER_OWNER}/${FILE}`), STORAGE)).not.toBeNull();
    expect(calls.signed).toHaveLength(1);
  });

  it.each([
    ["another site", "https://evil.example/storage/v1/object/sign/items/x?token=t"],
    ["a script address", "javascript:alert(1)"],
    ["a data address", "data:image/png;base64,AAAA"],
    ["a relative address", "/storage/v1/object/sign/items/x?token=t"],
    ["an address with credentials", "http://user:pw@127.0.0.1:54321/x"],
    ["nothing", ""],
  ])("hands on no link that points at %s", async (_what, signedUrl) => {
    const { supabase } = fakeSupabase({ storage: { signedUrl } });
    expect(await signImageLink(supabase, USER, image(), STORAGE)).toBeNull();
  });

  it.each(["error", "throws"] as const)("answers null, and does not throw, when storage %s", async (storage) => {
    const { supabase } = fakeSupabase({ storage });
    expect(await signImageLink(supabase, USER, image(), STORAGE)).toBeNull();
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
        "src/app/api/items/[id]/image-link/route.ts",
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
