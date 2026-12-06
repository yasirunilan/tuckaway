import { isInOwnFolder } from "@/lib/storage-path";

import { EXPORT_PART_BYTES } from "./limits";

// What the export will hold and how it is cut into parts, before anything is
// downloaded. Pure: the server reads the rows and the storage listing, and
// this decides. Images go into parts oldest first; part 1 also holds the
// items and bookmarks files, which are written in the browser.

export type PlanItem = { id: string; kind: "link" | "image" | "note"; filePath: string | null };
/** One file of the owner's storage folder: its whole path and the size storage recorded. */
export type StoredFile = { path: string; bytes: number };

export type PlanImage = { id: string; bytes: number };
/** One part: its image bytes, and its images in order with the size storage recorded for each. */
export type PlanPart = { number: number; bytes: number; images: PlanImage[] };

export type PackedPlan = {
  items: number;
  /** Images whose file is in storage, so they will be in a part. */
  images: number;
  /** Image items whose file storage does not have (threat 114's half-finished case). */
  missingIds: string[];
  /** Image bytes in all parts. */
  bytes: number;
  parts: PlanPart[];
};

/**
 * Cut images into parts of at most `partBytes`, in the order given. An image
 * larger than a part goes in a part of its own rather than being left out.
 * There is always at least one part: part 1 holds the items even when there
 * are no images.
 */
export function packParts(images: readonly PlanImage[], partBytes: number = EXPORT_PART_BYTES): PlanPart[] {
  const parts: PlanPart[] = [{ number: 1, bytes: 0, images: [] }];
  for (const image of images) {
    let part = parts[parts.length - 1];
    if (part.images.length > 0 && part.bytes + image.bytes > partBytes) {
      part = { number: parts.length + 1, bytes: 0, images: [] };
      parts.push(part);
    }
    part.images.push({ id: image.id, bytes: image.bytes });
    part.bytes += image.bytes;
  }
  return parts;
}

/**
 * Match the owner's image items, oldest first, to the files in their folder.
 * A file that belongs to no item is ignored (threat 46). A recorded path
 * outside the owner's folder is treated as missing, never looked up.
 */
export function buildPlan(userId: string, items: readonly PlanItem[], files: readonly StoredFile[], partBytes: number = EXPORT_PART_BYTES): PackedPlan {
  const sizes = new Map<string, number>();
  for (const file of files) {
    if (isInOwnFolder(userId, file.path) && Number.isSafeInteger(file.bytes) && file.bytes >= 0) sizes.set(file.path, file.bytes);
  }
  const images: PlanImage[] = [];
  const missingIds: string[] = [];
  for (const item of items) {
    if (item.kind !== "image") continue;
    const bytes = item.filePath && isInOwnFolder(userId, item.filePath) ? sizes.get(item.filePath) : undefined;
    if (bytes === undefined) missingIds.push(item.id);
    else images.push({ id: item.id, bytes });
  }
  const parts = packParts(images, partBytes);
  return { items: items.length, images: images.length, missingIds, bytes: parts.reduce((sum, part) => sum + part.bytes, 0), parts };
}
