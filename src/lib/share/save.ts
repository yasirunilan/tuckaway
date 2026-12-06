import { saveImage, saveText, type Fetcher, type SaveOutcome } from "@/lib/save/client";
import type { ShrunkImage } from "@/lib/save/shrink";
import { checkImage } from "@/lib/worker/enrichers/image-bytes";

import type { Interpretation } from "./interpret";
import { skipAiOfReply } from "./saved";

// One save of a share, as the share page makes it. Kept apart from the page
// so that what is sent can be tested: the share's id is the item id, so a
// retry repeats the same save, and no `skipAi` is sent, so the server applies
// the owner's setting (USE-25).

export type Saveable = Extract<Interpretation, { kind: "link" | "note" | "image" }>;

const CAPTURE_PATH = "/api/capture";
// The most shrinkImage will try to decode.
const MAX_DECODE_BYTES = 50 * 1024 * 1024;

export type PreparedImage = { ok: true; image: ShrunkImage } | { ok: false; cause: "too_large" | "unsupported_type" };

/**
 * The shared picture made ready to upload, or why it cannot be. Its own bytes
 * are checked first: a file that is not really a JPEG, PNG or WebP gets
 * "Wrong type", and one that declares more pixels than any picture Tuckaway
 * keeps (`IMAGE_LIMITS`, the worker's) gets "Too large" without the phone
 * trying to decode it. A picture the phone still cannot redraw is "Too
 * large", the design's state for a file that cannot be decoded because of its
 * size. The original is never a fallback.
 */
export async function prepareImage(file: Blob, shrink: (file: Blob) => Promise<ShrunkImage | null>): Promise<PreparedImage> {
  if (file.size > MAX_DECODE_BYTES) return { ok: false, cause: "too_large" };
  const check = checkImage(new Uint8Array(await file.arrayBuffer()));
  if (check.status === "not_an_image") return { ok: false, cause: "unsupported_type" };
  if (check.status === "too_many_pixels") return { ok: false, cause: "too_large" };
  const image = await shrink(file);
  return image ? { ok: true, image } : { ok: false, cause: "too_large" };
}

export type ShareSaveResult =
  | { outcome: "saved"; skipAi: boolean | null }
  | { outcome: Exclude<SaveOutcome, "saved"> }
  | { outcome: "unusable_image"; cause: "too_large" | "unsupported_type" };

export type ShareSaveInput = {
  what: Saveable;
  id: string;
  /** The account the page was drawn for, named in every request. */
  owner: string;
  fetcher: Fetcher;
  storageBase: string;
  /** The picture made ready, or why it cannot be. Called only for an image. */
  image(): Promise<PreparedImage>;
};

export async function saveShare({ what, id, owner, fetcher, storageBase, image }: ShareSaveInput): Promise<ShareSaveResult> {
  // Only the reply to the last step is read here, for whether the item will be analyzed.
  let confirmed: unknown = null;
  const watching: Fetcher = async (input, init) => {
    const response = await fetcher(input, init);
    if (input === CAPTURE_PATH && (response.status === 200 || response.status === 201)) confirmed = await response.clone().json().catch(() => null);
    return response;
  };

  let outcome: SaveOutcome;
  if (what.kind === "image") {
    const prepared = await image();
    if (!prepared.ok) return { outcome: "unusable_image", cause: prepared.cause };
    const { blob, contentType } = prepared.image;
    outcome = await saveImage(watching, { id, blob, contentType, note: "" }, storageBase, owner);
  } else {
    outcome = await saveText(watching, what.kind === "link" ? { kind: "link", id, url: what.url } : { kind: "note", id, note: what.note }, owner);
  }
  return outcome === "saved" ? { outcome, skipAi: skipAiOfReply(confirmed) } : { outcome };
}
