import { describe, expect, it } from "vitest";

import { MAX_FILE_BYTES, MAX_SHARED_TITLE_LENGTH, parseCapture, parseUploadTarget, VALIDATION_MESSAGES } from "./schema";

/** The upload's address and type, as the upload route reads them (USE-101). */
const target = (query: string, type: string | null = "image/png") => parseUploadTarget(new URL(`https://tuckaway.example/api/capture/upload${query}`), type);

const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";

function code(result: { ok: boolean; code?: string }): string | undefined {
  return result.ok ? undefined : result.code;
}

function value<T>(result: { ok: true; value: T } | { ok: false; code: string }): T {
  if (!result.ok) throw new Error(`expected a valid request, got ${result.code}`);
  return result.value;
}

/** A link of exactly `length` characters. */
function linkOfLength(length: number): string {
  const start = "https://example.com/";
  return start + "a".repeat(length - start.length);
}

describe("parseCapture: links", () => {
  it("accepts http and https links", () => {
    expect(value(parseCapture({ kind: "link", url: "https://example.com/a?b=c#d" }))).toEqual({
      kind: "link",
      url: "https://example.com/a?b=c#d",
    });
    expect(value(parseCapture({ kind: "link", url: "http://example.com" }))).toMatchObject({ url: "http://example.com/" });
  });

  it("stores the link as the parser prints it", () => {
    const parsed = value(parseCapture({ kind: "link", url: "  HTTPS://Example.COM/Path\n" }));
    expect(parsed).toMatchObject({ url: "https://example.com/Path" });
  });

  it.each([
    "ftp://example.com/file",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
    "blob:https://example.com/3f2c1a54",
    "mailto:someone@example.com",
    "\tjavascript:alert(1)",
  ])("refuses the scheme of %s", (url) => {
    expect(code(parseCapture({ kind: "link", url }))).toBe("unsupported_url_scheme");
  });

  it.each(["", "   ", "example.com", "//example.com", "/relative", "https://", "not a link"])(
    "refuses %j as not a link",
    (url) => {
      expect(code(parseCapture({ kind: "link", url }))).toBe("invalid_url");
    },
  );

  it("refuses a missing or non-text link", () => {
    expect(code(parseCapture({ kind: "link" }))).toBe("invalid_url");
    expect(code(parseCapture({ kind: "link", url: 42 }))).toBe("invalid_url");
    expect(code(parseCapture({ kind: "link", url: ["https://example.com"] }))).toBe("invalid_url");
    expect(code(parseCapture({ kind: "link", url: null }))).toBe("invalid_url");
  });

  it("accepts 2048 characters and refuses 2049", () => {
    expect(parseCapture({ kind: "link", url: linkOfLength(2048) }).ok).toBe(true);
    expect(code(parseCapture({ kind: "link", url: linkOfLength(2049) }))).toBe("url_too_long");
  });

  it("refuses a link that grows past the limit when it is encoded", () => {
    // Each "é" is one character typed and six once percent-encoded.
    const url = "https://example.com/" + "é".repeat(1000);
    expect(url.length).toBeLessThan(2048);
    expect(code(parseCapture({ kind: "link", url }))).toBe("url_too_long");
  });

  it.each(["https://user:pass@example.com/", "https://user@example.com/", "https://:pass@example.com/"])(
    "refuses credentials in %s",
    (url) => {
      expect(code(parseCapture({ kind: "link", url }))).toBe("url_has_credentials");
    },
  );

  it("keeps a note sent with a link, and drops a blank one", () => {
    expect(value(parseCapture({ kind: "link", url: "https://example.com/", note: "read later" }))).toMatchObject({ note: "read later" });
    const blank = value(parseCapture({ kind: "link", url: "https://example.com/", note: "  \n " }));
    expect(blank).not.toHaveProperty("note", expect.anything());
  });
});

describe("parseCapture: notes", () => {
  it("accepts a note and keeps it as typed", () => {
    expect(value(parseCapture({ kind: "note", note: "  buy milk\n" }))).toEqual({ kind: "note", note: "  buy milk\n" });
  });

  it.each(["", " ", "\n\t  ", "  ", "﻿"])("refuses the blank note %j", (note) => {
    expect(code(parseCapture({ kind: "note", note }))).toBe("empty_note");
  });

  it("refuses a missing note as empty and a non-text note as invalid", () => {
    expect(code(parseCapture({ kind: "note" }))).toBe("empty_note");
    expect(code(parseCapture({ kind: "note", note: 7 }))).toBe("invalid_note");
    expect(code(parseCapture({ kind: "note", note: { text: "x" } }))).toBe("invalid_note");
  });

  it("accepts 10,000 characters and refuses 10,001", () => {
    expect(parseCapture({ kind: "note", note: "a".repeat(10_000) }).ok).toBe(true);
    expect(code(parseCapture({ kind: "note", note: "a".repeat(10_001) }))).toBe("note_too_long");
  });

  it("counts characters the way the database does, not UTF-16 units", () => {
    // One emoji is one character to Postgres and two units to JavaScript.
    expect("😀".length).toBe(2);
    expect(parseCapture({ kind: "note", note: "😀".repeat(10_000) }).ok).toBe(true);
    expect(code(parseCapture({ kind: "note", note: "😀".repeat(10_001) }))).toBe("note_too_long");
    expect(parseCapture({ kind: "note", note: "é".repeat(10_000) }).ok).toBe(true);
  });

  it("refuses the NUL character and broken surrogates", () => {
    expect(code(parseCapture({ kind: "note", note: "a\u0000b" }))).toBe("invalid_note");
    expect(code(parseCapture({ kind: "note", note: "a\ud800b" }))).toBe("invalid_note");
    expect(code(parseCapture({ kind: "link", url: "https://example.com/", note: "\u0000" }))).toBe("invalid_note");
  });

  it("applies the length limit to a note sent with a link", () => {
    expect(code(parseCapture({ kind: "link", url: "https://example.com/", note: "a".repeat(10_001) }))).toBe("note_too_long");
  });
});

describe("parseCapture: images", () => {
  it("accepts the confirm step and lower-cases the id", () => {
    expect(value(parseCapture({ kind: "image", id: ID.toUpperCase(), contentType: "image/png" }))).toEqual({
      kind: "image",
      id: ID,
      contentType: "image/png",
    });
  });

  it("needs an id", () => {
    expect(code(parseCapture({ kind: "image", contentType: "image/png" }))).toBe("invalid_id");
  });

  it.each(["image/gif", "image/svg+xml", "text/html", "application/pdf", "IMAGE/PNG", "image/png; charset=utf-8", "", null, 5])(
    "refuses the type %j",
    (contentType) => {
      expect(code(parseCapture({ kind: "image", id: ID, contentType }))).toBe("unsupported_file_type");
    },
  );
});

describe("parseCapture: the whole request", () => {
  it.each([null, undefined, "text", 42, true, [], [{ kind: "note", note: "x" }]])("refuses %j as not an object", (body) => {
    expect(code(parseCapture(body))).toBe("invalid_json");
  });

  it("refuses an empty object as an empty request", () => {
    expect(code(parseCapture({}))).toBe("empty_request");
  });

  it.each([{ note: "x" }, { kind: "video", url: "https://example.com/" }, { kind: 1 }, { kind: "LINK", url: "https://example.com/" }])(
    "refuses %j for its kind",
    (body) => {
      expect(code(parseCapture(body))).toBe("invalid_kind");
    },
  );

  // The owner, the status and the file path are never the client's to set.
  it.each([
    "user_id",
    "userId",
    "status",
    "file_path",
    "filePath",
    "path",
    "source_url",
    "created_at",
    "skip_ai",
    "search_text",
    "__proto__x",
  ])("refuses the unlisted field %s", (field) => {
    const body = { kind: "note", note: "x", [field]: "anything" };
    expect(code(parseCapture(body))).toBe("unknown_field");
  });

  it("refuses fields that belong to another kind", () => {
    expect(code(parseCapture({ kind: "note", note: "x", url: "https://example.com/" }))).toBe("unknown_field");
    expect(code(parseCapture({ kind: "link", url: "https://example.com/", contentType: "image/png" }))).toBe("unknown_field");
    expect(code(parseCapture({ kind: "image", id: ID, contentType: "image/png", size: 1 }))).toBe("unknown_field");
  });

  it("reports a bad listed field before an unlisted one", () => {
    expect(code(parseCapture({ kind: "link", url: "ftp://example.com/", user_id: ID }))).toBe("unsupported_url_scheme");
  });

  it.each([
    "not-a-uuid",
    "",
    "../../etc/passwd",
    `../${ID}`,
    `${ID}/../${ID}`,
    `/${ID}`,
    `${ID}/x`,
    `${ID}%2f..%2f`,
    "%2e%2e%2f%2e%2e%2f",
    `${ID}.png`,
    `${ID}\u0000`,
    ` ${ID}`,
    ID.replaceAll("-", ""),
    7,
    null,
    [ID],
  ])("refuses the id %j", (id) => {
    expect(code(parseCapture({ kind: "note", note: "x", id }))).toBe("invalid_id");
    expect(code(parseCapture({ kind: "image", contentType: "image/png", id }))).toBe("invalid_id");
    if (typeof id === "string") expect(code(target(`?id=${encodeURIComponent(id)}`))).toBe("invalid_id");
  });

  it.each(["yes", 1, 0, null, "true"])("refuses skipAi = %j", (skipAi) => {
    expect(code(parseCapture({ kind: "note", note: "x", skipAi }))).toBe("invalid_skip_ai");
  });

  it("accepts skipAi and an id", () => {
    expect(value(parseCapture({ kind: "note", note: "x", skipAi: true, id: ID }))).toEqual({ kind: "note", note: "x", skipAi: true, id: ID });
  });
});

describe("parseUploadTarget (USE-101)", () => {
  it.each(["image/jpeg", "image/png", "image/webp"])("accepts %s, with and without an id", (contentType) => {
    expect(value(target(`?id=${ID.toUpperCase()}`, contentType))).toEqual({ id: ID, contentType });
    expect(value(target("", contentType))).toEqual({ contentType });
  });

  it("reads the type as a header is written: parameters and case aside", () => {
    expect(value(target("", "Image/PNG; charset=binary"))).toEqual({ contentType: "image/png" });
  });

  it("caps an image at 4 MB: 4 x 1024 x 1024 bytes, under Vercel's 4.5 MB request limit", () => {
    expect(MAX_FILE_BYTES).toBe(4_194_304);
    expect(VALIDATION_MESSAGES.file_too_large).toBe("The image is larger than 4 MB.");
  });

  it.each(["image/gif", "image/heic", "image/svg+xml", "application/octet-stream", "application/json", "text/plain", "multipart/form-data", "", null])(
    "refuses the type %j, which includes everything an HTML form can send",
    (type) => {
      expect(code(target(`?id=${ID}`, type))).toBe("unsupported_file_type");
    },
  );

  it.each(["?path=x", "?file_path=x", "?user_id=x", `?id=${ID}&upsert=true`, `?id=${ID}&id=${ID}`, "?bucket=items"])("refuses the address %s", (query) => {
    expect(code(target(query))).toBe("unknown_field");
  });
});

describe("parseCapture: an image's import (USE-24)", () => {
  const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
  const image = { kind: "image", id: ID, contentType: "image/webp" };

  it("accepts an import id on an image, in lower case", () => {
    expect(value(parseCapture({ ...image, importId: IMPORT.toUpperCase() }))).toMatchObject({ importId: IMPORT });
  });

  it.each(["", "not-a-uuid", `${IMPORT}/..`, 7, null])("refuses the import id %j", (importId) => {
    expect(code(parseCapture({ ...image, importId }))).toBe("invalid_import");
  });

  it.each([true, false])("refuses an import id with skipAi %s: the import decides", (skipAi) => {
    expect(code(parseCapture({ ...image, importId: IMPORT, skipAi }))).toBe("invalid_import");
  });

  it("accepts skipAi on an image that names no import, as before", () => {
    expect(value(parseCapture({ ...image, skipAi: true }))).toMatchObject({ skipAi: true });
  });

  it("refuses an import id on a link, a note and an upload", () => {
    expect(code(parseCapture({ kind: "link", url: "https://example.com/", importId: IMPORT }))).toBe("unknown_field");
    expect(code(parseCapture({ kind: "note", note: "n", importId: IMPORT }))).toBe("unknown_field");
    expect(code(target(`?importId=${IMPORT}`))).toBe("unknown_field");
  });
});

describe("parseCapture: a link's shared title (USE-209)", () => {
  const link = { kind: "link", url: "https://example.com/" };

  it("accepts text of up to 1,000 UTF-16 units on a session's link, as sent: the save cleans it", () => {
    expect(MAX_SHARED_TITLE_LENGTH).toBe(1000);
    expect(value(parseCapture({ ...link, sharedTitle: " A page\n" }))).toEqual({ ...link, sharedTitle: " A page\n" });
    expect(value(parseCapture({ ...link, sharedTitle: "" }))).toMatchObject({ sharedTitle: "" });
    expect(value(parseCapture({ ...link, sharedTitle: "x".repeat(1000) }))).toMatchObject({ sharedTitle: "x".repeat(1000) });
    expect(value(parseCapture({ ...link, sharedTitle: "😀".repeat(500) }))).toMatchObject({ sharedTitle: "😀".repeat(500) });
    expect(value(parseCapture(link))).not.toHaveProperty("sharedTitle");
    expect(value(parseCapture({ ...link, sharedTitle: "A page" }, "session"))).toMatchObject({ sharedTitle: "A page" });
  });

  it.each([
    ["1,001 units", "x".repeat(1001)],
    ["501 emoji", "😀".repeat(501)],
    ["a number", 7],
    ["null", null],
    ["a list", ["A page"]],
    ["an object", { text: "A page" }],
  ])("refuses %s as invalid_title", (_what, sharedTitle) => {
    expect(code(parseCapture({ ...link, sharedTitle }))).toBe("invalid_title");
  });

  it("is refused as an unknown field on a note or an image", () => {
    expect(code(parseCapture({ kind: "note", note: "n", sharedTitle: "A page" }))).toBe("unknown_field");
    expect(code(parseCapture({ kind: "image", id: ID, contentType: "image/png", sharedTitle: "A page" }))).toBe("unknown_field");
  });

  it("is refused from a capture token as any unlisted field is, whatever its value, after a bad listed field", () => {
    for (const sharedTitle of ["A page", "", 7, "x".repeat(5000)]) {
      expect(code(parseCapture({ ...link, sharedTitle }, "token"))).toBe("unknown_field");
    }
    expect(code(parseCapture({ kind: "link", url: "not a link", sharedTitle: "A page" }, "token"))).toBe("invalid_url");
    expect(value(parseCapture(link, "token"))).toEqual(link);
  });

  it("has a message that names the field and the limit, and nothing sent", () => {
    expect(VALIDATION_MESSAGES.invalid_title).toBe('"sharedTitle" must be text of at most 1,000 characters.');
  });
});

describe("messages", () => {
  it("has a fixed message for every code, with no placeholder for request content", () => {
    for (const message of Object.values(VALIDATION_MESSAGES)) {
      expect(message.length).toBeGreaterThan(10);
      expect(message).not.toMatch(/\$\{|%s|undefined/);
    }
  });
});
