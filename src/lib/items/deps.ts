import "server-only";

import { headers } from "next/headers";

import { isAndroidUserAgent, playTestLinks, type PlayTestLinks } from "@/lib/android/play-test";
import { readReviewAccount } from "@/lib/auth/review-account";
import { getUser, requireUser } from "@/lib/auth/session";
import { cookieSessionEnded, signInIfEnded } from "@/lib/auth/session-live";
import { readOwnBudgetStatus, type BudgetStatus } from "@/lib/budget/status";
import { readImportBacklog, type ImportBacklog } from "@/lib/import/backlog";
import { readDataBudget, type DataBudget } from "@/lib/limits/data-budget";
import { readMyLimits } from "@/lib/limits/read";
import { takeSessionImageFile, takeSessionImageRequest, takeSessionRequest, takeSmallImageFile } from "@/lib/limits/requests";
import { readPlayTestNoticeClosed, readSkipAiByDefault } from "@/lib/settings/read";
import type { SkipAiValue } from "@/lib/settings/version";
import { readOwnImage } from "@/lib/storage/read-own-image";
import { supabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import { loadItem, openItem, toItemDetail, unreadableItemDetail, type ItemDetail } from "./detail";
import type { ItemDetailDeps } from "./detail-handlers";
import type { ItemsDeps } from "./handlers";
import type { ImageDeps } from "./image-handler";
import { ItemsBackendError, listItems, readRows } from "./list";
import { isUnreadable, readKeyOnce } from "./sealed-read";
import { attachSmallWithSession, storeSmallWithSession, type SmallImageDeps } from "./small-image-handler";
import type { StatusDeps } from "./status-handler";
import type { ItemsPage } from "./summary";

/** What the items route runs with in the app. The user's own client, never the service key. */
export const itemsDeps: ItemsDeps = {
  async authenticate() {
    const user = await getUser();
    if (!user) return null;
    return { userId: user.id, supabase: await createClient() };
  },
  takeRequest: takeSessionRequest,
  log: (line) => console.log(line),
  budget: (supabase, pace) => readOwnBudgetStatus(supabase, Date.now(), pace),
  dataBudget: (supabase) => readDataBudget(supabase),
  importBacklog: readImportBacklog,
  // A read that failed because the session ended answers "signed out", not 500.
  sessionEnded: cookieSessionEnded,
};

/** What home's ask about its waiting rows runs with in the app (USE-336). The user's own client, never the service key. */
export const itemStatusDeps: StatusDeps = {
  authenticate: itemsDeps.authenticate,
  takeRequest: takeSessionRequest,
  rows: (supabase, userId, ids) => readRows(supabase, userId, ids),
  budget: (supabase) => readOwnBudgetStatus(supabase, Date.now()),
  log: (line) => console.log(line),
  now: () => Date.now(),
  // A read that failed because the session ended answers "signed out", not 500.
  sessionEnded: cookieSessionEnded,
};

export type FirstPage = {
  /** Whose list this is. The browser keys everything it holds to it, so one account's rows cannot be drawn under another's. */
  owner: string;
  /** Null when the list could not be read. */
  page: ItemsPage | null;
  /** The owner's "Don't analyze new items" and when it was changed, which the add sheet's switch starts from. Null when it could not be read. */
  skipAi: SkipAiValue | null;
  /** Imported images waiting to be read, folded into one row (USE-24). Null when none wait, undefined when it could not be read. */
  importBacklog: ImportBacklog | null | undefined;
  /**
   * The daily AI ceiling as it stands for the owner (USE-38), with the import
   * pace while imported images wait (USE-56). Null when it could not be read.
   */
  budget: BudgetStatus | null;
  /** The owner's image allowance (USE-166), for the notice and the thumbnails. Null when it could not be read. */
  dataBudget: DataBudget | null;
  /**
   * The links of the invitation to the Play test (USE-174), or null when it
   * is not drawn: off, not Android, closed, not readable, no item yet, or the
   * shared review account (USE-110).
   */
  playTest: PlayTestLinks | null;
  /** Whether this is the shared review account (USE-110), for its notice. False while the review sign-in is off, and when it could not be read. */
  reviewAccount: boolean;
  loadedAt: number;
};

/**
 * The first page of the home list, and when it was read: the list shows times
 * such as "5 minutes ago" and the browser's first render must repeat the
 * server's. Checks the session itself, next to the read: a signed-out caller
 * is sent to sign-in before any query is made.
 */
export async function loadFirstPage(): Promise<FirstPage> {
  const user = await requireUser();
  const supabase = await createClient();
  const list = async (): Promise<ItemsPage | null> => {
    try {
      return await listItems(supabase, user.id, null);
    } catch (error) {
      // Only a failed read becomes the error screen. The framework's own
      // signals must pass through.
      if (!(error instanceof ItemsBackendError)) throw error;
      return null;
    }
  };
  // The invitation to the Play test (USE-174) is read only while both of its
  // settings are usable and the request comes from Android, so with them
  // blank no query names its column. Its own query, which never throws: an
  // error hides the invitation and changes nothing else, so this version
  // loads home as before when its migration has not been pushed yet.
  const links = playTestLinks();
  const invite = links !== null && isAndroidUserAgent((await headers()).get("user-agent"));
  const backlog = readImportBacklog(supabase);
  const [page, skipAi, importBacklog, budget, dataBudget, closed, reviewAccount] = await Promise.all([
    // The rows once the imported images that wait have been read, never
    // beside them, as in `GET /api/items` (decision 214).
    backlog.then(list),
    readSkipAiByDefault(supabase, user.id),
    backlog,
    // The import pace only while imported images wait (USE-56): the import row's estimate.
    readOwnBudgetStatus(supabase, Date.now(), { userId: user.id, when: backlog.then((found) => found !== null) }),
    // Never throws: a failed read shows nothing about the allowance.
    readDataBudget(supabase),
    invite ? readPlayTestNoticeClosed(supabase, user.id) : null,
    // Asked only while the review sign-in is on (USE-110). Never throws: an
    // error hides the notice, as for the invitation.
    readReviewAccount(supabase),
  ]);
  if (importBacklog === undefined) itemsDeps.log(JSON.stringify({ source: "items", event: "home", outcome: "import_backlog_unread" }));
  // A read that failed because the session ended goes to sign-in, not to the
  // error screen. The invitation's read is not asked: it only hides it.
  if (page === null || skipAi === null) await signInIfEnded();
  // Never on the empty-library guide (USE-107), so a first save does not
  // bring it up partway through a visit. Never on the shared review account
  // (USE-110): it asks people to join a Google Group, which would show the
  // owner the reviewer's name and address. False is the only clear no: null
  // is a flag that couldn't be read while the review sign-in is on, and an
  // invitation missed on one load shows again on the next.
  const playTest = links !== null && closed === false && page !== null && page.items.length > 0 && reviewAccount === false ? links : null;
  return { owner: user.id, page, skipAi, importBacklog, budget, dataBudget, playTest, reviewAccount: reviewAccount === true, loadedAt: Date.now() };
}

/** What the item endpoints run with in the app: the same wiring as the list, and a clock. */
export const itemDetailDeps: ItemDetailDeps = { ...itemsDeps, now: Date.now };

/**
 * What the image route runs with in the app (USE-130). The counts and the
 * item are read with the session; since USE-133 the file is read with the
 * service key, in `read-own-image.ts` alone, for the one path the route has
 * just tied to the caller (CLAUDE.md rule 2, threat 239), and since USE-183
 * for no more than the bytes its file's count covered.
 */
export const imageDeps: ImageDeps = {
  authenticate: itemsDeps.authenticate,
  takeImage: takeSessionImageRequest,
  takeImageFile: takeSessionImageFile,
  takeSmallImageFile: (supabase, itemId, ifNoneMatch) => takeSmallImageFile(supabase, itemId, ifNoneMatch),
  readImage: (who, path, bytes) => readOwnImage({ storageUrl: supabaseEnv().url, userId: who.userId, path, bytes }),
  // With the session's own client, never made: the same reader every read of sealed content uses.
  accountKey: (who) => readKeyOnce(who.supabase, who.userId)(),
  log: itemsDeps.log,
  now: Date.now,
  sessionEnded: cookieSessionEnded,
};

/**
 * What the small copy's endpoint runs with in the app (USE-115): the
 * session's own client for every step, the count, the item, the key, the
 * store and the attach. The service key is not used on this path.
 */
export const smallImageDeps: SmallImageDeps = {
  authenticate: itemsDeps.authenticate,
  takeRequest: takeSessionRequest,
  // With the session's own client, never made.
  accountKey: (who) => readKeyOnce(who.supabase, who.userId)(),
  storeSmall: (who, path, sealed) =>
    storeSmallWithSession(who.supabase, path, sealed, async () => {
      const limits = await readMyLimits(who.supabase);
      return limits?.filesBytes == null || limits.filesBytesMax == null ? null : limits.filesBytesMax - limits.filesBytes;
    }),
  attachSmall: (who, itemId, extension) => attachSmallWithSession(who.supabase, itemId, extension),
  log: itemsDeps.log,
  now: Date.now,
  sessionEnded: cookieSessionEnded,
};

export type ItemPage = {
  /** Whose item this is. The browser keys what it holds to it and names it in every request. */
  owner: string;
  /** The item, `not_found`, or `failed` when it could not be read. */
  result: ItemDetail | "not_found" | "failed";
  /**
   * Whether "Don't analyze new items" is on, which pauses "Try again"
   * (USE-54) and "Analyze this" (USE-61). Null when it could not be read: the
   * buttons are then drawn and the database still refuses a press.
   */
  retryPaused: boolean | null;
  /**
   * The daily AI ceilings as the server saw them, for a waiting item's
   * notice (USE-100). Null when they could not be read: no notice is shown.
   */
  budget: BudgetStatus | null;
  /**
   * The account's image allowance as the server saw it (USE-166), for an
   * image waiting to be read and the lines before "Try again" and "Analyze
   * this". Null when it could not be read: nothing about it is shown.
   */
  dataBudget: DataBudget | null;
  /** When the page was read: the notice's first render needs the time. */
  loadedAt: number;
};

/**
 * One item for its page. Checks the session itself, next to the read: a
 * signed-out caller is sent to sign-in before any query is made. `id` is the
 * text from the address, as it came.
 */
export async function loadItemPage(id: unknown): Promise<ItemPage> {
  const user = await requireUser();
  try {
    const supabase = await createClient();
    // Read beside the item. Neither throws: null when it could not be read.
    const [row, setting, budget, dataBudget] = await Promise.all([
      loadItem(supabase, user.id, id),
      readSkipAiByDefault(supabase, user.id),
      readOwnBudgetStatus(supabase, Date.now()),
      readDataBudget(supabase),
    ]);
    const retryPaused = setting === null ? null : setting.skipAiByDefault;
    if (!row) return { owner: user.id, result: "not_found", retryPaused, budget: null, dataBudget: null, loadedAt: Date.now() };
    // Sealed fields are opened with the account's key, read only when the
    // item holds one. One that can't be read gives the fixed state, and the
    // rest of the page loads; a key that can't be read at all is a failed read.
    const opened = await openItem(row, readKeyOnce(supabase, user.id), itemsDeps.log);
    const result = isUnreadable(opened) ? unreadableItemDetail(row) : toItemDetail(opened, user.id);
    return { owner: user.id, result, retryPaused, budget, dataBudget, loadedAt: Date.now() };
  } catch (error) {
    // Only a failed read becomes the error screen. The framework's own
    // signals must pass through.
    if (!(error instanceof ItemsBackendError)) throw error;
    await signInIfEnded();
    return { owner: user.id, result: "failed", retryPaused: null, budget: null, dataBudget: null, loadedAt: Date.now() };
  }
}
