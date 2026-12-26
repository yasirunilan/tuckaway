// Runs in the browser only. A chosen photo is never uploaded as it is: it is
// decoded, drawn at a smaller size and encoded again. The new file holds
// pixels and nothing else, so the camera's location, time and device details
// are gone before anything leaves the device.
//
// The same decode also gives the picture's small copy, which the home list
// and search show (USE-115, decision 164): at most 400 pixels on its longest
// side and 60 KiB, with nothing but pixels either. A picture saved without
// one gets it from its item page (`smallCopyOfShown`), drawn from the picture
// that page shows.

import { MAX_FILE_BYTES } from "@/lib/capture/file-size";
import { SMALL_IMAGE_MAX_BYTES, SMALL_IMAGE_MAX_SIDE } from "@/lib/images/small-size";

/** Long enough for a model to read the text in a screenshot, far below a camera's full size. */
export const MAX_SIDE = 2000;
const QUALITY = 0.85;
// The app's upload route takes at most this (USE-101). A 2000px screenshot is
// far below it; a busy photo rarely passes 1.5 MB. Past it the image is not
// sent, and the page says it can't be made small enough.
const MAX_OUTPUT_BYTES = MAX_FILE_BYTES;
// Decoding takes memory in proportion to the file. Past this it is not a photo.
const MAX_INPUT_BYTES = 50 * 1024 * 1024;

/**
 * The qualities a small copy is tried at, in turn, until it fits in 60 KiB.
 * A 400-pixel screenshot or photo is usually 15 to 40 KB at the first.
 */
export const SMALL_QUALITIES = [0.75, 0.6, 0.45] as const;

type ImageType = "image/webp" | "image/jpeg";

/** A picture's small copy, ready to send to `/api/items/<id>/small-image`. */
export type SmallCopy = { blob: Blob; contentType: ImageType };

/** `small`: the small copy drawn from the same decode, or null when it could not be made (USE-115). */
export type ShrunkImage = { blob: Blob; contentType: ImageType; width: number; height: number; small: SmallCopy | null };

/** What drawing needs of a canvas. Tests give their own. */
export type Canvas = Pick<HTMLCanvasElement, "width" | "height" | "getContext" | "toBlob">;

const newCanvas = (): Canvas => document.createElement("canvas");

/** The size to draw at: the longest side at most `max`, the shape kept, never enlarged. */
export function fitWithin(width: number, height: number, max: number = MAX_SIDE): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function encode(canvas: Canvas, type: ImageType, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * The drawn canvas as WebP, or as JPEG on a white background where the
 * browser can't write WebP: at each quality in turn, the first that comes to
 * at most `maxBytes`. Null when none does, or the browser gives neither type.
 */
async function encodeWithin(canvas: Canvas, context: CanvasRenderingContext2D, qualities: readonly number[], maxBytes: number): Promise<{ blob: Blob; contentType: ImageType } | null> {
  let contentType: ImageType = "image/webp";
  for (const quality of qualities) {
    let blob = await encode(canvas, contentType, quality);
    // A browser that cannot write WebP answers with a PNG instead of failing.
    if (contentType === "image/webp" && blob?.type !== "image/webp") {
      // JPEG has no transparency, so see-through areas get a white background.
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      contentType = "image/jpeg";
      blob = await encode(canvas, contentType, quality);
    }
    if (blob?.type !== contentType || blob.size === 0) return null;
    if (blob.size <= maxBytes) return { blob, contentType };
  }
  return null;
}

/**
 * Draw `source` at `size` on a canvas of its own, encode it, and free the
 * canvas: phones cap the memory all canvases may hold together, and an
 * import calls this hundreds of times. A canvas of no size holds none.
 */
async function drawAndEncode(
  source: CanvasImageSource,
  size: { width: number; height: number },
  qualities: readonly number[],
  maxBytes: number,
  makeCanvas: () => Canvas,
): Promise<{ blob: Blob; contentType: ImageType } | null> {
  let canvas: Canvas | null = null;
  try {
    canvas = makeCanvas();
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(source, 0, 0, size.width, size.height);
    return await encodeWithin(canvas, context, qualities, maxBytes);
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
  }
}

/**
 * The small copy of a decoded picture `width` by `height` pixels: at most 400
 * pixels on its longest side, never enlarged, and at most 60 KiB. Null when
 * it can't be made or won't fit. Never throws.
 */
export async function drawSmallCopy(source: CanvasImageSource, width: number, height: number, makeCanvas: () => Canvas = newCanvas): Promise<SmallCopy | null> {
  try {
    const size = fitWithin(width, height, SMALL_IMAGE_MAX_SIDE);
    return size ? await drawAndEncode(source, size, SMALL_QUALITIES, SMALL_IMAGE_MAX_BYTES, makeCanvas) : null;
  } catch {
    return null;
  }
}

/**
 * Make a chosen file smaller and strip everything but its pixels. Null means
 * the file cannot be used as an image; the original is never a fallback. A
 * small copy that can't be made leaves `small` null and the rest unchanged.
 */
export async function shrinkImage(file: Blob, makeCanvas: () => Canvas = newCanvas): Promise<ShrunkImage | null> {
  if (file.size === 0 || file.size > MAX_INPUT_BYTES) return null;
  let bitmap: ImageBitmap;
  try {
    // Turns the picture the way its orientation tag says, since that tag is
    // dropped with the rest.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height);
    if (!size) return null;
    const encoded = await drawAndEncode(bitmap, size, [QUALITY], MAX_OUTPUT_BYTES, makeCanvas);
    if (!encoded) return null;
    // From the full decode, not the copy above, so it is as sharp as it can be.
    const small = await drawSmallCopy(bitmap, bitmap.width, bitmap.height, makeCanvas);
    return { ...encoded, width: size.width, height: size.height, small };
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}

/**
 * The small copy of the picture an item page shows (USE-115), drawn from the
 * `<img>` itself once it is decoded, so nothing is fetched again. The
 * orientation is applied as the page shows it. Null when it can't be made.
 * Never throws.
 */
export async function smallCopyOfShown(image: HTMLImageElement, makeCanvas: () => Canvas = newCanvas): Promise<SmallCopy | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    await image.decode();
    bitmap = await createImageBitmap(image, { imageOrientation: "from-image" });
    return await drawSmallCopy(bitmap, bitmap.width, bitmap.height, makeCanvas);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}
