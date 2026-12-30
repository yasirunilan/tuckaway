"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { BUTTON_LINK, Button } from "@/components/button";
import {
  BookmarkIcon,
  CheckCircleIcon,
  ClockIcon,
  CloudOffIcon,
  DownloadIcon,
  ErrorIcon,
  ImageIcon,
  InfoIcon,
  ListIcon,
  PadlockIcon,
  PauseCircleIcon,
  PhoneIcon,
  SpinnerIcon,
  WarningIcon,
  WindowIcon,
} from "@/components/icons";
import { LateAlert } from "@/components/late-alert";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { SESSION_CHANGED, SESSION_CHANNEL } from "@/lib/auth/session-watch";
import { checkExportSession, downloadImage, fetchItems, fetchLinks, fetchPlan, type ExportPlan } from "@/lib/export/client";
import { BUSY_EXPORT_COUNT_TEXT, BUSY_EXPORT_STATUS, BUSY_EXPORT_TEXT } from "@/lib/auth/busy-words";
import { EXPORT_WAITING_STATUS, EXPORT_WAITING_TEXT, exportCountingText, exportStoppedView } from "@/lib/limits/slow-down";
import {
  aboutSize,
  cancelText,
  cantExportLine,
  couldntDownloadLine,
  finishedAnnouncement,
  images,
  items,
  leaveText,
  leftOutAnnouncement,
  n,
  notIncludedLine,
  partOf,
  partReadyAnnouncement,
  savedSentence,
  shortDay,
  size,
  sizeOf,
  unreadableLine,
} from "@/lib/export/copy";
import { EXPORT_PART_BYTES, MAX_EXPORT_FILES, MAX_EXPORT_ITEMS } from "@/lib/export/limits";
import { createExportRun, shareDone, type ExportRun, type ExportState, type Phase } from "@/lib/export/run";
import { SEALED_FILE_OVERHEAD } from "@/lib/capture/file-size";
import {
  allowanceTime,
  EXPORT_WITHOUT_IMAGES,
  EXPORT_WITHOUT_IMAGES_LINE,
  exportEndsHeading,
  exportEndsParagraph,
  exportEndsSaid,
  exportMayNotFit,
  exportNotDownloadedLine,
  exportReachedNotice,
  NOT_EXPORTED_YET,
  partsNotBuilt,
} from "@/lib/limits/data-budget-words";
import { IMAGE_UNIT_BYTES, imageUnits } from "@/lib/limits/requests";

import { BUTTON_WIDTH, BUTTONS, Confirm, ErrorLine, Heading, Note, Page, ProgressBar, SECTION_LABEL, StatusLine } from "../import/parts";
import { useRegion } from "../live-region";
import { usePauseClock } from "../budget-notice";
import { BusyLine } from "../busy-line";
import { useFocusHandOver } from "../focus-hand-over";
import { SlowDownLine } from "../slow-down-line";
import { ReloadOrHome } from "../reload-or-home";
import { useSave } from "../save-provider";

// The export page below the top bar (USE-46). Wording, measurements and the
// order of things are in docs/DESIGN.md, "Export (USE-46)", and for images
// that can't be cleaned "Export: files that couldn't be cleaned (USE-58)",
// which wins where the two differ. The run itself is
// src/lib/export/run.ts. Nothing on this page names an item: no id, title,
// address or file name of saved content is drawn, announced or put in an
// attribute. The only file names shown are the export's own.

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** Counts are redrawn at most this often while a part builds; a change of phase is drawn at once. */
const REDRAW_MS = 250;

/** Phases in which leaving with the app's own controls asks first. */
const HOLDING: readonly Phase[] = ["building", "part_ready", "part_saved"];

function newRun(owner: string): ExportRun {
  return createExportRun({
    plan: (signal) => fetchPlan(fetcher, owner, signal),
    items: (asOf, cursor, signal) => fetchItems(fetcher, owner, asOf, cursor, signal),
    links: (ids, signal) => fetchLinks(fetcher, owner, ids, signal),
    download: (link, bytes, signal) => downloadImage(fetcher, link, bytes, signal),
    session: () => checkExportSession(fetcher, owner),
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      }),
    now: Date.now,
    createUrl: (blob) => URL.createObjectURL(blob),
    revokeUrl: (url) => URL.revokeObjectURL(url),
  });
}

/** The run's state, redrawn at most every 250ms except when its phase changes. */
function useRunState(run: ExportRun): ExportState {
  const [shown, setShown] = useState(run.get);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let phase = run.get().phase;
    let offline = false;
    const draw = () => {
      timer = null;
      setShown(run.get());
    };
    draw();
    const stop = run.subscribe(() => {
      const next = run.get();
      const nextOffline = next.phase === "building" && next.offline;
      // A change of phase, or the connection going or coming back, is drawn at once.
      if (next.phase !== phase || nextOffline !== offline) {
        phase = next.phase;
        offline = nextOffline;
        if (timer) clearTimeout(timer);
        draw();
      } else if (!timer) {
        timer = setTimeout(draw, REDRAW_MS);
      }
    });
    return () => {
      stop();
      if (timer) clearTimeout(timer);
    };
  }, [run]);
  return shown;
}

/** Below 768px, by the same breakpoint as the notes. Not used for the first render. */
const desktop = () => typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches;
const subscribeNothing = () => () => {};

function partsOf(state: ExportState): number {
  if (!("plan" in state)) return 1;
  return "withImages" in state && !state.withImages ? 1 : state.plan.parts.length;
}

export function ExportScreen({ owner }: { owner: string }) {
  const router = useRouter();
  const { dispatch } = useSave();
  const [run] = useState(() => newRun(owner));
  const state = useRunState(run);
  // For the image allowance's times (USE-166): the browser's own clock, every 30 seconds.
  const { now } = usePauseClock(0);
  const holding = HOLDING.includes(state.phase);
  const [confirm, setConfirm] = useState<null | { kind: "cancel" } | { kind: "leave"; href: string }>(null);
  // Emptied as a confirmation opens over the page: a screen reader reads again
  // what the regions still hold once it closes (USE-253).
  const asking = confirm !== null && holding;
  const [status, announce, clearStatus] = useRegion(asking);
  const [alert, alarm, clearAlert] = useRegion(asking);
  /**
   * What waits to be said isn't said any more (USE-253): after "Stop export" or
   * "Leave", and as a view shows whose heading is read with its paragraph,
   * which says how the export stands now.
   */
  function dropWaiting() {
    clearStatus();
    clearAlert();
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const buildButton = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLAnchorElement>(null);
  // A Save waiting for the session check: a second press does nothing meanwhile.
  const saving = useRef(false);
  // Set when the owner chose the app's own "Leave", until the page counts afresh.
  const leaving = useRef(false);
  // Set as the page counts on arrival or when shown again (USE-149): focus
  // goes to the heading once counting is drawn, since the heading of the
  // state it left, such as Done or a build, is another element.
  const focusCounting = useRef(false);
  // "Try again" after a count that failed, and whether its press sent focus
  // to the heading, which has it until that count's answer (USE-250).
  const countAgainButton = useRef<HTMLButtonElement>(null);
  const countedAgain = useRef(false);
  // Counts the presses of "Try again": each draws the heading as a new element.
  const [recounts, setRecounts] = useState(0);
  const handOver = useFocusHandOver(state);
  // Hydration-safe: the server never knows the width.
  const wide = useSyncExternalStore(subscribeNothing, desktop, () => false);

  // --- where focus goes ------------------------------------------------------
  // In the task that draws each change, before anything is painted (USE-251):
  // the button that had focus goes with the state it was in.
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    focusCounting.current = true;
  }, []);
  const phase = state.phase;
  const drawn = useRef<Phase>("counting");
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = phase;
    if (before === phase) return;
    const arriving = focusCounting.current;
    focusCounting.current = false;
    switch (phase) {
      // "Stop export" and "Cancel export" go with the export they stop
      // (USE-399). "Try again" has moved focus itself (`countAgain`).
      case "counting":
        if (arriving) heading.current?.focus({ preventScroll: true });
        else if (before !== "count_failed") heading.current?.focus();
        break;
      // Counted: focus stays where it is. After "Try again" it moves as `countAgain` says.
      case "ready":
      case "too_large":
      case "count_failed":
        break;
      case "part_ready":
        saveButton.current?.focus();
        break;
      case "part_saved":
        buildButton.current?.focus();
        break;
      default:
        heading.current?.focus();
    }
  }, [phase]);

  // --- counting starts when the page opens; everything held goes with it ----
  useEffect(() => {
    // Counting afresh, the page asks again before the tab closes: a "Leave"
    // said before was for the build it left (USE-149). What was still to be
    // said of that build goes with it, such as "Your export is ready to save."
    // waiting its turn in a page hidden within 1.5 s of "Export started.".
    const afresh = () => {
      leaving.current = false;
      clearStatus();
      clearAlert();
      run.count();
    };
    afresh();
    // The page going drops everything held. If the browser keeps it for a
    // return by Back, it counts afresh when shown again.
    const hidden = () => run.release();
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) afresh();
    };
    window.addEventListener("pagehide", hidden);
    window.addEventListener("pageshow", shown);
    return () => {
      window.removeEventListener("pagehide", hidden);
      window.removeEventListener("pageshow", shown);
      run.release();
    };
  }, [run, clearStatus, clearAlert]);

  // --- the session: asked again when another tab says it changed, and when
  // this tab comes back to the front. A change drops every part held.
  useEffect(() => {
    const verify = () => void run.verifySession();
    const onVisible = () => {
      if (document.visibilityState === "visible") verify();
    };
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(SESSION_CHANNEL);
    if (channel) {
      channel.onmessage = (event) => {
        if (event.data === SESSION_CHANGED) verify();
      };
    }
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", verify);
    return () => {
      channel?.close();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", verify);
    };
  }, [run]);

  // --- the connection --------------------------------------------------------
  useEffect(() => {
    const offline = () => run.setOnline(false);
    const online = () => run.setOnline(true);
    if (navigator.onLine === false) offline();
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, [run]);

  // --- "Try again" after a count that failed (USE-250) -----------------------
  // The heading is a new element after each press (USE-392): the one before
  // had focus as the page opened, and Chrome tells a screen reader nothing
  // when focus goes back to the element it last told it of. TalkBack then
  // said "main". Focus that was on that heading, as in a browser that gives
  // a clicked button none, moves to the new one.
  function countAgain() {
    const toHeading = () => heading.current?.focus({ preventScroll: true });
    countedAgain.current = handOver(countAgainButton.current, toHeading) || handOver(heading.current, toHeading);
    setRecounts((count) => count + 1);
    run.count();
  }
  // Asked as the answer comes, before it is drawn: whether focus is still on
  // the heading. Then it goes to "Try again" if that comes back, and stays on
  // the heading otherwise, also where the answer draws the heading afresh.
  useEffect(() => {
    const stop = run.subscribe(() => {
      if (!countedAgain.current || run.get().phase === "counting") return;
      countedAgain.current = false;
      handOver(heading.current, () => {
        if (countAgainButton.current) countAgainButton.current.focus();
        else heading.current?.focus({ preventScroll: true });
      });
    });
    return () => {
      stop();
      countedAgain.current = false;
    };
  }, [run, handOver]);

  // --- what is said when the state changes -----------------------------------
  const offline = state.phase === "building" && state.offline;
  // Tuckaway is busy (USE-162): said once, and its note stays until the export moves again.
  const busy = state.phase === "building" && state.busy === true;
  // Waiting out a minute of too many requests (USE-116) is said once each time it starts.
  // Busy's words win: the minute's would give the wrong cause.
  const waiting = state.phase === "building" && state.waiting === true && !busy;
  useEffect(() => {
    // Effects run again when the page is shown: by then it counts afresh,
    // and the build that waited is gone (USE-149).
    const now = run.get();
    if (waiting && now.phase === "building" && now.waiting === true && now.busy !== true) announce(EXPORT_WAITING_STATUS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  useEffect(() => {
    const now = run.get();
    if (busy && now.phase === "building" && now.busy === true) announce(BUSY_EXPORT_STATUS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);
  const previous = useRef<{ phase: Phase; offline: boolean }>({ phase: "counting", offline: false });
  useEffect(() => {
    const before = previous.current;
    previous.current = { phase, offline };
    if (before.phase === phase && before.offline === offline) return;
    const current = run.get();
    const parts = partsOf(current);
    if (!HOLDING.includes(phase)) requestAnimationFrame(() => setConfirm(null));
    if (before.offline && !offline) {
      clearAlert();
      // Only for a build still under way: counting afresh as the page is shown again ends the one that waited (USE-149).
      if (current.phase === "building") announce("Export resumed.");
    }
    if (offline && !before.offline) alarm("Connection lost. The export carries on when you're back online.");
    if (before.phase === phase) return;
    switch (current.phase) {
      case "ready": {
        // At the weekly limit or the image allowance (USE-166) the images are
        // not on offer, so they are not announced either.
        const held = imagesHeld(current.plan, Date.now());
        announce(
          held
            ? `Ready to export: ${items(current.plan.items)}. ${held.line1}.`
            : `Ready to export: ${items(current.plan.items)} and ${images(current.plan.images)}, ${current.plan.parts.length === 1 ? "in one file" : `in ${n(current.plan.parts.length)} parts`}.`,
        );
        break;
      }
      case "building":
        if (before.phase === "ready") announce("Export started.");
        break;
      case "part_ready":
        // Focus moves past the lines under the rows, so what was left out is said here.
        announce(
          current.ended
            ? `${exportEndsSaid(current.part, parts, current.ended.notExported)}${leftOutAnnouncement(current.failedIds.length, current.notCleanIds.length)}`
            : partReadyAnnouncement(current.part, parts, current.failedIds.length, current.notCleanIds.length),
        );
        break;
      case "part_saved":
        announce(`${partOf(current.part, parts)} sent to your downloads.`);
        break;
      case "done": {
        const left = current.plan.missingIds.length + current.sent.failed + current.sent.notClean;
        const notExported = current.ended?.notExported ?? 0;
        // With nothing to add, it would only repeat the heading, which has just taken focus (USE-253).
        if (left + current.sent.unreadable + notExported > 0) announce(finishedAnnouncement(left, current.sent.unreadable, notExported));
        break;
      }
      // The weekly limit, the day's limit, an error on our side, signed out and
      // another account say nothing here, and what waited isn't said either:
      // focus goes to the heading, which is read with its paragraph (USE-253).
      case "limit":
      case "slowed":
      case "stopped":
      case "signed_out":
        dropWaiting();
        break;
      case "account_changed":
        dropWaiting();
        // The top bar goes to the wordmark alone, as on every page that is out of date.
        dispatch({ type: "account_changed" });
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, offline]);

  // --- the screen stays on while a part builds --------------------------------
  const building = phase === "building";
  useEffect(() => {
    if (!building || !("wakeLock" in navigator)) return;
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
  }, [building]);

  // --- leaving ----------------------------------------------------------------
  // The browser's own prompt while a part builds or a built part has not been
  // sent. Not after the app's own "Leave": the owner has already said yes.
  const unsent = phase === "building" || phase === "part_ready";
  useEffect(() => {
    if (!unsent) return;
    const prompt = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
    };
    window.addEventListener("beforeunload", prompt);
    return () => window.removeEventListener("beforeunload", prompt);
  }, [unsent]);

  useEffect(() => {
    if (!holding) return;
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("header a") : null;
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      setConfirm({ kind: "leave", href: link.getAttribute("href") ?? "/settings" });
    };
    // Before the app's own handlers, which follow the link.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [holding]);

  // --- actions ----------------------------------------------------------------
  async function save() {
    if (saving.current) return;
    saving.current = true;
    try {
      const wasReady = run.get().phase === "part_ready";
      // The session is asked first: another tab may have signed out or in
      // as someone else while the part waited (threat 119).
      const file = await run.save();
      const link = anchor.current;
      if (!file || !link) return;
      // A plain download of the built file, from a blob: address that works only in this document.
      link.href = file.url;
      link.download = file.name;
      link.click();
      link.removeAttribute("href");
      if (wasReady) run.sent();
    } finally {
      saving.current = false;
    }
  }

  const parts = partsOf(state);
  const savedParts = "sent" in state && state.sent ? state.sent.parts : 0;

  return (
    <Page>
      {/* Never drawn with an address: the built file's is set only for the moment of the press. */}
      <a ref={anchor} className="hidden" aria-hidden="true" tabIndex={-1} />
      <Body state={state} parts={parts} wide={wide} now={now} headingRef={heading} recounts={recounts} saveRef={saveButton} buildRef={buildButton} countAgainRef={countAgainButton} onCountAgain={countAgain} run={run} onSave={() => void save()} onCancel={() => setConfirm({ kind: "cancel" })} onDone={() => {
        run.release();
        router.push("/settings");
      }} />

      {/* The only live parts of the page. Never a count as it changes, and never a file name. */}
      <p role="status" className="sr-only">
        {status}
      </p>
      <p role="alert" className="sr-only">
        {alert}
      </p>
      {/* After "Try again" focus goes back to the button as this shows, so it is said after that (USE-392). */}
      {state.phase === "count_failed" ? <LateAlert words={countFailedText(state)} answer={state} /> : null}

      <Confirm
        open={confirm?.kind === "cancel" && holding}
        heading="Stop this export?"
        text={cancelText(savedParts)}
        primary="Stop export"
        secondary="Keep exporting"
        safe="secondary"
        onPrimary={() => {
          setConfirm(null);
          dropWaiting();
          run.cancel();
        }}
        onSecondary={() => setConfirm(null)}
        onDismiss={() => setConfirm(null)}
      />
      <Confirm
        open={confirm?.kind === "leave" && holding}
        heading="Leave the export?"
        text={leaveText(savedParts, parts)}
        primary="Keep exporting"
        secondary="Leave"
        safe="primary"
        onPrimary={() => setConfirm(null)}
        onSecondary={() => {
          const href = confirm?.kind === "leave" ? confirm.href : "/settings";
          setConfirm(null);
          dropWaiting();
          // If the router falls back to a full page load, the browser does not ask again.
          leaving.current = true;
          run.release();
          router.push(href);
        }}
        onDismiss={() => setConfirm(null)}
      />
    </Page>
  );
}

type BodyProps = {
  state: ExportState;
  parts: number;
  wide: boolean;
  /** The browser's clock, for the image allowance's times (USE-166). */
  now: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** How often "Try again" was pressed: the heading's key until the export starts. */
  recounts?: number;
  saveRef: RefObject<HTMLButtonElement | null>;
  buildRef: RefObject<HTMLButtonElement | null>;
  countAgainRef: RefObject<HTMLButtonElement | null>;
  run: ExportRun;
  onCountAgain(): void;
  onSave(): void;
  onCancel(): void;
  onDone(): void;
};

export function Body({ state, parts, wide, now, headingRef, recounts = 0, saveRef, buildRef, countAgainRef, run, onCountAgain, onSave, onCancel, onDone }: BodyProps) {
  switch (state.phase) {
    case "counting":
      return <ExportIntro counting headingRef={headingRef} headingKey={recounts} />;
    case "count_failed":
      return (
        <ExportIntro headingRef={headingRef} headingKey={recounts}>
          {state.reason === "slow_down" ? (
            <SlowDownLine slowDown={state.slowDown}>{countFailedText(state)}</SlowDownLine>
          ) : state.reason === "session_busy" ? (
            <BusyLine>{countFailedText(state)}</BusyLine>
          ) : (
            <ErrorLine>{countFailedText(state)}</ErrorLine>
          )}
          {/* Turned away for the day (USE-116): no button until it works again. */}
          {state.reason === "slow_down" && state.slowDown.forTheDay ? null : (
            <Button ref={countAgainRef} variant="outlined" onClick={onCountAgain} className={`mt-3 ${BUTTON_WIDTH}`}>
              Try again
            </Button>
          )}
        </ExportIntro>
      );
    case "too_large":
      return (
        <ExportIntro headingRef={headingRef} headingKey={recounts}>
          <ErrorLine>
            Your library is too large to export here: more than {n(MAX_EXPORT_ITEMS)} items or {n(MAX_EXPORT_FILES)} images. Nothing was downloaded.
          </ErrorLine>
        </ExportIntro>
      );
    case "empty":
      return (
        <>
          <Heading headingRef={headingRef} afterStatus={false}>
            Download everything
          </Heading>
          <p className="mt-6 text-body font-medium">Nothing to export yet</p>
          <p className="mt-1 text-body-sm text-muted">Once you&apos;ve saved something, you can download it here.</p>
        </>
      );
    case "ready":
      return (
        <ExportIntro headingRef={headingRef} headingKey={recounts}>
          <PlanReady plan={state.plan} now={now} onStart={(withImages) => run.start(withImages)} />
        </ExportIntro>
      );
    case "building": {
      // One tree for building and for a lost connection, each part in a fixed
      // place, so the first button stays the same element and keeps focus
      // when the connection goes and comes back (as import-first does).
      const off = state.offline;
      return (
        <>
          {off ? (
            <StatusLine key="building-offline" icon={<CloudOffIcon size={20} />}>Paused</StatusLine>
          ) : (
            <StatusLine key="building" icon={<Spinner />} tone="pending">
              Exporting…
            </StatusLine>
          )}
          <Heading headingRef={headingRef} afterStatus>
            {off ? "Connection lost" : parts === 1 ? "Building your export" : `Building part ${state.part} of ${parts}`}
          </Heading>
          <p className="mt-3 text-body-sm text-muted">
            {off
              ? `${parts === 1 ? "Your export is waiting." : `${partOf(state.part, parts)} is waiting.`} It carries on by itself when you're back online.`
              : state.part === 1
                ? state.gathered !== null
                  ? `Gathering your items: ${n(state.gathered)} of ${n(state.plan.items)}.`
                  : "Your items are gathered. Now the images."
                : `${savedSentence(state.sent.parts)} When this part is built, you'll save it with a button here.`}
          </p>
          <ProgressBar done={shareDone(state)} total={1} paused={off} />
          <PartColumns state={state} />
          {off ? null : (
            <div className="mt-4 flex flex-col gap-2">
              {/* Under the counts while it waits a minute by itself (USE-116). */}
              {state.busy ? <Note icon={<ClockIcon />}>{BUSY_EXPORT_TEXT}</Note> : state.waiting ? <Note icon={<ClockIcon />}>{EXPORT_WAITING_TEXT}</Note> : null}
              <Note icon={<PhoneIcon />} className="md:hidden">
                Keep this screen open. If you switch apps or lock the phone, the export waits until you come back.
              </Note>
              <Note icon={<WindowIcon />} className="max-md:hidden">
                Keep this tab open. You can use other tabs meanwhile.
              </Note>
              <Note icon={<WarningIcon />}>These files aren&apos;t encrypted.</Note>
            </div>
          )}
          <div className={BUTTONS}>
            <Button id="export-first" variant={off && !wide ? "primary" : "outlined"} onClick={off ? () => run.setOnline(true) : onCancel} className={BUTTON_WIDTH}>
              {off ? "Try now" : "Cancel export"}
            </Button>
            {off ? (
              <Button variant="outlined" onClick={onCancel} className={BUTTON_WIDTH}>
                Cancel export
              </Button>
            ) : null}
          </div>
        </>
      );
    }
    case "part_ready": {
      const last = state.part >= parts;
      // Only images that couldn't be downloaded can be tried again; those that can't be exported never are.
      const failed = state.failedIds.length;
      const notClean = state.notCleanIds.length;
      const fileName = state.file.name;
      // The image allowance ended the export here (USE-166): this part is the
      // last, and no other try is offered until it starts again.
      const ended = state.ended;
      return (
        <>
          <StatusLine key="part_ready" icon={<CheckCircleIcon size={20} />}>{parts === 1 ? "Ready" : `Part ${state.part} ready`}</StatusLine>
          <Heading headingRef={headingRef} afterStatus>
            {ended ? exportEndsHeading(state.part, parts) : parts === 1 ? "Your export is ready" : `${partOf(state.part, parts)} is ready`}
          </Heading>
          <p className="mt-3 text-body-sm text-muted">
            {ended ? exportEndsParagraph(parts) : parts === 1 ? "Save it now." : last ? "Save it now. It's the last part." : "Save it now. The next part is built after this one is saved."}
          </p>
          <ProgressBar done={shareDone(state)} total={1} paused={false} />
          <Rows
            rows={[
              ...(state.part === 1 ? [{ label: "Items", value: n(state.plan.items) }] : []),
              { label: "This part", value: size(state.file.bytes) },
              { label: "Images in it", value: n(state.counts.images) },
              { label: "Couldn't download", value: n(failed), danger: failed > 0 },
              ...(notClean > 0 ? [{ label: "Can't be exported", value: n(notClean), danger: true }] : []),
              ...(ended ? [{ label: NOT_EXPORTED_YET, value: n(ended.notExported), pending: true }] : []),
            ]}
          />
          {failed > 0 ? (
            <Note icon={<ErrorIcon />} className="mt-3">
              {couldntDownloadLine(failed, !ended)}
            </Note>
          ) : null}
          {notClean > 0 ? (
            <Note icon={<ErrorIcon />} className={failed > 0 ? "mt-2" : "mt-3"}>
              {cantExportLine(notClean)}
            </Note>
          ) : null}
          {ended ? <AllowanceLine count={ended.notExported} resetsAt={ended.resetsAt} now={now} className={failed > 0 || notClean > 0 ? "mt-2" : "mt-3"} /> : null}
          <div className={`${BUTTONS} md:items-start`}>
            {/* The file name sits under the button it belongs to: the export's own name, nothing saved. */}
            <div className="md:max-w-full">
              <Button ref={saveRef} variant="primary" onClick={onSave} className={`flex items-center justify-center gap-2 ${BUTTON_WIDTH}`}>
                <DownloadIcon size={20} />
                {parts === 1 ? "Save export" : ended ? `Save part ${state.part}` : `Save part ${state.part} of ${parts}`}
              </Button>
              <p className="mt-2 text-meta wrap-anywhere text-muted">{fileName}</p>
            </div>
            {/* Another try would be refused while the allowance is reached. */}
            {failed > 0 && !ended ? (
              <Button variant="outlined" onClick={() => run.retryMissing()} className={BUTTON_WIDTH}>
                {failed === 1 ? "Try it again" : `Try the ${n(failed)} again`}
              </Button>
            ) : null}
            <Button variant="outlined" onClick={onCancel} className={BUTTON_WIDTH}>
              Cancel export
            </Button>
          </div>
        </>
      );
    }
    case "part_saved":
      return (
        <>
          <StatusLine key="part_saved" icon={<DownloadIcon size={20} />}>{partOf(state.part, parts)} sent to your downloads</StatusLine>
          <Heading headingRef={headingRef} afterStatus>
            Ready for part {state.part + 1} of {parts}
          </Heading>
          <p className="mt-3 text-body-sm text-muted">
            If your browser asked where to save part {state.part}, finish that first. Part {state.part} is let go when part {state.part + 1} starts, so this device doesn&apos;t hold both.
          </p>
          <ProgressBar done={shareDone(state)} total={1} paused={false} />
          <Rows
            rows={[
              { label: "Parts saved", value: `${n(state.sent.parts)} of ${n(parts)}` },
              { label: "Images exported", value: `${n(state.sent.images)} of ${n(state.plan.images)}` },
              { label: "Couldn't download", value: n(state.sent.failed), danger: state.sent.failed > 0 },
              ...(state.sent.notClean > 0 ? [{ label: "Can't be exported", value: n(state.sent.notClean), danger: true }] : []),
            ]}
          />
          <div className={BUTTONS}>
            <Button ref={buildRef} variant="primary" onClick={() => run.next()} className={BUTTON_WIDTH}>
              Build part {state.part + 1} of {parts}
            </Button>
            <Button variant="outlined" onClick={onSave} className={`flex items-center justify-center gap-2 ${BUTTON_WIDTH}`}>
              <DownloadIcon size={20} />
              Save part {state.part} again
            </Button>
            <Button variant="outlined" onClick={onCancel} className={BUTTON_WIDTH}>
              Cancel export
            </Button>
          </div>
        </>
      );
    case "done": {
      // The first part's name: the export's own, from the date it was started.
      const first = state.ended ? state.ended.firstFile : (state.file?.name ?? "").replace(/-part-\d+-of-/, "-part-1-of-");
      // Once the image allowance ended it (USE-166), the export is the parts built.
      const built = state.ended ? state.sent.parts : parts;
      const notBuilt = state.ended && parts > 1 ? partsNotBuilt(built, parts) : "";
      return (
        <>
          <StatusLine key="done" icon={<CheckCircleIcon size={20} />}>Done</StatusLine>
          <Heading headingRef={headingRef} afterStatus>
            Export finished
          </Heading>
          <p className="mt-3 text-body-sm wrap-anywhere text-muted">
            {!state.withImages
              ? `${items(state.plan.items)} in ${state.file?.name ?? first}. Images aren't included.`
              : parts === 1
              ? `${items(state.plan.items)} and ${images(state.sent.images)} in ${state.file?.name ?? first}.`
              : state.ended
                ? `${items(state.plan.items)} and ${images(state.sent.images)} in ${built === 1 ? `1 file, ${first}` : `${n(built)} files, named ${first} and so on`}.${notBuilt ? ` ${notBuilt}` : ""}`
                : `${items(state.plan.items)} and ${images(state.sent.images)} in ${n(parts)} files, named ${first} and so on.`}
          </p>
          <DoneSummary state={state} parts={parts} now={now} />
          <NotEncrypted>These files aren&apos;t encrypted. Keep them somewhere only you can open, and delete copies you don&apos;t need.</NotEncrypted>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={onDone} className={BUTTON_WIDTH}>
              Done
            </Button>
            {/* A last part the allowance kept from being built has nothing to save again (USE-166). */}
            {state.file ? (
              <Button variant="outlined" onClick={onSave} className={`flex items-center justify-center gap-2 ${BUTTON_WIDTH}`}>
                <DownloadIcon size={20} />
                {parts === 1 ? "Save again" : `Save part ${built} again`}
              </Button>
            ) : null}
          </div>
        </>
      );
    }
    case "stopped":
      return (
        <>
          <StatusLine key="stopped" icon={<ErrorIcon size={20} />} tone="danger">
            Stopped
          </StatusLine>
          <StoppedHeading key="stopped-heading" headingRef={headingRef} heading="Export stopped">
            Something went wrong on our side while building {parts === 1 ? "your export" : `part ${state.part}`}.{state.sent.parts > 0 ? ` ${savedSentence(state.sent.parts)}` : ""}
          </StoppedHeading>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={() => run.retryPart()} className={BUTTON_WIDTH}>
              {parts === 1 ? "Try again" : `Try part ${state.part} again`}
            </Button>
            <Button variant="outlined" onClick={() => run.cancel()} className={BUTTON_WIDTH}>
              Cancel export
            </Button>
          </div>
        </>
      );
    case "slowed": {
      // Too many requests today (USE-116): everything held is let go, as at the weekly limit.
      const view = exportStoppedView(state.sent.parts, state.slowDown, {}, state.limit);
      return (
        <>
          <StatusLine key="slowed" icon={<PauseCircleIcon size={20} />} tone="pending">
            Stopped
          </StatusLine>
          <StoppedHeading key="slowed-heading" headingRef={headingRef} heading={view.heading}>
            {view.paragraph}
          </StoppedHeading>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={onDone} className={BUTTON_WIDTH}>
              Done
            </Button>
          </div>
        </>
      );
    }
    case "limit":
      return (
        <>
          <StatusLine key="limit" icon={<PauseCircleIcon size={20} />} tone="pending">
            Stopped
          </StatusLine>
          <StoppedHeading key="limit-heading" headingRef={headingRef} heading="Weekly image limit reached">
            {savedSentence(state.sent.parts)}{" "}
            {state.sent.parts === 0
              ? state.from
                ? `Images can be exported again from ${shortDay(state.from, state.plan.imageAllowance.today)}.`
                : "The images can't all be exported within one week."
              : state.from
                ? `The rest can be exported from ${shortDay(state.from, state.plan.imageAllowance.today)}.`
                : "The rest can't be exported within one week."}{" "}
            Then start the export again; it begins from part 1.
          </StoppedHeading>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={onDone} className={BUTTON_WIDTH}>
              Done
            </Button>
          </div>
        </>
      );
    case "signed_out":
      return (
        <>
          <StatusLine key="signed_out" icon={<PadlockIcon size={20} />}>Stopped</StatusLine>
          <StoppedHeading key="signed_out-heading" headingRef={headingRef} heading="You've been signed out">
            {state.sent && state.sent.parts > 0 ? `${savedSentence(state.sent.parts)} Sign in again, then start the export again from the beginning.` : "Nothing was saved. Sign in again, then start the export again."}
          </StoppedHeading>
          <div className={BUTTONS}>
            {/* A plain link, so the sign-in page loads as a new document. */}
            <a href={SIGN_IN_PATH} className={`${BUTTON_LINK.primary} ${BUTTON_WIDTH}`}>
              Sign in again
            </a>
          </div>
        </>
      );
    case "account_changed":
      return (
        <>
          <StatusLine key="account_changed" icon={<ErrorIcon size={20} />} tone="danger">
            Stopped
          </StatusLine>
          <StoppedHeading key="account_changed-heading" headingRef={headingRef} heading="Export stopped">
            This tab is signed in to a different account now. Nothing more was downloaded, and the part being built was dropped. Reload to continue as that account.
          </StoppedHeading>
          <div className={BUTTONS}>
            <ReloadOrHome variant="outlined" className={BUTTON_WIDTH} />
          </div>
        </>
      );
  }
}

/**
 * The heading of a view that stopped the export, and its paragraph. Focus
 * goes to the heading, which a screen reader reads once with the paragraph,
 * and no alert repeats either (USE-253). Each use has a key of its own, so
 * it is a new heading in each view: see `Heading`.
 */
function StoppedHeading({ headingRef, heading, children }: { headingRef: RefObject<HTMLHeadingElement | null>; heading: string; children: ReactNode }) {
  const paragraph = useId();
  return (
    <>
      <Heading headingRef={headingRef} afterStatus describedBy={paragraph}>
        {heading}
      </Heading>
      <p id={paragraph} className="mt-3 text-body-sm text-muted">
        {children}
      </p>
    </>
  );
}

function Spinner({ size: iconSize = 20 }: { size?: 16 | 20 }) {
  return (
    <>
      <SpinnerIcon size={iconSize} className="animate-spin motion-reduce:hidden" />
      <ClockIcon size={iconSize} className="hidden motion-reduce:block" />
    </>
  );
}

function NotEncrypted({ children }: { children: ReactNode }) {
  return (
    <p className="mt-5 flex items-start gap-2 text-body-sm font-medium text-foreground">
      <BesideLine>
        <WarningIcon size={20} />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

/**
 * The heading and the explanation, shown before the export starts: counting,
 * plan ready, could not count, too large and the weekly limit. Also the
 * page's loading state, so the words are there before the session is read.
 */
export function ExportIntro({ counting = false, headingRef, headingKey, children }: { counting?: boolean; headingRef?: RefObject<HTMLHeadingElement | null>; headingKey?: number; children?: ReactNode }) {
  const fallback = useRef<HTMLHeadingElement>(null);
  return (
    <div className={headingRef ? "" : "px-4 md:px-0"}>
      <Heading key={headingKey} headingRef={headingRef ?? fallback} afterStatus={false}>
        Download everything
      </Heading>
      <p className="mt-3 text-body-sm text-muted">Everything you&apos;ve saved, as files other apps can open. Your browser saves them where it saves downloads.</p>
      <div className="mt-4 flex flex-col gap-2">
        <Note icon={<ListIcon />}>Your items, with links, notes, titles, summaries, tags, read text and dates</Note>
        <Note icon={<BookmarkIcon />}>Your links as a bookmarks file most browsers can import</Note>
        <Note icon={<ImageIcon />}>Every image as it was saved, without location, time or device details</Note>
      </div>
      <NotEncrypted>These files aren&apos;t encrypted. Anyone who opens them can read everything you&apos;ve saved, including your notes and images.</NotEncrypted>
      <p className={`mt-8 ${SECTION_LABEL}`}>Your export</p>
      <div className="mt-2">
        {counting ? (
          <>
            <p className="flex items-start gap-2 text-label text-pending">
              <BesideLine>
                <Spinner size={16} />
              </BesideLine>
              <span>Counting what you&apos;ve saved…</span>
            </p>
            <div aria-hidden="true" className="mt-6 h-[52px] rounded-control bg-sunken md:w-48" />
          </>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

/** `pending`: a wait with a known end, such as images the allowance kept out (USE-166): `foreground`, with the pause-circle in `pending`. */
type Row = { label: string; value: string; danger?: boolean; pending?: boolean };

/**
 * Done's summary rows and the lines under them: images left out, then items
 * that can't be shown (USE-136, docs/DESIGN.md "This item can't be read
 * (USE-136)"). Those items have a line and no row of their own: "Items"
 * already counts them, since each is in items.json, and a red row would make
 * a finished export read as a failure.
 */
export function DoneSummary({ state, parts, now = 0 }: { state: Extract<ExportState, { phase: "done" }>; parts: number; now?: number }) {
  // The plan's missing images and those that couldn't be downloaded; and apart, those that can't be exported.
  const missing = state.plan.missingIds.length + state.sent.failed;
  const notClean = state.sent.notClean;
  const notIncluded = missing + notClean;
  // Images the image allowance kept out (USE-166): not a failure, so not in `danger`.
  const ended = state.ended;
  return (
    <>
      <Rows
        rows={[
          { label: "Items", value: n(state.plan.items) },
          ...(state.withImages ? [{ label: "Images", value: n(state.sent.images) }] : []),
          { label: "Files", value: n(ended ? state.sent.parts : parts) },
          ...(notIncluded > 0 ? [{ label: "Images not included", value: n(notIncluded), danger: true }] : []),
          ...(ended ? [{ label: NOT_EXPORTED_YET, value: n(ended.notExported), pending: true }] : []),
        ]}
      />
      {notIncluded > 0 ? (
        <Note icon={<ErrorIcon />} className="mt-3">
          {notIncludedLine(missing, notClean)}
        </Note>
      ) : null}
      {ended ? <AllowanceLine count={ended.notExported} resetsAt={ended.resetsAt} now={now} className={notIncluded > 0 ? "mt-2" : "mt-3"} /> : null}
      {state.sent.unreadable > 0 ? (
        <Note icon={<ErrorIcon />} className={notIncluded > 0 || ended ? "mt-2" : "mt-3"}>
          {unreadableLine(state.sent.unreadable)}
        </Note>
      ) : null}
    </>
  );
}

/** Summary rows: a `dl`, label left and value right, the value dropping under the label when the two do not fit. */
function Rows({ rows, className = "mt-4" }: { rows: Row[]; className?: string }) {
  return (
    <dl className={`divide-y divide-border border-b border-border ${className}`}>
      {rows.map((row) => (
        <div key={row.label} className="flex min-h-12 flex-wrap items-baseline justify-between gap-x-3 py-3.5">
          <dt className="text-body-sm text-foreground">{row.label}</dt>
          <dd className={`flex items-center gap-1.5 text-body font-medium tabular-nums ${row.danger ? "text-danger" : "text-foreground"}`}>
            {row.value}
            {row.danger ? <ErrorIcon /> : null}
            {row.pending ? <PauseCircleIcon className="text-pending" /> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The line under the rows when the image allowance ended the export
 * (USE-166), in Part ready and in Done, word for word. Drawn in the browser
 * only, after the run, so the time is the browser's own.
 */
function AllowanceLine({ count, resetsAt, now, className }: { count: number; resetsAt: string; now: number; className: string }) {
  return (
    <Note icon={<PauseCircleIcon className="text-pending" />} className={className}>
      {exportNotDownloadedLine(count, allowanceTime(resetsAt, now))}
    </Note>
  );
}

/** This part, while it builds: three columns, or rows when a column would be narrower than 88px. Plain text, never live. */
function PartColumns({ state }: { state: Extract<ExportState, { phase: "building" }> }) {
  const { counts } = state;
  const columns: Row[] = [
    { label: "Images", value: `${n(counts.images)} of ${n(counts.imagesTotal)}` },
    { label: "Size", value: sizeOf(counts.bytes, counts.bytesTotal) },
    { label: "Couldn't download", value: n(counts.failed), danger: counts.failed > 0 },
  ];
  return (
    <div className="@container mt-3">
      <dl className="grid divide-y divide-border @min-[18rem]:grid-cols-3 @min-[18rem]:gap-x-4 @min-[18rem]:divide-y-0">
        {columns.map((column) => (
          <div key={column.label} className="flex min-w-0 items-baseline justify-between gap-3 py-2 @min-[18rem]:flex-col-reverse @min-[18rem]:items-start @min-[18rem]:justify-end @min-[18rem]:gap-1 @min-[18rem]:py-0">
            <dt className="text-body-sm text-muted @min-[18rem]:text-meta">{column.label}</dt>
            <dd className={`flex items-center gap-1.5 text-body font-medium tabular-nums @min-[18rem]:text-[1.375rem] @min-[18rem]:leading-tight ${column.danger ? "text-danger" : "text-foreground"}`}>
              {column.value}
              {column.danger ? <ErrorIcon /> : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Line 1 of the weekly limit notice, without a full stop: also what the ready announcement says at the limit. */
function limitLine(plan: ExportPlan): string {
  const { cap, fullExportFrom, today } = plan.imageAllowance;
  if (cap === 0) return "Images can't be exported here";
  if (fullExportFrom) return `Images can be exported again from ${shortDay(fullExportFrom, today)}`;
  return "Your library has more images than can be exported in 7 days";
}

/** Midnight UTC at the start of a YYYY-MM-DD day, or never for none. */
const dayStart = (day: string | null) => (day ? Date.parse(`${day}T00:00:00Z`) : Infinity);

/**
 * What holds the images back before starting, or null when nothing does.
 * `weekly`: the weekly export limit, drawn as it was built. `allowance`: the
 * account's image allowance is reached (USE-166). When both hold, the one
 * that ends later is shown and never both: the other would still hold when
 * the first one passes. A plan with no images says nothing of either.
 */
export function imagesHeld(plan: ExportPlan, now: number): { kind: "weekly" | "allowance"; line1: string } | null {
  if (plan.images === 0) return null;
  const { left, cap, fullExportFrom } = plan.imageAllowance;
  const weekly = plan.images > left;
  const budget = plan.dataBudget;
  const reached = budget?.reached === true;
  if (reached && (!weekly || (cap > 0 && dayStart(fullExportFrom) < Date.parse(budget.resetsAt)))) {
    return { kind: "allowance", line1: exportReachedNotice(budget.budgetBytes, allowanceTime(budget.resetsAt, now)).line1 };
  }
  return weekly ? { kind: "weekly", line1: limitLine(plan) } : null;
}

/** The bytes the plan's images count against the allowance: each as the route sends it, opened, in whole 256 KiB units. */
export function allowanceNeeded(plan: ExportPlan): number {
  let units = 0;
  for (const part of plan.parts) for (const image of part.images) units += imageUnits(Math.max(0, image.bytes - SEALED_FILE_OVERHEAD));
  return units * IMAGE_UNIT_BYTES;
}

const MAY_NOT_FIT_ID = "export-may-not-fit";

/** Plan ready, and the weekly limit or the image allowance before starting. */
export function PlanReady({ plan, onStart, now }: { plan: ExportPlan; onStart(withImages: boolean): void; now: number }) {
  const parts = plan.parts.length;
  const missing = plan.missingIds.length;
  const { left, cap } = plan.imageAllowance;
  const held = imagesHeld(plan, now);
  const fits = held === null;
  const budget = plan.dataBudget;
  // The one early warning (USE-166, 10b): the images may not all fit in what is left.
  const needed = fits && budget && !budget.reached && plan.images > 0 ? allowanceNeeded(plan) : 0;
  const mayNotFit = budget && needed > 0 && needed > budget.budgetBytes - budget.usedBytes ? exportMayNotFit(budget.budgetBytes - budget.usedBytes, needed) : null;
  // While the image allowance is reached too, pictures don't keep loading in the app, so the weekly notice drops that reason.
  const weeklyReason = budget?.reached ? "" : ", so pictures keep loading in the app for the rest of the month";
  return (
    <>
      <Rows
        className=""
        rows={[
          { label: "Items", value: n(plan.items) },
          { label: "Images", value: n(plan.images) },
          { label: "Size", value: aboutSize(plan.bytes) },
          ...(parts > 1 ? [{ label: "Parts", value: n(parts) }] : []),
          ...(missing > 0 ? [{ label: "Images missing", value: n(missing), danger: true }] : []),
        ]}
      />
      {missing > 0 ? (
        <Note icon={<ErrorIcon />} className="mt-3">
          {missing === 1 ? "1 image's file wasn't found." : `${n(missing)} images' files weren't found.`} Their items are still exported, marked as missing an image.
        </Note>
      ) : null}
      {mayNotFit ? (
        <Note id={MAY_NOT_FIT_ID} icon={<InfoIcon />} className="mt-3">
          {mayNotFit}
        </Note>
      ) : null}
      {fits ? (
        <>
          {parts > 1 ? (
            <>
              <p className="mt-4 text-body font-medium">Your export comes in {n(parts)} parts</p>
              <p className="mt-1 text-body-sm text-muted">
                Each part is up to {size(EXPORT_PART_BYTES)}, so your browser can hold it while it&apos;s built. Part 1 has all your items and links and the first images. The other parts hold images. You save each part with its own button.
              </p>
            </>
          ) : null}
          <div className="mt-4">
            <Note icon={<PhoneIcon />} className="md:hidden">
              {parts > 1 ? "Keep this screen open until the last part is saved." : "Keep this screen open until the file is saved."} If you leave, the export stops and starts again from the beginning.
            </Note>
            <Note icon={<WindowIcon />} className="max-md:hidden">
              {parts > 1 ? "Keep this tab open until the last part is saved." : "Keep this tab open until the file is saved."} You can use other tabs meanwhile.
            </Note>
          </div>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={() => onStart(true)} aria-describedby={mayNotFit ? MAY_NOT_FIT_ID : undefined} className={`flex items-center justify-center gap-2 ${BUTTON_WIDTH}`}>
              <DownloadIcon size={20} />
              Start export
            </Button>
          </div>
        </>
      ) : held.kind === "allowance" && budget ? (
        // The image allowance is reached (USE-166): the weekly limit's layout and button, with its own words.
        <>
          <div className="mt-4 flex items-start gap-2">
            <BesideLine text="label">
              <PauseCircleIcon size={20} className="text-pending" />
            </BesideLine>
            <div>
              <p className="text-label font-medium text-pending">{held.line1}</p>
              <p className="mt-1 text-meta text-muted">{exportReachedNotice(budget.budgetBytes, allowanceTime(budget.resetsAt, now)).line2}</p>
            </div>
          </div>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={() => onStart(false)} className={BUTTON_WIDTH}>
              {EXPORT_WITHOUT_IMAGES}
            </Button>
          </div>
          <p className="mt-2 text-meta text-muted">{EXPORT_WITHOUT_IMAGES_LINE}</p>
        </>
      ) : (
        <>
          <div className="mt-4 flex items-start gap-2">
            <BesideLine text="label">
              <PauseCircleIcon size={20} className="text-pending" />
            </BesideLine>
            <div>
              <p className="text-label font-medium text-pending">
                {limitLine(plan)}
              </p>
              <p className="mt-1 text-meta text-muted">
                {cap === 0
                  ? "This Tuckaway is set not to export images."
                  : `You can export up to ${n(cap)} images in 7 days${weeklyReason}. ${n(left)} ${left === 1 ? "is" : "are"} left this week, and your library has ${n(plan.images)}.`}
              </p>
            </div>
          </div>
          {/* Awaiting the owner's decision: the export without images. */}
          <div className={BUTTONS}>
            <Button variant="primary" onClick={() => onStart(false)} className={BUTTON_WIDTH}>
              Export without images
            </Button>
          </div>
          <p className="mt-2 text-meta text-muted">Your items, notes and links, in one file. Images aren&apos;t included, and this doesn&apos;t count toward the limit.</p>
        </>
      )}
    </>
  );
}

/** The counting step's refusal, as its error line and its alert say it. */
function countFailedText(state: Extract<ExportState, { phase: "count_failed" }>): string {
  if (state.reason === "slow_down") return exportCountingText(state.slowDown).text;
  if (state.reason === "session_busy") return BUSY_EXPORT_COUNT_TEXT;
  return state.reason === "server" ? "Couldn't count what you've saved. Something went wrong on our side. Try again." : "Couldn't count what you've saved. Check your connection and try again.";
}
