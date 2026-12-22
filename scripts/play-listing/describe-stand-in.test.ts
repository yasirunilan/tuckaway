import type { Server } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { answerFor, pictureSize, startDescribeStandIn } from "./describe-stand-in.mjs";
import { ITEMS } from "./items.mjs";

// The stand-in that answers the app's describe requests while the Play
// listing's screenshots are made (USE-215). It must answer only the listing's
// made-up items, only on 127.0.0.1, and in the shape the app's
// openai-compatible client reads.

// Keeps each server the stand-in makes, to see the address it is bound to.
const made = vi.hoisted(() => [] as Server[]);
vi.mock("node:http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:http")>();
  const createServer = (...args: unknown[]) => {
    const server = (actual.createServer as (...values: unknown[]) => Server)(...args);
    made.push(server);
    return server;
  };
  return { ...actual, createServer };
});

type ListingItem = { letter: string; kind: string; note?: string; url?: string; description?: Record<string, unknown> };
const item = (letter: string) => ITEMS.find((candidate) => candidate.letter === letter) as ListingItem;

/** A request shaped as the app's openai-compatible client sends one. */
const request = (part: Record<string, unknown>) => ({
  model: "stand-in",
  messages: [
    { role: "system", content: "instructions" },
    { role: "user", content: [{ type: "text", text: "The saved item is…" }, part, { type: "text", text: "Describe it." }] },
  ],
  response_format: { type: "json_object" },
});
const asText = (value: unknown) => ({ type: "text", text: JSON.stringify(value) });

function png(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function jpeg(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
}

function webpExtended(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30);
  bytes.write("RIFF", 0, "ascii");
  bytes.write("WEBP", 8, "ascii");
  bytes.write("VP8X", 12, "ascii");
  bytes.writeUIntLE(width - 1, 24, 3);
  bytes.writeUIntLE(height - 1, 27, 3);
  return bytes;
}

const picture = (bytes: Buffer, type: string) => ({ type: "image_url", image_url: { url: `data:image/${type};base64,${bytes.toString("base64")}` } });

describe("pictureSize", () => {
  it("reads a PNG's, a JPEG's and an extended WebP's size", () => {
    expect(pictureSize(png(1080, 1350))).toEqual({ width: 1080, height: 1350 });
    expect(pictureSize(jpeg(1350, 1080))).toEqual({ width: 1350, height: 1080 });
    expect(pictureSize(webpExtended(800, 600))).toEqual({ width: 800, height: 600 });
  });

  it("reads nothing from bytes that are no picture", () => {
    expect(pictureSize(Buffer.from("not a picture at all, just text"))).toBeNull();
  });
});

describe("answerFor", () => {
  const answered = (description: unknown) => ({ action: "answer", description });

  it("answers a note, a page and each picture with its made-up description", () => {
    expect(answerFor(request(asText({ note: item("E").note })))).toEqual(answered({ ...item("E").description, extractedText: "" }));
    expect(answerFor(request(asText({ address: item("A").url, page: "Example Domain" })))).toEqual(answered({ ...item("A").description, extractedText: "" }));
    expect(answerFor(request(picture(jpeg(864, 1080), "jpeg")))).toEqual(
      answered({ ...item("G").description, extractedText: "Community garden open day.\nSaturday, 10:00 to 16:00.\nFree seedlings.\n" }),
    );
    expect(answerFor(request(picture(webpExtended(1350, 1080), "webp")))).toEqual(
      answered({ ...item("H").description, extractedText: "Example Line\nMorning departures\n08:12\n08:42\n09:12\n" }),
    );
  });

  it("holds the request for the page the pictures show still being read", () => {
    expect(answerFor(request(asText({ address: item("D").url, page: "Example Domain" })))).toEqual({ action: "hold" });
  });

  it("refuses an item that isn't the listing's, or that is saved with \"Don't analyze\"", () => {
    const refused = { action: "refuse" };
    expect(answerFor(request(asText({ note: "Something else" })))).toEqual(refused);
    expect(answerFor(request(asText({ address: "https://example.com/other", page: "" })))).toEqual(refused);
    expect(answerFor(request(asText({ note: item("F").note })))).toEqual(refused);
    expect(answerFor({ messages: [] })).toEqual(refused);
  });
});

describe("startDescribeStandIn", () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
  });

  it("listens on 127.0.0.1 only", () => {
    expect(() => startDescribeStandIn("http://0.0.0.0:0/v1")).toThrow(/127\.0\.0\.1 only/);
    expect(() => startDescribeStandIn("https://127.0.0.1:0/v1")).toThrow(/127\.0\.0\.1 only/);
  });

  it("is bound to 127.0.0.1, not to every address of the computer", async () => {
    const standIn = await startDescribeStandIn("http://127.0.0.1:0/v1");
    stop = standIn.close;
    expect(made.at(-1)?.address()).toMatchObject({ address: "127.0.0.1", family: "IPv4" });
  });

  it("answers a describe request as a chat completion, and refuses anything else", async () => {
    const standIn = await startDescribeStandIn("http://127.0.0.1:0/v1");
    stop = standIn.close;
    expect(standIn.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);

    const post = (path: string, body: unknown) => fetch(`${standIn.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const answered = await post("/chat/completions", request(asText({ note: item("E").note })));
    expect(answered.status).toBe(200);
    const completion = (await answered.json()) as { object: string; choices: { message: { content: string }; finish_reason: string }[] };
    expect(completion.object).toBe("chat.completion");
    expect(completion.choices[0].finish_reason).toBe("stop");
    expect(JSON.parse(completion.choices[0].message.content)).toEqual({ ...item("E").description, extractedText: "" });

    expect((await post("/chat/completions", request(asText({ note: "Something else" })))).status).toBe(422);
    expect((await post("/chat/completions", { ...request(asText({ note: item("E").note })), stream: true })).status).toBe(400);
    expect((await post("/embeddings", { input: "x" })).status).toBe(404);
  });

  it("holds the still-being-read page's request open until it stops", async () => {
    const standIn = await startDescribeStandIn("http://127.0.0.1:0/v1");
    const held = fetch(`${standIn.url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request(asText({ address: item("D").url, page: "Example Domain" }))),
    }).then(
      () => "answered",
      () => "dropped",
    );
    const early = await Promise.race([held, new Promise((resolve) => setTimeout(() => resolve("still held"), 300))]);
    expect(early).toBe("still held");
    await standIn.close();
    expect(await held).toBe("dropped");
  });
});
