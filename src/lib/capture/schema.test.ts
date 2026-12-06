import { describe, expect, it } from "vitest";

import { MAX_FILE_BYTES, parseCapture, parseUpload, VALIDATION_MESSAGES } from "./schema";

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
    expect(code(parseUpload({ contentType: "image/png", size: 10, id }))).toBe("invalid_id");
  });

  it.each(["yes", 1, 0, null, "true"])("refuses skipAi = %j", (skipAi) => {
    expect(code(parseCapture({ kind: "note", note: "x", skipAi }))).toBe("invalid_skip_ai");
  });

  it("accepts skipAi and an id", () => {
    expect(value(parseCapture({ kind: "note", note: "x", skipAi: true, id: ID }))).toEqual({ kind: "note", note: "x", skipAi: true, id: ID });
  });
});

describe("parseUpload", () => {
  it.each(["image/jpeg", "image/png", "image/webp"])("accepts %s", (contentType) => {
    expect(value(parseUpload({ contentType, size: 1234 }))).toEqual({ contentType, size: 1234 });
  });

  it("accepts exactly 10 MB and refuses one byte more", () => {
    expect(MAX_FILE_BYTES).toBe(10_485_760);
    expect(parseUpload({ contentType: "image/png", size: MAX_FILE_BYTES }).ok).toBe(true);
    expect(code(parseUpload({ contentType: "image/png", size: MAX_FILE_BYTES + 1 }))).toBe("file_too_large");
    expect(code(parseUpload({ contentType: "image/png", size: Number.MAX_SAFE_INTEGER }))).toBe("file_too_large");
  });

  it.each([0, -1, 1.5, "100", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60])("refuses the size %j", (size) => {
    expect(code(parseUpload({ contentType: "image/png", size }))).toBe("invalid_size");
  });

  it.each(["image/gif", "image/heic", "image/svg+xml", "application/octet-stream", "text/html", undefined])(
    "refuses the type %j",
    (contentType) => {
      expect(code(parseUpload({ contentType, size: 10 }))).toBe("unsupported_file_type");
    },
  );

  it.each(["path", "file_path", "user_id", "bucket", "upsert", "kind"])("refuses the unlisted field %s", (field) => {
    expect(code(parseUpload({ contentType: "image/png", size: 10, [field]: "x" }))).toBe("unknown_field");
  });

  it("refuses an empty request", () => {
    expect(code(parseUpload({}))).toBe("empty_request");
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
    expect(code(parseUpload({ contentType: "image/png", size: 10, importId: IMPORT }))).toBe("unknown_field");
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
