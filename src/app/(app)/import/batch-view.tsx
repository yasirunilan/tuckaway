"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { BUTTON_LINK, Button } from "@/components/button";
import { CheckCircleIcon, ClockIcon, CloudOffIcon, ErrorIcon, EyeOffIcon, InfoIcon, PadlockIcon, PauseCircleIcon, PauseIcon, PhoneIcon, SpinnerIcon, StopIcon, WindowIcon } from "@/components/icons";
import { KeptSize, SizedAs } from "@/components/kept-message";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { sessionVerdict } from "@/lib/auth/session-watch";
import { estimateDays, pauseAnnouncement, pausedNow, readingEstimate, type StartNote } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { DataBudget } from "@/lib/limits/data-budget";
import { allowanceTime, importPausedSaid, importReadingNotice } from "@/lib/limits/data-budget-words";
import { checkImport, type ReadCounts } from "@/lib/import/client";
import type { UploadGate } from "@/lib/import/gate";
import { browserRecordStore, readImport } from "@/lib/import/manifest";
import { createDriver, createImportStore, type ImportStore } from "@/lib/import/run";
import { sendingOf } from "@/lib/import/sending";
import { createRecordWriter } from "@/lib/import/writer";
import { BUSY_IMPORT_STATUS, BUSY_IMPORT_TEXT } from "@/lib/auth/busy-words";
import { IMPORT_WAITING_STATUS, IMPORT_WAITING_TEXT } from "@/lib/limits/slow-down";
import { importsDoneText, limitEnd, type LimitEnd } from "@/lib/limits/words";
import { countsOf, failureLists, isUnfinished, quarterAnnouncement, type Batch, type Counts as BatchCounts, type Phase, type QuarterMemory } from "@/lib/import/state";
import { saveImage } from "@/lib/save/client";
import { prepareImage } from "@/lib/save/prepare";
import { shrinkImage } from "@/lib/save/shrink";

import { PausedNotice, usePauseClock } from "../budget-notice";
import { useRegion } from "../live-region";
import { usePageShown } from "../page-shown";
import { ReloadOrHome } from "../reload-or-home";
import { useSave } from "../save-provider";
import { allowanceHold, AllowanceNotice, AnalyzeNote, BUTTON_WIDTH, BUTTONS, Confirm, Counts, FailureList, Heading, Note, Page, ProgressBar, SECTION_LABEL, StartNoteLine, StatusLine, StoppedNote } from "./parts";

// A running import, and everything after it starts: paused, connection lost,
// signed out, another account, cancelled and finished (docs/DESIGN.md,
// "Running", "Paused, stopped and the other interruptions", "Finished").

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** Counts and the bar are redrawn at most this often; a change of phase is drawn at once. */
const REDRAW_MS = 250;
/** The device's record is written at most this often; a save and a change of phase are written at once. */
const RECORD_MS = 1000;
/** The import waits this long for a save to be in the device's record, then goes on: a store that hangs doesn't stop it. */
const RECORD_WAIT_MS = 10_000;
/** While the page is open, the server is asked how reading is going this often (and may start reading). */
const CHECK_MS = 30_000;
/** "Checking…" stays on the button at least this long, so a press is always seen to do something, as on the item page. */
const CHECKING_MIN_MS = 600;
const CHECKING = "Checking…";
/** A busy button keeps focus: it is marked aria-disabled, never disabled, as "Starting…" on Chosen. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
/**
 * The first button while the import is paused or waiting to try again: the
 * primary button below 768px, and drawn as the outlined button from there,
 * with that button's pressed and hovered fill, as its label is `accent`
 * there (USE-309).
 */
export const FIRST_WIDE = `md:border md:border-border-strong md:bg-transparent md:text-body-sm md:text-accent md:[--press-fill:var(--sunken)] md:hover:bg-sunken ${BUSY} md:aria-disabled:bg-transparent`;

const n = (value: number) => value.toLocaleString("en-GB");
const images = (count: number) => `${n(count)} ${count === 1 ? "image" : "images"}`;
const screenshots = (count: number) => `${n(count)} ${count === 1 ? "screenshot" : "screenshots"}`;
/**
 * Once none of the import's images wait. "All 1 are read" would not be
 * English (USE-82). An image that couldn't be read is saved, so it is never
 * counted as read: with any, the line says reading is done, where they are,
 * and that each one's page says why (USE-207).
 */
export const allReadText = (read: number, notRead: number) => {
  if (notRead === 1) return "Reading is done. The 1 image not read is saved in your list; open it to see why.";
  if (notRead > 1) return `Reading is done. The ${n(notRead)} not read are saved in your list; open one to see why.`;
  return read === 1 ? "The 1 image is read." : `All ${n(read)} are read.`;
};
/**
 * Under the Reading counts while any wait. It follows Waiting, not Saved:
 * "them" and "the rest" are the images still waiting (USE-83).
 */
const leaveOpenText = (waiting: number) =>
  waiting === 1
    ? "Leave this screen open to read the waiting image faster. If you close it, the image is read in the background, more slowly."
    : "Leave this screen open to read them faster. If you close it, the rest are read in the background, more slowly.";
/** Follows a count of failures, which the lists below the paragraph show. */
const listedBelow = (count: number) => (count === 1 ? "It is listed below." : "They are listed below.");
/** "The same image" for an import of one image, as the interrupted screen's button then reads (USE-88). */
const sameImages = (total: number) => (total === 1 ? "the same image" : "the same images");
/**
 * The leave confirmation's paragraph. An import of one image still being
 * uploaded has nothing saved, so its line is written whole (USE-88). With
 * nothing saved, "the rest" would have no first part (USE-91).
 * Exported for tests.
 */
export const leaveText = (counts: BatchCounts) =>
  counts.total === 1 && counts.saved === 0
    ? "The 1 image isn't saved yet. To import it later, open Import and choose the same image again."
    : counts.saved === 0
      ? `The ${n(counts.total)} images aren't saved yet. To import them later, open Import and choose the same images again.`
      : `${n(counts.saved)} of ${n(counts.total)} ${counts.saved === 1 ? "is saved and stays" : "are saved and stay"} in Tuckaway. To import the rest later, open Import and choose ${sameImages(counts.total)} again.`;

/**
 * The "Stop this import?" paragraph. "The other N" is the Left count; with
 * nothing saved it names the import's images instead, since failed files
 * aren't imported either (USE-91). Exported for tests.
 */
export const stopText = (counts: BatchCounts) =>
  counts.saved > 0
    ? `${images(counts.saved)} ${counts.saved === 1 ? "is saved and stays" : "are saved and stay"} in Tuckaway. The other ${n(counts.left)} won't be imported.`
    : counts.total === 1
      ? "The 1 image isn't saved yet. It won't be imported."
      : `The ${n(counts.total)} images aren't saved yet. They won't be imported.`;

/**
 * `note`: the note before starting as it stood when Import was pressed
 * (USE-56), shown word for word while uploading. `since`: when Import was
 * pressed (USE-149): a sign-out on this device from then on means the import
 * isn't carried on here. When the batch view is first drawn, if left out.
 * `recorded`: the batch carries on from this device's record, read as Import
 * was pressed, so there is a record to check before this page writes one.
 */
export type Started = { batch: Batch; files: readonly (File | null)[]; note?: StartNote | null; since?: number; recorded?: boolean };

/**
 * Calls `act` at once, then after each change of the batch: at once when its
 * phase changes, otherwise at most every `ms`. Returns what stops it.
 */
function follow(store: ImportStore, ms: number, act: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let phase = store.get().phase;
  const now = () => {
    timer = null;
    act();
  };
  now();
  const stop = store.subscribe(() => {
    const next = store.get().phase;
    if (next !== phase) {
      phase = next;
      if (timer) clearTimeout(timer);
      now();
    } else if (!timer) {
      timer = setTimeout(now, ms);
    }
  });
  return () => {
    stop();
    if (timer) clearTimeout(timer);
  };
}

const IN_PROGRESS: readonly Phase[] = ["running", "paused", "offline"];
/** This tab sends, or carries on by itself: only then it has the browser's lock (USE-155). A minute's wait is "running". */
const SENDING: readonly Phase[] = ["running", "offline"];

/**
 * An import this page could still carry on: in progress, signed out, or
 * finished with failures to try again. Shown again, it is checked before
 * anything else (USE-149). Not one stopped with "Stop import", whose record
 * was dropped on purpose, nor one finished with nothing to try again, nor
 * one stopped by a limit or by another account.
 */
function resumable(batch: Batch): boolean {
  if (batch.phase === "finished") return isUnfinished(batch.entries);
  return IN_PROGRESS.includes(batch.phase) || batch.phase === "signed_out";
}

/**
 * Whether the page around `node` was really left: React hid it, as the
 * router hides a page it keeps (`display: none`), or took it out. Not so for
 * the extra clean-up that development's Strict Mode runs as a page arrives
 * or is shown again: the page is still shown, and the effect runs again at
 * once.
 */
function left(node: HTMLElement | null): "hidden" | "removed" | null {
  if (!node?.isConnected) return "removed";
  for (let element: HTMLElement | null = node; element; element = element.parentElement) {
    if (element.style.display === "none") return "hidden";
  }
  return null;
}

/**
 * Why a kept import can't be carried on here (USE-149): this device signed
 * out since the page started it; its record is gone, as when another tab
 * discarded, finished or stopped it; or its record can't be read.
 */
export type GoneWhy = "signed_out" | "ended" | "unreadable";

type Props = {
  owner: string;
  started: Started;
  /**
   * The import page's upload gate (USE-149, `@/lib/import/gate`), the same
   * for the page's life: every upload passes it. The page shows and hides it
   * from its own effects, so a hide closes it even before this view's first
   * effect has run, as when the page is left while "Import 400 images" waits
   * for the server.
   */
  gate: UploadGate;
  onImportMore(): void;
  /**
   * The import is over for this page (USE-149): the person ended it with
   * "Done" or "Go to your items", or a limit stopped it and the device's
   * record carries it on. The page is not shown again as it is now.
   */
  onOver(): void;
  /**
   * The import is not carried on (USE-149): shown again, or at "Resume",
   * the checks said why. Nothing more is sent or written; the page reads
   * the device's record, as on arrival, and says why. Null when there is
   * nothing to say: another tab sends an import, which the page then shows
   * (USE-155), or this one had nothing left to carry on.
   */
  onGone(why: GoneWhy | null): void;
  /** The phase as drawn, each time it changes and each time the page is shown (USE-149). */
  onPhase?(phase: Phase): void;
  /** The daily AI ceiling as the page last heard it (USE-38); each check brings it again. */
  budget?: BudgetStatus | null;
  /** The account's image allowance as the page last heard it (USE-166); each check brings it again. */
  dataBudget?: DataBudget | null;
  serverNow?: number;
};

export function BatchView({ owner, started, gate, onImportMore, onOver, onGone, onPhase, budget: firstBudget = null, dataBudget: firstDataBudget = null, serverNow = 0 }: Props) {
  const router = useRouter();
  // "Go to your items" goes home only from the page it was pressed on, if it is still shown when the record has gone (USE-201).
  const shown = usePageShown();
  // The shared state of saves made on home: another account puts the whole tab out of date (USE-172).
  const { dispatch: tell } = useSave();
  // Only one tab sends this account's import at a time (USE-155). The page
  // took the lock for an import that starts sending; this view lets it go,
  // and takes it again to carry on.
  const sender = sendingOf(owner);
  const [store] = useState(() => createImportStore(started.batch));
  const [driver] = useState(() =>
    createDriver(store, started.files, {
      prepare: (file) => prepareImage(file, shrinkImage),
      save: (input) => saveImage(fetcher, input, owner),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      mayUpload: () => mayUpload(),
      recorded: () => recorded(),
    }),
  );
  // The batch as drawn: from the store, while the page is shown (below).
  const [batch, setBatch] = useState(store.get);
  const counts = countsOf(batch.entries);
  const phase = batch.phase;
  const inProgress = IN_PROGRESS.includes(phase);
  const [confirm, setConfirm] = useState<null | { kind: "cancel" } | { kind: "leave"; href: string }>(null);
  // Emptied as a confirmation opens over the page: a screen reader reads again
  // what the regions still hold once it closes (USE-253).
  const asking = confirm !== null && inProgress;
  const [status, announce, clearStatus] = useRegion(asking);
  const [alert, alarm, clearAlert] = useRegion(asking);
  /**
   * What waits to be said isn't said any more (USE-253): after "Stop import" or
   * "Leave", and as a view shows whose heading is read with its paragraph,
   * which says how the import stands now.
   */
  function dropWaiting() {
    clearStatus();
    clearAlert();
  }
  const [reading, setReading] = useState<ReadCounts | null>(null);
  const [budget, setBudget] = useState<BudgetStatus | null>(firstBudget);
  const [dataBudget, setDataBudget] = useState<DataBudget | null>(firstDataBudget);
  // Every imported image still waiting, from the latest check, for the estimate (USE-56).
  const [importsWaiting, setImportsWaiting] = useState<number | null>(null);
  const clock = usePauseClock(serverNow);
  const paused = pausedNow(budget, clock.now);
  // The image allowance, when it is what holds the images back (USE-166).
  const hold = allowanceHold(dataBudget, paused, clock.now);
  // A pause is said once in a visit, whatever its kind, the first time a check reports one.
  const announcedPause = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const paragraph = useId();
  const announcedStart = useRef(false);
  // The button whose press is being checked (USE-149), which reads "Checking…" meanwhile.
  const [checking, setChecking] = useState<"first" | "retry" | null>(null);
  // A check under way: another press does nothing.
  const busy = useRef(false);
  // Writes the record unless this tab's session was signed out on purpose
  // since Import was pressed, or the owner is done with the import (threat 106).
  const [writer] = useState(() => createRecordWriter({ records: browserRecordStore(), owner, openedAt: started.since ?? Date.now(), now: Date.now }));

  // The page gives way once: the device, a check or the gate said why (USE-149).
  const gone = useRef(false);
  function giveWay(why: GoneWhy | null) {
    if (gone.current) return;
    gone.current = true;
    onGone(why);
  }

  /**
   * The upload gate, as the driver asks it before each upload (USE-149).
   * Closed by a sign-out on this device, the import is over for this page,
   * which gives way as Resume's first check would. Closed any other way while
   * the import runs, it pauses, so the page offers "Resume", whose checks open
   * the gate again. The same when this tab doesn't have the browser's lock,
   * as after the browser froze it: another tab may be sending (USE-155).
   */
  function mayUpload(): boolean {
    const closed = gate.closed();
    if (closed === null && sender.holds()) return true;
    if (closed === "signed_out") giveWay("signed_out");
    else if (store.get().phase === "running") store.dispatch({ type: "pause" });
    return false;
  }

  // --- the device's record -------------------------------------------------
  // Written while the import sends, and once more when it stops sending:
  // paused, by the person or as the page is hidden, waiting for the
  // connection, signed out, finished or stopped by a limit. After that,
  // nothing until the checks for carrying it on have passed (USE-149): not
  // as uploads under way finish, not when the page is shown, nor on "Leave",
  // nor when it is hidden again. So a record that another tab discarded
  // while this page was stopped is not written back. While this page still
  // sends, no other tab can discard it (USE-155).
  const mayWrite = useRef(true);
  function writeRecord() {
    if (mayWrite.current) void writer.write(store.get());
  }

  /**
   * Before each file, the driver waits until this device's record holds the
   * saves counted so far (USE-155). So a tab that closes leaves a record that
   * is behind by at most the two images on their way, and never ahead. While
   * nothing may be written, there is nothing to wait for: the import has
   * stopped sending.
   */
  function recorded(): Promise<void> {
    return mayWrite.current ? landed(writer.write(store.get())) : Promise.resolve();
  }

  /** Resolves once `write` has ended, or after 10 seconds: a store that hangs holds nothing up. */
  function landed(write: Promise<void>): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, RECORD_WAIT_MS);
      void write.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * This tab sends no more: other tabs may, once the last write has landed
   * (USE-155). So no write of this page brings back a record that another tab
   * dropped, or takes out what another tab saved.
   */
  function sendsNoMore() {
    sender.release(landed(writer.settled()));
  }

  /** While another tab sends an import, its record stays (USE-155). */
  function dropRecord(): Promise<boolean> {
    return sender.only(() => writer.drop(store.get().importId));
  }

  /**
   * "Stop import". Paused here, the import may be sent by another tab now:
   * then nothing is stopped or said to be, and the page shows that (USE-155).
   */
  async function stopImport() {
    setConfirm(null);
    const stopped = await sender.only(() => {
      dropWaiting();
      store.dispatch({ type: "cancel" });
      return writer.drop(store.get().importId);
    });
    if (!stopped) giveWay(null);
  }

  /**
   * What this device says of the import now, with no request: `held` while
   * it may still be carried on here, or why not. This page's own writes land
   * before its record is read. It is asked only once the import has stopped
   * sending, so nothing more is written when the page gives way.
   *
   * The record is read to notice another tab discarding, finishing or
   * stopping the import. Where it can't tell, the record isn't asked and
   * the sign-out check still holds (the coordinator's decision for USE-149's
   * last round): there was none for this page to carry on from, and it never
   * managed to write one (no store, writes that fail, or a new import drawn
   * while the page was hidden), or the device can't read it now.
   *
   * What the record holds as saved is saved here from then on: another tab
   * may have carried the import on meanwhile, and this page's next write
   * must not take those saves out of the record again (USE-155).
   */
  async function onDevice(): Promise<"held" | GoneWhy> {
    if (writer.signedOut()) return "signed_out";
    await writer.settled();
    if (!started.recorded && !writer.wrote()) return "held";
    const found = await readImport(browserRecordStore(), owner, store.get().importId);
    if (found === "unavailable") return "held";
    if (typeof found === "string") return found === "gone" ? "ended" : "unreadable";
    store.dispatch({ type: "recorded", saved: new Set(found.entries.filter((entry) => entry.state === "saved").map((entry) => entry.itemId)) });
    return "held";
  }

  /**
   * The import while the page is shown: the batch is drawn (at most every
   * 250ms, except when its phase changes), its record written while that is
   * allowed (at most every second, likewise; each save is written at once,
   * by `recorded`), and the connection followed. When it stops sending, the
   * lock goes. Returns what hiding does.
   */
  function watch(): () => void {
    const stopDrawing = follow(store, REDRAW_MS, () => setBatch(store.get()));
    const stopWriting = follow(store, RECORD_MS, () => {
      const now = store.get().phase;
      writeRecord();
      if (now !== "running") mayWrite.current = false;
      if (!SENDING.includes(now)) sendsNoMore();
    });
    const offline = () => store.dispatch({ type: "offline" });
    // Back online: an import whose connection was lost carries on, after the checks.
    const online = () => {
      if (store.get().phase === "offline") void afterChecks("first", resume);
    };
    // The browser is about to freeze this tab, or to keep the page for "Back":
    // nothing here runs then, so the import pauses and another tab may send
    // it (USE-155). Awake again, it carries on by itself, after the checks, as
    // when the connection comes back.
    let halted = false;
    const halt = () => {
      if (SENDING.includes(store.get().phase)) {
        halted = true;
        store.dispatch({ type: "pause" });
      }
      sender.release();
    };
    const wake = () => {
      if (halted && store.get().phase === "paused") void afterChecks("first", resume);
      halted = false;
    };
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) wake();
    };
    // This tab comes back to the front: another one may have carried the import
    // on meanwhile. As when the page is shown again, its saves are taken in,
    // or the page gives way (USE-155).
    const front = async () => {
      const as = { shown: showings.current, phase: store.get().phase };
      if (document.visibilityState !== "visible" || busy.current || SENDING.includes(as.phase) || !resumable(store.get())) return;
      const found = await onDevice();
      if (found !== "held" && !busy.current && showings.current === as.shown && store.get().phase === as.phase) giveWay(found);
    };
    const onVisible = () => void front();
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("freeze", halt);
    window.addEventListener("pagehide", halt);
    document.addEventListener("resume", wake);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("freeze", halt);
      window.removeEventListener("pagehide", halt);
      document.removeEventListener("resume", wake);
      window.removeEventListener("pageshow", back);
      stopDrawing();
      stopWriting();
    };
  }

  /** Sends what waits, and follows the connection as it is now. */
  function send() {
    driver.start();
    if (typeof navigator !== "undefined" && navigator.onLine === false) store.dispatch({ type: "offline" });
  }

  // --- the page shown, hidden and shown again --------------------------------
  // The router keeps a page that is left, hidden, and shows the same one
  // again (USE-149). Leaving pauses the import: uploads under way finish, and
  // nothing more is sent. Shown again, a kept import never carries on by
  // itself: whatever paused it, it shows paused, with "Resume". Until this
  // device has said it may still be carried on (no sign-out since Import was
  // pressed, and its record still here), nothing is drawn, written, sent or
  // asked of the server; if not, the page gives way.
  //
  // The upload gate tells arrival from a return: it is open only when Import
  // was pressed on this page and the page has been shown since. A batch drawn
  // while the page was hidden, as when the page was left while "Import 400
  // images" waited for the server, is a return the first time it is shown.
  // Development's Strict Mode runs the clean-up and the effect once more as
  // the page arrives, with the page still shown: the gate stays open, and the
  // import goes on.
  const place = useRef<"arrived" | "left" | "back">("arrived");
  // Changes each time the page is shown or hidden: a check that a hide cut short is dropped.
  const showings = useRef(0);
  // Counts the device's answers once shown again: the server is asked how reading goes only after one (below).
  const [answered, setAnswered] = useState(0);
  // On arrival, as the button that started the import goes, and each time the
  // router shows the page again: in the task that draws it (USE-251).
  useLayoutEffect(() => heading.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    // On arrival, and each time the router shows the page again.
    const node = heading.current;
    gate.show();
    showings.current += 1;
    let live = true;
    let hide: (() => void) | null = null;
    // Never said anything yet: shown for the first time, or Strict Mode's second run of that.
    const first = !announcedStart.current;
    if (gate.closed() === null) {
      if (first) {
        announcedStart.current = true;
        announce(`Import started: ${images(store.get().entries.length)}.`);
      }
      hide = watch();
      send();
    } else {
      place.current = "left";
      // Drawn while the page was hidden, it hasn't written its record: nothing is, until Resume passes.
      mayWrite.current = false;
      // Kept, it was paused as it was hidden. Drawn hidden, it may still be running.
      store.dispatch({ type: "pause" });
      if (!resumable(store.get())) {
        place.current = "back";
        hide = watch();
      } else {
        void onDevice().then((found) => {
          if (!live) return;
          if (found !== "held") return giveWay(found);
          place.current = "back";
          setAnswered((count) => count + 1);
          hide = watch();
          // Started paused, because the server created it after the page was
          // left: it says so, as an import left running says it when shown again.
          if (first && started.batch.phase === "paused") {
            announcedStart.current = true;
            announce("Import paused.");
          }
        });
      }
    }
    return () => {
      live = false;
      showings.current += 1;
      busy.current = false;
      setChecking(null);
      hide?.();
      const how = left(node);
      if (!how) return;
      // Hidden, the gate stays shut until a press on the shown page opens it.
      // Taken out, this view's last press is spent.
      if (how === "hidden") gate.hide();
      else gate.disarm();
      // The import that was sending, or waiting for the connection, waits for
      // "Resume" now: no further file is prepared, and one whose last uploads
      // end while the page is hidden isn't finished without it. Its record is
      // written once more, as it is now. The return, above, sees to the rest.
      store.dispatch({ type: "pause" });
      writeRecord();
      mayWrite.current = false;
      sendsNoMore();
      // Shown again, the page can be pressed before this effect has run: until
      // it has, a press does nothing. One let through would be dropped as this
      // runs, and its button would stay on "Checking…".
      place.current = "left";
    };
    // Once for this import: the store, the driver, the gate and the owner do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver, store]);

  // The server turned the import away (USE-149): an upload, the reading check
  // or Resume's session check says this tab is signed out, or signed in to
  // another account. A sign-out on this device since Import was pressed is
  // why, whoever is signed in now: the page gives way and says so, as when
  // the gate is the first to notice. The sign-out took the record with it, so
  // "choose the same images to carry on" would no longer be true. Otherwise
  // the import stops as the server said, and another account closes the gate
  // for good.
  useEffect(() => {
    let last = store.get();
    const told = () => {
      const before = last;
      last = store.get();
      const now = last.phase;
      const turnedAway = now !== before.phase && (now === "signed_out" || now === "account_changed");
      // The sign-out stopped only an import that could still be carried on: one that had finished isn't said to have stopped.
      if (turnedAway && writer.signedOut()) return giveWay(resumable(before) ? "signed_out" : null);
      if (now === "account_changed") {
        gate.accountChanged();
        tell({ type: "account_changed" });
      }
    };
    told();
    const stop = store.subscribe(told);
    return () => void stop();
    // `giveWay` acts once in this view's life, whichever drawing it comes from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate, store, writer, tell]);

  // --- "Resume" and the other ways on, after their checks --------------------
  /**
   * "Resume", "Try now", "Try 9 again" and the connection coming back while
   * the page is shown carry the import on only after these checks, made on
   * every press in this order, before anything is sent or written (USE-149):
   * this device hasn't signed out since the page started the import; the
   * server says this tab is still signed in as this account, as the export's
   * Save asks it (with no answer, the checks go on: the server still refuses
   * any upload for another account or none); no other tab of this browser is
   * sending, and none can from then on (USE-155); and this device holds the
   * import's record, read just then. Hidden meanwhile, or stopped some other
   * way ("Stop import", a refused upload), the answer is dropped. The button
   * reads "Checking…" for at least 600ms, and the record is read after that,
   * so it is still the last thing checked. Once they
   * pass, the press opens the upload gate, and carrying on writes the record
   * first, as it is, then sends. The gate is opened as of the press, so a
   * sign-out on this device while the checks ran still keeps it shut.
   */
  async function afterChecks(button: "first" | "retry", carryOn: () => void) {
    if (busy.current) return;
    busy.current = true;
    setChecking(button);
    const press = gate.press();
    const shownAs = showings.current;
    const phaseAs = store.get().phase;
    const still = () => showings.current === shownAs && store.get().phase === phaseAs;
    const passed = await checks(still);
    // Hidden meanwhile: the clean-up let the button and the lock go, and a press since may be checking.
    if (showings.current !== shownAs) return;
    busy.current = false;
    setChecking(null);
    if (!passed || !gate.arm(press)) {
      if (!SENDING.includes(store.get().phase)) sendsNoMore();
      return;
    }
    mayWrite.current = true;
    carryOn();
    // "Try now", or the connection back, with the browser still offline: the
    // import waits for the connection as before, and says so again (design
    // review, final round of USE-149).
    if (phaseAs === "offline" && store.get().phase === "offline") alarm(offlineText());
  }

  async function checks(still: () => boolean): Promise<boolean> {
    if (writer.signedOut()) {
      giveWay("signed_out");
      return false;
    }
    const seen = new Promise((resolve) => setTimeout(resolve, CHECKING_MIN_MS));
    const session = await sessionVerdict(fetcher, owner);
    if (!still()) return false;
    // A sign-out on this device while the server answered is told by the next check, whoever is signed in now.
    if (!writer.signedOut() && (session === "signed_out" || session === "account_changed")) {
      stopFor(session);
      return false;
    }
    await seen;
    if (!still()) return false;
    // Before the record is read, so that no other tab saves an image between the two (USE-155).
    const given = await sender.take();
    if (!still()) {
      // Taken as the page was hidden, after its clean-up let go.
      if (given) sendsNoMore();
      return false;
    }
    if (!given) {
      giveWay(null);
      return false;
    }
    const found = await onDevice();
    if (!still()) return false;
    if (found === "held") return true;
    giveWay(found);
    return false;
  }

  /**
   * The server says this tab is signed out, or signed in to another account:
   * the import stops as a refused upload stops it. A summary's "Try 9 again"
   * reaches "You've been signed out" the same way, through the retry it asked
   * for, with nothing sent.
   */
  function stopFor(session: "signed_out" | "account_changed") {
    if (session === "signed_out" && store.get().phase === "finished") store.dispatch({ type: "retry" });
    store.dispatch({ type: session });
  }

  function resume() {
    store.dispatch({ type: "resume" });
    send();
  }

  /** The "Connection lost" alert, with the counts as they are now. */
  function offlineText() {
    const { saved, total } = countsOf(store.get().entries);
    return `Connection lost. ${n(saved)} of ${n(total)} saved. The import carries on when you're back online.`;
  }

  // --- where focus goes when the import ends --------------------------------
  // In the task that draws the end, before anything is painted (USE-251): the
  // buttons of an import under way go with it. A confirmation that was open
  // has closed by now, so the page can take focus: its effect runs first.
  const drawn = useRef<Phase>(started.batch.phase);
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = phase;
    if (before !== phase && !IN_PROGRESS.includes(phase)) heading.current?.focus();
  }, [phase]);

  // --- what is said when the phase changes ---------------------------------
  const previous = useRef<Phase>(started.batch.phase);
  useEffect(() => {
    onPhase?.(phase);
    const before = previous.current;
    previous.current = phase;
    if (before === phase) return;
    // A confirmation open when the import ended goes with it (its `open` is
    // already false from this render); the state follows once drawn.
    if (!IN_PROGRESS.includes(phase)) requestAnimationFrame(() => setConfirm(null));
    // Back online: the "Connection lost" alert is no longer true.
    if (before === "offline" && phase !== "offline") clearAlert();
    const { saved, total, failed } = countsOf(store.get().entries);
    switch (phase) {
      case "paused":
        announce("Import paused.");
        break;
      case "running":
        if (before === "paused" || before === "offline") announce("Import resumed.");
        break;
      case "offline":
        alarm(offlineText());
        break;
      case "cancelled": {
        // Uploads under way when Cancel was pressed still finish: the count is
        // said once they have, as the heading shows it (at most 15 s later).
        const until = Date.now() + 15_000;
        const sayWhenIdle = () => {
          if (driver.busy() && Date.now() < until) return void setTimeout(sayWhenIdle, 250);
          announce(`Import stopped. ${n(countsOf(store.get().entries).saved)} saved.`);
        };
        sayWhenIdle();
        break;
      }
      case "finished":
        announce(failed > 0 ? `Import finished. ${n(saved)} of ${n(total)} imported, ${n(failed)} couldn't be.` : `Import finished. ${n(saved)} of ${n(total)} imported.`);
        break;
      case "limited": {
        // Its end screen says to open Import and choose the same images: the page reads the record when shown again.
        onOver();
        const end = limitEndOf(store.get(), Date.now());
        if (end?.kind === "daily") announce(end.announcement);
        else dropWaiting();
        break;
      }
      // These two, and the item and space limits above, say nothing here, and
      // what waited isn't said either: focus goes to the heading, which is
      // read with its paragraph (USE-253).
      case "signed_out":
      case "account_changed":
        dropWaiting();
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Effects run again each time the page is shown. Shown again, the import is
  // drawn as it was left, sending, until this device has been read, while it
  // is paused already: nothing is said for that drawing (USE-149).
  const sending = () => store.get().phase === "running";

  // Tuckaway is busy (USE-162): said once, and its note stays until the import moves again.
  const busyWait = phase === "running" && batch.busy;
  // Waiting out a minute of too many requests (USE-116) is said once each time it starts.
  // Busy's words win: the minute's would give the wrong cause.
  const waiting = phase === "running" && batch.waiting > 0 && !busyWait;
  useEffect(() => {
    if (waiting && sending()) announce(IMPORT_WAITING_STATUS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  useEffect(() => {
    if (busyWait && sending()) announce(BUSY_IMPORT_STATUS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busyWait]);

  // 25, 50 and 75% saved, at most one every 30 seconds.
  const quarters = useRef<QuarterMemory>({ quarter: 0, at: null });
  useEffect(() => {
    if (phase !== "running" || !sending()) return;
    const said = quarterAnnouncement(countsOf(store.get().entries), quarters.current, Date.now());
    if (!said) return;
    quarters.current = said.memory;
    if (said.text) announce(said.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts.saved, phase]);

  // --- the screen stays on while the import runs ---------------------------
  useEffect(() => {
    if (phase !== "running" || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let live = true;
    const request = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock
        .request("screen")
        .then((sentinel) => {
          if (live) lock = sentinel;
          else void sentinel.release();
        })
        // Nothing is shown if the browser refuses.
        .catch(() => {});
    };
    request();
    document.addEventListener("visibilitychange", request);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", request);
      void lock?.release().catch(() => {});
    };
  }, [phase]);

  // --- reading: counts from the server, which may start reading ------------
  const stopped = phase === "signed_out" || phase === "account_changed";
  const done = phase === "finished" || phase === "cancelled" || phase === "limited";
  const allRead = useRef(false);
  // Nothing more is read for a batch whose analysis the setting stopped (USE-54): no more checks.
  const analysisStopped = batch.analysisStopped;
  useEffect(() => {
    if (batch.skipAi || analysisStopped || stopped) return;
    // Shown again, the device is read before the server is asked anything (USE-149).
    if (place.current === "left") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let live = true;
    const tick = async () => {
      const current = store.get();
      if (countsOf(current.entries).saved > 0) {
        const result = await checkImport(fetcher, current.importId, owner);
        if (!live) return;
        if (!result.ok) {
          if (result.error === "signed_out" || result.error === "account_changed") return store.dispatch({ type: result.error });
        } else {
          if (result.skipAi === true) {
            // Said once: the check stops here, and the device's record keeps it.
            store.dispatch({ type: "analysis_stopped" });
            announce("Analysis stopped for this import.");
            return;
          }
          setReading(result.counts);
          // Null for this check when it could not be read: no estimate until the next.
          setImportsWaiting(result.importsWaiting);
          // Null while nothing waits, when it says nothing anyway.
          setDataBudget(result.dataBudget);
          if (result.budget) setBudget(result.budget);
          const said = result.counts.pending > 0 && !announcedPause.current ? pauseSaid(result.budget, result.dataBudget, Date.now()) : null;
          if (said) {
            announcedPause.current = true;
            announce(said);
          }
          if (done && result.counts.pending === 0) {
            if (!allRead.current && result.counts.ready + result.counts.failed > 0) {
              allRead.current = true;
              announce(allReadText(result.counts.ready, result.counts.failed));
            }
            return;
          }
        }
      }
      timer = setTimeout(() => void tick(), CHECK_MS);
    };
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch.skipAi, analysisStopped, stopped, done, answered]);

  // --- leaving with the app's own controls asks first ----------------------
  useEffect(() => {
    if (!inProgress) return;
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("header a") : null;
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      setConfirm({ kind: "leave", href: link.getAttribute("href") ?? "/" });
    };
    // Before the app's own handlers, which follow the link.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [inProgress]);

  // --- actions --------------------------------------------------------------
  function firstButton() {
    // Shown again and not yet checked, the page shows the import as it was left: a press does nothing.
    if (place.current === "left") return;
    if (store.get().phase === "running") return store.dispatch({ type: "pause" });
    void afterChecks("first", resume);
  }

  function retry() {
    if (place.current === "left") return;
    void afterChecks("retry", () => {
      const again = countsOf(store.get().entries).retryable;
      setConfirm(null);
      store.dispatch({ type: "retry" });
      announce(`Trying ${n(again)} again.`);
      heading.current?.focus();
      driver.start();
    });
  }

  function finish(to: "home" | "more") {
    if (to === "home") onOver();
    void dropRecord().then(() => {
      if (to === "more") onImportMore();
      else if (shown()) router.push("/");
    });
  }

  const lists = failureLists(batch.entries);
  // The end state when one of the account's limits stopped the import (USE-102).
  const end = limitEndOf(batch, clock.now);
  // Stopped with nothing said but the heading that takes focus, and its paragraph (USE-253).
  const readTogether = phase === "signed_out" || phase === "account_changed" || end?.kind === "items";
  // Every image saved, and they were all imports had left today (USE-189): nothing more fits today.
  const doneToday = doneTodayOf(batch, counts, clock.now);
  // The note before starting stays while uploading, and goes for the rest of
  // the visit once the Reading block takes over, "Try 9 again" included.
  const [noteDone, setNoteDone] = useState(false);
  if (done && !noteDone) setNoteDone(true);
  const startNote = !noteDone && IN_PROGRESS.includes(phase) ? (started.note ?? null) : null;

  return (
    <Page>
      {/* Keyed by the phase, so each new status line is put in afresh and fades in (look A, moment 14). */}
      <Status key={phase} phase={phase} saved={counts.saved} end={end} />
      <Heading key={readTogether ? `heading-${phase}` : "heading"} headingRef={heading} afterStatus describedBy={readTogether ? paragraph : undefined}>
        {end?.heading ?? headingOf(phase, counts)}
      </Heading>
      {end ? (
        <p id={paragraph} className="mt-3 text-body-sm text-muted">
          {end.paragraph}
        </p>
      ) : doneToday ? (
        <p className="mt-3 text-body-sm text-muted">{doneToday}</p>
      ) : (
        <Paragraph id={paragraph} phase={phase} counts={counts} />
      )}

      {phase === "account_changed" ? null : (
        <>
          {IN_PROGRESS.includes(phase) || phase === "signed_out" ? <ProgressBar done={counts.saved} total={counts.total} paused={phase !== "running"} /> : null}
          <Counts
            counts={[
              { label: "Saved", value: counts.saved },
              { label: "Left", value: counts.left },
              { label: "Couldn't import", value: counts.failed, danger: counts.failed > 0, icon: counts.failed > 0 ? <ErrorIcon /> : undefined },
            ]}
          />
          <div className="mt-4 flex flex-col gap-2">
            {/* Under the counts while it waits a minute by itself (USE-116). */}
            {waiting ? <Note icon={<ClockIcon />}>{IMPORT_WAITING_TEXT}</Note> : null}
            {busyWait ? <Note icon={<ClockIcon />}>{BUSY_IMPORT_TEXT}</Note> : null}
            {phase === "running" ? (
              <>
                <Note icon={<PhoneIcon />} className="md:hidden">
                  Keep this screen open. If you switch apps or lock the phone, the import waits until you come back.
                </Note>
                <Note icon={<WindowIcon />} className="max-md:hidden">
                  Keep this tab open. You can use other tabs meanwhile.
                </Note>
              </>
            ) : null}
            {done ? null : <AnalyzeNote skipAi={batch.skipAi} stopped={batch.analysisStopped} count={counts.total} />}
            {/* Not while the setting has stopped this batch's analysis: then nothing more is read. */}
            {startNote && !batch.analysisStopped ? <StartNoteLine note={startNote} /> : null}
          </div>
        </>
      )}

      {done ? (
        <Reading
          skipAi={batch.skipAi}
          stopped={batch.analysisStopped}
          saved={counts.saved}
          reading={reading}
          pause={budget && paused ? { budget, paused, now: clock.now, inBrowser: clock.inBrowser } : null}
          allowance={hold ? { budgetBytes: hold.budgetBytes, time: clock.inBrowser ? allowanceTime(hold.resetsAt, clock.now) : null } : null}
          days={estimateDays(importsWaiting, budget?.importPace)}
        />
      ) : null}

      <div className={BUTTONS}>
        {IN_PROGRESS.includes(phase) ? (
          <>
            {/* One element in every state, so focus stays on it when its label changes. Primary below 768px while paused. Busy while its checks run, keeping focus. */}
            <Button
              id="import-first"
              variant={phase === "running" ? "outlined" : "primary"}
              onClick={firstButton}
              aria-disabled={checking === "first" || undefined}
              className={`${phase === "running" ? "" : FIRST_WIDE} ${BUTTON_WIDTH}`}
            >
              {/* As wide as its widest label, whatever it says, so "Cancel import" beside it stays where it is (USE-393). */}
              <SizedAs label={CHECKING}>{checking === "first" ? CHECKING : phase === "running" ? "Pause" : phase === "paused" ? "Resume" : "Try now"}</SizedAs>
            </Button>
            <Button variant="outlined" onClick={() => setConfirm({ kind: "cancel" })} className={BUTTON_WIDTH}>
              Cancel import
            </Button>
          </>
        ) : null}
        {phase === "signed_out" ? (
          // A plain link, so the sign-in page loads as a new document.
          <a href={SIGN_IN_PATH} className={`${BUTTON_LINK.primary} ${BUTTON_WIDTH}`}>
            Sign in again
          </a>
        ) : null}
        {phase === "account_changed" ? <ReloadOrHome variant="primary" className={BUTTON_WIDTH} /> : null}
        {phase === "limited" ? (
          // The device's record stays: choosing the same images carries the import on another day.
          <Link href="/" prefetch={false} className={`${BUTTON_LINK.primary} ${BUTTON_WIDTH}`}>
            Go to your items
          </Link>
        ) : null}
        {phase === "cancelled" || (phase === "finished" && counts.failed === 0) ? (
          <>
            <Link
              href="/"
              prefetch={false}
              onClick={() => {
                onOver();
                void dropRecord();
              }}
              className={`${BUTTON_LINK.primary} ${BUTTON_WIDTH}`}
            >
              Go to your items
            </Link>
            {/* Not when imports are done for today: whatever is chosen next wouldn't fit (USE-189). */}
            {doneToday ? null : (
              <Button variant="outlined" onClick={() => finish("more")} className={BUTTON_WIDTH}>
                Import more
              </Button>
            )}
          </>
        ) : null}
        {phase === "finished" && counts.failed > 0 ? (
          <>
            {counts.retryable > 0 ? (
              <Button variant="primary" onClick={retry} aria-disabled={checking === "retry" || undefined} className={`${BUSY} ${BUTTON_WIDTH}`}>
                <KeptSize waiting={checking === "retry"}>{checking === "retry" ? CHECKING : `Try ${n(counts.retryable)} again`}</KeptSize>
              </Button>
            ) : null}
            <Button variant={counts.retryable > 0 ? "outlined" : "primary"} onClick={() => finish("home")} className={BUTTON_WIDTH}>
              Done
            </Button>
          </>
        ) : null}
      </div>

      {phase === "account_changed" ? null : (
        <>
          <FailureList id="import-retryable" label="Couldn't upload" rows={lists.retryable} showAllName="that couldn't be uploaded" />
          <FailureList id="import-permanent" label="Can't be imported" rows={lists.permanent} showAllName="that can't be imported" />
          {lists.permanent.some((row) => row.reason === "unsupported_type") ? (
            <Note icon={<InfoIcon />} className="mt-3">
              Photos saved as HEIC, as iPhones do by default, can&apos;t be imported. Screenshots can.
            </Note>
          ) : null}
        </>
      )}

      {/* The only live parts of the page. Never a count as it changes, and never a file name. */}
      <p role="status" className="sr-only">
        {status}
      </p>
      <p role="alert" className="sr-only">
        {alert}
      </p>

      <Confirm
        open={confirm?.kind === "cancel" && inProgress}
        heading="Stop this import?"
        text={stopText(counts)}
        primary="Stop import"
        secondary="Keep importing"
        safe="secondary"
        onPrimary={() => {
          void stopImport();
        }}
        onSecondary={() => setConfirm(null)}
        onDismiss={() => setConfirm(null)}
      />
      <Confirm
        open={confirm?.kind === "leave" && inProgress}
        heading="Leave the import?"
        text={leaveText(counts)}
        primary="Keep importing"
        secondary="Leave"
        safe="primary"
        onPrimary={() => setConfirm(null)}
        onSecondary={() => {
          const href = confirm?.kind === "leave" ? confirm.href : "/";
          setConfirm(null);
          dropWaiting();
          store.dispatch({ type: "pause" });
          writeRecord();
          router.push(href);
        }}
        onDismiss={() => setConfirm(null)}
      />
    </Page>
  );
}

function Spinner() {
  return (
    <>
      <SpinnerIcon size={20} className="animate-spin motion-reduce:hidden" />
      <ClockIcon size={20} className="hidden motion-reduce:block" />
    </>
  );
}

/** The end state of an import a limit stopped, or null for any other. Exported for tests. */
export function limitEndOf(batch: Batch, now: number): LimitEnd | null {
  if (batch.phase !== "limited" || !batch.limit) return null;
  return limitEnd(batch.limit, countsOf(batch.entries), now, {}, batch.day);
}

/**
 * Finished's paragraph when every image was saved and they were exactly
 * what imports had left today (docs/DESIGN.md, "Limits", section 4,
 * USE-189), or null when Finished reads as before. Exported for tests.
 */
export function doneTodayOf(batch: Batch, counts: BatchCounts, now: number): string | null {
  if (batch.phase !== "finished" || counts.failed > 0 || counts.saved === 0) return null;
  return importsDoneText(batch.day, now);
}

function Status({ phase, saved, end }: { phase: Phase; saved: number; end: LimitEnd | null }) {
  switch (phase) {
    case "limited":
      return end?.kind === "items" ? (
        <StatusLine icon={<StopIcon size={20} />}>{end.status}</StatusLine>
      ) : (
        <StatusLine icon={<PauseCircleIcon size={20} />} tone="pending">
          {end?.status ?? "Done for today"}
        </StatusLine>
      );
    case "running":
      return (
        <StatusLine icon={<Spinner />} tone="pending">
          Importing…
        </StatusLine>
      );
    case "paused":
      return <StatusLine icon={<PauseIcon size={20} />}>Paused</StatusLine>;
    case "offline":
      return <StatusLine icon={<CloudOffIcon size={20} />}>Paused</StatusLine>;
    case "signed_out":
      return <StatusLine icon={<PadlockIcon size={20} />}>Paused</StatusLine>;
    case "account_changed":
      return (
        <StatusLine icon={<ErrorIcon size={20} />} tone="danger">
          Stopped
        </StatusLine>
      );
    case "cancelled":
      return <StatusLine icon={<StopIcon size={20} />}>Stopped</StatusLine>;
    case "finished":
      return saved === 0 ? (
        <StatusLine icon={<ErrorIcon size={20} />} tone="danger">
          Not imported
        </StatusLine>
      ) : (
        <StatusLine icon={<CheckCircleIcon size={20} />}>Done</StatusLine>
      );
  }
}

/** Exported for tests. */
export function headingOf(phase: Phase, counts: BatchCounts): string {
  switch (phase) {
    case "running":
      return `Importing ${screenshots(counts.total)}`;
    case "paused":
      return "Import paused";
    case "offline":
      return "Connection lost";
    case "signed_out":
      return "You've been signed out";
    case "account_changed":
      return "Import stopped";
    case "cancelled":
    case "limited":
      if (phase === "limited" && counts.saved === 0) return "Nothing was imported";
      return `${n(counts.saved)} of ${n(counts.total)} imported`;
    case "finished":
      if (counts.saved === 0) return "Nothing was imported";
      if (counts.failed === 0) return `${screenshots(counts.total)} imported`;
      return `${n(counts.saved)} of ${n(counts.total)} imported`;
  }
}

/** Exported for tests. */
export function Paragraph({ phase, counts, id }: { phase: Phase; counts: BatchCounts; id?: string }) {
  const saved = `${n(counts.saved)} of ${n(counts.total)} saved.`;
  let text: string | null = null;
  switch (phase) {
    case "paused":
      text = `${saved} Nothing more is uploaded until you resume.`;
      break;
    case "offline":
      text = `${saved} The import carries on by itself when you're back online.`;
      break;
    case "signed_out":
      text = `${saved} Sign in again, then open Import and choose ${sameImages(counts.total)} to carry on.`;
      break;
    case "account_changed":
      text = "This tab is signed in to a different account now. Nothing more was uploaded. Reload to continue as that account.";
      break;
    case "cancelled":
      // With nothing saved it names the import's images, not Left: failed files weren't imported either (USE-91).
      if (counts.saved === 0) text = counts.total === 1 ? "You stopped the import. The 1 image wasn't imported." : `You stopped the import. The ${n(counts.total)} images weren't imported.`;
      else text = `You stopped the import. The other ${n(counts.left)} ${counts.left === 1 ? "wasn't" : "weren't"} imported.`;
      break;
    case "finished":
      if (counts.saved === 0) text = counts.total === 1 ? `The 1 image couldn't be saved. ${listedBelow(1)}` : `None of the ${n(counts.total)} images could be saved. ${listedBelow(counts.total)}`;
      else if (counts.retryable > 0) text = `${n(counts.failed)} couldn't be imported. ${listedBelow(counts.failed)}`;
      else if (counts.failed > 0) text = `${n(counts.failed)} can't be imported. ${listedBelow(counts.failed)}`;
      break;
  }
  return text ? (
    <p id={id} className="mt-3 text-body-sm text-muted">
      {text}
    </p>
  ) : null;
}

/**
 * What a check's pause says, said once a visit whatever its kind, or null
 * when nothing holds reading back. The image allowance (USE-166) ranks after
 * "off" and "credit" and before every daily pause. Exported for tests.
 */
export function pauseSaid(budget: BudgetStatus | null, dataBudget: DataBudget | null, now: number): string | null {
  const pausedAt = budget ? pausedNow(budget, now) : null;
  const held = allowanceHold(dataBudget, pausedAt, now);
  if (held) return importPausedSaid(allowanceTime(held.resetsAt, now));
  return budget && pausedAt ? pauseAnnouncement(budget, pausedAt, now) : null;
}

/** Reading, under the paragraph of Finished and Cancelled: from the server's check. */
type Pause = { budget: BudgetStatus; paused: NonNullable<BudgetStatus["paused"]>; now: number; inBrowser: boolean };

/**
 * Exported for tests. `days`: how long every imported image still waiting
 * may take (USE-56), or null for no estimate. `allowance`: the image
 * allowance holds the images back (USE-166), with the time it starts again,
 * or null for the server's render; it wins over `pause`, which the caller
 * has already ranked.
 */
export function Reading({
  skipAi,
  stopped = false,
  saved,
  reading,
  pause,
  allowance = null,
  days = null,
}: {
  skipAi: boolean;
  stopped?: boolean;
  saved: number;
  reading: ReadCounts | null;
  pause: Pause | null;
  allowance?: { budgetBytes: number; time: string | null } | null;
  days?: number | null;
}) {
  if (saved === 0) return null;
  // The page cannot tell images read before the change from those it
  // stopped, so there are no Read, Waiting or Not read counts (USE-54).
  if (stopped && !skipAi) {
    return (
      <div className="mt-4">
        <StoppedNote />
      </div>
    );
  }
  if (skipAi) {
    return (
      <div className="mt-4">
        <Note icon={<EyeOffIcon />}>{saved === 1 ? "Not analyzed. It's in your list now; search won't find it." : "Not analyzed. They're in your list now; search won't find them."}</Note>
      </div>
    );
  }
  const waiting = reading ? reading.pending : saved;
  return (
    <section aria-labelledby="import-reading" className="mt-8">
      <h2 id="import-reading" className={SECTION_LABEL}>
        Reading
      </h2>
      <Counts
        className="mt-2"
        counts={[
          { label: "Read", value: reading?.ready ?? 0 },
          { label: "Waiting", value: waiting, icon: <ClockIcon className="text-pending" /> },
          // Saved, so never red: the label names the count, as Read and Waiting do (USE-207).
          { label: "Not read", value: reading?.failed ?? 0, icon: (reading?.failed ?? 0) > 0 ? <InfoIcon className="text-muted" /> : undefined },
        ]}
      />
      {waiting > 0 && allowance ? (
        // While the image allowance holds them back (USE-166), keeping the screen open reads nothing faster.
        <AllowanceNotice lines={importReadingNotice(allowance.budgetBytes, waiting, days !== null && days >= 1 ? days : null, allowance.time)} className="mt-3" />
      ) : waiting > 0 && pause ? (
        // While a daily AI ceiling holds reading back, keeping the screen open reads nothing faster (USE-38).
        <PausedNotice budget={pause.budget} paused={pause.paused} now={pause.now} inBrowser={pause.inBrowser} where={{ place: "import", waiting, days }} className="mt-3" />
      ) : (
        <>
          <p className="mt-3 text-meta text-muted">
            {waiting > 0 ? leaveOpenText(waiting) : allReadText(reading?.ready ?? 0, reading?.failed ?? 0)}
          </p>
          {/* Updated quietly by each check, never announced (USE-56). */}
          {waiting > 0 && days !== null && days >= 1 ? <p className="mt-1 text-meta text-muted">{readingEstimate(days, waiting)}</p> : null}
        </>
      )}
    </section>
  );
}
