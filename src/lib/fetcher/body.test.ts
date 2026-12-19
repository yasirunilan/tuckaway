import { randomBytes, randomFillSync } from "node:crypto";
import { brotliCompressSync, constants, deflateSync, gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { BodyDecodeError, charsetOf, decodeBody, pickEncoding, readBody } from "./body";

const never = new Promise<never>(() => {});
const MAX = 1024 * 1024;

/** A body in fixed-size chunks that counts how many bytes were pulled from it. */
function chunked(bytes: Uint8Array, chunkSize = 1024) {
  const state = { pulled: 0 };
  async function* body() {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, offset + chunkSize);
      state.pulled += chunk.length;
      yield chunk;
    }
  }
  return { body: body(), state };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("pickEncoding", () => {
  it("knows identity, gzip, deflate and br, and nothing else", () => {
    expect(pickEncoding(undefined)).toBe("identity");
    expect(pickEncoding("")).toBe("identity");
    expect(pickEncoding("identity")).toBe("identity");
    expect(pickEncoding(" GZIP ")).toBe("gzip");
    expect(pickEncoding("deflate")).toBe("deflate");
    expect(pickEncoding("br")).toBe("br");
    expect(pickEncoding("zstd")).toBeNull();
    expect(pickEncoding("compress")).toBeNull();
    expect(pickEncoding("gzip, br")).toBeNull();
  });
});

describe("readBody", () => {
  it("reads a plain body whole", async () => {
    const { body } = chunked(Buffer.from("hello world"), 4);
    const result = await readBody({ body, encoding: "identity", halted: never, maxBodyBytes: MAX, maxWireBytes: MAX });
    expect(text(result.bytes)).toBe("hello world");
    expect(result.truncated).toBe(false);
  });

  it.each([
    ["gzip", gzipSync],
    ["deflate", deflateSync],
    ["br", brotliCompressSync],
  ] as const)("reads a %s body", async (encoding, compress) => {
    const original = "compressed text ".repeat(500);
    const { body } = chunked(compress(Buffer.from(original)), 64);
    const result = await readBody({ body, encoding, halted: never, maxBodyBytes: MAX, maxWireBytes: MAX });
    expect(text(result.bytes)).toBe(original);
    expect(result.truncated).toBe(false);
  });

  it("cuts a plain body at the cap and stops reading", async () => {
    const { body, state } = chunked(Buffer.alloc(100_000, "a"), 1000);
    const result = await readBody({ body, encoding: "identity", halted: never, maxBodyBytes: 2500, maxWireBytes: MAX });
    expect(result.bytes.length).toBe(2500);
    expect(result.truncated).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(3000);
  });

  it("does not call a body exactly at the cap truncated", async () => {
    const { body } = chunked(Buffer.alloc(2000, "a"), 1000);
    const result = await readBody({ body, encoding: "identity", halted: never, maxBodyBytes: 2000, maxWireBytes: 2000 });
    expect(result.bytes.length).toBe(2000);
    expect(result.truncated).toBe(false);
  });

  it("cuts a gzip bomb at the cap without reading or expanding the rest", async () => {
    // 64 MiB of zeros is about 64 KiB compressed. Sixteen of them back to
    // back are one valid gzip stream that expands to 1 GiB.
    const member = gzipSync(Buffer.alloc(64 * 1024 * 1024));
    const bomb = Buffer.concat(Array.from({ length: 16 }, () => member));
    const { body, state } = chunked(bomb, 256);
    const before = process.memoryUsage().arrayBuffers;
    const result = await readBody({ body, encoding: "gzip", halted: never, maxBodyBytes: 100_000, maxWireBytes: MAX });
    expect(result.bytes.length).toBe(100_000);
    expect(result.truncated).toBe(true);
    // Only a small part of the compressed stream was consumed...
    expect(state.pulled).toBeLessThan(bomb.length / 4);
    // ...and nothing near the expanded size was ever held.
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
  });

  it("cuts a brotli bomb at the cap, and stops reading there", async () => {
    // At quality 5, 64 MiB of zeros become about 100 bytes in some 40 ms.
    // The default quality takes over a second for the same bomb, which on a
    // busy machine ran this test past its timeout (USE-158). The 256 KiB
    // after them do not compress, so the bomb is long enough to show where
    // the reading stopped. Built in place: 64 MiB let go here could be
    // collected during the read and hide what the reader holds.
    const plain = Buffer.alloc(64 * 1024 * 1024 + 256 * 1024);
    randomFillSync(plain, 64 * 1024 * 1024);
    const bomb = brotliCompressSync(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
    const { body, state } = chunked(bomb, 16);
    const before = process.memoryUsage().arrayBuffers;
    const result = await readBody({ body, encoding: "br", halted: never, maxBodyBytes: 100_000, maxWireBytes: MAX });
    expect(result.bytes.length).toBe(100_000);
    expect(result.truncated).toBe(true);
    // The work done, not the time taken. Nothing near the expanded size was
    // ever held, where expanding the whole bomb holds 64 MiB; and the source
    // was read no further than the decoder's buffer past the cap, about
    // 64 KiB, where decoding the rest, even to throw it away, reads it all.
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
    expect(state.pulled).toBeLessThan(bomb.length / 2);
    // Read last, so the plain text is still held when the memory is: freeing
    // it could not hide what the reader holds.
    expect(Buffer.from(result.bytes).equals(plain.subarray(0, 100_000))).toBe(true);
  });

  it("cuts at the wire cap and keeps what had been decoded", async () => {
    const random = randomBytes(50_000);
    const { body, state } = chunked(gzipSync(random), 500);
    const result = await readBody({ body, encoding: "gzip", halted: never, maxBodyBytes: MAX, maxWireBytes: 5000 });
    expect(result.truncated).toBe(true);
    expect(result.bytes.length).toBeLessThan(random.length);
    expect(state.pulled).toBeLessThanOrEqual(5500);
  });

  it("keeps what was decoded when a compressed stream breaks part-way", async () => {
    const original = randomBytes(200_000);
    const compressed = gzipSync(original);
    const { body } = chunked(compressed.subarray(0, compressed.length - 2000), 512);
    const result = await readBody({ body, encoding: "gzip", halted: never, maxBodyBytes: MAX, maxWireBytes: MAX });
    expect(result.truncated).toBe(true);
    expect(result.bytes.length).toBeGreaterThan(0);
    expect(original.subarray(0, result.bytes.length).equals(result.bytes)).toBe(true);
  });

  it("throws BodyDecodeError when the body is not what the encoding says", async () => {
    const { body } = chunked(Buffer.from("this is not gzip at all"));
    await expect(
      readBody({ body, encoding: "gzip", halted: never, maxBodyBytes: MAX, maxWireBytes: MAX }),
    ).rejects.toBeInstanceOf(BodyDecodeError);
  });

  it.each(["identity", "gzip"] as const)("passes on a failure of the %s source", async (encoding) => {
    const failure = new Error("socket reset");
    async function* body() {
      yield gzipSync(Buffer.from("x".repeat(10_000))).subarray(0, 10);
      throw failure;
    }
    await expect(
      readBody({ body: body(), encoding, halted: never, maxBodyBytes: MAX, maxWireBytes: MAX }),
    ).rejects.toBe(failure);
  });

  it.each(["identity", "gzip"] as const)("stops a stalled %s body when halted", async (encoding) => {
    let stop: (error: Error) => void = () => {};
    const halted = new Promise<never>((_, reject) => {
      stop = reject;
    });
    halted.catch(() => {});
    async function* body() {
      yield gzipSync(Buffer.from("x".repeat(10_000))).subarray(0, 10);
      await never;
    }
    const pending = readBody({ body: body(), encoding, halted, maxBodyBytes: MAX, maxWireBytes: MAX });
    const halt = new Error("halted");
    setTimeout(() => stop(halt), 5);
    await expect(pending).rejects.toBe(halt);
  });
});

describe("charsetOf", () => {
  it("reads the charset parameter", () => {
    expect(charsetOf("text/html; charset=windows-1252")).toBe("windows-1252");
    expect(charsetOf('text/html;charset="Shift_JIS"')).toBe("Shift_JIS");
    expect(charsetOf("text/html")).toBeUndefined();
    expect(charsetOf(undefined)).toBeUndefined();
  });
});

describe("decodeBody", () => {
  // "café" in windows-1252, and "日本語" in Shift_JIS.
  const cafe1252 = [0x63, 0x61, 0x66, 0xe9];
  const nihongoSjis = [0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea];
  const ascii = (value: string) => [...Buffer.from(value, "latin1")];

  it("defaults to UTF-8", () => {
    expect(decodeBody(Buffer.from("café 日本語"), { sniffMeta: true })).toBe("café 日本語");
  });

  it("uses the charset from the header", () => {
    expect(decodeBody(Uint8Array.from(cafe1252), { charset: "windows-1252", sniffMeta: true })).toBe("café");
    expect(decodeBody(Uint8Array.from(nihongoSjis), { charset: "shift_jis", sniffMeta: true })).toBe("日本語");
  });

  it("uses a <meta charset> near the top of the page", () => {
    const page = Uint8Array.from([...ascii('<html><head><meta charset="windows-1252"><title>'), ...cafe1252]);
    expect(decodeBody(page, { sniffMeta: true })).toContain("café");
    const sjis = Uint8Array.from([...ascii("<meta charset=shift_jis><p>"), ...nihongoSjis]);
    expect(decodeBody(sjis, { sniffMeta: true })).toContain("日本語");
  });

  it("uses an http-equiv declaration", () => {
    const page = Uint8Array.from([
      ...ascii('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS"><p>'),
      ...nihongoSjis,
    ]);
    expect(decodeBody(page, { sniffMeta: true })).toContain("日本語");
  });

  it("prefers the header to the page's own declaration", () => {
    const page = Uint8Array.from([...ascii('<meta charset="shift_jis">'), ...cafe1252]);
    expect(decodeBody(page, { charset: "windows-1252", sniffMeta: true })).toContain("café");
  });

  it("does not look for a declaration in plain text", () => {
    const page = Uint8Array.from([...ascii('<meta charset="windows-1252">'), ...Buffer.from("é")]);
    expect(decodeBody(page, { sniffMeta: false })).toContain("é");
  });

  it("ignores a declaration past the first 1024 bytes", () => {
    const page = Uint8Array.from([...ascii(" ".repeat(1024)), ...ascii('<meta charset="windows-1252">'), ...Buffer.from("é")]);
    expect(decodeBody(page, { sniffMeta: true })).toContain("é");
  });

  it("honours a byte-order mark and removes it", () => {
    expect(decodeBody(Uint8Array.from([0xef, 0xbb, 0xbf, ...Buffer.from("hi")]), { sniffMeta: true })).toBe("hi");
    expect(decodeBody(Uint8Array.from([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]), { sniffMeta: true })).toBe("hi");
    expect(decodeBody(Uint8Array.from([0xfe, 0xff, 0x00, 0x68, 0x00, 0x69]), { sniffMeta: true })).toBe("hi");
  });

  it("falls back to UTF-8 for an unknown label or a false UTF-16 claim", () => {
    expect(decodeBody(Buffer.from("café"), { charset: "klingon-8", sniffMeta: true })).toBe("café");
    expect(decodeBody(Buffer.from('<meta charset="utf-16">café'), { sniffMeta: true })).toContain("café");
    expect(decodeBody(Buffer.from('<meta charset="nope">café'), { sniffMeta: true })).toContain("café");
  });

  it("replaces bad bytes instead of throwing", () => {
    expect(decodeBody(Uint8Array.from([0x61, 0xff, 0x62]), { sniffMeta: true })).toBe("a�b");
  });
});
