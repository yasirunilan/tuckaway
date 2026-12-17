import { describe, expect, it } from "vitest";

import { ITEM_TYPES } from "@/lib/ai/schema";

import { EnrichError } from "../errors";
import type { FileRead, WorkerItem } from "../queue";
import { enrichImage, FALLBACK_IMAGE_TITLE, MAX_IMAGE_BYTES } from "./image";
import { exifSegment, JPEG_SAMPLE, jpegWith, makeExtendedWebp, NOT_IMAGES, PNG_SAMPLE, pngHeaderChunk, WEBP_SAMPLE } from "./image-samples";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";

const image = (overrides: Partial<WorkerItem> = {}): WorkerItem => ({
  id: ITEM,
  userId: A,
  kind: "image",
  sourceUrl: null,
  filePath: `${A}/${ITEM}.png`,
  userNote: null,
  skipAi: false,
  ...overrides,
});

/** A file reader that answers with a fixed result and records what it was asked. */
function reader(answer: FileRead | Error) {
  const asked: { path: string; maxBytes: number }[] = [];
  const readFile = async (path: string, maxBytes: number) => {
    asked.push({ path, maxBytes });
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { readFile, asked };
}

const signal = new AbortController().signal;

async function failure(item: WorkerItem, answer: FileRead | Error) {
  const { readFile, asked } = reader(answer);
  const error = await enrichImage(item, { signal, readFile }).then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(EnrichError);
  const { code, retryable, release, message, stack } = error as EnrichError;
  return { code, retryable, release, asked, text: `${message} ${stack} ${JSON.stringify(error)}` };
}

describe("the image enricher", () => {
  it.each([
    ["PNG", PNG_SAMPLE, "image/png"],
    ["JPEG", JPEG_SAMPLE, "image/jpeg"],
    ["WebP", WEBP_SAMPLE, "image/webp"],
  ] as const)("hands a %s to the describe step with the type found in its bytes", async (_name, bytes, mediaType) => {
    // The path says .png for all three: the label decides nothing.
    const { readFile, asked } = reader({ status: "ok", data: bytes });
    const enriched = await enrichImage(image(), { signal, readFile });
    expect(asked).toEqual([{ path: `${A}/${ITEM}.png`, maxBytes: MAX_IMAGE_BYTES }]);
    expect(enriched.input).toMatchObject({ kind: "image", mediaType });
    // Left out, so the text the model reads is what gets stored.
    expect("extractedText" in enriched).toBe(false);
    expect(enriched.fallback).toEqual({ title: FALLBACK_IMAGE_TITLE, itemType: "image" });
    expect(ITEM_TYPES).toContain(enriched.fallback.itemType);
    expect(enriched.embedText).toBe("");
  });

  it("sends a copy without the file's metadata", async () => {
    const { readFile } = reader({ status: "ok", data: jpegWith(exifSegment({ orientation: 1, text: "GPS-SENTINEL" })) });
    const enriched = await enrichImage(image(), { signal, readFile });
    if (enriched.input.kind !== "image") throw new Error("expected an image");
    expect(Buffer.from(enriched.input.data).toString("latin1")).not.toContain("GPS-SENTINEL");
    expect(Buffer.from(enriched.input.data).equals(Buffer.from(JPEG_SAMPLE))).toBe(true);
  });

  it("uses the owner's note for the embedding and, cut to one short line, as the fallback title", async () => {
    const { readFile } = reader({ status: "ok", data: PNG_SAMPLE });
    const enriched = await enrichImage(image({ userNote: "  boarding pass\nfor Lisbon  " }), { signal, readFile });
    expect(enriched.embedText).toBe("boarding pass\nfor Lisbon");
    expect(enriched.fallback.title).toBe("boarding pass");

    // The 80-character cut lands inside an emoji: the title stays well-formed.
    const long = await enrichImage(image({ userNote: `${"a".repeat(79)}😀 more` }), { signal, readFile });
    expect(long.fallback.title).toBe("a".repeat(79));
  });

  it("allows files up to the bucket's own limit of 10 MB", () => {
    expect(MAX_IMAGE_BYTES).toBe(10_485_760);
  });
});

describe("a file the image enricher must not read", () => {
  it.each([
    ["in another user's folder", `${B}/${ITEM}.png`],
    ["reached by climbing out of the owner's folder", `${A}/../${B}/${ITEM}.png`],
    ["in a folder that only starts with the owner's id", `${A}0/${ITEM}.png`],
    ["given as an absolute path", `/${A}/${ITEM}.png`],
  ])("%s is refused before any read, and not retried", async (_name, filePath) => {
    const result = await failure(image({ filePath }), { status: "ok", data: PNG_SAMPLE });
    expect(result).toMatchObject({ code: "file_outside_folder", retryable: false });
    expect(result.asked).toEqual([]);
    expect(result.text).not.toContain(B);
    expect(result.text).not.toContain(ITEM);
  });

  it("is refused when the reader itself says the path is outside the folder", async () => {
    const result = await failure(image(), { status: "refused" });
    expect(result).toMatchObject({ code: "file_outside_folder", retryable: false });
  });

  it("fails without a read when the item has no file path", async () => {
    const result = await failure(image({ filePath: null }), { status: "ok", data: PNG_SAMPLE });
    expect(result).toMatchObject({ code: "missing_file", retryable: false, asked: [] });
  });
});

describe("a file the image enricher cannot use", () => {
  it("fails at once when the file is gone", async () => {
    expect(await failure(image(), { status: "missing" })).toMatchObject({ code: "file_missing", retryable: false });
  });

  it("fails at once when the file is larger than the limit", async () => {
    expect(await failure(image(), { status: "too_large" })).toMatchObject({ code: "file_too_large", retryable: false });
  });

  it("fails at once, as a link or note that won't open does, when the file won't open with the account's key (USE-140)", async () => {
    expect(await failure(image(), { status: "unreadable" })).toMatchObject({ code: "unreadable", retryable: false });
  });

  // USE-166: nothing was read, and no model is asked. The job goes back with
  // its attempt and waits for the next UTC day.
  it("is held, with its attempt given back until the next UTC day, when the owner is at their image allowance", async () => {
    const result = await failure(image(), { status: "over_budget", resetsAt: "2027-01-24T00:00:00.000Z" });
    expect(result).toMatchObject({ code: "data_budget", retryable: true });
    expect(result.release).toEqual({ giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true });
  });

  it("is tried again when storage fails, and nothing from the failure is kept", async () => {
    const result = await failure(image(), new Error(`storage said no for ${A}/${ITEM}.png SENTINEL`));
    expect(result).toMatchObject({ code: "file_unreadable", retryable: true });
    expect(result.text).not.toContain("SENTINEL");
    expect(result.text).not.toContain(ITEM);
  });

  it.each(Object.entries(NOT_IMAGES))("fails at once for %s stored under an image's name", async (_name, bytes) => {
    const result = await failure(image(), { status: "ok", data: bytes });
    expect(result).toMatchObject({ code: "not_an_image", retryable: false });
    expect(result.asked).toHaveLength(1);
  });

  it("fails at once, with a code of its own, for an image that declares more pixels than is sent to a model", async () => {
    const hugePng = new Uint8Array(Buffer.concat([PNG_SAMPLE.subarray(0, 8), pngHeaderChunk(30_000, 30_000), PNG_SAMPLE.subarray(33)]));
    for (const data of [hugePng, makeExtendedWebp({ width: 16_385, height: 1 })]) {
      const result = await failure(image(), { status: "ok", data });
      expect(result).toMatchObject({ code: "too_many_pixels", retryable: false });
    }
  });

  it("fails at once for an image that was cut off", async () => {
    for (const sample of [PNG_SAMPLE, JPEG_SAMPLE, WEBP_SAMPLE]) {
      const result = await failure(image(), { status: "ok", data: sample.subarray(0, sample.length - 5) });
      expect(result).toMatchObject({ code: "not_an_image", retryable: false });
    }
  });
});
