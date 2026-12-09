// Runs in the browser only. A chosen photo is never uploaded as it is: it is
// decoded, drawn at a smaller size and encoded again. The new file holds
// pixels and nothing else, so the camera's location, time and device details
// are gone before anything leaves the device.

import { MAX_FILE_BYTES } from "@/lib/capture/file-size";

/** Long enough for a model to read the text in a screenshot, far below a camera's full size. */
export const MAX_SIDE = 2000;
const QUALITY = 0.85;
// The app's upload route takes at most this (USE-101). A 2000px screenshot is
// far below it; a busy photo rarely passes 1.5 MB. Past it the image is not
// sent, and the page says it can't be made small enough.
const MAX_OUTPUT_BYTES = MAX_FILE_BYTES;
// Decoding takes memory in proportion to the file. Past this it is not a photo.
const MAX_INPUT_BYTES = 50 * 1024 * 1024;

export type ShrunkImage = { blob: Blob; contentType: "image/webp" | "image/jpeg"; width: number; height: number };

/** The size to draw at: the longest side at most `max`, the shape kept, never enlarged. */
export function fitWithin(width: number, height: number, max: number = MAX_SIDE): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

/**
 * Make a chosen file smaller and strip everything but its pixels. Null means
 * the file cannot be used as an image; the original is never a fallback.
 */
export async function shrinkImage(file: Blob): Promise<ShrunkImage | null> {
  if (file.size === 0 || file.size > MAX_INPUT_BYTES) return null;
  let bitmap: ImageBitmap;
  try {
    // Turns the picture the way its orientation tag says, since that tag is
    // dropped with the rest.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  let canvas: HTMLCanvasElement | null = null;
  try {
    const size = fitWithin(bitmap.width, bitmap.height);
    if (!size) return null;
    canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, size.width, size.height);

    // A browser that cannot write WebP answers with a PNG instead of failing.
    let blob = await encode(canvas, "image/webp");
    let contentType: ShrunkImage["contentType"] = "image/webp";
    if (blob?.type !== "image/webp") {
      // JPEG has no transparency, so see-through areas get a white background.
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, size.width, size.height);
      blob = await encode(canvas, "image/jpeg");
      contentType = "image/jpeg";
      if (blob?.type !== "image/jpeg") return null;
    }
    if (blob.size === 0 || blob.size > MAX_OUTPUT_BYTES) return null;
    return { blob, contentType, width: size.width, height: size.height };
  } catch {
    return null;
  } finally {
    bitmap.close();
    // Phones cap the memory all canvases may hold together, and an import
    // calls this hundreds of times. A canvas of no size holds none.
    if (canvas) canvas.width = canvas.height = 0;
  }
}
