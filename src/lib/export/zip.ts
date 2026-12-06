// A small zip writer for the export (USE-46). STORE only: images are already
// compressed, and the stored bytes go into the file exactly as they are. The
// CRC-32 is computed chunk by chunk, so a file is never joined into one
// buffer, and the result is a Blob made of the chunks, which the browser may
// keep on disk rather than in memory.
//
// No ZIP64: a part is at most a few hundred megabytes and a few thousand
// entries, far below the format's 4 GB and 65,535-entry limits. Anything at
// or past them is refused with ZipTooLargeError rather than written as a
// broken file.
//
// Entry names are the export's own (fixed names and item ids), never anything
// from saved content, and must look like it: ASCII letters, digits, dots,
// dashes and underscores, at most one folder deep, no leading
// slash, no "." or ".." part, so nothing can climb out of the folder it is
// extracted to (threat 118).

export class ZipTooLargeError extends Error {
  constructor() {
    super("zip too large");
    this.name = "ZipTooLargeError";
  }
}

export class ZipNameError extends Error {
  constructor() {
    super("zip entry name refused");
    this.name = "ZipNameError";
  }
}

const MAX_32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$/;

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (the zip polynomial), carried on from `crc` over `bytes`. Start with 0. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let index = 0; index < bytes.length; index++) c = TABLE[(c ^ bytes[index]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export function isEntryName(name: string): boolean {
  return NAME.test(name) && !name.split("/").some((part) => part === "." || part === "..");
}

/** The time and date fields of a zip entry, in UTC. */
function dosTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107);
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

const UTF8_FLAG = 0x0800;
const VERSION = 20;

/**
 * A file whose CRC-32 and length were worked out while it was read, with its
 * bytes as Blobs: the writer does not read them again, and a Blob held by the
 * browser is not copied when it becomes part of another.
 */
export type StoredEntry = { crc: number; length: number; data: readonly (Blob | Uint8Array<ArrayBuffer>)[] };

export type ZipWriter = {
  /** Add one file, from its chunks in order. */
  add(name: string, chunks: readonly Uint8Array[]): void;
  /** Add one file whose CRC and length are already known. The caller vouches for both. */
  addStored(name: string, file: StoredEntry): void;
  /** Add one text file, from its pieces in order, written as UTF-8. */
  addText(name: string, pieces: readonly string[]): void;
  /** Bytes written so far, the central directory not included. */
  size(): number;
  /** The finished file. The writer cannot be used after this. */
  finish(): Blob;
};

export function createZipWriter(modified: Date): ZipWriter {
  const stamp = dosTime(modified);
  const body: BlobPart[] = [];
  const central: Uint8Array[] = [];
  const names = new Set<string>();
  let offset = 0;
  let finished = false;

  function add(name: string, chunks: readonly Uint8Array[]) {
    let crc = 0;
    let length = 0;
    for (const chunk of chunks) {
      crc = crc32(chunk, crc);
      length += chunk.byteLength;
    }
    addStored(name, { crc, length, data: chunks as Uint8Array<ArrayBuffer>[] });
  }

  function addStored(name: string, file: StoredEntry) {
    if (finished) throw new Error("zip already finished");
    if (!isEntryName(name) || names.has(name)) throw new ZipNameError();
    const { crc, length } = file;
    if (!Number.isSafeInteger(length) || length < 0 || !Number.isInteger(crc) || crc < 0 || crc > MAX_32) throw new ZipTooLargeError();
    const nameBytes = new TextEncoder().encode(name);
    const headerLength = 30 + nameBytes.length;
    // The entry, its header and the directory that will follow must all stay addressable in 32 bits.
    if (names.size + 1 >= MAX_ENTRIES || length >= MAX_32 || offset + headerLength + length >= MAX_32) throw new ZipTooLargeError();

    const local = new Uint8Array(headerLength);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, VERSION, true);
    view.setUint16(6, UTF8_FLAG, true);
    view.setUint16(8, 0, true); // STORE
    view.setUint16(10, stamp.time, true);
    view.setUint16(12, stamp.date, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, length, true);
    view.setUint32(22, length, true);
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const entry = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(entry.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, VERSION, true);
    centralView.setUint16(6, VERSION, true);
    centralView.setUint16(8, UTF8_FLAG, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, stamp.time, true);
    centralView.setUint16(14, stamp.date, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, length, true);
    centralView.setUint32(24, length, true);
    centralView.setUint16(28, nameBytes.length, true);
    // Extra field, comment, disk number, internal and external attributes: all zero.
    centralView.setUint32(42, offset, true);
    entry.set(nameBytes, 46);

    names.add(name);
    body.push(local as Uint8Array<ArrayBuffer>, ...file.data);
    central.push(entry);
    offset += headerLength + length;
  }

  return {
    add,
    addStored,
    addText(name, pieces) {
      const encoder = new TextEncoder();
      add(
        name,
        pieces.map((piece) => encoder.encode(piece)),
      );
    },
    size: () => offset,
    finish() {
      if (finished) throw new Error("zip already finished");
      finished = true;
      const directorySize = central.reduce((sum, entry) => sum + entry.byteLength, 0);
      if (offset + directorySize + 22 >= MAX_32) throw new ZipTooLargeError();
      const end = new Uint8Array(22);
      const view = new DataView(end.buffer);
      view.setUint32(0, 0x06054b50, true);
      view.setUint16(8, central.length, true);
      view.setUint16(10, central.length, true);
      view.setUint32(12, directorySize, true);
      view.setUint32(16, offset, true);
      return new Blob([...body, ...(central as Uint8Array<ArrayBuffer>[]), end], { type: "application/zip" });
    },
  };
}
