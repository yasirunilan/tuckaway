"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { BUTTON_LINK, Button } from "@/components/button";
import { CheckCircleIcon, ClockIcon, CloudOffIcon, ErrorIcon, EyeOffIcon, InfoIcon, PadlockIcon, PauseCircleIcon, PauseIcon, PhoneIcon, SpinnerIcon, StopIcon, WindowIcon } from "@/components/icons";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { estimateDays, pauseAnnouncement, pausedNow, readingEstimate, type StartNote } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import { checkImport, type ReadCounts } from "@/lib/import/client";
import { browserRecordStore, holdsImport } from "@/lib/import/manifest";
import { createDriver, createImportStore, type ImportStore } from "@/lib/import/run";
import { createRecordWriter } from "@/lib/import/writer";
import { IMPORT_WAITING_STATUS, IMPORT_WAITING_TEXT } from "@/lib/limits/slow-down";
import { limitEnd, type LimitEnd } from "@/lib/limits/words";
import { countsOf, failureLists, isUnfinished, quarterAnnouncement, type Batch, type Counts as BatchCounts, type Phase, type QuarterMemory } from "@/lib/import/state";
import { saveImage } from "@/lib/save/client";
import { prepareImage } from "@/lib/save/prepare";
import { shrinkImage } from "@/lib/save/shrink";

import { PausedNotice, usePauseClock } from "../budget-notice";
import { useRegion } from "../live-region";
import { AnalyzeNote, BUTTON_WIDTH, BUTTONS, Confirm, Counts, FailureList, Heading, Note, Page, ProgressBar, SECTION_LABEL, StartNoteLine, StatusLine, StoppedNote } from "./parts";

// A running import, and everything after it starts: paused, connection lost,
// signed out, another account, cancelled and finished (docs/DESIGN.md,
// "Running", "Paused, stopped and the other interruptions", "Finished").

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** Counts and the bar are redrawn at most this often; a change of phase is drawn at once. */
const REDRAW_MS = 250;
/** The device's record is written at most this often; a change of phase is written at once. */
const RECORD_MS = 1000;
/** While the page is open, the server is asked how reading is going this often (and may start reading). */
const CHECK_MS = 30_000;

const n = (value: number) => value.toLocaleString("en-GB");
const images = (count: number) => `${n(count)} ${count === 1 ? "image" : "images"}`;
const screenshots = (count: number) => `${n(count)} ${count === 1 ? "screenshot" : "screenshots"}`;
/** Once none of the import's images wait. "All 1 are read" would not be English (USE-82). */
const allReadText = (count: number) => (count === 1 ? "The 1 image is read." : `All ${n(count)} are read.`);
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

/** `note`: the note before starting as it stood when Import was pressed (USE-56), shown word for word while uploading. */
export type Started = { batch: Batch; files: readonly (File | null)[]; note?: StartNote | null };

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

type Props = {
  owner: string;
  started: Started;
  onImportMore(): void;
  /**
   * The import is over for this page (USE-149): the person ended it with
   * "Done" or "Go to your items", or a limit stopped it and the device's
   * record carries it on. The page is not shown again as it is now.
   */
  onOver(): void;
  /**
   * Shown again, the import is not carried on: this device no longer holds
   * its record, so another tab discarded it meanwhile (USE-149). The page
   * reads the device's record, as on arrival.
   */
  onGone(): void;
  /** The phase as drawn, each time it changes and each time the page is shown (USE-149). */
  onPhase?(phase: Phase): void;
  /** The daily AI ceiling as the page last heard it (USE-38); each check brings it again. */
  budget?: BudgetStatus | null;
  serverNow?: number;
};

export function BatchView({ owner, started, onImportMore, onOver, onGone, onPhase, budget: firstBudget = null, serverNow = 0 }: Props) {
  const router = useRouter();
  const [store] = useState(() => createImportStore(started.batch));
  const [driver] = useState(() =>
    createDriver(store, started.files, {
      prepare: (file) => prepareImage(file, shrinkImage),
      save: (input) => saveImage(fetcher, input, owner),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    }),
  );
  // The batch as drawn: from the store, while the page is shown (below).
  const [batch, setBatch] = useState(store.get);
  const counts = countsOf(batch.entries);
  const phase = batch.phase;
  const [status, announce] = useRegion();
  const [alert, alarm, clearAlert] = useRegion();
  const [reading, setReading] = useState<ReadCounts | null>(null);
  const [budget, setBudget] = useState<BudgetStatus | null>(firstBudget);
  // Every imported image still waiting, from the latest check, for the estimate (USE-56).
  const [importsWaiting, setImportsWaiting] = useState<number | null>(null);
  const clock = usePauseClock(serverNow);
  const paused = pausedNow(budget, clock.now);
  // A pause is said once in a visit, the first time a check reports one.
  const announcedPause = useRef(false);
  const [confirm, setConfirm] = useState<null | { kind: "cancel" } | { kind: "leave"; href: string }>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pausedByLeaving = useRef(false);
  const announcedStart = useRef(false);
  // Writes the record unless this tab's session was signed out on purpose
  // since the page opened, or the owner is done with the import (threat 106).
  const [writer] = useState(() => createRecordWriter({ records: browserRecordStore(), owner, openedAt: Date.now(), now: Date.now }));

  // --- the device's record -------------------------------------------------
  function writeRecord() {
    writer.write(store.get());
  }

  function dropRecord(): Promise<void> {
    return writer.drop(store.get().importId);
  }

  /** This device should hold the import's record: this page writes it, and something in it is left to do. */
  function keepsRecord(): boolean {
    const current = store.get();
    return !writer.ended() && current.phase !== "account_changed" && isUnfinished(current.entries);
  }

  /** Whether this device still holds the import's record. This page's own writes land first. */
  async function stillHeld(): Promise<boolean> {
    await writer.settled();
    return holdsImport(browserRecordStore(), owner, store.get().importId);
  }

  /**
   * The import while the page is shown: the batch is drawn (at most every
   * 250ms, except when its phase changes), its record written (at most every
   * second, likewise) and its files sent. Returns what leaving does.
   */
  function carryOn(): () => void {
    if (pausedByLeaving.current) {
      pausedByLeaving.current = false;
      store.dispatch({ type: "resume" });
    }
    const stopDrawing = follow(store, REDRAW_MS, () => setBatch(store.get()));
    const stopWriting = follow(store, RECORD_MS, writeRecord);
    driver.start();
    const offline = () => store.dispatch({ type: "offline" });
    const online = () => {
      store.dispatch({ type: "online" });
      driver.start();
    };
    if (typeof navigator !== "undefined" && navigator.onLine === false) offline();
    // Back online while the page was hidden, when nothing here listened: it
    // carries on now, as "Connection lost" says it does (USE-149).
    else if (store.get().phase === "offline") online();
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
      stopDrawing();
      stopWriting();
      // Leaving the page stops the import; the record lets it carry on later.
      // If the page is shown again, the import that was running carries on.
      if (store.get().phase === "running") {
        pausedByLeaving.current = true;
        store.dispatch({ type: "pause" });
      }
      writeRecord();
    };
  }

  // --- the import while the page is shown ------------------------------------
  // The router keeps a page that is left, hidden, and shows the same one
  // again (USE-149). Meanwhile nothing here listens: the import is paused and
  // uploads under way finish, so it is drawn as it is then. It carries on
  // only while this device still holds its record. Another tab may have
  // discarded the import ("Discard this import", "Start a new import") and
  // imported the same images again, which carried on here would be stored
  // twice. Until the record is read, nothing is drawn, written or sent; if it
  // is gone, the page reads the device's record, as on arrival. Strict Mode
  // runs this twice on arrival in development, so it reads the record then.
  const shownBefore = useRef(false);
  useEffect(() => {
    // On arrival, and each time the router shows the page again.
    heading.current?.focus({ preventScroll: true });
    if (!announcedStart.current) {
      announcedStart.current = true;
      announce(`Import started: ${images(store.get().entries.length)}.`);
    }
    let live = true;
    let leave: (() => void) | null = null;
    const again = shownBefore.current;
    shownBefore.current = true;
    if (again && keepsRecord()) {
      void stillHeld().then((held) => {
        if (!live) return;
        if (held) leave = carryOn();
        else onGone();
      });
    } else {
      leave = carryOn();
    }
    return () => {
      live = false;
      leave?.();
    };
    // Once for this import: the store, the driver and the owner do not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driver, store]);

  // --- what is said, and where focus goes, when the phase changes ----------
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
    // After the dialog has closed, or the page is inert and refuses focus.
    const focusHeading = () => requestAnimationFrame(() => heading.current?.focus());
    const { saved, total, failed } = countsOf(store.get().entries);
    switch (phase) {
      case "paused":
        announce("Import paused.");
        break;
      case "running":
        if (before === "paused" || before === "offline") announce("Import resumed.");
        break;
      case "offline":
        alarm(`Connection lost. ${n(saved)} of ${n(total)} saved. The import carries on when you're back online.`);
        break;
      case "signed_out":
        alarm(`You've been signed out. ${n(saved)} of ${n(total)} saved.`);
        focusHeading();
        break;
      case "account_changed":
        alarm("Import stopped. This tab is signed in to a different account now.");
        focusHeading();
        break;
      case "cancelled": {
        focusHeading();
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
        focusHeading();
        break;
      case "limited": {
        // Its end screen says to open Import and choose the same images: the page reads the record when shown again.
        onOver();
        // The daily limit is a wait, said politely; the item limit asks the person to act.
        const end = limitEndOf(store.get(), Date.now());
        if (end?.kind === "daily") announce(end.announcement);
        else if (end) alarm(end.announcement);
        focusHeading();
        break;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Waiting out a minute of too many requests (USE-116) is said once each time it starts.
  const waiting = phase === "running" && batch.waiting > 0;
  useEffect(() => {
    if (waiting) announce(IMPORT_WAITING_STATUS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  // 25, 50 and 75% saved, at most one every 30 seconds.
  const quarters = useRef<QuarterMemory>({ quarter: 0, at: null });
  useEffect(() => {
    if (phase !== "running") return;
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
          if (result.budget) {
            setBudget(result.budget);
            const now = Date.now();
            const pausedAt = pausedNow(result.budget, now);
            if (pausedAt && result.counts.pending > 0 && !announcedPause.current) {
              announcedPause.current = true;
              announce(pauseAnnouncement(result.budget, pausedAt, now));
            }
          }
          if (done && result.counts.pending === 0) {
            if (!allRead.current && result.counts.ready + result.counts.failed > 0) {
              allRead.current = true;
              announce(allReadText(result.counts.ready + result.counts.failed));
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
  }, [batch.skipAi, analysisStopped, stopped, done]);

  // --- leaving with the app's own controls asks first ----------------------
  const inProgress = IN_PROGRESS.includes(phase);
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
    if (phase === "running") store.dispatch({ type: "pause" });
    else {
      store.dispatch({ type: "resume" });
      driver.start();
    }
  }

  function retry() {
    const again = countsOf(store.get().entries).retryable;
    setConfirm(null);
    store.dispatch({ type: "retry" });
    announce(`Trying ${n(again)} again.`);
    heading.current?.focus();
    driver.start();
  }

  function finish(to: "home" | "more") {
    if (to === "home") onOver();
    void dropRecord().then(() => (to === "home" ? router.push("/") : onImportMore()));
  }

  const lists = failureLists(batch.entries);
  // The end state when one of the account's limits stopped the import (USE-102).
  const end = limitEndOf(batch, clock.now);
  // The note before starting stays while uploading, and goes for the rest of
  // the visit once the Reading block takes over, "Try 9 again" included.
  const [noteDone, setNoteDone] = useState(false);
  if (done && !noteDone) setNoteDone(true);
  const startNote = !noteDone && IN_PROGRESS.includes(phase) ? (started.note ?? null) : null;

  return (
    <Page>
      <Status phase={phase} saved={counts.saved} end={end} />
      <Heading headingRef={heading} afterStatus>
        {end?.heading ?? headingOf(phase, counts)}
      </Heading>
      {end ? <p className="mt-3 text-body-sm text-muted">{end.paragraph}</p> : <Paragraph phase={phase} counts={counts} />}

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
          days={estimateDays(importsWaiting, budget?.importPace)}
        />
      ) : null}

      <div className={BUTTONS}>
        {IN_PROGRESS.includes(phase) ? (
          <>
            {/* One element in every state, so focus stays on it when its label changes. Primary below 768px while paused. */}
            <Button id="import-first" variant={phase === "running" ? "outlined" : "primary"} onClick={firstButton} className={`${phase === "running" ? "" : "md:border md:border-border-strong md:bg-transparent md:text-body-sm md:text-accent"} ${BUTTON_WIDTH}`}>
              {phase === "running" ? "Pause" : phase === "paused" ? "Resume" : "Try now"}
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
        {phase === "account_changed" ? (
          <Button variant="primary" onClick={() => window.location.reload()} className={BUTTON_WIDTH}>
            Reload
          </Button>
        ) : null}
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
            <Button variant="outlined" onClick={() => finish("more")} className={BUTTON_WIDTH}>
              Import more
            </Button>
          </>
        ) : null}
        {phase === "finished" && counts.failed > 0 ? (
          <>
            {counts.retryable > 0 ? (
              <Button variant="primary" onClick={retry} className={BUTTON_WIDTH}>
                Try {n(counts.retryable)} again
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
          setConfirm(null);
          store.dispatch({ type: "cancel" });
          void dropRecord();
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
  return limitEnd(batch.limit, countsOf(batch.entries), now);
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
export function Paragraph({ phase, counts }: { phase: Phase; counts: BatchCounts }) {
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
  return text ? <p className="mt-3 text-body-sm text-muted">{text}</p> : null;
}

/** Reading, under the paragraph of Finished and Cancelled: from the server's check. */
type Pause = { budget: BudgetStatus; paused: NonNullable<BudgetStatus["paused"]>; now: number; inBrowser: boolean };

/**
 * Exported for tests. `days`: how long every imported image still waiting
 * may take (USE-56), or null for no estimate.
 */
export function Reading({
  skipAi,
  stopped = false,
  saved,
  reading,
  pause,
  days = null,
}: {
  skipAi: boolean;
  stopped?: boolean;
  saved: number;
  reading: ReadCounts | null;
  pause: Pause | null;
  days?: number | null;
}) {
  if (saved === 0) return null;
  // The page cannot tell images read before the change from those it
  // stopped, so there are no Read, Waiting or Couldn't read counts (USE-54).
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
        counts={[
          { label: "Read", value: reading?.ready ?? 0 },
          { label: "Waiting", value: waiting, icon: <ClockIcon className="text-pending" /> },
          { label: "Couldn't read", value: reading?.failed ?? 0, danger: (reading?.failed ?? 0) > 0, icon: (reading?.failed ?? 0) > 0 ? <ErrorIcon /> : undefined },
        ]}
      />
      {waiting > 0 && pause ? (
        // While a daily AI ceiling holds reading back, keeping the screen open reads nothing faster (USE-38).
        <PausedNotice budget={pause.budget} paused={pause.paused} now={pause.now} inBrowser={pause.inBrowser} where={{ place: "import", waiting, days }} className="mt-3" />
      ) : (
        <>
          <p className="mt-3 text-meta text-muted">
            {waiting > 0 ? leaveOpenText(waiting) : allReadText((reading?.ready ?? 0) + (reading?.failed ?? 0))}
          </p>
          {/* Updated quietly by each check, never announced (USE-56). */}
          {waiting > 0 && days !== null && days >= 1 ? <p className="mt-1 text-meta text-muted">{readingEstimate(days, waiting)}</p> : null}
        </>
      )}
    </section>
  );
}
