import { describe, expect, it } from "vitest";

import { itemLogLine, safeItemLogFields } from "./log";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

describe("item endpoint logs", () => {
  it("write the event, the item, its kind, the outcome and the time taken", () => {
    expect(JSON.parse(itemLogLine({ event: "image", itemId: ID, kind: "image", outcome: "ok", ms: 12 }))).toEqual({
      source: "items",
      event: "image",
      itemId: ID,
      kind: "image",
      outcome: "ok",
      ms: 12,
    });
  });

  // USE-336: home's asks about its waiting rows log how many, never which.
  it("write a status ask's two counts", () => {
    expect(JSON.parse(itemLogLine({ event: "status", outcome: "ok", asked: 3, waiting: 1, ms: 9 }))).toEqual({ source: "items", event: "status", outcome: "ok", asked: 3, waiting: 1, ms: 9 });
  });

  it("drop every field that is not on the list", () => {
    const fields = { event: "detail", outcome: "ok", userId: ID, title: "t", url: "https://example.com/", note: "n", path: "u/f.png", signedUrl: "https://s/x?token=t", error: "row (secret) failed" };
    expect(safeItemLogFields(fields)).toEqual({ event: "detail", outcome: "ok" });
  });

  it.each([
    ["an item id that is the request's own text", { itemId: "<script>alert(1)</script>" }],
    ["an upper-case id", { itemId: ID.toUpperCase() }],
    ["an outcome holding a database error", { outcome: "duplicate key value violates (secret note)" }],
    ["an outcome holding a signed link", { outcome: "https://storage.example/x?token=secret" }],
    ["a kind holding a title", { kind: "A Saved Title" }],
    ["an event holding a path", { event: "u/secret.png" }],
    ["a time that is not a count", { ms: "12; secret" }],
    ["a negative time", { ms: -1 }],
    ["an endless time", { ms: Number.POSITIVE_INFINITY }],
    ["a count of asked rows that is a list of ids", { asked: [ID] }],
    ["a count of asked rows that is not whole", { asked: 2.5 }],
    ["a count of waiting rows that is an id", { waiting: ID }],
    ["a negative count of waiting rows", { waiting: -1 }],
  ])("drop %s", (_what, change) => {
    const line = itemLogLine({ event: "detail", outcome: "ok", ...change } as never);
    expect(line).not.toMatch(/secret|script|Saved|[A-Z]/);
    expect(Object.keys(JSON.parse(line))).not.toContain(Object.keys(change)[0]);
  });
});
