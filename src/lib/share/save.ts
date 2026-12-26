import type { LimitRefusal } from "@/lib/limits/limits";
import { saveImage, saveText, type BusyRefusal, type Fetcher, type Saved, type SaveOutcome, type SlowRefusal } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import type { Interpretation } from "./interpret";

// One save of a share, as the share page makes it. Kept apart from the page
// so that what is sent can be tested: the share's id is the item id, so a
// retry repeats the same save, and no `skipAi` is sent, so the server applies
// the owner's setting (USE-25). The picture is made ready by `prepareImage`
// in src/lib/save/prepare.ts, which the import uses too.

export type Saveable = Extract<Interpretation, { kind: "link" | "note" | "image" }>;

export type ShareSaveResult =
  | Saved
  | { outcome: Exclude<SaveOutcome, "saved"> }
  | LimitRefusal
  | SlowRefusal
  | BusyRefusal
  | { outcome: "unusable_image"; cause: "too_large" | "unsupported_type" };

export type ShareSaveInput = {
  what: Saveable;
  id: string;
  /** The account the page was drawn for, named in every request. */
  owner: string;
  fetcher: Fetcher;
  /** The picture made ready, or why it cannot be. Called only for an image. */
  image(): Promise<PreparedImage>;
};

/** `skipAi` once saved: whether the server stored the item as "don't analyze", from its reply; null when the reply did not say. */
export async function saveShare({ what, id, owner, fetcher, image }: ShareSaveInput): Promise<ShareSaveResult> {
  if (what.kind === "image") {
    const prepared = await image();
    if (!prepared.ok) return { outcome: "unusable_image", cause: prepared.cause };
    const { blob, contentType, small } = prepared.image;
    return saveImage(fetcher, { id, blob, contentType, note: "", small }, owner);
  }
  // A share's page is often left at once, for the app the share came from:
  // keepalive lets the save finish if the page closes first (USE-172). An
  // upload never goes with it.
  return saveText(fetcher, what.kind === "link" ? { kind: "link", id, url: what.url } : { kind: "note", id, note: what.note }, owner, { keepalive: true });
}
