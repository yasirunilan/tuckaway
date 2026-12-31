import type { LimitRefusal } from "@/lib/limits/limits";
import { saveImage, saveText, type BusyRefusal, type Fetcher, type Saved, type SaveOutcome, type SlowRefusal } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import type { Interpretation } from "./interpret";

// One save of a share, as the share page makes it, and the share worker for
// one that was kept (./worker/send.ts, USE-404). Kept apart from both so that
// what is sent can be tested: the share's id is the item id, so a
// retry repeats the same save, and no `skipAi` is sent, so the server applies
// the owner's setting (USE-25). The picture is made ready by `prepareImage`
// in src/lib/save/prepare.ts, which the import uses too.
//
// A link's shared title (USE-209) is sent only with a share that was saved
// without asking (`mayAutoSave`, decision 187): a share the page asks about
// may have been sent by a form on another website, and the person saving it
// sees only its address, so it is saved without the title.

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
  /** Whether a link's shared title is sent: the share was saved without asking. The same on every try. */
  withTitle: boolean;
  fetcher: Fetcher;
  /** The picture made ready, or why it cannot be. Called only for an image. */
  image(): Promise<PreparedImage>;
  /** False for the share worker, which outlives the page anyway. */
  keepalive?: boolean;
};

/**
 * Gives on only Tuckaway's own answers to the save of a link or a note
 * (USE-404). Something in front of it can answer in its place: the hosting
 * while it turns requests away, or a network's filter, also with a page of its
 * own and a 200. Read as Tuckaway's, that would end a share it never saw, or
 * call it saved. Every refusal of the save's address has `error` as text, and
 * a save that worked says `saved`. Anything else counts as no answer, so the
 * same save can be sent again. An error of the server (5xx) ends no share,
 * whoever sent it.
 */
function onlyOwnAnswers(fetcher: Fetcher): Fetcher {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status >= 500) return response;
    // Read from a copy: the save's client reads the body too.
    const body = (await response.clone().json().catch(() => null)) as { status?: unknown; error?: unknown } | null;
    if (response.status < 400 ? body?.status === "saved" : typeof body?.error === "string") return response;
    // Not a TypeError: after one, the save's client sends the same save again at once.
    throw new Error("The answer isn't Tuckaway's own");
  };
}

/** `skipAi` once saved: whether the server stored the item as "don't analyze", from its reply; null when the reply did not say. */
export async function saveShare({ what, id, owner, withTitle, fetcher, image, keepalive = true }: ShareSaveInput): Promise<ShareSaveResult> {
  if (what.kind === "image") {
    const prepared = await image();
    if (!prepared.ok) return { outcome: "unusable_image", cause: prepared.cause };
    const { blob, contentType, small } = prepared.image;
    return saveImage(fetcher, { id, blob, contentType, note: "", small }, owner);
  }
  // A share's page is often left at once, for the app the share came from:
  // keepalive lets the save finish if the page closes first (USE-172). An
  // upload never goes with it.
  const own = onlyOwnAnswers(fetcher);
  if (what.kind === "note") return saveText(own, { kind: "note", id, note: what.note }, owner, { keepalive });
  const sharedTitle = withTitle ? what.sharedTitle : null;
  return saveText(own, { kind: "link", id, url: what.url, ...(sharedTitle !== null ? { sharedTitle } : {}) }, owner, { keepalive });
}
