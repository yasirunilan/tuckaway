import { z } from "zod";

import type { SignInNotice } from "@/lib/auth/ended-marker";
import { clearAllImportRecords } from "@/lib/import/device-store";
import { markSignedOut } from "@/lib/import/writer";

import { browserCaches } from "./inbox";
import { clearThisDevice, whenCleared } from "./sign-in-settle";
import { keepsShares, SHARE_CACHE, shareState, takeNote, type ShareState } from "./store";

// What the sign-in pages say of the shares this phone keeps to be saved later
// (USE-403, decision 201): how many a sign-out removed, and whether the share
// the person is on the way to is one that waits. Read from this phone alone.
// Nothing is sent, so no server and no website learns it, and nothing that was
// shared is read. No share goes without a word. In the browser only.

/**
 * A sign-out's note: how many kept shares it removed, and why the person was
 * signed out: on this phone, or found ended or stopped from elsewhere, as the
 * marker cookies tell them apart (src/lib/auth/marker-cookies.ts).
 */
const noteSchema = z.object({ count: z.number().int().nonnegative(), why: z.enum(["signed_out", "ended", "stopped"]) });
export type SignOutNote = z.infer<typeof noteSchema>;

/** What the sign-in page has read: the note, if there was one, and what this phone has of the share in its address, if there is one. */
export type SignInNews = { note: SignOutNote | null; share: ShareState | null };
export const NO_NEWS: SignInNews = { note: null, share: null };

/** Reads the store. `none`: there is none on this phone. `unreadable`: the browser has none to give, or refuses it. */
async function read<T>(work: (cache: Cache) => Promise<T>, none: T, unreadable: T): Promise<T> {
  try {
    const storage = browserCaches();
    if (!storage) return unreadable;
    // Looked for first: opening it would make it.
    return (await storage.has(SHARE_CACHE)) ? await work(await storage.open(SHARE_CACHE)) : none;
  } catch {
    return unreadable;
  }
}

/** What this phone has of a share, once the page has cleared it after a sign-out. Never throws. */
export async function shareAhead(id: string): Promise<ShareState> {
  await whenCleared();
  return read<ShareState>((cache) => shareState(cache, id), "gone", "unknown");
}

let taken: Promise<SignOutNote | null> | null = null;

/**
 * The note, as this document found it: a reload finds none, and drawing the
 * page again finds the same.
 *
 * The worker that left it has cleared this device's import records, but it
 * can't mark the time for a tab that was importing meanwhile. So the page does
 * both here, as at any sign-out (threat 106): the time first, so that no tab
 * writes a record back after the clear.
 */
function noteOnce(): Promise<SignOutNote | null> {
  taken ??= read<unknown>(takeNote, null, null).then((stored) => {
    const note = noteSchema.safeParse(stored).data ?? null;
    if (note !== null) {
      markSignedOut(Date.now());
      clearThisDevice(clearAllImportRecords);
    }
    return note;
  });
  return taken;
}

/** Resolves once the page is in view: in a tab nobody looks at, the note would be read and never seen. */
function whenInView(): Promise<void> {
  if (document.visibilityState === "visible") return Promise.resolve();
  return new Promise((resolve) => {
    document.addEventListener("visibilitychange", function changed() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", changed);
      resolve();
    });
  });
}

/**
 * Reads what the sign-in page says, and calls `tell` with it: all of it at
 * once, because its lines show in one frame. With nothing kept it is called
 * first as soon as the phone's store has said so, usually within a few
 * milliseconds, and the page's notice shows then. Never throws.
 */
export async function readSignInNews(shareId: string | null, tell: (news: SignInNews) => void): Promise<void> {
  if (!(await read(keepsShares, false, false))) tell(NO_NEWS);
  await whenInView();
  await whenCleared();
  const [note, share] = await Promise.all([noteOnce(), shareId === null ? null : shareAhead(shareId)]);
  tell({ note, share });
}

/** The notice above "Sign in" that a note asks for: a session found ended, or an account stopped, says so however late the page is opened. */
export function noticeOf(note: SignOutNote | null): SignInNotice {
  return note === null || note.why === "signed_out" ? null : note.why;
}

/**
 * How many shares a sign-out removed, in the words the owner approved, or null
 * when the page says nothing of it: none was removed, or the account was
 * deleted, whose own line says it all. Someone whose account is stopped can't
 * share them again, so they aren't told to.
 */
export function removedText(notice: SignInNotice, note: SignOutNote | null): string | null {
  if (note === null || note.count === 0 || notice === "deleted" || notice === "maybe_deleted") return null;
  const one = note.count === 1;
  const removed = one
    ? "1 share kept on this phone wasn't saved, and was removed when you were signed out."
    : `${note.count} shares kept on this phone weren't saved, and were removed when you were signed out.`;
  if (notice === "stopped" || note.why === "stopped") return removed;
  return `${removed} ${one ? "If you still want it, share it again after you sign in." : "If you still want them, share them again after you sign in."}`;
}
