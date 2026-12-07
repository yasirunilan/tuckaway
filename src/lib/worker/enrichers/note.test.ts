import { describe, expect, it } from "vitest";

import { ITEM_TYPES } from "@/lib/ai/schema";

import { EnrichError } from "../errors";
import type { WorkerItem } from "../queue";
import { enrichNote } from "./note";

const note = (userNote: string | null): WorkerItem => ({
  id: "33333333-3333-4333-8333-333333333333",
  userId: "11111111-1111-4111-8111-111111111111",
  kind: "note",
  sourceUrl: null,
  filePath: null,
  userNote,
  skipAi: false,
});

const live = () => ({ signal: new AbortController().signal });

describe("the note enricher", () => {
  it("hands the note to the describe step as a note, with no address", async () => {
    const enriched = await enrichNote(note("  Buy oat milk\nand return the library books  "), live());
    // A note is never introduced as a page (USE-40): it was typed as an article once.
    expect(enriched.input).toEqual({ kind: "text", source: "note", text: "Buy oat milk\nand return the library books" });
    expect("url" in enriched.input).toBe(false);
    expect(enriched.embedText).toBe("Buy oat milk\nand return the library books");
  });

  it("falls back to the note's first line, typed note, which is one of the fixed list", async () => {
    const enriched = await enrichNote(note("Buy oat milk\nand bread"), live());
    expect(enriched.fallback).toEqual({ title: "Buy oat milk", itemType: "note" });
    expect(ITEM_TYPES).toContain(enriched.fallback.itemType);
  });

  it("refuses a note of nothing but spaces without asking for a retry", async () => {
    const error = await enrichNote(note(" \n\t "), live()).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(EnrichError);
    expect(error).toMatchObject({ code: "empty_note", retryable: false });
  });
});
