import { checkImage } from "@/lib/worker/enrichers/image-bytes";

import type { ShrunkImage } from "./shrink";

// A picture made ready to upload, from the share page or the import. Runs in
// the browser.

// The most shrinkImage will try to decode.
const MAX_DECODE_BYTES = 50 * 1024 * 1024;

export type PreparedImage = { ok: true; image: ShrunkImage } | { ok: false; cause: "too_large" | "unsupported_type" };

/**
 * The picture made ready to upload, or why it cannot be. Its own bytes are
 * checked first: a file that is not really a JPEG, PNG or WebP gets "Wrong
 * type", and one that declares more pixels than any picture Tuckaway keeps
 * (`IMAGE_LIMITS`, the worker's) gets "Too large" without the device trying
 * to decode it. A picture the device still cannot redraw is "Too large", the
 * design's state for a file that cannot be decoded because of its size. The
 * original is never a fallback.
 *
 * The file is read once for the check, and the buffer is not kept: it goes
 * out of reach when the check returns, before the decode starts.
 */
export async function prepareImage(file: Blob, shrink: (file: Blob) => Promise<ShrunkImage | null>): Promise<PreparedImage> {
  if (file.size > MAX_DECODE_BYTES) return { ok: false, cause: "too_large" };
  const check = checkImage(new Uint8Array(await file.arrayBuffer()));
  if (check.status === "not_an_image") return { ok: false, cause: "unsupported_type" };
  if (check.status === "too_many_pixels") return { ok: false, cause: "too_large" };
  const image = await shrink(file);
  return image ? { ok: true, image } : { ok: false, cause: "too_large" };
}
