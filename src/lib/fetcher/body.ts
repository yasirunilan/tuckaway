import type { Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

export type ContentEncoding = "identity" | "gzip" | "deflate" | "br";

/** The body could not be decoded as its Content-Encoding said, and gave no output. */
export class BodyDecodeError extends Error {
  constructor() {
    super("Body could not be decompressed");
    this.name = "BodyDecodeError";
  }
}

/** null means an encoding this fetcher does not read. */
export function pickEncoding(header: string | undefined): ContentEncoding | null {
  const value = (header ?? "").trim().toLowerCase();
  if (value === "" || value === "identity") return "identity";
  if (value === "gzip" || value === "x-gzip") return "gzip";
  if (value === "deflate") return "deflate";
  if (value === "br") return "br";
  return null;
}

/**
 * Yield from `source` until it ends or `halted` rejects. A stalled source
 * cannot be cancelled from outside, so each read is raced instead.
 */
async function* untilHalted(
  source: AsyncIterable<Uint8Array>,
  halted: Promise<never>,
): AsyncGenerator<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), halted]);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // Not awaited: a stalled source may never settle its return().
    Promise.resolve()
      .then(() => iterator.return?.())
      .catch(() => {});
  }
}

function writeChunk(stream: Transform, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    if (stream.destroyed || stream.write(chunk)) return resolve();
    const done = () => {
      stream.off("drain", done);
      stream.off("close", done);
      resolve();
    };
    stream.once("drain", done);
    stream.once("close", done);
  });
}

export type ReadBodyInput = {
  body: AsyncIterable<Uint8Array>;
  encoding: ContentEncoding;
  /** Rejects when the fetch is stopped (deadline or caller). */
  halted: Promise<never>;
  /** Cap on bytes after decompression. */
  maxBodyBytes: number;
  /** Cap on bytes read off the wire. */
  maxWireBytes: number;
};

export type ReadBodyResult = { bytes: Uint8Array; truncated: boolean };

/**
 * Read a response body under both caps. Going over a cap is not an error: the
 * body is cut and `truncated` is set. Throws what the source or `halted`
 * threw, or BodyDecodeError.
 */
export async function readBody(input: ReadBodyInput): Promise<ReadBodyResult> {
  const { maxBodyBytes, maxWireBytes } = input;
  const source = untilHalted(input.body, input.halted);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;

  // Returns false once the cap is reached.
  const keep = (chunk: Uint8Array): boolean => {
    const room = maxBodyBytes - size;
    if (chunk.length > room) {
      chunks.push(chunk.subarray(0, room));
      size += room;
      truncated = true;
      return false;
    }
    chunks.push(chunk);
    size += chunk.length;
    return true;
  };

  if (input.encoding === "identity") {
    let wire = 0;
    for await (const chunk of source) {
      const room = maxWireBytes - wire;
      wire += chunk.length;
      if (chunk.length > room) {
        keep(chunk.subarray(0, room));
        truncated = true;
        break;
      }
      if (!keep(chunk)) break;
    }
    return { bytes: Buffer.concat(chunks, size), truncated };
  }

  const decoder: Transform =
    input.encoding === "gzip"
      ? createGunzip()
      : input.encoding === "deflate"
        ? createInflate()
        : createBrotliDecompress();
  decoder.on("error", () => {});

  let sourceFailure: { error: unknown } | null = null;
  let wireCut = false;
  let wireBytes = 0;

  // Feed the decoder one chunk at a time and wait when it is full. The
  // decoder stops producing when nobody reads its output, so a small
  // compressed bomb cannot expand in memory past the cap.
  void (async () => {
    try {
      let wire = 0;
      for await (const chunk of source) {
        if (decoder.destroyed) return;
        const room = maxWireBytes - wire;
        wire += chunk.length;
        wireBytes = wire;
        if (chunk.length > room) {
          wireCut = true;
          await writeChunk(decoder, chunk.subarray(0, room));
          break;
        }
        await writeChunk(decoder, chunk);
      }
      if (!decoder.destroyed) decoder.end();
    } catch (error) {
      sourceFailure = { error };
      decoder.destroy(new Error("source failed"));
    }
  })();

  // Read with events, not the stream's iterator: on an error the iterator
  // drops output that was decoded but not yet handed over.
  const decodeFailed = await new Promise<boolean>((resolve) => {
    decoder.on("data", (chunk: Uint8Array) => {
      if (!keep(chunk)) {
        decoder.destroy();
        resolve(false);
      }
    });
    decoder.on("end", () => resolve(false));
    decoder.on("error", () => resolve(true));
  });
  decoder.destroy();

  if (decodeFailed) {
    const failure = sourceFailure as { error: unknown } | null;
    if (failure) throw failure.error;
    // No bytes at all is an empty page, whatever encoding the header named.
    if (wireBytes === 0) return { bytes: new Uint8Array(0), truncated: false };
    // A stream that breaks part-way still gave usable text.
    if (size === 0 && !wireCut) throw new BodyDecodeError();
    truncated = true;
  }

  return { bytes: Buffer.concat(chunks, size), truncated: truncated || wireCut };
}

function knownLabel(label: string | undefined): string | null {
  if (!label) return null;
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return null;
  }
}

function bomLabel(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

const META_CHARSET = /<meta[^>]{0,512}?charset\s*=\s*["']?\s*([a-z0-9_.:-]+)/i;

function metaLabel(bytes: Uint8Array): string | null {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const label = knownLabel(META_CHARSET.exec(head)?.[1]);
  // A tag that could be read as ASCII cannot be in UTF-16, whatever it says.
  if (label === null || label.startsWith("utf-16")) return null;
  return label;
}

/** The charset parameter of a Content-Type header, if any. */
export function charsetOf(contentType: string | undefined): string | undefined {
  return /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? "")?.[1];
}

/**
 * Bytes to text. First match wins: the header's charset, a byte-order mark,
 * a <meta> declaration near the top (HTML only), then UTF-8. Bad bytes become
 * U+FFFD rather than an error.
 */
export function decodeBody(
  bytes: Uint8Array,
  options: { charset?: string; sniffMeta: boolean },
): string {
  const label =
    knownLabel(options.charset) ??
    bomLabel(bytes) ??
    (options.sniffMeta ? metaLabel(bytes) : null) ??
    "utf-8";
  return new TextDecoder(label).decode(bytes);
}
