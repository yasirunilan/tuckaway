import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { sniffImage } from "@/lib/images/sniff";
import { crc32, createZipWriter, isEntryName, ZipNameError, ZipTooLargeError } from "./zip";

// The zip is read back by an independent reader, Info-ZIP's `unzip`, which
// checks every entry's CRC and size against the bytes.

const folder = mkdtempSync(path.join(tmpdir(), "export-zip-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

async function written(blob: Blob, name: string): Promise<string> {
  const file = path.join(folder, name);
  writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
  return file;
}

const unzip = (...args: string[]) => execFileSync("unzip", args, { encoding: "buffer" });

describe("the zip writer", () => {
  it("computes the zip CRC-32, the same in one piece or in chunks", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
    expect(crc32(bytes.subarray(4), crc32(bytes.subarray(0, 4)))).toBe(0xcbf43926);
  });

  it("writes a file an independent reader opens, with every byte as given", async () => {
    const zip = createZipWriter(new Date("2026-12-06T10:20:30Z"));
    const text = Array.from({ length: 500 }, (_, n) => `line ${n} ✓\n`);
    zip.addText("items.json", text);
    const image = new Uint8Array(70_000).map((_, n) => (n * 31) % 256);
    // Chunks of uneven sizes, as a download arrives.
    zip.add("images/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b.png", [image.subarray(0, 7), image.subarray(7, 40_000), image.subarray(40_000)]);
    // A file whose CRC was worked out while it was read, held as a Blob.
    const stored = new TextEncoder().encode("held as a blob");
    zip.addStored("images/aaaaaaaa-5d4a-4b6f-9a7e-0c1d2e3f4a5b.bin", { crc: crc32(stored), length: stored.length, data: [new Blob([stored])] });
    zip.addText("empty.txt", []);
    const file = await written(zip.finish(), "round.zip");

    expect(unzip("-tq", file).toString()).toMatch(/No errors detected/);
    expect(unzip("-p", file, "items.json").toString()).toBe(text.join(""));
    expect(Buffer.compare(unzip("-p", file, "images/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b.png"), Buffer.from(image))).toBe(0);
    expect(unzip("-p", file, "images/aaaaaaaa-5d4a-4b6f-9a7e-0c1d2e3f4a5b.bin").toString()).toBe("held as a blob");
    expect(unzip("-Z1", file).toString().trim().split("\n")).toEqual(["items.json", "images/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b.png", "images/aaaaaaaa-5d4a-4b6f-9a7e-0c1d2e3f4a5b.bin", "empty.txt"]);
  });

  it("is noticed by the reader when a stored CRC is wrong", async () => {
    const zip = createZipWriter(new Date());
    const bytes = new TextEncoder().encode("abc");
    zip.addStored("a.txt", { crc: crc32(bytes) ^ 1, length: 3, data: [bytes] });
    const file = await written(zip.finish(), "bad.zip");
    expect(() => unzip("-tq", file)).toThrow();
  });

  it("refuses names that could climb out of the folder, or come from saved content", () => {
    for (const name of ["../x", "/etc/x", "images/../../x", "a/./b", "a\\b", "a b.txt", "", "a//b", "images/x/y/z"]) {
      expect(isEntryName(name), name).toBe(false);
    }
    expect(isEntryName("images/3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b.webp")).toBe(true);
    const zip = createZipWriter(new Date());
    expect(() => zip.addText("../evil", ["x"])).toThrow(ZipNameError);
    zip.addText("a.txt", ["x"]);
    expect(() => zip.addText("a.txt", ["x"])).toThrow(ZipNameError);
  });

  it("refuses an entry or a file past what the format can hold without ZIP64", () => {
    const zip = createZipWriter(new Date());
    expect(() => zip.addStored("big.bin", { crc: 0, length: 0xffffffff, data: [] })).toThrow(ZipTooLargeError);
    zip.addStored("a.bin", { crc: 0, length: 0xffff_0000, data: [] });
    expect(() => zip.addStored("b.bin", { crc: 0, length: 0x10000, data: [] })).toThrow(ZipTooLargeError);
  });
});

describe("the type of an exported image", () => {
  it("comes from the file's first bytes, and anything else is .bin", () => {
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ extension: "jpg", type: "image/jpeg" });
    expect(sniffImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toEqual({ extension: "png", type: "image/png" });
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toEqual({ extension: "webp", type: "image/webp" });
    // A stored "image" that is really HTML, a truncated signature, nothing at all (threat 18).
    for (const bytes of [new TextEncoder().encode("<html><script>"), Uint8Array.from([0x89, 0x50]), new Uint8Array(0), new TextEncoder().encode("RIFF\0\0\0\0WAVE")]) {
      expect(sniffImage(bytes)).toEqual({ extension: "bin", type: "application/octet-stream" });
    }
  });
});
