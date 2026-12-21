import type { SlowDown } from "@/lib/limits/slow-down";

import { allowanceFor } from "./allowance";
import { bookmarksFile } from "./bookmarks";
import type { CallError, Downloaded, DownloadFailure, ExportPlan, LinksResult, Result, SessionVerdict } from "./client";
import { imageEntryName, imagesJson, itemsJson, localDate, missingJson, partFileName, readmeText } from "./format";
import { LINK_BATCH } from "./limits";
import { toExportRecord, type ExportRecord, type ExportRow, type ImagePlace } from "./record";
import { createZipWriter } from "./zip";

// The export, run in the browser (USE-46). The plan comes first; then part
// by part, each built only when the owner asks for it, saved only when the
// owner presses for it, and let go when the next part starts, Done is
// pressed, the export is cancelled or the page goes (docs/DESIGN.md,
// "Export"). One part is held at a time. Nothing is written to any browser
// store: closing the tab loses the export, and starting again begins from
// the plan.
//
// Part 1 holds README.txt, items.json and bookmarks.html, built from every
// item page, and the first images. Each image is downloaded through the
// app's image route with the session (USE-130); one that fails is tried twice
// more, after 2 and 10 seconds, and is then left out and
// named in the part's missing.json. Every image is cleaned as it arrives
// (USE-58); one whose whole file cannot be cleaned is left out at once, never
// tried again, and named in missing.json too.
//
// The account's image allowance (USE-166) can end the export early: an image
// refused for it stops every lane, no batch after it asks for links, and the
// part being built is finished with the images that arrived and becomes the
// last. Its missing.json names every image not exported because of it, in
// that part and in every planned part after it, which isn't built. A part
// after the first that would hold no image isn't built at all: the export
// goes straight to Done.
//
// A reply for another account, or a refusal saying the session belongs to
// another account, stops everything at once and drops every part held
// (threat 119). A built part makes no request while it waits, so the session
// is asked again before each Save, and whenever the page hears that the
// session may have changed: a part built for one account is never handed to
// the downloads once the tab belongs to another, or to nobody.

export const RETRY_WAITS_MS = [2000, 10_000] as const;
export const LANES = 2;

export type RunDeps = {
  plan(signal: AbortSignal): Promise<Result<ExportPlan>>;
  items(asOf: string, cursor: string | null, signal: AbortSignal): Promise<Result<{ items: ExportRow[]; nextCursor: string | null }>>;
  links(ids: readonly string[], signal: AbortSignal): Promise<LinksResult>;
  download(link: string, bytes: number, signal: AbortSignal): Promise<Downloaded | DownloadFailure>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** Is the tab still signed in as the page's account? */
  session(): Promise<SessionVerdict>;
  now(): number;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
};

/**
 * What has been handed to the browser's downloads so far. `failed`: images
 * that could not be downloaded. `notClean`: images whose files cannot be
 * cleaned, so are not exported (USE-58). `unreadable`: items in items.json
 * whose saved content can't be read, so they are there without it (USE-136).
 */
export type Sent = { parts: number; images: number; failed: number; notClean: number; bytes: number; unreadable: number };
/** This part, while it is built. Images and bytes are counted at their planned sizes. */
export type PartCounts = { images: number; imagesTotal: number; bytes: number; bytesTotal: number; failed: number };
/** A built part, held until it is let go. `name` is the export's own file name, nothing more. */
export type HeldFile = { url: string; name: string; bytes: number };

/**
 * The image allowance ended the export (USE-166). `resetsAt`: when images can
 * be exported again. `notExported`: the planned images not downloaded because
 * of it, in the last part built and in every part after it. `firstFile`: part
 * 1's name, for Done when the last part held no image and wasn't built.
 */
export type Ended = { resetsAt: string; notExported: number; firstFile: string };

type Running = { plan: ExportPlan; withImages: boolean; part: number; sent: Sent; ended?: Ended };

export type ExportState =
  | { phase: "counting" }
  /** `slow_down`: the plan was turned away for the account's request limits (USE-116). */
  /** `session_busy`: Tuckaway is busy (USE-226). Counting never tries again by itself: "Try again" does. */
  | { phase: "count_failed"; reason: "server" | "network" | "session_busy" }
  | { phase: "count_failed"; reason: "slow_down"; slowDown: SlowDown }
  | { phase: "empty" }
  | { phase: "too_large" }
  | { phase: "ready"; plan: ExportPlan }
  /**
   * `waiting`: waiting out a minute of too many requests (USE-116); it carries on by itself.
   * `busy`: Tuckaway is busy (USE-162) and it sends the same request again by itself. It stays set
   * across those waits and goes when the export moves again, so the wait is said once.
   */
  | (Running & { phase: "building"; gathered: number | null; counts: PartCounts; offline: boolean; waiting?: boolean; busy?: boolean })
  /** `failedIds`: could not be downloaded, and can be tried again. `notCleanIds`: cannot be cleaned, and never are. */
  | (Running & { phase: "part_ready"; file: HeldFile; counts: PartCounts; failedIds: string[]; notCleanIds: string[] })
  | (Running & { phase: "part_saved"; file: HeldFile })
  /** `file` is null when the allowance ended the export before a part that would have held no image (USE-166). */
  | (Running & { phase: "done"; file: HeldFile | null })
  | (Running & { phase: "stopped" })
  | (Running & { phase: "limit"; from: string | null })
  /**
   * Too many requests from the account today (USE-116): the export stops, to
   * be started again from `slowDown`'s time. `limit` is `images` when the
   * image limit stopped a download (USE-130), else the export's own.
   */
  | (Running & { phase: "slowed"; slowDown: SlowDown; limit: "exporting" | "images" })
  | { phase: "signed_out"; sent: Sent | null }
  | { phase: "account_changed" };

export type Phase = ExportState["phase"];

class Stop extends Error {
  constructor(
    readonly reason: "signed_out" | "account_changed" | "server" | "limit" | "slowed" | "aborted",
    readonly from: string | null = null,
    readonly slowDown: SlowDown | null = null,
    readonly limit: "exporting" | "images" = "exporting",
  ) {
    super(reason);
  }
}

const NO_SENT: Sent = { parts: 0, images: 0, failed: 0, notClean: 0, bytes: 0, unreadable: 0 };

export type ExportRun = {
  get(): ExportState;
  subscribe(listener: () => void): () => void;
  /** Ask for the plan. Also what Cancel and "Try again" lead to. */
  count(): void;
  /** Build part 1. `withImages` false is the export without images. */
  start(withImages: boolean): void;
  /**
   * The owner pressed Save. Asks the session first: the file to hand to the
   * downloads when it is still the page's account (or there is no answer, as
   * offline), otherwise null, with everything held dropped and the page
   * showing "signed out" or "account changed".
   */
  save(): Promise<HeldFile | null>;
  /** The part is in the browser's hands. */
  sent(): void;
  /** Ask the session now, as when another tab says it changed; drop everything if it has. */
  verifySession(): Promise<void>;
  /** Build the next part, letting go of the one held. */
  next(): void;
  /** Download again only the images of this part that failed, and build it again. */
  retryMissing(): void;
  /** Build the part that stopped again, from the plan already held. */
  retryPart(): void;
  /** Stop, drop everything held, and count again. */
  cancel(): void;
  /** Drop everything held and stop: the page is going, or Done was pressed. */
  release(): void;
  /** The connection is gone, or back. Back resumes a paused build. */
  setOnline(online: boolean): void;
};

export function createExportRun(deps: RunDeps): ExportRun {
  let state: ExportState = { phase: "counting" };
  const listeners = new Set<() => void>();
  let controller: AbortController | null = null;
  let held: HeldFile | null = null;
  // The items, gathered for part 1, kept until part 1 is sent.
  let records: ExportRow[] | null = null;
  // The images of the part being built or held, so a retry fetches only the failed ones.
  let partImages = new Map<string, Downloaded>();
  // The part's images whose files cannot be cleaned: kept across a retry, which never fetches them.
  let partNotClean = new Set<string>();
  let online = true;
  let wake: (() => void) | null = null;
  let startedAt = 0;

  function set(next: ExportState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function letGo() {
    if (held) deps.revokeUrl(held.url);
    held = null;
    partImages = new Map();
    partNotClean = new Set();
  }

  function abort() {
    controller?.abort();
    controller = null;
    wake?.();
    wake = null;
  }

  function dropEverything() {
    abort();
    letGo();
    records = null;
  }

  /** Wait until the owner is back online, or the run is stopped. */
  async function untilOnline(signal: AbortSignal) {
    if (state.phase === "building" && !state.offline) set({ ...state, offline: true });
    while (!online && !signal.aborted) await new Promise<void>((resolve) => (wake = resolve));
    if (signal.aborted) throw new Stop("aborted");
    if (state.phase === "building" && state.offline) set({ ...state, offline: false });
  }

  /**
   * One call to the app with the plan's retries. Without a connection it
   * waits rather than spending a try. A refusal that is not about the
   * request ends the run.
   */
  async function withRetries<T>(signal: AbortSignal, work: () => Promise<Result<T>>): Promise<T> {
    for (let attempt = 0; ; ) {
      const result = await work();
      if (signal.aborted) throw new Stop("aborted");
      if (result.ok) {
        // The export moves again: the busy note goes (USE-162).
        if (state.phase === "building" && state.busy) set({ ...state, busy: false });
        return result.value;
      }
      if (result.error === "session_busy") {
        // Tuckaway is busy (USE-162): wait and send the same request again,
        // as for a minute's slow-down, spending no try. Never the minute's words.
        if (state.phase === "building" && !state.busy) set({ ...state, busy: true });
        await deps.sleep(result.retryAfter * 1000, signal);
        if (signal.aborted) throw new Stop("aborted");
        continue;
      }
      if (result.error === "slow_down") {
        // Too many requests (USE-116). For the day nothing waits; for a
        // minute the build waits it out, says so, and spends no try.
        if (result.slowDown.forTheDay) throw new Stop("slowed", null, result.slowDown);
        if (state.phase === "building") set({ ...state, waiting: true });
        await deps.sleep(result.slowDown.retryAfter * 1000, signal);
        if (state.phase === "building") set({ ...state, waiting: false });
        if (signal.aborted) throw new Stop("aborted");
        continue;
      }
      const error: CallError = result.error;
      if (error === "signed_out" || error === "account_changed") throw new Stop(error);
      if (error === "network" && !online) {
        await untilOnline(signal);
        continue;
      }
      const wait = RETRY_WAITS_MS[attempt];
      if (wait === undefined) throw new Stop("server");
      attempt += 1;
      await deps.sleep(wait, signal);
      if (signal.aborted) throw new Stop("aborted");
    }
  }

  function remainingImages(run: Running): number {
    let left = 0;
    for (const part of run.plan.parts) if (part.number >= run.part) left += part.images.length;
    return Math.max(0, left - partImages.size - partNotClean.size);
  }

  /** Links for `ids`, from the app, a batch at a time. Absent ids are not the owner's images any more. */
  async function linksFor(run: Running, ids: readonly string[], signal: AbortSignal): Promise<Map<string, string>> {
    const links = new Map<string, string>();
    for (let start = 0; start < ids.length; start += LINK_BATCH) {
      const batch = ids.slice(start, start + LINK_BATCH);
      const result = await withRetries(signal, async () => {
        const answer = await deps.links(batch, signal);
        if (!answer.ok && answer.error === "export_limit") {
          const from = allowanceFor(answer.allowance.week, answer.allowance.cap, remainingImages(run), answer.allowance.today).fullExportFrom;
          throw new Stop("limit", from);
        }
        return answer as Result<{ links: { id: string; link: string }[] }>;
      });
      for (const { id, link } of result.links) if (batch.includes(id)) links.set(id, link);
    }
    return links;
  }

  function counts(): PartCounts {
    return state.phase === "building" ? state.counts : { images: 0, imagesTotal: 0, bytes: 0, bytesTotal: 0, failed: 0 };
  }

  function bump(change: Partial<PartCounts>) {
    if (state.phase !== "building") return;
    const now = state.counts;
    // Moving again: the busy note goes (USE-162).
    set({ ...state, busy: false, counts: { ...now, images: now.images + (change.images ?? 0), bytes: now.bytes + (change.bytes ?? 0), failed: now.failed + (change.failed ?? 0) } });
  }

  /**
   * Download `wanted` two at a time. `lost`: the ids that could not be
   * downloaded; those whose files cannot be cleaned go into `partNotClean`,
   * and are not tried again. `budget`: when the account's image allowance
   * refused an image (USE-166), the time it starts again. Nothing more is
   * then asked for: the images not yet downloaded are neither lost nor tried
   * again, and the ones that had failed are not tried again either.
   */
  async function downloadAll(run: Running, wanted: readonly { id: string; bytes: number }[], signal: AbortSignal): Promise<{ lost: string[]; budget: string | null }> {
    const lost: string[] = [];
    // Refused for the allowance: no lane takes another image, and no later batch asks for links.
    let budget: string | null = null;
    let pending: { id: string; bytes: number }[] = [...wanted];
    let round = 0;
    while (pending.length > 0) {
      const failed: { id: string; bytes: number }[] = [];
      // Cut off by a lost connection: tried again once it is back, without spending a try.
      const deferred: { id: string; bytes: number }[] = [];
      // Links are asked for one batch at a time, just before their downloads: each batch counts toward the weekly cap.
      for (let start = 0; start < pending.length; start += LINK_BATCH) {
        const batch = pending.slice(start, start + LINK_BATCH);
        const links = await linksFor(run, batch.map((image) => image.id), signal);
        let index = 0;
        // Turned away for the day's image limit (USE-130): no lane takes another image.
        let forTheDay: SlowDown | null = null;
        const lane = async () => {
          for (;;) {
            const image = forTheDay || budget ? undefined : batch[index++];
            if (!image) return;
            const link = links.get(image.id);
            // An id with no link is no longer one of the owner's images, or its file is gone.
            const got: Downloaded | DownloadFailure = link ? await deps.download(link, image.bytes, signal) : "failed";
            if (signal.aborted) throw new Stop("aborted");
            if (typeof got === "object" && "dataBudget" in got) {
              budget = got.dataBudget.resetsAt;
              return;
            }
            if (typeof got === "object" && "sessionBusy" in got) {
              // Tuckaway is busy (USE-162): as a minute's slow-down, the image
              // is tried again with the rest, spending no try.
              deferred.push(image);
              if (state.phase === "building" && !state.busy) set({ ...state, busy: true });
              await deps.sleep(got.sessionBusy.retryAfter * 1000, signal);
              if (signal.aborted) throw new Stop("aborted");
            } else if (typeof got === "object" && "slowDown" in got) {
              // Too many image requests. For a minute the build waits it out
              // and spends no try; for the day it stops, as for every other call.
              deferred.push(image);
              if (got.slowDown.forTheDay) {
                forTheDay = got.slowDown;
                return;
              }
              if (state.phase === "building") set({ ...state, waiting: true });
              await deps.sleep(got.slowDown.retryAfter * 1000, signal);
              if (state.phase === "building") set({ ...state, waiting: false });
              if (signal.aborted) throw new Stop("aborted");
            } else if (got === "network" && !online) deferred.push(image);
            // The whole file arrived and cannot be cleaned: another try would fetch the same bytes.
            else if (got === "not_clean") partNotClean.add(image.id);
            else if (typeof got === "string") failed.push(image);
            else {
              partImages.set(image.id, got);
              // At its planned size, as "Size" and the bar count it: a clean
              // copy is often a little smaller, and the bar must still fill.
              bump({ images: 1, bytes: image.bytes });
            }
          }
        };
        await Promise.all(Array.from({ length: LANES }, lane));
        if (forTheDay) throw new Stop("slowed", null, forTheDay, "images");
        if (budget) return { lost: [...lost, ...failed.map((image) => image.id)], budget };
      }
      if (deferred.length > 0) await untilOnline(signal);
      if (failed.length > 0) {
        const wait = RETRY_WAITS_MS[round];
        if (wait === undefined) {
          lost.push(...failed.map((image) => image.id));
          failed.length = 0;
        } else {
          round += 1;
          await deps.sleep(wait, signal);
          if (signal.aborted) throw new Stop("aborted");
        }
      }
      pending = [...deferred, ...failed];
    }
    return { lost, budget: null };
  }

  /** Every item page, so items.json and the bookmarks are whole before part 1 is written. */
  async function gather(run: Running, signal: AbortSignal): Promise<ExportRow[]> {
    const rows: ExportRow[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = await withRetries(signal, () => deps.items(run.plan.asOf, cursor, signal));
      rows.push(...page.items);
      if (state.phase === "building") set({ ...state, gathered: rows.length });
      if (!page.nextCursor) return rows;
      cursor = page.nextCursor;
    }
  }

  /** `notExported`: images the allowance kept out (USE-166), marked as missing an image. */
  function placeOf(plan: ExportPlan, withImages: boolean, notExported: ReadonlySet<string>): (row: ExportRow) => ImagePlace | null {
    const where = new Map<string, { part: number; bytes: number }>();
    for (const part of plan.parts) for (const image of part.images) where.set(image.id, { part: part.number, bytes: image.bytes });
    const missing = new Set(plan.missingIds);
    return (row) => {
      if (row.kind !== "image") return null;
      if (!withImages) return { part: null, bytes: null, missing: false, leftOut: true };
      const found = where.get(row.id);
      if (found && !missing.has(row.id) && !notExported.has(row.id)) return { part: found.part, bytes: found.bytes, missing: false, leftOut: false };
      return { part: null, bytes: null, missing: true, leftOut: false };
    };
  }

  /**
   * `left`: the part's images that are not in it, whatever the reason, and
   * when the allowance ended the export, every later part's too.
   * `notExported`: those the allowance kept out.
   */
  function writePart(run: Running, left: readonly string[], notExported: ReadonlySet<string>): HeldFile {
    const { plan, part } = run;
    const zip = createZipWriter(new Date(startedAt));
    const parts = run.withImages ? plan.parts.length : 1;
    if (part === 1 && records) {
      const place = placeOf(plan, run.withImages, notExported);
      const list: ExportRecord[] = records.map((row) => toExportRecord(row, place(row)));
      zip.addText("README.txt", readmeText());
      zip.addText("items.json", itemsJson({ exportedAt: new Date(startedAt).toISOString(), parts, imagesIncluded: run.withImages }, list));
      zip.addText("bookmarks.html", bookmarksFile(list));
    }
    const inPart = run.withImages ? plan.parts[part - 1].images : [];
    const written = inPart.flatMap((image) => {
      const got = partImages.get(image.id);
      return got ? [{ id: image.id, got }] : [];
    });
    for (const { id, got } of written) zip.addStored(imageEntryName(id, got.sniffed), { crc: got.crc, length: got.bytes, data: [got.blob] });
    if (written.length > 0) zip.addText("images.json", imagesJson(part, written.map(({ id, got }) => ({ id, sniffed: got.sniffed, bytes: got.bytes }))));
    if (left.length > 0) zip.addText("missing.json", missingJson(part, left));
    const blob = zip.finish();
    return { url: deps.createUrl(blob), name: partFileName(localDate(startedAt), part, parts), bytes: blob.size };
  }

  function stopWith(run: Running, stop: Stop) {
    switch (stop.reason) {
      case "aborted":
        return;
      case "signed_out":
        dropEverything();
        return set({ phase: "signed_out", sent: run.sent });
      case "account_changed":
        dropEverything();
        return set({ phase: "account_changed" });
      case "limit":
        dropEverything();
        return set({ ...run, phase: "limit", from: stop.from });
      case "slowed":
        dropEverything();
        return set({ ...run, phase: "slowed", slowDown: stop.slowDown!, limit: stop.limit });
      case "server":
        // The part is dropped; the plan and what was sent stay, so "Try part n again" can carry on.
        abort();
        letGo();
        return set({ ...run, phase: "stopped" });
    }
  }

  /** Build `run.part`. `only`: the image ids to fetch again, keeping the rest already held. */
  async function build(run: Running, only: readonly string[] | null) {
    abort();
    const own = new AbortController();
    controller = own;
    const signal = own.signal;
    if (held) deps.revokeUrl(held.url);
    held = null;
    if (!only) {
      partImages = new Map();
      partNotClean = new Set();
    }
    const inPart = run.withImages ? run.plan.parts[run.part - 1].images : [];
    const wanted = only ? inPart.filter((image) => only.includes(image.id)) : inPart;
    const already = inPart.filter((image) => partImages.has(image.id));
    set({
      ...run,
      phase: "building",
      gathered: run.part === 1 && !records ? 0 : null,
      offline: !online,
      counts: {
        images: already.length,
        imagesTotal: inPart.length,
        bytes: already.reduce((sum, image) => sum + image.bytes, 0),
        bytesTotal: run.plan.parts[run.part - 1]?.bytes ?? 0,
        failed: 0,
      },
    });
    try {
      if (run.part === 1 && !records) records = await gather(run, signal);
      if (state.phase === "building") set({ ...state, gathered: null });
      const { lost: failedIds, budget } = await downloadAll(run, wanted, signal);
      if (signal.aborted) return;
      // In the plan's order, as missing.json names them.
      const notCleanIds = inPart.filter((image) => partNotClean.has(image.id)).map((image) => image.id);
      let ended: Ended | undefined;
      let notExportedIds: string[] = [];
      if (budget) {
        // Everything of this part that did not arrive, failed or can't be
        // cleaned, and every image of the parts after it.
        const failedSet = new Set(failedIds);
        const here = inPart.filter((image) => !partImages.has(image.id) && !partNotClean.has(image.id) && !failedSet.has(image.id)).map((image) => image.id);
        const later = run.plan.parts.filter((part) => part.number > run.part).flatMap((part) => part.images.map((image) => image.id));
        notExportedIds = [...here, ...later];
        ended = { resetsAt: budget, notExported: notExportedIds.length, firstFile: partFileName(localDate(startedAt), 1, run.plan.parts.length) };
        // A part after the first with no image in it isn't built: the export is done.
        if (run.part > 1 && !inPart.some((image) => partImages.has(image.id))) {
          letGo();
          return set({ ...run, ended, phase: "done", file: null });
        }
      }
      const endedRun: Running = ended ? { ...run, ended } : run;
      const file = writePart(endedRun, [...failedIds, ...notCleanIds, ...notExportedIds], new Set(notExportedIds));
      held = file;
      set({ ...endedRun, phase: "part_ready", file, counts: { ...counts(), failed: failedIds.length }, failedIds, notCleanIds });
    } catch (error) {
      if (signal.aborted && !(error instanceof Stop && error.reason !== "aborted")) return;
      stopWith(run, error instanceof Stop ? error : new Stop("server"));
    } finally {
      if (controller === own) controller = null;
    }
  }

  function runOf(current: ExportState): Running | null {
    if (!("plan" in current && "part" in current)) return null;
    const run: Running = { plan: current.plan, withImages: current.withImages, part: current.part, sent: current.sent };
    return current.ended ? { ...run, ended: current.ended } : run;
  }

  function count() {
    dropEverything();
    const own = new AbortController();
    controller = own;
    set({ phase: "counting" });
    void deps.plan(own.signal).then((result) => {
      if (own.signal.aborted) return;
      controller = null;
      if (!result.ok) {
        if (result.error === "signed_out") return set({ phase: "signed_out", sent: null });
        if (result.error === "account_changed") return set({ phase: "account_changed" });
        if (result.error === "too_large") return set({ phase: "too_large" });
        if (result.error === "slow_down") return set({ phase: "count_failed", reason: "slow_down", slowDown: result.slowDown });
        return set({ phase: "count_failed", reason: result.error === "network" || result.error === "session_busy" ? result.error : "server" });
      }
      set(result.value.items === 0 ? { phase: "empty" } : { phase: "ready", plan: result.value });
    });
  }

  /**
   * Ask the session. When it is no longer the page's account, everything
   * held is dropped and the page says why. True when the page may go on:
   * the same account, or no answer (offline), when nothing can be sent
   * anywhere and the server refuses anything the page asks for the wrong
   * account anyway.
   */
  async function sessionStillOurs(): Promise<boolean> {
    if (state.phase === "signed_out" || state.phase === "account_changed") return false;
    const verdict = await deps.session();
    // Read again: the state may have moved on while the session was asked.
    const now: ExportState = state as ExportState;
    if (now.phase === "signed_out" || now.phase === "account_changed") return false;
    if (verdict === "same" || verdict === "unknown") return true;
    const sent = "sent" in state ? state.sent : null;
    dropEverything();
    set(verdict === "signed_out" ? { phase: "signed_out", sent } : { phase: "account_changed" });
    return false;
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    count,
    start(withImages) {
      if (state.phase !== "ready") return;
      startedAt = deps.now();
      records = null;
      void build({ plan: state.plan, withImages, part: 1, sent: NO_SENT }, null);
    },
    async save() {
      const before = state;
      if (before.phase !== "part_ready" && before.phase !== "part_saved" && before.phase !== "done") return null;
      if (!(await sessionStillOurs())) return null;
      // Anything else that happened meanwhile (Cancel, Done, the next part) wins.
      if (state !== before || held === null) return null;
      return before.file;
    },
    async verifySession() {
      await sessionStillOurs();
    },
    sent() {
      if (state.phase !== "part_ready") return;
      const { file, counts: built, failedIds, notCleanIds } = state;
      const run = runOf(state)!;
      const sent: Sent = {
        parts: run.part,
        images: run.sent.images + built.images,
        failed: run.sent.failed + failedIds.length,
        notClean: run.sent.notClean + notCleanIds.length,
        bytes: run.sent.bytes + built.bytesTotal,
        // items.json travels in part 1 only.
        unreadable: run.sent.unreadable + (run.part === 1 && records ? records.filter((row) => row.unreadable).length : 0),
      };
      if (run.part === 1) records = null;
      // Once the allowance ended the export, the part just saved is the last.
      const last = !run.withImages || run.part >= run.plan.parts.length || run.ended !== undefined;
      set({ ...run, sent, phase: last ? "done" : "part_saved", file });
    },
    next() {
      if (state.phase !== "part_saved") return;
      const run = runOf(state)!;
      letGo();
      void build({ ...run, part: run.part + 1 }, null);
    },
    retryMissing() {
      if (state.phase !== "part_ready" || state.failedIds.length === 0) return;
      void build(runOf(state)!, state.failedIds);
    },
    retryPart() {
      if (state.phase !== "stopped") return;
      void build(runOf(state)!, null);
    },
    cancel: count,
    release() {
      dropEverything();
    },
    setOnline(value) {
      online = value;
      if (state.phase === "building" && state.offline === value) set({ ...state, offline: !value });
      if (value) {
        wake?.();
        wake = null;
      }
    },
  };
}

/** The whole export's share done, by image bytes, for the bar. */
export function shareDone(state: ExportState): number {
  if (!("plan" in state) || state.plan.bytes === 0 || !("sent" in state) || !state.sent) return 0;
  const sent = state.sent.bytes;
  const now = state.phase === "building" ? state.counts.bytes : state.phase === "part_ready" ? state.counts.bytesTotal : 0;
  return Math.min(1, (sent + now) / state.plan.bytes);
}
