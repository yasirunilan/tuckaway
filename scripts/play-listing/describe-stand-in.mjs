// A local stand-in for an AI provider, used only to make the Play listing's
// screenshots (USE-215). It is not provider code: like the fetcher's fake web
// (src/lib/fetcher/testing.ts) it is a stand-in the app talks to, not a
// client of any AI company, and it makes no outbound call. It listens on
// 127.0.0.1 only and answers the app's describe requests, in the shape of an
// OpenAI-compatible chat completion, with the fixed, made-up descriptions in
// items.mjs. Anything else gets an error, so a request it doesn't expect fails
// visibly rather than getting invented words. The one item the pictures show
// still being read gets no answer: its request is held open until the
// stand-in stops.
//
// The app on a local stack reaches it through its own settings:
// AI_DESCRIBE_PROVIDER=openai-compatible and AI_DESCRIBE_BASE_URL. See
// docs/design/play-listing/README.md.

import { createServer } from "node:http";

import { ITEMS } from "./items.mjs";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 20 * 1024 * 1024;

/** The width and height of a PNG, JPEG or WebP picture, or null. */
export function pictureSize(bytes) {
  if (bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG" && bytes.toString("ascii", 12, 16) === "IHDR") {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      // Start of frame: every SOF marker but DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
      }
      at += 2 + bytes.readUInt16BE(at + 2);
    }
    return null;
  }
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") {
      const [b0, b1, b2, b3] = bytes.subarray(21, 25);
      return { width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
    if (chunk === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  }
  return null;
}

/** What the app put in its describe request: a note, a page's address, or a picture's bytes. */
export function itemOf(body) {
  const user = Array.isArray(body?.messages) ? body.messages.find((message) => message?.role === "user") : undefined;
  if (!user) return null;
  const parts = typeof user.content === "string" ? [{ type: "text", text: user.content }] : Array.isArray(user.content) ? user.content : [];
  for (const part of parts) {
    if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
      const match = /^data:image\/[a-z]+;base64,(.+)$/.exec(part.image_url.url);
      if (match) return { source: "image", size: pictureSize(Buffer.from(match[1], "base64")) };
    }
    if (part?.type === "text" && typeof part.text === "string" && part.text.trimStart().startsWith("{")) {
      try {
        const value = JSON.parse(part.text);
        if (typeof value?.note === "string") return { source: "note", note: value.note };
        if (typeof value?.address === "string") return { source: "page", address: value.address };
      } catch {
        // The app's opening and closing sentences: not the item.
      }
    }
  }
  return null;
}

/**
 * What the stand-in does with one request: answers it with the item's
 * made-up description, holds it open (the item the pictures show still being
 * read), or refuses it (anything else, such as an item saved with "Don't
 * analyze"). A picture is told apart by its shape only (G is taller than
 * wide, H wider than tall), because the app may re-encode or shrink it.
 */
export function answerFor(body, items = ITEMS) {
  const item = itemOf(body);
  const found =
    item &&
    items.find((candidate) => {
      if (item.source === "note") return candidate.kind === "note" && candidate.note === item.note;
      if (item.source === "page") return candidate.kind === "link" && candidate.url === item.address;
      if (!item.size || candidate.kind !== "image") return false;
      return item.size.width > item.size.height === candidate.picture.width > candidate.picture.height;
    });
  if (found?.hold) return { action: "hold" };
  if (!found?.description) return { action: "refuse" };
  const extractedText = found.kind === "image" ? found.picture.lines.map((line) => `${line}\n`).join("") : "";
  return { action: "answer", description: { ...found.description, extractedText } };
}

function reply(response, status, value) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

/**
 * Starts the stand-in on `baseUrl`, which must be http://127.0.0.1:<port>/...
 * (port 0 picks a free one). Resolves to its base URL and a way to stop it.
 */
export function startDescribeStandIn(baseUrl, items = ITEMS) {
  const url = new URL(baseUrl);
  if (url.protocol !== "http:" || url.hostname !== HOST) throw new Error(`The stand-in listens on http://${HOST} only, not ${url.origin}.`);
  const prefix = url.pathname.replace(/\/$/, "");
  let answered = 0;
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== `${prefix}/chat/completions`) return reply(response, 404, { error: { message: "The stand-in answers describe requests only." } });
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) request.destroy();
      else chunks.push(chunk);
    });
    request.on("end", () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(response, 400, { error: { message: "The request isn't JSON." } });
      }
      if (body.stream) return reply(response, 400, { error: { message: "The stand-in doesn't stream." } });
      const answer = answerFor(body, items);
      if (answer.action === "refuse") return reply(response, 422, { error: { message: "Not one of the Play listing's made-up items to describe." } });
      if (answer.action === "hold") return;
      const { description } = answer;
      answered += 1;
      reply(response, 200, {
        id: `stand-in-${answered}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: typeof body.model === "string" ? body.model : "stand-in",
        choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(description) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(url.port || 80), HOST, () => {
      const { port } = server.address();
      const close = () =>
        new Promise((done) => {
          server.close(() => done());
          // Ends the held requests too, which close() alone would wait for.
          server.closeAllConnections();
        });
      resolve({ url: `http://${HOST}:${port}${prefix}`, close });
    });
  });
}
