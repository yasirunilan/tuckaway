import { arrivedByRedirect } from "../arrival";
import { mayAutoSave } from "../auto-save";
import { platformOf } from "../install";
import { interpretShare } from "../interpret";
import type { Facts, ShareAnswer } from "../messages";
import { describeShare, keptShares, MAX_KEPT, mayBeTidied, readShare, rememberedAccount, shareNow, type ShareNow, type StoredShare } from "../store";
import type { WorkerContext } from "./context";
import type { WorkerScope } from "./scope";

// Which shares the worker keeps to be saved later (USE-404, decision 201).
// Only one that Tuckaway would have saved without asking (decision 187,
// ../auto-save.ts), so another website can never have one kept (threats 98
// and 194). That is decided once, when a page first shows the share: here,
// with the share page's own rule, when the worker drew that page, or by the
// share page, which writes its answer down. The account is the one the phone
// remembered when the share arrived, never one a page names.

/** Background Sync's name for "shares wait". */
export const SYNC_TAG = "tuckaway-shares";
/**
 * A second name, whose event sends nothing and ends a second after the first's
 * (./index.ts). With the first alone, Chrome on Android set no wake-up for a
 * share made offline after an earlier one had been saved in the background: it
 * clears its note of the last wake-up only if it planned another while an
 * event ran, and a second event that is still going makes it do that.
 *
 * It has to sort after the first: Chrome hands out an app's events by name.
 */
export const SYNC_END_TAG = "tuckaway-shares-end";

/** Has the browser start the worker for what waits, once the phone is online. Fails only if it won't: the second name is no reason to keep nothing. */
export async function askBrowser(sync: NonNullable<WorkerScope["registration"]["sync"]>): Promise<void> {
  // The browser takes this only while a page of the app is open, as one is whenever this is asked.
  await sync.register(SYNC_TAG);
  void sync.register(SYNC_END_TAG).catch(() => {});
}

/** Keeps one share that Tuckaway would have saved without asking. In a turn (./queue.ts). */
async function keepShare({ scope }: WorkerContext, cache: Cache, share: StoredShare): Promise<ShareAnswer> {
  const account = await rememberedAccount(cache);
  // Only while the account it was shared for is still the one signed in here.
  if (account === null || share.account !== account) return "not_kept";
  const what = interpretShare({ ...share, hasFile: share.fileType !== null });
  // A picture is not kept yet: it would have to be made smaller here first.
  if (what.kind !== "link" && what.kind !== "note") return "not_kept";
  const { sync } = scope.registration;
  if (!sync) return "not_kept";
  // None that waits is dropped to make room.
  if ((await keptShares(cache)).size >= MAX_KEPT) return "full";
  await describeShare(cache, share.id, { waitingSince: Date.now(), kind: what.kind });
  try {
    // By the clock as it is now: a page that read the share before it was marked may still delete it.
    if (!mayBeTidied(share.receivedAt, Date.now())) {
      await askBrowser(sync);
      return "kept";
    }
  } catch {
    // Nothing would save it by itself.
  }
  // So it isn't said to be kept.
  await describeShare(cache, share.id, { waitingSince: null, kind: null });
  return "not_kept";
}

const answerOf = ({ state }: ShareNow): ShareAnswer => (state === "new" || state === "asks" ? "not_kept" : state);

/** The worker's own page shows a share: if it is the first to, whether the share would have been saved without asking is decided here and written down, and one that passes is kept. */
export async function decide(context: WorkerContext, facts: Facts): Promise<ShareAnswer> {
  const cache = await context.cache();
  const now = Date.now();
  const found = await shareNow(cache, facts.id, await rememberedAccount(cache), now);
  const share = await readShare(cache, facts.id);
  if (found.state !== "new" || share === null) return answerOf(found);
  const autoSave = mayAutoSave({
    android: platformOf(facts.userAgent, facts.maxTouchPoints) === "android",
    standalone: facts.standalone,
    arrivedByRedirect: arrivedByRedirect([facts.navigation], facts.id, context.scope.location.origin),
    receivedAt: share.receivedAt,
    openedAt: share.openedAt,
    now,
  });
  await describeShare(cache, facts.id, { openedAt: now, autoSave });
  return autoSave ? keepShare(context, cache, share) : "not_kept";
}

/** The share page couldn't save a share: it is kept if that page was to save it without asking. */
export async function keep(context: WorkerContext, id: string): Promise<ShareAnswer> {
  const cache = await context.cache();
  const found = await shareNow(cache, id, await rememberedAccount(cache), Date.now());
  const share = await readShare(cache, id);
  return found.state === "asks" && share?.autoSave ? keepShare(context, cache, share) : answerOf(found);
}
