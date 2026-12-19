import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { readImportBacklog } from "./backlog";

// "None wait" and "could not be read" are told apart: home keeps the import
// row it has when it could not be read (USE-154).

const LATEST = "2026-12-05T09:00:00+00:00";
/** A database that answers `import_backlog` with this. */
const answering = (reply: () => unknown) => ({ rpc: () => ({ abortSignal: async () => reply() }) }) as unknown as SupabaseClient;
const read = (data: unknown) => readImportBacklog(answering(() => ({ data, error: null })));

describe("readImportBacklog", () => {
  it("reads the images that wait", async () => {
    expect(await read([{ waiting: 3, total: 10, latest: LATEST }])).toEqual({ waiting: 3, total: 10, latest: LATEST });
  });

  it("is null when none wait", async () => {
    expect(await read([{ waiting: 0, total: 0, latest: null }])).toBeNull();
    expect(await read([])).toBeNull();
  });

  it.each([
    ["the database refused", () => ({ data: null, error: { message: "made-up failure" } })],
    [
      "no answer came in time",
      () => {
        throw new DOMException("made-up failure", "TimeoutError");
      },
    ],
    ["the answer is not one", () => ({ data: [{ waiting: "3" }], error: null })],
    ["the answer has no time", () => ({ data: [{ waiting: 3, total: 10, latest: null }], error: null })],
    // `import_backlog` sums up the caller's images in one row: more is not its answer (USE-161).
    ["the answer has more than one row", () => ({ data: [{ waiting: 3, total: 10, latest: LATEST }, { waiting: 1, total: 1, latest: LATEST }], error: null })],
  ])("is undefined when %s", async (_what, reply) => {
    expect(await readImportBacklog(answering(reply))).toBeUndefined();
  });
});
