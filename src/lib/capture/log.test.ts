import { describe, expect, it } from "vitest";

import { createCaptureLogger, safeCaptureLogFields } from "./log";

const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";

describe("capture logger", () => {
  it("keeps the allow-listed fields", () => {
    const fields = { event: "capture", itemId: ID, kind: "link", auth: "session", outcome: "created", ms: 12 };
    expect(safeCaptureLogFields(fields)).toEqual(fields);
  });

  it("drops every field that is not on the list", () => {
    const safe = safeCaptureLogFields({
      event: "capture",
      outcome: "created",
      url: "https://example.com/private",
      note: "private text",
      userId: ID,
      body: { kind: "note" },
      error: new Error("row (private text) violates check"),
      details: "Failing row contains (private text)",
    });
    expect(safe).toEqual({ event: "capture", outcome: "created" });
  });

  it("drops a listed field whose value has the wrong shape", () => {
    const safe = safeCaptureLogFields({
      event: "capture",
      itemId: "https://example.com/private",
      kind: "a private note",
      auth: "Bearer abc.def",
      outcome: "Failing row contains (private text)",
      ms: "12; private",
    });
    expect(safe).toEqual({ event: "capture" });
  });

  it("writes one JSON line marked as coming from capture", () => {
    const lines: string[] = [];
    const log = createCaptureLogger((line) => lines.push(line));
    log({ event: "capture", itemId: ID, kind: "note", auth: "session", outcome: "created", ms: 3 });
    expect(lines).toEqual([JSON.stringify({ source: "capture", event: "capture", itemId: ID, kind: "note", auth: "session", outcome: "created", ms: 3 })]);
  });
});
