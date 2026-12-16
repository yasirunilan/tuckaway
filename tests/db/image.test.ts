import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createAiAdapter, createAiAdapterFromConfig, type AiAdapter, type DescribeInput } from "@/lib/ai/adapter";
import { readAiConfig } from "@/lib/ai/config";
import { fakeFingerprint, fakeImageText } from "@/lib/ai/fake";
import { createFakeWeb } from "@/lib/fetcher/testing";
import { enrichers as realEnrichers, supportedItemKinds } from "@/lib/worker/enrich";
import { enrichImage, FALLBACK_IMAGE_TITLE } from "@/lib/worker/enrichers/image";
import { checkImage } from "@/lib/worker/enrichers/image-bytes";
import { exifSegment, jpegSegment, jpegWith, jpegWithHeader, makeExtendedWebp, makeJpeg, makePng, NOT_IMAGES, PNG_SAMPLE, pngHeaderChunk, webpChunk } from "@/lib/worker/enrichers/image-samples";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import type { EnricherRegistry } from "@/lib/worker/enrichers/types";
import { createWorkerLogger } from "@/lib/worker/log";
import { createQueue, QueueError, type ClaimedJob, type Queue } from "@/lib/worker/queue";
import { runWorker, type WorkerOptions } from "@/lib/worker/run";

import { admin, createUserWithData, deleteUser, sealedItem, type TestUser } from "./helpers";
import { foundByWords, openedContent } from "./opened";
import { addNote, deleteNotes, getJob, getJobForItem, itemStatus, makeDue, snapshot, usageTotal } from "./queue-helpers";
import { SEALED_LABEL, sealImage } from "./sealed-files";

// Saved images through the whole worker, the local database and the local
// file storage. The images are synthetic and built in code; the models are
// the built-in fake ones or hand-made ones. Any network call other than to
// the local stack fails the test.
//
// The local stack is shared, and a worker run claims image jobs from the
// whole queue. So nothing here counts jobs or model calls in total: every
// check is about this file's own items, files and bytes.
let a: TestUser;
let b: TestUser;
let addedItems: string[] = [];
let addedFiles: string[] = [];

const local = inject("supabase");
const realFetch = globalThis.fetch;

/** Only images, read by the app's own enricher from the real storage. */
const IMAGES_ONLY: EnricherRegistry = { image: enrichImage };

beforeAll(async () => {
  [a, b] = await Promise.all([createUserWithData("image-alice"), createUserWithData("image-bob")]);
  // Each user is seeded with a link and an image of their own. Finish those
  // jobs, so the runs below work on what each test adds.
  const seeded = await admin.from("jobs").update({ status: "done" }).in("item_id", [a.itemId, b.itemId, a.imageItemId, b.imageItemId]).select("id");
  if (seeded.error || seeded.data.length !== 4) throw new Error("could not finish the seeded jobs");
});

beforeEach(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) throw new Error("an image test tried to use the network");
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const { error } = await admin.from("items").delete().in("id", addedItems);
  if (error) throw new Error(`delete images: ${error.message}`);
  if (addedFiles.length > 0) await admin.storage.from("items").remove(addedFiles);
  await deleteNotes(a, b);
  addedItems = [];
  addedFiles = [];
});

afterAll(async () => {
  await Promise.all([deleteUser(a), deleteUser(b)]);
});

const EXTENSION = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type Label = keyof typeof EXTENSION;

/** A PNG no other test or developer has: its first pixels are random. */
const uniquePng = () => makePng({ seed: randomBytes(24) });

/** A JPEG no other test or developer has: its quantisation values are random. */
const uniqueJpeg = () => makeJpeg(randomBytes(48));

/** The copy the worker would send for these bytes, or the bytes themselves when it would refuse them. */
function cleanedOf(bytes: Uint8Array): Uint8Array {
  const checked = checkImage(bytes);
  return checked.status === "ok" ? checked.data : bytes;
}

/**
 * Save an image the way capture does: the file first, sealed with the
 * account's key for the item and labelled as every sealed file is (USE-140),
 * at the path `label` names, then the item that points at it. The insert
 * trigger queues the job. `bytes` can be anything. `plain` stores them as
 * they are under the sealed label, the one way left round the app since
 * USE-143 (threat 217). A note is sealed, as the app saves it. `stored`: the
 * bytes storage holds.
 */
async function addImage(user: TestUser, bytes: Uint8Array, options: { label?: Label; note?: string; skipAi?: boolean; plain?: boolean } = {}) {
  const label = options.label ?? "image/png";
  const itemId = randomUUID();
  const path = `${user.id}/${itemId}.${EXTENSION[label]}`;
  const stored = options.plain ? Buffer.from(bytes) : await sealImage(user.id, itemId, bytes);
  const uploaded = await admin.storage.from("items").upload(path, stored, { contentType: SEALED_LABEL });
  if (uploaded.error) throw new Error(`upload: ${uploaded.error.message}`);
  addedFiles.push(path);
  const item = await admin.from("items").insert(await sealedItem({ id: itemId, user_id: user.id, kind: "image", file_path: path, user_note: options.note ?? null, skip_ai: options.skipAi ?? false }));
  if (item.error) throw new Error(`add image: ${item.error.message}`);
  addedItems.push(itemId);
  const jobId = options.skipAi ? null : (await getJobForItem(itemId)).id;
  return { itemId, jobId: jobId as string, path, bytes, stored };
}

const vectorsOf = async (itemId: string) => (await admin.from("item_embeddings").select("user_id, model").eq("item_id", itemId)).data;
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

const fakeAi = () => createAiAdapterFromConfig(readAiConfig({ AI_DESCRIBE_PROVIDER: "fake", AI_EMBED_PROVIDER: "fake" }));

/**
 * A model stand-in that remembers the bytes of every image it was sent, so a
 * test can ask about its own image whatever else the shared queue held.
 */
function recordingAi(describeStep?: (input: DescribeInput) => ReturnType<AiAdapter["describe"]>) {
  const sent = new Map<string, string>();
  let embeds = 0;
  const ai: AiAdapter = {
    async describe(input, options) {
      if (input.kind === "image") sent.set(base64(input.data), input.mediaType);
      if (describeStep) return describeStep(input);
      // As the adapter does: the worker counts what is reported when a reply is in.
      options?.onUsage?.({ inputTokens: 11, outputTokens: 3, embeddingTokens: 0 });
      return {
        status: "ok",
        model: "test/describe",
        inputTokens: 11,
        outputTokens: 3,
        description: { title: "A title", summary: "A summary", itemType: "image", tags: ["t"], extractedText: "words in the picture" },
      };
    },
    async embed(_text, options) {
      embeds++;
      options?.onUsage?.({ inputTokens: 0, outputTokens: 0, embeddingTokens: 4 });
      return { embedding: [1, 0], dimensions: 2, model: "test/embed", tokens: 4 };
    },
  };
  return {
    ai,
    /** Whether these bytes, as stored or as the worker would clean them, reached the model. */
    wasSent: (bytes: Uint8Array) => sent.has(base64(bytes)) || sent.has(base64(cleanedOf(bytes))),
    sent,
    embeds: () => embeds,
  };
}

/** The real queue, recording every file read and optionally changing one step. */
function watchedQueue(overrides: (real: Queue) => Partial<Queue> = () => ({})) {
  const real = createQueue(admin);
  const reads: string[] = [];
  const changed = overrides(real);
  const queue: Queue = {
    ...real,
    ...changed,
    readFile(job, path, options) {
      reads.push(path);
      return (changed.readFile ?? real.readFile)(job, path, options);
    },
  };
  return { queue, reads };
}

function run(ai: AiAdapter | (() => AiAdapter), options: Partial<WorkerOptions> & { queue?: Queue; enrichers?: EnricherRegistry } = {}) {
  const { queue = createQueue(admin), enrichers = IMAGES_ONLY, ...workerOptions } = options;
  const lines: string[] = [];
  const result = runWorker(
    { queue, createAi: typeof ai === "function" ? ai : () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: createWorkerLogger((line) => lines.push(line)), enrichers },
    workerOptions,
  );
  return { result, lines };
}

const finishedLine = (lines: string[], jobId: string) => lines.map((line) => JSON.parse(line)).find((line) => line.event === "job_finished" && line.jobId === jobId);

/** A job as the worker holds it, claimed by hand for one item. */
async function claimedJob(image: { itemId: string; jobId: string }, user: TestUser): Promise<ClaimedJob> {
  return { jobId: image.jobId, userId: user.id, itemId: image.itemId, kind: "enrich", attempts: 1, maxAttempts: 5, lockToken: randomUUID(), priority: 0 };
}

describe("the app's own enrichers", () => {
  it("handle notes, links and images", () => {
    expect(supportedItemKinds()).toEqual(["note", "link", "image"]);
    expect(realEnrichers.image).toBe(enrichImage);
  });
});

describe("a saved image, with the fake AI setting", () => {
  it.each([
    ["PNG", () => uniquePng(), "image/png"],
    ["JPEG", () => uniqueJpeg(), "image/jpeg"],
    ["WebP", () => makeExtendedWebp({ flags: 0x20, extra: [webpChunk("ICCP", randomUUID())] }), "image/webp"],
  ] as const)("%s becomes ready with a title, summary, tags and extracted text after one worker run", async (_name, make, mediaType) => {
    const bytes = make();
    // What the worker sends is what it read, since these carry no metadata.
    const cleaned = cleanedOf(bytes);
    const image = await addImage(a, bytes, { label: mediaType, note: "from the trip" });
    expect(await itemStatus(image.itemId)).toBe("pending");
    const usageBefore = await usageTotal(a);

    expect(await run(fakeAi).result).toMatchObject({ status: "ok" });

    expect(await itemStatus(image.itemId)).toBe("ready");
    const content = await openedContent(image.itemId);
    expect(content).toMatchObject({
      user_id: a.id,
      title: "Saved image",
      item_type: "image",
      model: "fake/describe-v1",
      // The fake model's text names the type and the bytes it was given.
      extracted_text: fakeImageText({ mediaType, bytes: cleaned.length, fingerprint: fakeFingerprint(cleaned) }),
    });
    expect(content!.summary).toMatch(/fake model/);
    expect(content!.tags.length).toBeGreaterThan(0);
    expect(await vectorsOf(image.itemId)).toEqual([{ user_id: a.id, model: "fake/embed-v2" }]);
    expect(await getJob(image.jobId)).toMatchObject({ status: "done", attempts: 1, last_error: null, lock_token: null });

    // The tokens used are on the owner's counters.
    const usage = await usageTotal(a);
    expect(usage.input).toBeGreaterThan(usageBefore.input);
    expect(usage.output).toBeGreaterThan(usageBefore.output);
    expect(usage.embedding).toBeGreaterThan(usageBefore.embedding);
  });

  it("is searchable by a word that appears only in the text read out of it, by its owner alone", async () => {
    const word = `zq${randomUUID().replaceAll("-", "")}`;
    const image = await addImage(a, uniquePng());
    const { ai } = recordingAi(async () => ({
      status: "ok",
      model: "test/describe",
      inputTokens: 1,
      outputTokens: 1,
      description: { title: "Receipt", summary: "A receipt.", itemType: "receipt", tags: ["receipt"], extractedText: `Total 12.50 ${word}` },
    }));
    await run(ai).result;
    expect((await foundByWords(a, word)).map((row) => row.id)).toEqual([image.itemId]);
    expect(await foundByWords(b, word)).toEqual([]);
  });

  it("goes by the opened bytes, not the path: a JPEG stored at a .png path is described as a JPEG", async () => {
    const bytes = uniqueJpeg();
    const image = await addImage(a, bytes, { label: "image/png" });
    const { ai, sent } = recordingAi();
    await run(ai).result;
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(sent.get(base64(bytes))).toBe("image/jpeg");
  });

  it("sends the model a copy without the file's metadata, and leaves the stored file as it was", async () => {
    const marker = `GPS-${randomUUID()}`;
    const withMetadata = jpegWith(exifSegment({ orientation: 6, text: marker }), jpegSegment(0xfe, marker), jpegSegment(0xe2, `ICC_PROFILE\0${marker}`));
    const image = await addImage(a, withMetadata, { label: "image/jpeg" });
    const { ai, sent } = recordingAi();
    await run(ai).result;
    expect(await itemStatus(image.itemId)).toBe("ready");

    const cleaned = cleanedOf(withMetadata);
    expect(sent.get(base64(cleaned))).toBe("image/jpeg");
    expect(sent.has(base64(withMetadata))).toBe(false);
    for (const data of sent.keys()) expect(Buffer.from(data, "base64").toString("latin1")).not.toContain(marker);
    // The one value carried over is the orientation, in a block of its own.
    expect(Buffer.from(cleaned).toString("latin1")).toContain("Exif\0\0MM");

    // The AI step never writes the stored file. These runs have no clean-up
    // lane; the lane that replaces the file with its clean copy (USE-58) is
    // tested in image-cleanup.test.ts.
    const stored = await admin.storage.from("items").download(image.path);
    expect(Buffer.from(await stored.data!.arrayBuffer()).equals(image.stored)).toBe(true);
  });

  it("sends no thumbnail: a smaller picture stored in the file's header does not reach the model", async () => {
    const marker = `THUMB-${randomUUID()}`;
    // A JFIF header with an 8 by 8 thumbnail, and a JFXX block with another.
    const jfif = jpegSegment(0xe0, Buffer.concat([Buffer.from("JFIF\0"), Buffer.from([1, 2, 0, 0, 72, 0, 72, 8, 8]), Buffer.from(marker.repeat(5).slice(0, 192), "latin1")]));
    const withThumbnails = jpegWithHeader(jfif, jpegSegment(0xe0, `JFXX\0\x10${marker}`));
    const unique = makeJpeg(randomBytes(48));
    const bytes = new Uint8Array(Buffer.concat([withThumbnails.subarray(0, withThumbnails.length - unique.length + 20), unique.subarray(20)]));
    expect(Buffer.from(bytes).toString("latin1")).toContain(marker);

    const image = await addImage(a, bytes, { label: "image/jpeg" });
    const { ai, sent } = recordingAi();
    await run(ai).result;
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(sent.get(base64(unique))).toBe("image/jpeg");
    for (const data of sent.keys()) expect(Buffer.from(data, "base64").toString("latin1")).not.toContain(marker);
  });

  it("adds exactly the tokens the model reported to the owner's counters for today", async () => {
    await addImage(a, uniquePng());
    const [beforeA, beforeB] = [await usageTotal(a), await usageTotal(b)];
    const { ai } = recordingAi();
    await run(ai).result;
    const after = await usageTotal(a);
    expect(after.input - beforeA.input).toBe(11);
    expect(after.output - beforeA.output).toBe(3);
    expect(after.embedding - beforeA.embedding).toBe(4);
    expect(await usageTotal(b)).toEqual(beforeB);
    // The database's day is UTC here; a run across midnight is covered by the totals above.
    const today = await admin.from("usage").select("ai_input_tokens").eq("user_id", a.id).eq("day", new Date().toISOString().slice(0, 10)).maybeSingle();
    if (today.data) expect(Number(today.data.ai_input_tokens)).toBeGreaterThanOrEqual(11);
  });

  it("stores the text a model read even when it holds characters the database refuses", async () => {
    const image = await addImage(a, uniquePng());
    const { ai } = recordingAi(async () => ({
      status: "ok",
      model: "test/describe",
      inputTokens: 1,
      outputTokens: 1,
      // As the adapter hands it over: already cleaned. The adapter's own
      // cleaning is tested with the real adapter just below.
      description: { title: "T", summary: "", itemType: "image", tags: [], extractedText: "<script>alert(1)</script> & more" },
    }));
    await run(ai).result;
    // Markup is stored as the plain text it is.
    expect((await openedContent(image.itemId))!.extracted_text).toBe("<script>alert(1)</script> & more");

    const second = await addImage(a, uniquePng());
    const reply = JSON.stringify({ title: "Ti\u0000tle", summary: "S", itemType: "image", tags: ["a\u0000b"], extractedText: "read\u0000 out \ud83d" });
    await run(adapterReplying(reply).ai).result;
    expect(await itemStatus(second.itemId)).toBe("ready");
    expect(await openedContent(second.itemId)).toMatchObject({ title: "Title", tags: ["ab"], extracted_text: "read out �" });
  });
});

/** The real adapter around a model that answers with fixed text, as a provider would. */
function adapterReplying(reply: string) {
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text" as const, text: reply }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: {
        inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 9, text: 9, reasoning: undefined },
      },
      warnings: [],
    }),
  });
  return { model, ai: createAiAdapter({ describe: { model, id: "test/describe" }, embed: null }) };
}

describe("a saved image when the AI reply is invalid twice", () => {
  it("becomes ready with a plain title and nothing else, and is still found by date", async () => {
    const image = await addImage(a, uniquePng());
    const { ai, model } = adapterReplying("Sure! Here is what I can see in that image.");
    await run(ai).result;

    expect(model.doGenerateCalls.length).toBeGreaterThanOrEqual(2);
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(await openedContent(image.itemId)).toMatchObject({
      title: FALLBACK_IMAGE_TITLE,
      summary: null,
      item_type: "image",
      tags: [],
      extracted_text: null,
      model: "test/describe",
    });
    expect(await getJob(image.jobId)).toMatchObject({ status: "done", attempts: 1, last_error: null });

    // Its owner finds it by date, newest first, through the API.
    const newest = await a.client.from("items").select("id, status, kind").order("created_at", { ascending: false }).limit(1);
    expect(newest.data).toEqual([{ id: image.itemId, status: "ready", kind: "image" }]);
  });

  it("uses the first line of the owner's note as the title when there is one", async () => {
    const image = await addImage(a, uniquePng(), { note: `boarding pass ${"x".repeat(70)}😀\nsecond line` });
    await run(adapterReplying("{}").ai).result;
    const content = await openedContent(image.itemId);
    // Cut at 80 characters without leaving half of the emoji.
    expect(content!.title).toBe(`boarding pass ${"x".repeat(66)}`);
    expect(await itemStatus(image.itemId)).toBe("ready");
  });

  it("gets the plain title when the reply's title is empty once it is cleaned", async () => {
    const image = await addImage(a, uniquePng());
    const reply = JSON.stringify({ title: "\u0000 \u0000", summary: "S", itemType: "image", tags: ["t"], extractedText: "words" });
    await run(adapterReplying(reply).ai).result;
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(await openedContent(image.itemId)).toMatchObject({ title: FALLBACK_IMAGE_TITLE, summary: null, tags: [], extracted_text: null });
  });

  it("gets minimal details when the reply names a type outside the fixed list", async () => {
    const image = await addImage(a, uniquePng());
    const reply = JSON.stringify({ title: "Hacked", summary: "x", itemType: "admin", tags: [], extractedText: "x" });
    await run(adapterReplying(reply).ai).result;
    expect(await openedContent(image.itemId)).toMatchObject({ title: FALLBACK_IMAGE_TITLE, item_type: "image", extracted_text: null });
  });
});

describe("a stored image that declares more pixels than is sent to a model", () => {
  it("fails with a fixed code, is not retried and is never sent to a model", async () => {
    // A whole PNG of a few hundred bytes whose header claims 30 000 by 30 000.
    const small = uniquePng();
    const bytes = new Uint8Array(Buffer.concat([PNG_SAMPLE.subarray(0, 8), pngHeaderChunk(30_000, 30_000), small.subarray(33)]));
    const image = await addImage(a, bytes);
    const { ai, wasSent } = recordingAi();
    const { result, lines } = run(ai);
    expect(await result).toMatchObject({ status: "ok" });

    expect(wasSent(bytes)).toBe(false);
    expect(await getJob(image.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "too_many_pixels", lock_token: null });
    expect(await itemStatus(image.itemId)).toBe("failed");
    expect(await openedContent(image.itemId)).toBeNull();
    expect(finishedLine(lines, image.jobId)).toMatchObject({ outcome: "failed", errorCode: "too_many_pixels", attempt: 1 });
  });
});

describe("a stored file that is not really an image", () => {
  const unique = (bytes: Uint8Array) => new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(`<!-- ${randomUUID()} -->`)]));
  const truncated = () => {
    const png = uniquePng();
    return png.subarray(0, png.length - 9);
  };

  it.each([
    ["an HTML page", () => unique(NOT_IMAGES.html)],
    ["an SVG with script", () => unique(NOT_IMAGES.svg)],
    ["a GIF", () => unique(NOT_IMAGES.gif)],
    ["a PDF", () => unique(NOT_IMAGES.pdf)],
    ["a PNG that was cut off", truncated],
    ["a JPEG that was cut off", () => uniqueJpeg().subarray(0, 400)],
    ["only the first bytes of a PNG", () => unique(makePng().subarray(0, 8))],
  ])("%s labelled image/png fails with a fixed code, is not retried and is never sent to a model", async (_name, make) => {
    const bytes = make();
    const image = await addImage(a, bytes);
    const { ai, wasSent, sent } = recordingAi();
    const { queue, reads } = watchedQueue();
    const { result, lines } = run(ai, { queue });
    expect(await result).toMatchObject({ status: "ok" });

    // It was read (that is how the worker knows), and nothing of it was sent.
    expect(reads).toContain(image.path);
    expect(wasSent(bytes)).toBe(false);
    for (const data of sent.keys()) expect(Buffer.from(data, "base64").includes(Buffer.from(bytes.subarray(0, 64)))).toBe(false);
    expect(await getJob(image.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "not_an_image", lock_token: null });
    expect(await itemStatus(image.itemId)).toBe("failed");
    expect(await openedContent(image.itemId)).toBeNull();
    expect(finishedLine(lines, image.jobId)).toMatchObject({ outcome: "failed", errorCode: "not_an_image", attempt: 1 });
  });

  it("does not stop a real image, a note and a link in the same run", async () => {
    const bad = await addImage(a, unique(NOT_IMAGES.html));
    const good = await addImage(a, uniquePng());
    const theirs = await addImage(b, uniquePng());
    const note = await addNote(a, "a note in the same run");
    const link = await admin.from("items").insert(await sealedItem({ user_id: a.id, kind: "link", source_url: "https://bread.test/loaf" })).select("id").single();
    addedItems.push(link.data!.id);
    const web = createFakeWeb({ "https://bread.test/loaf": { body: "<html><head><title>Loaf</title></head><body><p>Bake it.</p></body></html>" } });

    const everything: EnricherRegistry = { note: enrichNote, link: createLinkEnricher(web.fetchPage), image: enrichImage };
    // Two runs, in case the shared queue held enough to fill the first one's caps.
    await run(fakeAi, { enrichers: everything, globalConcurrency: 20, perUserConcurrency: 20, runConcurrency: 10 }).result;
    await run(fakeAi, { enrichers: everything, globalConcurrency: 20, perUserConcurrency: 20, runConcurrency: 10 }).result;

    expect(await itemStatus(bad.itemId)).toBe("failed");
    expect(await itemStatus(good.itemId)).toBe("ready");
    expect(await itemStatus(theirs.itemId)).toBe("ready");
    expect(await itemStatus(note.itemId)).toBe("ready");
    expect(await itemStatus(link.data!.id)).toBe("ready");
    expect((await openedContent(note.itemId))!.title).toBe("a note in the same run");
    expect(await openedContent(link.data!.id)).toMatchObject({ title: "Loaf Bake it.", extracted_text: "Bake it." });
    expect((await openedContent(good.itemId))!.extracted_text).toMatch(/^Placeholder for the text in this image/);
  });
});

describe("a stored file that won't open with the account's key (USE-140)", () => {
  it.each([
    ["plain bytes stored under the sealed label, round the app (threat 217)", async () => addImage(a, uniquePng(), { plain: true })],
    [
      "copied from another of the account's items",
      async () => {
        const other = await addImage(a, uniquePng(), { skipAi: true });
        const image = await addImage(a, uniquePng());
        expect((await admin.storage.from("items").update(image.path, other.stored, { contentType: SEALED_LABEL })).error).toBeNull();
        return { ...image, bytes: other.bytes };
      },
    ],
  ])("fails for good as unreadable when it is %s, with no model call", async (_name, make) => {
    const image = await make();
    const { ai, wasSent } = recordingAi();
    const { queue, reads } = watchedQueue();
    const { result, lines } = run(ai, { queue });
    expect(await result).toMatchObject({ status: "ok" });
    expect(reads).toContain(image.path);
    expect(wasSent(image.bytes)).toBe(false);
    expect(await getJob(image.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "unreadable", lock_token: null });
    expect(await itemStatus(image.itemId)).toBe("failed");
    expect(await openedContent(image.itemId)).toBeNull();
    expect(finishedLine(lines, image.jobId)).toMatchObject({ outcome: "failed", errorCode: "unreadable", attempt: 1 });
  });
});

describe("a stored file the worker cannot get", () => {
  it("fails at once, with no model call, when the file was deleted before the run", async () => {
    const image = await addImage(a, uniquePng());
    const removed = await admin.storage.from("items").remove([image.path]);
    expect(removed.data).toHaveLength(1);
    const { ai, wasSent } = recordingAi();
    const { queue, reads } = watchedQueue();
    const { result, lines } = run(ai, { queue });
    expect(await result).toMatchObject({ status: "ok" });

    expect(reads).toContain(image.path);
    expect(wasSent(image.bytes)).toBe(false);
    expect(await getJob(image.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "file_missing" });
    expect(await itemStatus(image.itemId)).toBe("failed");
    expect(finishedLine(lines, image.jobId)).toMatchObject({ outcome: "failed", errorCode: "file_missing" });
  });

  it("reads a real file up to the limit it is given and no further", async () => {
    const image = await addImage(a, uniquePng());
    const job = await claimedJob(image, a);
    const queue = createQueue(admin);
    // The queue reads what storage holds: the sealed file, 29 bytes longer.
    expect(await queue.readFile(job, image.path, { maxBytes: image.stored.length - 1 })).toEqual({ status: "too_large" });
    const whole = await queue.readFile(job, image.path, { maxBytes: image.stored.length });
    expect(whole.status).toBe("ok");
    if (whole.status === "ok") expect(Buffer.from(whole.data).equals(image.stored)).toBe(true);
    expect(await queue.readFile(job, `${a.id}/${randomUUID()}.png`, { maxBytes: 100 })).toEqual({ status: "missing" });
  });

  it("fails at once, with no model call, when the file is larger than the limit", async () => {
    const image = await addImage(a, uniquePng());
    const { ai, wasSent } = recordingAi();
    // Storage refuses uploads over 10 MB, so the limit is lowered instead:
    // the real read, cut off below this file's size.
    const { queue } = watchedQueue((real) => ({ readFile: (job, path, options) => real.readFile(job, path, { ...options, maxBytes: path === image.path ? 40 : options.maxBytes }) }));
    await run(ai, { queue }).result;

    expect(wasSent(image.bytes)).toBe(false);
    expect(await getJob(image.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "file_too_large" });
    expect(await itemStatus(image.itemId)).toBe("failed");
  });

  it("is tried again when storage fails, and marked failed after the fifth attempt", async () => {
    const image = await addImage(a, uniquePng());
    const { ai, wasSent } = recordingAi();
    const { queue } = watchedQueue((real) => ({
      readFile: (job, path, options) => (path === image.path ? Promise.reject(new QueueError("read_file")) : real.readFile(job, path, options)),
    }));

    await run(ai, { queue }).result;
    const first = await getJob(image.jobId);
    expect(first).toMatchObject({ status: "queued", attempts: 1, last_error: "file_unreadable" });
    expect(new Date(first.run_after).getTime()).toBeGreaterThan(Date.now() + 10_000);
    expect(await itemStatus(image.itemId)).toBe("pending");

    for (let attempt = 2; attempt <= 5; attempt++) {
      await makeDue(image.jobId);
      await run(ai, { queue }).result;
      expect((await getJob(image.jobId)).attempts).toBe(attempt);
    }
    expect(await getJob(image.jobId)).toMatchObject({ status: "failed", attempts: 5, last_error: "file_unreadable" });
    expect(await itemStatus(image.itemId)).toBe("failed");
    expect(wasSent(image.bytes)).toBe(false);
  });

  it("recovers when storage answers again before the attempts run out", async () => {
    const image = await addImage(a, uniquePng());
    let broken = true;
    const { queue } = watchedQueue((real) => ({
      readFile: (job, path, options) => (broken && path === image.path ? Promise.reject(new QueueError("read_file")) : real.readFile(job, path, options)),
    }));
    await run(fakeAi, { queue }).result;
    expect(await itemStatus(image.itemId)).toBe("pending");
    broken = false;
    await makeDue(image.jobId);
    await run(fakeAi, { queue }).result;
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(await getJob(image.jobId)).toMatchObject({ status: "done", attempts: 2, last_error: null });
  });

  it("is cut off at the job timeout when the read hangs, and tried again later", async () => {
    const image = await addImage(a, uniquePng());
    const { ai, wasSent } = recordingAi();
    const { queue } = watchedQueue((real) => ({
      readFile: (job, path, options) => (path === image.path ? new Promise(() => {}) : real.readFile(job, path, options)),
    }));
    const { result, lines } = run(ai, { queue, jobTimeoutMs: 300 });
    await result;
    expect(finishedLine(lines, image.jobId)).toMatchObject({ outcome: "retry", errorCode: "timeout" });
    expect(await getJob(image.jobId)).toMatchObject({ status: "queued", attempts: 1, last_error: "timeout" });
    expect(wasSent(image.bytes)).toBe(false);
  });
});

describe("an image marked \"don't analyze\"", () => {
  it("at save time: no job exists, and a run reads no file and calls no model for it", async () => {
    const image = await addImage(a, uniquePng(), { skipAi: true });
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect((await admin.from("jobs").select("id").eq("item_id", image.itemId)).data).toEqual([]);

    const { ai, wasSent } = recordingAi();
    const { queue, reads } = watchedQueue();
    await run(ai, { queue }).result;
    // No AI step reads it. (The clean-up lane, not part of these runs, does
    // read and clean it, with no model call: image-cleanup.test.ts, USE-58.)
    expect(reads).not.toContain(image.path);
    expect(wasSent(image.bytes)).toBe(false);
    expect(await openedContent(image.itemId)).toBeNull();
  });

  it("switched on after the save: the file is not read, no model is called, and the job is finished", async () => {
    const image = await addImage(a, uniquePng());
    // The service role stands in for the setting's trigger, the one app path that
    // marks an item after saving: a session cannot update the mark (USE-85).
    const switched = await admin.from("items").update({ skip_ai: true }).eq("id", image.itemId).eq("user_id", a.id).select("id");
    expect(switched.data).toHaveLength(1);
    const usageBefore = await usageTotal(a);

    const { ai, wasSent } = recordingAi();
    const { queue, reads } = watchedQueue();
    await run(ai, { queue }).result;

    expect(reads).not.toContain(image.path);
    expect(wasSent(image.bytes)).toBe(false);
    expect(await openedContent(image.itemId)).toBeNull();
    expect(await vectorsOf(image.itemId)).toEqual([]);
    expect(await getJob(image.jobId)).toMatchObject({ status: "done", attempts: 1, last_error: null });
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(await usageTotal(a)).toEqual(usageBefore);
  });

  /** The real read, then `change` runs before the worker goes on, as if the read took that long. */
  const changedMidRead = (path: string, change: () => Promise<void>) =>
    watchedQueue((real) => ({
      async readFile(job, filePath, options) {
        const file = await real.readFile(job, filePath, options);
        if (filePath === path) await change();
        return file;
      },
    }));

  it("switched on while the file is being read: the image is not sent to a model and no description is stored", async () => {
    const image = await addImage(a, uniquePng());
    const usageBefore = await usageTotal(a);
    const { ai, wasSent } = recordingAi();
    const { queue, reads } = changedMidRead(image.path, async () => {
      // The service role stands in for the setting's trigger, the one app path that
      // marks an item after saving: a session cannot update the mark (USE-85).
      const switched = await admin.from("items").update({ skip_ai: true }).eq("id", image.itemId).eq("user_id", a.id).select("id");
      expect(switched.data).toHaveLength(1);
    });
    await run(ai, { queue }).result;

    // The file really was read, so the switch came after the first check.
    expect(reads).toContain(image.path);
    expect(wasSent(image.bytes)).toBe(false);
    expect(await openedContent(image.itemId)).toBeNull();
    expect(await vectorsOf(image.itemId)).toEqual([]);
    expect(await getJob(image.jobId)).toMatchObject({ status: "done", attempts: 1, last_error: null });
    expect(await itemStatus(image.itemId)).toBe("ready");
    expect(await usageTotal(a)).toEqual(usageBefore);
  });

  it("deleted while the file is being read: the image is not sent to a model", async () => {
    const image = await addImage(a, uniquePng());
    const { ai, wasSent } = recordingAi();
    const { queue, reads } = changedMidRead(image.path, async () => {
      // As the app deletes (USE-45): the file with the owner's session, then the item.
      expect((await a.client.storage.from("items").remove([image.path])).error).toBeNull();
      const deleted = await a.client.rpc("delete_item", { p_item_id: image.itemId });
      expect(deleted.data).toBe("deleted");
    });
    const { result, lines } = run(ai, { queue });
    await result;

    expect(reads).toContain(image.path);
    expect(wasSent(image.bytes)).toBe(false);
    expect(finishedLine(lines, image.jobId)).toMatchObject({ errorCode: "item_missing" });
    expect((await admin.from("item_content").select("item_id").eq("item_id", image.itemId)).data).toEqual([]);
    // The job row went with the item.
    expect((await admin.from("jobs").select("id").eq("id", image.jobId)).data).toEqual([]);
  });

  it("is described when nothing changes mid-read (so the tests above mean something)", async () => {
    const image = await addImage(a, uniquePng());
    const { ai, wasSent } = recordingAi();
    const { queue, reads } = changedMidRead(image.path, async () => {});
    await run(ai, { queue }).result;
    expect(reads).toContain(image.path);
    expect(wasSent(image.bytes)).toBe(true);
    expect(await openedContent(image.itemId)).toMatchObject({ title: "A title", extracted_text: "words in the picture" });
  });
});

describe("one user's image job and another user's file", () => {
  /** A service-key client that records every request it makes to file storage. */
  function spiedClient() {
    const storageRequests: string[] = [];
    const client = createClient(local.url, local.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("/storage/")) storageRequests.push(decodeURIComponent(new URL(url).pathname));
          return realFetch(input, init);
        },
      },
    });
    return { client, storageRequests };
  }

  it("the database refuses an item that points into another user's folder", async () => {
    const theirs = await addImage(b, uniquePng());
    const mine = await addImage(a, uniquePng());
    const moved = await admin.from("items").update({ file_path: theirs.path }).eq("id", mine.itemId).select("id");
    expect(moved.error?.code).toBe("23514");
    const inserted = await admin.from("items").insert({ user_id: a.id, kind: "image", file_path: theirs.path }).select("id");
    expect(inserted.error?.code).toBe("23514");
  });

  it("a job whose item names another user's file is refused before any read, and that file is never asked for", async () => {
    const theirs = await addImage(b, uniquePng());
    const mine = await addImage(a, uniquePng());
    // Bob's own job for his file is finished by hand, so that any read of
    // his file in this run could only come from Alice's job.
    const finished = await admin.from("jobs").update({ status: "done" }).eq("id", theirs.jobId).select("id");
    expect(finished.data).toHaveLength(1);
    const { client, storageRequests } = spiedClient();
    const real = createQueue(client);
    const reads: string[] = [];
    // The database would not store this row, so the worker is handed it by a
    // stand-in: Alice's own item, with Bob's file as its path.
    const queue: Queue = {
      ...real,
      async loadItem(job) {
        const item = await real.loadItem(job);
        return item && item.id === mine.itemId ? { ...item, filePath: theirs.path } : item;
      },
      readFile(job, path, options) {
        reads.push(path);
        return real.readFile(job, path, options);
      },
    };
    const { ai, wasSent } = recordingAi();
    const beforeB = await snapshot(b);
    const { result, lines } = run(ai, { queue });
    await result;

    expect(reads).not.toContain(theirs.path);
    expect(storageRequests.filter((path) => path.includes(theirs.itemId))).toEqual([]);
    expect(wasSent(theirs.bytes)).toBe(false);
    expect(wasSent(mine.bytes)).toBe(false);
    expect(await getJob(mine.jobId)).toMatchObject({ status: "failed", attempts: 1, last_error: "file_outside_folder" });
    expect(await itemStatus(mine.itemId)).toBe("failed");
    expect(await openedContent(mine.itemId)).toBeNull();
    expect(finishedLine(lines, mine.jobId)).toMatchObject({ outcome: "failed", errorCode: "file_outside_folder" });
    // Bob really has rows that could have changed, and none did.
    expect(JSON.parse(beforeB).items).toHaveLength(3);
    expect(await snapshot(b)).toBe(beforeB);
  });

  it.each([
    ["the plain path", (theirs: string) => theirs],
    ["a climb out of the owner's folder", (theirs: string, mine: string) => `${mine.split("/")[0]}/../${theirs}`],
    ["a percent-escaped climb", (theirs: string, mine: string) => `${mine.split("/")[0]}/%2e%2e/${theirs}`],
    ["a leading slash", (theirs: string) => `/${theirs}`],
  ])("the worker's file reader refuses another user's file given as %s, without a request to storage", async (_name, path) => {
    const theirs = await addImage(b, uniquePng());
    const mine = await addImage(a, uniquePng());
    const { client, storageRequests } = spiedClient();
    const queue = createQueue(client);
    const job = await claimedJob(mine, a);

    expect(await queue.readFile(job, path(theirs.path, mine.path), { maxBytes: 1_000_000 })).toEqual({ status: "refused" });
    expect(storageRequests).toEqual([]);

    // The same reader does read the job owner's own file, so the refusal
    // above is the rule and not a reader that reads nothing.
    const own = await queue.readFile(job, mine.path, { maxBytes: 1_000_000 });
    expect(own.status).toBe("ok");
    if (own.status === "ok") expect(Buffer.from(own.data).equals(mine.stored)).toBe(true);
    expect(storageRequests).toEqual([`/storage/v1/object/items/${mine.path}`]);

    // And Bob's job reads Bob's file, not Alice's.
    const theirJob = await claimedJob(theirs, b);
    expect((await queue.readFile(theirJob, theirs.path, { maxBytes: 1_000_000 })).status).toBe("ok");
    expect(await queue.readFile(theirJob, mine.path, { maxBytes: 1_000_000 })).toEqual({ status: "refused" });
  });

  it("processing one user's image leaves every row and file of the other unchanged, and adds usage to the owner only", async () => {
    const mine = await addImage(a, uniquePng());
    const [beforeB, usageA, usageB] = await Promise.all([snapshot(b), usageTotal(a), usageTotal(b)]);
    // The other user really has rows and a file that could be damaged.
    expect(JSON.parse(beforeB).item_content).toHaveLength(1);
    expect(JSON.parse(beforeB).items).toHaveLength(2);
    const fileBefore = Buffer.from(await (await admin.storage.from("items").download(b.filePath)).data!.arrayBuffer());
    const listBefore = (await admin.storage.from("items").list(b.id)).data!.map((file) => file.name).sort();
    expect(listBefore).toHaveLength(1);

    const { queue, reads } = watchedQueue();
    await run(fakeAi, { queue }).result;

    // Positive side first: Alice's image was really processed.
    expect(await itemStatus(mine.itemId)).toBe("ready");
    expect(await openedContent(mine.itemId)).toMatchObject({ user_id: a.id });
    expect(await vectorsOf(mine.itemId)).toEqual([{ user_id: a.id, model: "fake/embed-v2" }]);
    expect(reads).toContain(mine.path);
    expect(reads.filter((path) => path.startsWith(`${b.id}/`))).toEqual([]);

    expect(await snapshot(b)).toBe(beforeB);
    const fileAfter = Buffer.from(await (await admin.storage.from("items").download(b.filePath)).data!.arrayBuffer());
    expect(fileAfter.equals(fileBefore)).toBe(true);
    expect((await admin.storage.from("items").list(b.id)).data!.map((file) => file.name).sort()).toEqual(listBefore);
    const afterA = await usageTotal(a);
    expect(afterA.input).toBeGreaterThan(usageA.input);
    expect(afterA.embedding).toBeGreaterThan(usageA.embedding);
    expect(await usageTotal(b)).toEqual(usageB);
  });

  it("gives each user the text of their own image when both are processed in one run", async () => {
    const [mine, theirs] = [await addImage(a, uniquePng()), await addImage(b, uniquePng())];
    const text = (bytes: Uint8Array) => fakeImageText({ mediaType: "image/png", bytes: bytes.length, fingerprint: fakeFingerprint(bytes) });
    expect(text(mine.bytes)).not.toBe(text(theirs.bytes));

    await run(fakeAi, { runConcurrency: 2 }).result;
    await run(fakeAi, { runConcurrency: 2 }).result;

    expect(await openedContent(mine.itemId)).toMatchObject({ user_id: a.id, extracted_text: text(mine.bytes) });
    expect(await openedContent(theirs.itemId)).toMatchObject({ user_id: b.id, extracted_text: text(theirs.bytes) });

    // Each sees their own through the API, and not the other's.
    const seenByA = await a.client.from("item_content").select("item_id").in("item_id", [mine.itemId, theirs.itemId]);
    expect(seenByA.data).toEqual([{ item_id: mine.itemId }]);
    const seenByB = await b.client.from("item_content").select("item_id").in("item_id", [mine.itemId, theirs.itemId]);
    expect(seenByB.data).toEqual([{ item_id: theirs.itemId }]);
  });
});

describe("worker logs and stored errors for images", () => {
  const consoleSpies = () => [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
  const captured = (lines: string[], spies: ReturnType<typeof consoleSpies>) => {
    const logged = [lines.join("\n"), ...spies.map((spy) => JSON.stringify(spy.mock.calls))].join("\n");
    for (const spy of spies) spy.mockRestore();
    return logged;
  };

  it("never show the file path, the image bytes or the text read out of the image", async () => {
    const [inFile, inText] = [`BYTES-${randomUUID()}`, `TEXT-${randomUUID()}`];
    // A marker inside the bytes that do reach the model: the picture's own tables.
    const bytes = makeJpeg(inFile);
    const image = await addImage(a, bytes, { label: "image/jpeg", note: `NOTE-${inText}` });
    const { ai, wasSent } = recordingAi(async () => ({
      status: "ok",
      model: "test/describe",
      inputTokens: 5,
      outputTokens: 5,
      description: { title: `${inText} title`, summary: `${inText} summary`, itemType: "image", tags: [inText.toLowerCase()], extractedText: `${inText} read out` },
    }));
    const spies = consoleSpies();
    const { result, lines } = run(ai);
    await result;
    const logged = captured(lines, spies);

    expect(finishedLine(lines, image.jobId)).toMatchObject({ source: "worker", jobId: image.jobId, itemId: image.itemId, outcome: "done", attempt: 1 });
    // The item id is an identifier and is logged; the path that contains it is not.
    for (const sentinel of [inFile, inText, inText.toLowerCase(), image.path, a.id, `${image.itemId}.jpg`, base64(bytes).slice(0, 40), base64(bytes).slice(-40)]) {
      expect(logged).not.toContain(sentinel);
    }
    expect(JSON.stringify(await getJob(image.jobId))).not.toMatch(/BYTES-|TEXT-/);

    // The bytes and the text were really in play.
    expect(wasSent(bytes)).toBe(true);
    expect((await openedContent(image.itemId))!.extracted_text).toBe(`${inText} read out`);
  });

  it.each([
    ["the model fails", "ai_error", "retry"],
    ["storage fails", "file_unreadable", "retry"],
    ["the file is not an image", "not_an_image", "failed"],
  ])("never show them when %s, and the stored error is a code", async (_name, code, outcome) => {
    const [inFile, inError] = [`BYTES-${randomUUID()}`, `ERROR-${randomUUID()}`];
    const bytes = code === "not_an_image" ? new Uint8Array(Buffer.from(`<html>${inFile}</html>`)) : makeJpeg(inFile);
    const image = await addImage(a, bytes, { label: "image/jpeg" });
    const { ai } = recordingAi(async (input) => {
      // A provider's error can quote the request.
      throw new Error(`${inError}: could not process ${input.kind === "image" ? base64(input.data) : ""} for ${image.path}`);
    });
    const { queue } = watchedQueue((real) => ({
      readFile: (job, path, options) =>
        code === "file_unreadable" && path === image.path ? Promise.reject(new Error(`${inError} while reading ${path}`)) : real.readFile(job, path, options),
    }));
    const spies = consoleSpies();
    const { result, lines } = run(ai, { queue });
    await result;
    const logged = captured(lines, spies);

    expect(finishedLine(lines, image.jobId)).toMatchObject({ jobId: image.jobId, outcome, errorCode: code });
    for (const sentinel of [inFile, inError, image.path, a.id, `${image.itemId}.jpg`, base64(bytes).slice(0, 40)]) expect(logged).not.toContain(sentinel);
    const job = await getJob(image.jobId);
    expect(job.last_error).toBe(code);
    expect(JSON.stringify(job)).not.toMatch(/BYTES-|ERROR-/);
  });
});
