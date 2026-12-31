"use client";

import { useRouter } from "next/navigation";
import { Fragment, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { ClockIcon, ErrorIcon, EyeOffIcon, ImagesIcon, InfoIcon, PauseCircleIcon, SpinnerIcon } from "@/components/icons";
import { KeptMessage, KeptSize } from "@/components/kept-message";
import { LateAlert } from "@/components/late-alert";
import { Switch } from "@/components/switch";
import { BUSY_IMPORT_SETTING_TEXT, BUSY_IMPORT_START_TEXT } from "@/lib/auth/busy-words";
import { backlogNote, pausedNow, startNote, type StartNote } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { DataBudget } from "@/lib/limits/data-budget";
import { allowanceTime, importStartNote } from "@/lib/limits/data-budget-words";
import { createImport, type CallError, type StartError } from "@/lib/import/client";
import { createUploadGate, type Press } from "@/lib/import/gate";
import { browserRecordStore, clearOtherImportRecords, entriesOf, findImport, readImport, readUnfinished, type ImportRecord, type Unfinished } from "@/lib/import/manifest";
import { sendingOf } from "@/lib/import/sending";
import { batchReducer, classifyChoice, continueRoom, countsOf, entryFor, matchChosen, MAX_FILES, newBatch, type Batch, type Choice, type Entry, type Match, type Phase, type Plan } from "@/lib/import/state";
import { signedOutSince } from "@/lib/import/writer";
import { getMyLimits } from "@/lib/limits/actions";
import { importDay, importFit, planStop, type Fit, type ImportDay, type MyLimits } from "@/lib/limits/limits";
import { fitNote, spaceNote } from "@/lib/limits/words";
import { getSkipAiByDefault } from "@/lib/settings/manage";
import { callServer } from "@/lib/tokens/call";

import { usePauseClock } from "../budget-notice";
import { BusyLine } from "../busy-line";
import { useFocusHandOver } from "../focus-hand-over";
import { useRegion } from "../live-region";
import { usePageShown } from "../page-shown";
import { ReloadOrHome } from "../reload-or-home";
import { useSave } from "../save-provider";
import { SignedOut, SignedOutAnswer } from "../settings/messages";
import { BatchView, type GoneWhy, type Started } from "./batch-view";
import { AnalyzeNote, BUTTON_WIDTH, BUTTONS, Confirm, Counts, ErrorLine, Heading, Note, Page, ProgressBar, START_NOTE_ID, StartNoteLine, StatusLine, type ImportNote } from "./parts";

// The import page below the top bar (USE-24). Wording, measurements and the
// order of things are in docs/DESIGN.md, "Screenshot import". This part
// covers what comes before an import runs: Start, Chosen, and an unfinished
// import found on this device. The running import is ./batch-view.tsx.

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

const SWITCH_ID = "import-skip-ai";
const ACCEPT = "image/jpeg,image/png,image/webp";

const n = (value: number) => value.toLocaleString("en-GB");
const images = (count: number) => `${n(count)} ${count === 1 ? "image" : "images"}`;
/** "1 of 3 images was saved", "2 of 3 images were saved": the verb follows the saved count. Exported for tests. */
export const savedOf = (saved: number, total: number) => `${n(saved)} of ${images(total)} ${saved === 1 ? "was" : "were"} saved`;
/**
 * The number on Chosen's Import button, or null when there is no Import
 * button. The switch's lines follow it (USE-83): only the usable images are
 * imported and sent. Exported for tests.
 */
export const importCount = (choice: Choice): number | null => (choice.kind === "ok" ? choice.usable.length : null);

/** "6 Dec", in the device's own time zone. */
function shortDate(time: number): string {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const date = new Date(time);
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** The note a batch keeps while it uploads. The allowance's is not one: nothing about it shows while running (USE-166). */
function batchNote(note: ImportNote | null): StartNote | null {
  return note && note.icon !== "allowance" ? note : null;
}

type Props = {
  /** Whose import this is, from the server. Every request names them. */
  owner: string;
  /** "Don't analyze new items", or null when it could not be read. */
  skipAiByDefault: boolean | null;
  /** Imported images of earlier imports still waiting to be read. */
  backlogWaiting: number | null;
  /** The daily AI ceiling as the server saw it when the page loaded (USE-38). Null when it could not be read. */
  budget?: BudgetStatus | null;
  /** The account's image allowance as the page loaded (USE-166), or null when it could not be read. */
  dataBudget?: DataBudget | null;
  /** When the server read it, for the first render. */
  serverNow?: number;
  /** The account's item limits as the page loaded (USE-102), or null when they could not be read. Read again when images are chosen. */
  limits?: MyLimits | null;
};

/**
 * How many of `wanted` images fit now, the note that says so, and the plan
 * the import starts with: its cut, and today's room for imports for the
 * words at its end (USE-189). Null when the limits are not known: then
 * nothing is said before starting, and a refusal part of the way stops the
 * import.
 */
type FitNow = { fit: Fit; note: ReturnType<typeof fitNote>; space: ReturnType<typeof spaceNote>; plan: Plan | null; day: ImportDay | null };

/**
 * Exported for tests. `space` is the note that the space left for images
 * may not hold the images imported now (USE-101); it changes nothing that is
 * imported, and is left out when nothing can be.
 */
export function fitNow(limits: MyLimits | null, wanted: number, now: number): FitNow | null {
  if (!limits || wanted <= 0) return null;
  const fit = importFit(limits, wanted);
  const stop = planStop(limits, fit.binding);
  return {
    fit,
    note: fitNote(fit, limits, wanted, now),
    space: fit.fits > 0 ? spaceNote(limits, fit.fits) : null,
    plan: stop && fit.fits > 0 ? { room: fit.fits, stop } : null,
    day: importDay(limits, fit, wanted),
  };
}

const FIT_NOTE_ID = "import-fit-note";
const SPACE_NOTE_ID = "import-space-note";

/** The note that the space for images may run out (docs/DESIGN.md, "Limits", section 4). Exported for tests. */
export function SpaceNoteLine({ note }: { note: NonNullable<FitNow["space"]> }) {
  return (
    <Note id={SPACE_NOTE_ID} icon={<InfoIcon />} tone="muted">
      {note.text}
    </Note>
  );
}

/** The note before starting when not every image fits (docs/DESIGN.md, "Limits", section 4). Exported for tests. */
export function FitNoteLine({ note }: { note: NonNullable<FitNow["note"]> }) {
  const icon = note.icon === "pause" ? <PauseCircleIcon className="text-pending" /> : <InfoIcon />;
  if (note.blocking) {
    return (
      <p id={FIT_NOTE_ID} className="flex items-start gap-2 text-label text-foreground">
        <BesideLine>{icon}</BesideLine>
        <span>{note.text}</span>
      </p>
    );
  }
  return (
    <Note id={FIT_NOTE_ID} icon={icon} tone={note.icon === "pause" ? "pending" : "muted"}>
      {note.text}
    </Note>
  );
}

type Chosen = { files: File[]; choice: Choice };

/**
 * This account's unfinished import on this device, if any. A record that
 * cannot be read finds none: the page starts fresh, as with none.
 * `declined`: imports the person chose not to carry on while the page stays
 * open, whose record another tab may have written back; they are not offered
 * again. `keepUnreadable`: for a read after which the page can't say that a
 * record couldn't be read, which leaves it for the next.
 */
async function unfinishedOn(owner: string, declined: ReadonlySet<string>, keepUnreadable = false): Promise<Unfinished> {
  try {
    const store = browserRecordStore();
    const found = store ? await readUnfinished(store, owner, Date.now(), { keepUnreadable }) : { record: null, unreadable: false };
    return found.record && declined.has(found.record.importId) ? { ...found, record: null } : found;
  } catch {
    return { record: null, unreadable: false };
  }
}

/**
 * What the record says of an import to carry on from it (USE-149): a store
 * that can't be read fails as a record that can't, since the import can only
 * be carried on from a record that was read.
 */
const fromRecord = (found: Awaited<ReturnType<typeof findImport>>) => (found === "unavailable" ? "unreadable" : found);

/** Why the page gave way from a kept import (USE-149), with the import's total, as in "Importing 400 screenshots". */
type GaveWay = { why: GoneWhy; total: number };
/** The ones said with a line of their own; a record that can't be read has its own line already. */
type GaveWayLine = { why: Exclude<GoneWhy, "unreadable">; total: number };

/** The line under the paragraph that says why a kept import wasn't carried on. Exported for tests. */
export const gaveWayText = ({ why, total }: GaveWayLine) =>
  `Your import of ${n(total)} ${total === 1 ? "screenshot" : "screenshots"} ${why === "signed_out" ? "stopped when you signed out" : "ended in another tab"}. Anything it saved stays in Tuckaway.`;

/** The batch shows its summary: finished, or stopped with "Stop import". */
const ended = (phase: Phase | null) => phase === "finished" || phase === "cancelled";

type View =
  | { kind: "loading" }
  | { kind: "start"; chosen: Chosen | null }
  | { kind: "interrupted"; record: ImportRecord }
  /** Another tab sends this import now (USE-155). `since`: when this page began to say so. */
  | { kind: "elsewhere"; record: ImportRecord; since: number }
  | { kind: "rechosen"; record: ImportRecord; files: File[]; match: Match }
  | { kind: "batch"; started: Started }
  | { kind: "account_changed" };

/** This account's unfinished import, as the page shows it: another tab may be sending it (USE-155). */
const unfinishedView = (record: ImportRecord, elsewhere: boolean): View => (elsewhere ? { kind: "elsewhere", record, since: Date.now() } : { kind: "interrupted", record });

/** While "Importing in another tab" shows, how often the page looks at the other tab's import (USE-155). */
const LOOK_MS = 1000;

const savedIn = (record: ImportRecord) => countsOf(entriesOf(record)).saved;

export function ImportScreen({ owner, skipAiByDefault, backlogWaiting, budget = null, dataBudget = null, serverNow = 0, limits: firstLimits = null }: Props) {
  const clock = usePauseClock(serverNow);
  const [limits, setLimits] = useState<MyLimits | null>(firstLimits);
  const paused = pausedNow(budget, clock.now);
  // The image allowance, when it is what holds imported images back
  // (USE-166), ranked as `allowanceHold` ranks it. Written out here: with the
  // call, the React Compiler takes this component's press handlers for render.
  const hold = dataBudget?.reached && paused !== "off" && paused !== "credit" && Date.parse(dataBudget.resetsAt) > clock.now ? dataBudget : null;
  const router = useRouter();
  // "Done" goes home only from the page it was pressed on, if it is still shown when the record has gone (USE-201).
  const shown = usePageShown();
  // The shared state of saves made on home: another account puts the whole tab out of date (USE-172).
  const { dispatch: tell } = useSave();
  const [view, setView] = useState<View>({ kind: "loading" });
  const [setting, setSetting] = useState<boolean | null>(skipAiByDefault);
  // `answers` counts the answers to "Try again".
  const [settingLoad, setSettingLoad] = useState<{ busy: boolean; error: CallError | "session_busy" | null; answers: number }>({ busy: false, error: null, answers: 0 });
  // Where focus goes from the setting's "Try again" (USE-250).
  const tryAgain = useRef<HTMLButtonElement>(null);
  const signInAgain = useRef<HTMLAnchorElement>(null);
  const handOver = useFocusHandOver(settingLoad);
  // The switch starts at the owner's setting; turning it off here never changes the setting.
  const [skipAi, setSkipAi] = useState(skipAiByDefault ?? false);
  const [withExtras, setWithExtras] = useState(false);
  const [startError, setStartError] = useState<StartError | "elsewhere" | null>(null);
  const [starting, setStarting] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // An earlier import's record on this device could not be read, and was deleted.
  const [unreadable, setUnreadable] = useState(false);
  // Why the page gave way from a kept import, under the paragraph until
  // images are chosen or the page is left, and said once (USE-149).
  const [gaveWay, setGaveWay] = useState<GaveWayLine | null>(null);
  const [status, say, unsay] = useRegion();
  const stoppedParagraph = useId();
  // What the next read as on arrival shows, after the page gave way.
  const after = useRef<GaveWay | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const focusNext = useRef<"heading" | "summary" | null>("heading");
  // The owner whose record the page was drawn from, or null until it is read.
  const readFor = useRef<string | null>(null);
  // "Import more" reads the device's record again, as on arrival (below).
  const [arrivals, setArrivals] = useState(0);
  // The import on this page is over: the person ended it ("Done", "Go to
  // your items"), or a limit stopped it and the device's record carries it
  // on. The page starts again once it is hidden (below).
  const over = useRef(false);
  // The batch's phase as last drawn, for when the page is shown again.
  const batchPhase = useRef<Phase | null>(null);
  // Imports the person chose not to carry on while the page stays open
  // ("Start a new import", "Discard"). Their record goes, but another tab
  // still running one writes it back: it is not offered again for Import on
  // Chosen. Every read as on arrival forgets them (below), so the page then
  // offers what the record holds, as Settings does (QA, fix round 3).
  const declined = useRef(new Set<string>());
  // The upload gate (USE-149, `@/lib/import/gate`): every upload of this
  // page's imports passes it. It follows the page shown and hidden, in a
  // layout effect, so a hide closes it before anything that answers later,
  // such as the server creating an import, can find it open.
  const [gate] = useState(createUploadGate);
  // Only one tab sends this account's import at a time (USE-155, `@/lib/import/sending`).
  const sending = sendingOf(owner);
  // An import starts here, and BatchView, which lets the lock go again, hasn't been shown yet.
  const starts = useRef(false);
  useLayoutEffect(() => {
    gate.show();
    return () => {
      gate.hide();
      if (starts.current) sending.release();
      starts.current = false;
    };
  }, [gate, sending]);
  // The owner the page was drawn for, once it has cleared the other accounts' records (below).
  const clearedFor = useRef<string | null>(null);

  // The router keeps a page that is left, hidden, and shows the same one
  // again on Back, Forward or a link (USE-149). It comes back as it was left
  // while it holds the person's place: "keep" for an import, which BatchView
  // checks and shows paused, never carrying it on by itself; "check" for
  // images chosen, which another import left unfinished on this device
  // meanwhile takes over, for images chosen again to carry an import on,
  // which give way if that import can't be carried on, and for an import's
  // summary, which another unfinished import takes over. Otherwise, null:
  // Start and "Your last import didn't finish" show what the device's record
  // says, which another tab, or a day passing, may have changed.
  const shownAgain = useEffectEvent((): "keep" | "check" | null => {
    if (view.kind === "account_changed") return "keep";
    if (view.kind === "rechosen") return "check";
    if (view.kind === "start") return view.chosen ? "check" : null;
    if (view.kind === "batch") return ended(batchPhase.current) ? "check" : "keep";
    return null;
  });

  // The import that images chosen again would carry on, if any.
  const carrying = useEffectEvent(() => (view.kind === "rechosen" ? view.record.importId : null));

  // A summary shown again: after its read the page can't say that a record couldn't be read.
  const showsSummary = useEffectEvent(() => view.kind === "batch");

  // Another import of this account, left unfinished on this device while the
  // page was hidden, takes over the kept page: its images are carried on
  // rather than imported again (USE-149). Images chosen are matched with it,
  // as when they are chosen on "Your last import didn't finish". A summary of
  // another import gives way to that screen. A record that couldn't be read
  // was deleted only by a read whose screen says so (not a summary's). While
  // another tab sends that import, images chosen stay as they are, and Import
  // says why nothing starts (USE-155).
  const takeOver = useEffectEvent((found: Unfinished, elsewhere: boolean) => {
    if (found.unreadable) setUnreadable(true);
    const record = found.record;
    if (!record) return;
    if (view.kind === "start" && view.chosen) {
      if (elsewhere) return;
      focusNext.current = "heading";
      setWithExtras(false);
      setView({ kind: "rechosen", record, files: view.chosen.files, match: matchChosen(entriesOf(record), view.chosen.files) });
    } else if (view.kind === "batch" && ended(batchPhase.current) && record.importId !== view.started.batch.importId) {
      focusNext.current = "heading";
      setView(unfinishedView(record, elsewhere));
    }
  });

  // Shown again, the page has focus on its heading from the task that shows it
  // (USE-251), unless it loads first, as on arrival. The batch's own heading
  // takes focus in BatchView.
  const loading = useEffectEvent(() => view.kind === "loading");
  useLayoutEffect(() => {
    if (readFor.current === owner && !loading()) heading.current?.focus({ preventScroll: true });
  }, [owner]);

  // The device's record: another account's goes (threat 106), and this
  // account's unfinished import, if any, is offered. On arrival, after
  // "Import more", when the page gives way, and each time the page is shown
  // again unless it keeps the person's place. A read that a hide cut short is
  // made again. Images chosen again for an import that can't be carried on
  // any more do not carry it on: the page shows what the record holds, as on
  // arrival.
  useEffect(() => {
    const kept = readFor.current === owner ? shownAgain() : null;
    if (kept === "keep") return;
    const own = kept === "check" ? carrying() : null;
    const keepUnreadable = kept === "check" && showsSummary();
    let live = true;
    void (async () => {
      // Every other account's record goes once, as a page is drawn for an
      // account (threat 106). Not at a later read, as when a kept import gives
      // way: by then this account may be signed out, and whoever is signed in
      // now may be one of those accounts (USE-149's reviews).
      if (clearedFor.current !== owner) {
        clearedFor.current = owner;
        await clearOtherImportRecords(owner);
      }
      // Looked at before the record: a tab lets the lock go only after its last write.
      const elsewhere = await sending.elsewhere();
      const found = await unfinishedOn(owner, declined.current, keepUnreadable);
      const mine = own === null ? "held" : fromRecord(await findImport(browserRecordStore(), owner, own));
      if (!live) return;
      if (kept === "check" && mine === "held") return takeOver(found, elsewhere);
      const gave = after.current;
      after.current = null;
      readFor.current = owner;
      focusNext.current = "heading";
      setUnreadable(found.unreadable || mine === "unreadable" || gave?.why === "unreadable");
      const line = gave && gave.why !== "unreadable" ? { why: gave.why, total: gave.total } : null;
      setGaveWay(line);
      if (line) say(gaveWayText(line));
      setView(found.record ? unfinishedView(found.record, elsewhere) : { kind: "start", chosen: null });
    })();
    return () => {
      live = false;
    };
    // `say` is the same for the page's life: it doesn't read the record again by itself.
  }, [owner, sending, arrivals, say]);

  // The tab comes back to the front (USE-155): Start without images, and
  // "Your last import didn't finish", look at the device again. Another tab
  // may be sending an import by now, or have carried this one on. Nothing
  // moves unless that is so.
  const idle = useEffectEvent(() => (view.kind === "interrupted" || (view.kind === "start" && !view.chosen) ? view : null));
  const lookedAgain = useEffectEvent((record: ImportRecord | null, elsewhere: boolean) => {
    if (record && elsewhere) {
      setConfirmDiscard(false);
      focusNext.current = "heading";
      setView(unfinishedView(record, true));
    } else if (view.kind === "interrupted" && record?.importId !== view.record.importId) {
      setConfirmDiscard(false);
      arriveAgain();
    } else if (view.kind === "interrupted" && record && savedIn(record) !== savedIn(view.record)) {
      setView({ kind: "interrupted", record });
    }
  });
  useEffect(() => {
    let live = true;
    const look = async () => {
      const before = document.visibilityState === "visible" ? idle() : null;
      if (!before) return;
      const elsewhere = await sending.elsewhere();
      const { record } = await unfinishedOn(owner, declined.current, true);
      if (live && idle() === before) lookedAgain(record, elsewhere);
    };
    const onVisible = () => void look();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [owner, sending]);

  // "Importing in another tab" follows that tab (USE-155): once a second
  // while it is on screen, and at once when this tab comes to the front. When
  // the other tab sends no more, the page shows what the device's record
  // holds, as on arrival. The server is never asked (threat 104).
  const following = view.kind === "elsewhere" ? view.record.importId : null;
  const followed = useEffectEvent((found: Awaited<ReturnType<typeof readImport>>, elsewhere: boolean) => {
    if (view.kind !== "elsewhere") return;
    if (!elsewhere) return arriveAgain(found === "gone" ? { why: signedOutSince(view.since) ? "signed_out" : "ended", total: view.record.entries.length } : null);
    if (typeof found !== "string" && savedIn(found) !== savedIn(view.record)) setView({ ...view, record: found });
  });
  useEffect(() => {
    if (following === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const elsewhere = await sending.elsewhere();
      const found = await readImport(browserRecordStore(), owner, following);
      if (!live) return;
      followed(found, elsewhere);
      wait();
    };
    const wait = () => {
      if (timer) clearTimeout(timer);
      timer = document.visibilityState === "visible" ? setTimeout(() => void look(), LOOK_MS) : null;
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void look();
    };
    wait();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [owner, sending, following]);

  // An import that is over is not shown again: as the router hides the page,
  // it goes back to loading, so it reads the device's record when shown, as on
  // arrival (USE-149). After "Done" that is Start; after a limit, "Your last
  // import didn't finish", whose "Choose the same images" carries it on. In a
  // layout effect's clean-up, so the old end screen is never drawn again.
  // Declines are forgotten, and the line saying why the page gave way goes.
  useLayoutEffect(
    () => () => {
      declined.current.clear();
      after.current = null;
      setGaveWay(null);
      unsay();
      if (!over.current) return;
      over.current = false;
      setView({ kind: "loading" });
    },
    [unsay],
  );

  /**
   * The page reads the device's record again, as on arrival, forgetting the
   * imports declined here. `gave`: why it gave way from a kept import.
   */
  function arriveAgain(gave: GaveWay | null = null) {
    over.current = false;
    declined.current.clear();
    after.current = gave;
    // The button that was pressed goes as the page loads.
    focusNext.current = "heading";
    setView({ kind: "loading" });
    setArrivals((count) => count + 1);
  }

  // Focus moves in the task that draws the page it belongs to (USE-251). On
  // arrival that is once the device's record has said which one it is.
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target || view.kind === "batch" || (view.kind === "loading" && readFor.current === null)) return;
    focusNext.current = null;
    (target === "summary" ? summary.current : heading.current)?.focus({ preventScroll: target === "heading" });
  }, [view]);

  function choose() {
    picker.current?.click();
  }

  function chosenFiles(list: FileList | null) {
    const files = list ? Array.from(list) : [];
    if (picker.current) picker.current.value = "";
    if (files.length === 0) return;
    setStartError(null);
    // Why the page gave way earlier is no longer the news (USE-149).
    setGaveWay(null);
    unsay();
    // Read again before Import, so the note counts saves made since the page loaded, on this device or another.
    void refreshLimits();
    if (view.kind === "interrupted" || view.kind === "rechosen") {
      focusNext.current = "heading";
      setWithExtras(false);
      setView({ kind: "rechosen", record: view.record, files, match: matchChosen(entriesOf(view.record), files) });
      return;
    }
    focusNext.current = "summary";
    setView({ kind: "start", chosen: { files, choice: classifyChoice(files) } });
  }

  /** The limits as they stand now. A read that fails keeps what the page had: the server refuses what does not fit either way. */
  async function refreshLimits() {
    const result = await callServer(() => getMyLimits(owner), fetcher, owner);
    if (result.ok) setLimits(result.value);
  }

  async function deleteRecord(importId: string) {
    try {
      await browserRecordStore()?.delete(importId);
    } catch {
      // It expires within 7 days.
    }
  }

  /** While another tab sends an import, its record stays (USE-155). */
  const dropRecord = (importId: string) => sending.only(() => deleteRecord(importId));

  /** "Discard" on "Discard this import?". While another tab sends the import, nothing is discarded, and the page says so (USE-155). */
  async function discard(importId: string) {
    setConfirmDiscard(false);
    const discarded = await sending.only(() => {
      declined.current.add(importId);
      focusNext.current = "heading";
      setView({ kind: "start", chosen: null });
      return deleteRecord(importId);
    });
    if (!discarded) arriveAgain();
  }

  /**
   * Shows the batch as it starts (USE-149): sending, when the press that
   * started it opens the upload gate because the page has stayed shown since.
   * Otherwise, as when the page was left while the server created the import,
   * it starts paused, and waits for "Resume" and its checks. Returns whether
   * it sends.
   */
  function begin(batch: Batch, press: Press, started: Omit<Started, "batch" | "since">): boolean {
    starts.current = gate.arm(press);
    setView({ kind: "batch", started: { ...started, batch: starts.current ? batch : batchReducer(batch, { type: "pause" }), since: press.at } });
    return starts.current;
  }

  /** USE-25's rule: true when on, false only when turned off against the setting, otherwise left to the server. */
  function wireSkipAi(): boolean | undefined {
    if (skipAi) return true;
    return setting ? false : undefined;
  }

  /**
   * The note before starting (USE-56), from what the page loaded with:
   * nothing is asked of the server. While the image allowance is reached
   * (USE-166) its note replaces the estimate, for an analyzed import only.
   */
  function noteFor(analyzed: boolean, chosen: number): ImportNote | null {
    if (analyzed && hold) return { icon: "allowance", resetsAt: hold.resetsAt, now: clock.now };
    return startNote({ analyzed, budget, chosen, earlier: backlogWaiting });
  }

  async function startNew(chosen: Chosen) {
    if (chosen.choice.kind !== "ok" || starting) return;
    const fit = fitNow(limits, chosen.choice.usable.length, Date.now());
    if (fit && fit.fit.fits === 0) return;
    const press = gate.press();
    setStarting(true);
    setStartError(null);
    // While another tab sends an import, nothing starts here, and the images stay chosen (USE-155).
    if (!(await sending.take())) {
      setStarting(false);
      setStartError("elsewhere");
      return;
    }
    if (!(await sendNew(chosen, chosen.choice.usable, fit, press))) sending.release();
  }

  /** Starts an import of `chosen` images with the lock taken. Returns whether it sends now. */
  async function sendNew(chosen: Chosen, usableAt: readonly number[], fit: FitNow | null, press: Press): Promise<boolean> {
    // As it stands when Import is pressed: shown word for word while uploading.
    const note = noteFor(!skipAi, fit ? fit.fit.fits : usableAt.length);
    // Another tab may have left an import unfinished since the page last read
    // the device's record. These images then carry it on, as when they are
    // chosen on "Your last import didn't finish", rather than start another
    // import of them (USE-149).
    const found = await unfinishedOn(owner, declined.current);
    if (found.unreadable) setUnreadable(true);
    if (found.record) {
      setStarting(false);
      focusNext.current = "heading";
      setWithExtras(false);
      setView({ kind: "rechosen", record: found.record, files: chosen.files, match: matchChosen(entriesOf(found.record), chosen.files) });
      return false;
    }
    // A record that couldn't be read was deleted: the page says so, and nothing starts until the next press.
    if (found.unreadable) {
      setStarting(false);
      return false;
    }
    const importId = crypto.randomUUID();
    const created = await createImport(fetcher, importId, wireSkipAi(), owner);
    setStarting(false);
    if (!created.ok) {
      if (created.error === "account_changed") {
        focusNext.current = "heading";
        tell({ type: "account_changed" });
        setView({ kind: "account_changed" });
      }
      else setStartError(created.error);
      return false;
    }
    const usable = usableAt.map((index) => chosen.files[index]);
    const entries = usable.map((file) => entryFor(file, crypto.randomUUID()));
    // The server fixed the batch's choice; a batch it made "don't analyze" has no note.
    // Only what fits is sent now; the rest stays in the device's record for another day (USE-102).
    const batch = newBatch(importId, created.skipAi, Date.now(), entries, false, fit?.plan ?? null, fit?.day ?? null);
    return begin(batch, press, { files: usable, note: created.skipAi ? null : batchNote(note) });
  }

  async function continueOld(drawn: ImportRecord, files: File[], shown: Match) {
    const press = gate.press();
    // Before the record is read, so that no other tab saves an image between the two (USE-155).
    if (!(await sending.take())) return arriveAgain();
    if (!(await sendOld(drawn, files, shown, press))) sending.release();
  }

  /** Carries an import on from its record with the lock taken. Returns whether it sends now. */
  async function sendOld(drawn: ImportRecord, files: File[], shown: Match, press: Press): Promise<boolean> {
    // Another tab may have discarded or finished this import since the page
    // read the device's record, and imported the same images again. Carried
    // on here, they would be stored twice: the page shows what the record
    // holds now, as on arrival (USE-149, QA fix round 3). A record that can't
    // be read fails the same way, and the page says so.
    const record = await readImport(browserRecordStore(), owner, drawn.importId);
    if (typeof record === "string") {
      arriveAgain(record === "gone" ? null : { why: "unreadable", total: drawn.entries.length });
      return false;
    }
    // Or it carried the import on and paused it: what it saved is taken from
    // the record as it is now, so it isn't sent again or written back as
    // waiting (USE-155). The entries may have changed too, so the images are
    // matched again. With nothing left to send of them, or some that are no
    // longer in the import, the page shows that before anything starts.
    const match = matchChosen(entriesOf(record), files);
    // New files join only when they all fit: an import holds at most 1,000 (threat 109).
    const joining = withExtras && continueRoom(entriesOf(record), match).extrasFit ? match.extras : [];
    if (match.toImport.size + joining.length === 0 || match.extras.length > shown.extras.length) {
      focusNext.current = "heading";
      setWithExtras(false);
      setView({ kind: "rechosen", record, files, match });
      return false;
    }
    const entries: Entry[] = [];
    const aligned: (File | null)[] = [];
    entriesOf(record).forEach((entry, index) => {
      if (entry.state === "saved") {
        entries.push(entry);
        aligned.push(null);
        return;
      }
      const file = match.toImport.get(index);
      // Not chosen again: it leaves this import. Its saved neighbours stay.
      if (file === undefined) return;
      entries.push({ ...entry, state: "waiting", reason: null, failedOrder: null });
      aligned.push(files[file]);
    });
    for (const index of joining) {
      entries.push(entryFor(files[index], crypto.randomUUID()));
      aligned.push(files[index]);
    }
    if (entries.length > MAX_FILES) return false;
    const left = aligned.filter((file) => file !== null).length;
    const fit = fitNow(limits, left, Date.now());
    if (fit && fit.fit.fits === 0) return false;
    const note = noteFor(!record.skipAi && record.analysisStopped !== true, fit ? fit.fit.fits : left);
    const batch = newBatch(record.importId, record.skipAi, record.createdAt, entries, record.analysisStopped === true, fit?.plan ?? null, fit?.day ?? null);
    return begin(batch, press, { files: aligned, note: batchNote(note), recorded: true });
  }

  async function reloadSetting() {
    if (settingLoad.busy) return;
    // The line above the button is still true while it loads, so it stays as it is (USE-241).
    setSettingLoad((now) => ({ ...now, busy: true }));
    const result = await callServer(() => getSkipAiByDefault(owner), fetcher, owner);
    // Another failure leaves "Try again" there, with focus on it.
    handOver(tryAgain.current, () => (document.getElementById(SWITCH_ID) ?? signInAgain.current)?.focus());
    if (result.ok) {
      setSetting(result.value);
      setSkipAi(result.value);
      setSettingLoad((now) => ({ busy: false, error: null, answers: now.answers + 1 }));
      return;
    }
    if (result.error === "account_changed") {
      focusNext.current = "heading";
      tell({ type: "account_changed" });
      return setView({ kind: "account_changed" });
    }
    const error = result.error === "signed_out" || result.error === "session_busy" ? result.error : "failed";
    setSettingLoad((now) => ({ busy: false, error, answers: now.answers + 1 }));
  }

  if (view.kind === "batch") {
    return (
      <BatchView
        owner={owner}
        started={view.started}
        gate={gate}
        budget={budget}
        dataBudget={dataBudget}
        serverNow={serverNow}
        onImportMore={() => {
          // Ended here, not by leaving. The device's record is read first, as
          // on arrival: another tab may have left an import unfinished
          // meanwhile, even one declined earlier on this page (USE-149).
          arriveAgain();
        }}
        onOver={() => {
          over.current = true;
        }}
        onGone={(why) => arriveAgain(why && { why, total: view.started.batch.entries.length })}
        onPhase={(phase) => {
          batchPhase.current = phase;
          starts.current = false;
        }}
      />
    );
  }

  const input = <input ref={picker} type="file" multiple accept={ACCEPT} className="hidden" tabIndex={-1} aria-hidden="true" onChange={(event) => chosenFiles(event.currentTarget.files)} />;
  // Under the paragraph: why the page gave way from a kept import, and a
  // record that couldn't be read, never gone without a word. The status
  // region that says the first belongs to these screens (USE-149).
  const notes = (
    <>
      {gaveWay ? <GaveWayNote line={gaveWay} /> : null}
      {unreadable ? <UnreadableNote /> : null}
    </>
  );
  const region = (
    <p role="status" className="sr-only">
      {status}
    </p>
  );

  if (view.kind === "account_changed") {
    return (
      <Page>
        <StatusLine icon={<ErrorIcon size={20} />} tone="danger">
          Stopped
        </StatusLine>
        {/* Read once, with its paragraph, as in a running import: no alert repeats it (USE-253). */}
        <Heading key="heading-account_changed" headingRef={heading} afterStatus describedBy={stoppedParagraph}>
          Import stopped
        </Heading>
        <p id={stoppedParagraph} className="mt-3 text-body-sm text-muted">
          This tab is signed in to a different account now. Nothing more was uploaded. Reload to continue as that account.
        </p>
        <div className={BUTTONS}>
          <ReloadOrHome variant="primary" className={BUTTON_WIDTH} />
        </div>
      </Page>
    );
  }

  if (view.kind === "elsewhere") {
    return (
      <Page>
        <Elsewhere record={view.record} headingRef={heading} notes={notes} />
        {region}
      </Page>
    );
  }

  if (view.kind === "interrupted" || view.kind === "rechosen") {
    const record = view.record;
    return (
      <Page>
        {input}
        {view.kind === "interrupted" ? (
          <Interrupted record={record} headingRef={heading} notes={notes} onChoose={choose} onDiscard={() => setConfirmDiscard(true)} />
        ) : (
          <Rechosen
            view={view}
            headingRef={heading}
            notes={notes}
            noteFor={noteFor}
            fitFor={(wanted) => fitNow(limits, wanted, clock.now)}
            withExtras={withExtras}
            onExtras={setWithExtras}
            onImport={() => void continueOld(view.record, view.files, view.match)}
            onChooseAgain={choose}
            onStartNew={() => {
              declined.current.add(record.importId);
              void dropRecord(record.importId);
              focusNext.current = "summary";
              setView({ kind: "start", chosen: { files: view.files, choice: classifyChoice(view.files) } });
            }}
            onDone={() => {
              over.current = true;
              void dropRecord(record.importId).then(() => {
                if (shown()) router.push("/");
              });
            }}
          />
        )}
        <Confirm
          open={confirmDiscard}
          heading="Discard this import?"
          text={discardText(countsOf(entriesOf(record)))}
          primary="Discard"
          secondary="Keep it"
          safe="secondary"
          onPrimary={() => void discard(record.importId)}
          onSecondary={() => setConfirmDiscard(false)}
          onDismiss={() => setConfirmDiscard(false)}
        />
        {region}
      </Page>
    );
  }

  // Start, and Chosen.
  const chosen = view.kind === "start" ? view.chosen : null;
  const chosenFit = chosen?.choice.kind === "ok" ? fitNow(limits, chosen.choice.usable.length, clock.now) : null;
  const settingKnown = setting !== null;
  return (
    <Page>
      {input}
      <Heading headingRef={heading} afterStatus={false}>
        Import screenshots
      </Heading>
      <p className="mt-3 text-body-sm text-muted">Bring in screenshots you already have, hundreds at a time. Each one is made smaller and has its location removed on this device before it is uploaded.</p>
      {notes}

      {settingKnown ? (
        <AnalyzeChoice setting={setting} skipAi={skipAi} onChange={setSkipAi} count={chosen ? (chosenFit ? chosenFit.fit.fits || null : importCount(chosen.choice)) : null}>
          {backlogWaiting ? (
            hold ? (
              // While the image allowance holds imported images back (USE-166): no spinner, and until when.
              <Note tone="pending" icon={<PauseCircleIcon />}>
                {importStartNote(backlogWaiting, clock.inBrowser ? allowanceTime(hold.resetsAt, clock.now) : null)}
              </Note>
            ) : budget && paused ? (
              // While the daily AI ceiling or run-out AI credit holds reading back: no spinner, and why (USE-38).
              <Note tone={paused === "off" ? "muted" : "pending"} icon={paused === "off" ? <EyeOffIcon /> : <PauseCircleIcon />}>
                {backlogNote(backlogWaiting, budget, paused, clock.now, clock.inBrowser)}
              </Note>
            ) : (
              <Note tone="pending" icon={<Spinner />}>
                {n(backlogWaiting)} imported {backlogWaiting === 1 ? "image is" : "images are"} still being read.
              </Note>
            )
          ) : null}
        </AnalyzeChoice>
      ) : (
        <div className="mt-6">
          {settingLoad.error === "signed_out" ? (
            <SignedOutAnswer ref={signInAgain} answer={settingLoad} />
          ) : (
            <>
              <div role="alert">
                {/* Each answer's line is a new one, so it is said even when its words are the same. */}
                <Fragment key={settingLoad.answers}>
                  {settingLoad.error === "session_busy" ? (
                    <BusyLine>{BUSY_IMPORT_SETTING_TEXT}</BusyLine>
                  ) : (
                    <ErrorLine>Couldn&apos;t load your setting for new items. Check your connection and try again.</ErrorLine>
                  )}
                </Fragment>
              </div>
              <Button ref={tryAgain} variant="outlined" onClick={() => void reloadSetting()} aria-disabled={settingLoad.busy || undefined} className={`mt-3 w-auto! aria-disabled:text-muted ${BUTTON_WIDTH}`}>
                {settingLoad.busy ? "Loading…" : "Try again"}
              </Button>
            </>
          )}
        </div>
      )}

      {!settingKnown ? null : view.kind === "loading" ? (
        // Until the device's record is read, so the page never shows Start and then jumps to "Interrupted".
        <div aria-hidden="true" className="mt-6 h-[52px] rounded-control bg-sunken md:w-48" />
      ) : chosen ? (
        <ChosenBlock
          chosen={chosen}
          fit={chosenFit}
          note={chosen.choice.kind === "ok" ? noteFor(!skipAi, chosenFit ? chosenFit.fit.fits : chosen.choice.usable.length) : null}
          summaryRef={summary}
          starting={starting}
          error={startError}
          onImport={() => void startNew(chosen)}
          onChooseAgain={choose}
        />
      ) : (
        <>
          <div className={BUTTONS}>
            <Button variant="primary" onClick={choose} className={`flex items-center justify-center gap-2 ${BUTTON_WIDTH}`}>
              <ImagesIcon size={20} />
              Choose images
            </Button>
          </div>
          <p className="mt-2 text-meta text-muted">JPEG, PNG or WebP. Up to {n(MAX_FILES)} at a time.</p>
        </>
      )}
      {region}
    </Page>
  );
}

/** Why the page gave way from a kept import (USE-149): info icon, `label`, `foreground`, 16px under the paragraph. */
function GaveWayNote({ line }: { line: GaveWayLine }) {
  return (
    <p data-fade-in className="mt-4 flex items-start gap-2 text-label text-foreground">
      <BesideLine>
        <InfoIcon />
      </BesideLine>
      <span>{gaveWayText(line)}</span>
    </p>
  );
}

/** A record that could not be read was deleted: it cannot be carried on, and is never gone without a word. */
function UnreadableNote() {
  return (
    <div role="alert" className="mt-4">
      <ErrorLine>An earlier import on this device couldn&apos;t be read, so it can&apos;t be carried on. The images it saved stay in Tuckaway.</ErrorLine>
    </div>
  );
}

/**
 * The "Discard this import?" paragraph. An unfinished import of one image has
 * nothing saved, so its line is written whole (USE-88), as is one of 2 or
 * more with nothing saved (USE-91). Exported for tests.
 */
export const discardText = ({ total, saved }: { total: number; saved: number }) =>
  total === 1 ? "The 1 image in it won't be imported." : saved === 0 ? `The ${n(total)} images in it won't be imported.` : `The ${images(saved)} already saved ${saved === 1 ? "stays" : "stay"} in Tuckaway. The other ${n(total - saved)} won't be imported.`;

type InterruptedProps = {
  record: ImportRecord;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Lines under the paragraph (USE-149). */
  notes?: ReactNode;
  onChoose(): void;
  onDiscard(): void;
};

/** "Your last import didn't finish" (docs/DESIGN.md, "Interrupted import found"). Exported for tests. */
export function Interrupted({ record, headingRef, notes = null, onChoose, onDiscard }: InterruptedProps) {
  const counts = countsOf(entriesOf(record));
  const others = counts.total - counts.saved;
  // An unfinished import of one image has nothing saved (or it would be
  // finished), so its lines are written whole (USE-88).
  const one = counts.total === 1;
  // With nothing saved, "the other N" and "the ones already saved" would imply some were (USE-91).
  const none = counts.saved === 0;
  return (
    <>
      <StatusLine icon={<PauseCircleIcon size={20} />}>Not finished</StatusLine>
      <Heading headingRef={headingRef} afterStatus>
        Your last import didn&apos;t finish
      </Heading>
      <p className="mt-3 text-body-sm text-muted">
        {one ? (
          <>The 1 image you chose on {shortDate(record.createdAt)} wasn&apos;t saved. To import it, choose the same image again.</>
        ) : none ? (
          <>
            The {n(counts.total)} images you chose on {shortDate(record.createdAt)} weren&apos;t saved. To import them, choose the same images again.
          </>
        ) : (
          // "The same images" stays plural with one left of several: they are all chosen again, and the saved ones skipped.
          <>
            {savedOf(counts.saved, counts.total)} on {shortDate(record.createdAt)}. To import the other {n(others)}, choose the same images again.{" "}
            {counts.saved === 1 ? "The one already saved is skipped." : "The ones already saved are skipped."}
          </>
        )}
      </p>
      {notes}
      <ProgressBar done={counts.saved} total={counts.total} paused />
      <div className="mt-4">
        <AnalyzeNote skipAi={record.skipAi} stopped={record.analysisStopped === true} interrupted count={counts.total} />
      </div>
      <div className={BUTTONS}>
        <Button variant="primary" onClick={onChoose} className={`flex items-center justify-center gap-2 ${BUTTON_WIDTH}`}>
          <ImagesIcon size={20} />
          {one ? "Choose the same image" : "Choose the same images"}
        </Button>
        <Button variant="outlined" onClick={onDiscard} className={BUTTON_WIDTH}>
          Discard this import
        </Button>
      </div>
      {/* Nothing to keep when nothing was saved, as with one image. */}
      {none ? null : <p className="mt-2 text-meta text-muted">Discarding keeps the {images(counts.saved)} already saved.</p>}
    </>
  );
}

/**
 * "Importing in another tab" (docs/DESIGN.md, USE-155): laid out as the
 * screen above, with nothing to press. The heading has a key of its own, so
 * it is a new element, and a screen reader reads it as focus lands on it
 * (USE-253).
 */
function Elsewhere({ record, headingRef, notes }: Pick<InterruptedProps, "record" | "headingRef" | "notes">) {
  const counts = countsOf(entriesOf(record));
  return (
    <>
      <StatusLine icon={<Spinner size={20} />} tone="pending">
        Importing…
      </StatusLine>
      <Heading key="heading-elsewhere" headingRef={headingRef} afterStatus>
        Importing in another tab
      </Heading>
      <p className="mt-3 text-body-sm text-muted">
        {n(counts.saved)} of {n(counts.total)} saved. To pause or cancel the import, go to that tab. You can&apos;t start another import until it&apos;s done.
      </p>
      {notes}
      <ProgressBar done={counts.saved} total={counts.total} paused={false} />
    </>
  );
}

type AnalyzeChoiceProps = {
  /** The owner's "Don't analyze new items" setting. */
  setting: boolean;
  skipAi: boolean;
  onChange(value: boolean): void;
  /** The Import button's count, or null when there is none: the lines then speak of whatever is chosen next. */
  count: number | null;
  /** More notes, in the same column under the switch's note. */
  children?: ReactNode;
};

/** The "Don't analyze" switch and the note under it, on Start and Chosen. Exported for tests. */
export function AnalyzeChoice({ setting, skipAi, onChange, count, children }: AnalyzeChoiceProps) {
  // Only "Import 1 image" takes the singular (USE-83). With no Import button the plural stays.
  const one = count === 1;
  return (
    <>
      <div className="mt-6">
        <Switch
          id={SWITCH_ID}
          label="Don't analyze"
          helper={one ? "Never sent to AI. Search won't find this image; it will only be in your list." : "Never sent to AI. Search won't find these images; they will only be in your list."}
          note={setting ? (skipAi ? "On because of your setting for new items." : one ? "This image will be analyzed. Your setting stays on." : "These images will be analyzed. Your setting stays on.") : null}
          noteDescribes
          checked={skipAi}
          settingsRow
          block
          onChange={onChange}
        />
      </div>
      <div className="mt-4 flex flex-col gap-2">
        {skipAi ? (
          <Note icon={<EyeOffIcon />}>{one ? "It won't be sent to an AI provider." : "They won't be sent to an AI provider."}</Note>
        ) : (
          <Note icon={<InfoIcon />}>{one ? "If you import it, it will be sent to an AI provider to describe it for search." : "If you import them, they will be sent to an AI provider to describe them for search."}</Note>
        )}
        {children}
      </div>
    </>
  );
}

function Spinner({ size }: { size?: 16 | 20 }) {
  return (
    <>
      <SpinnerIcon size={size} className="animate-spin motion-reduce:hidden" />
      <ClockIcon size={size} className="hidden motion-reduce:block" />
    </>
  );
}

/** Import was pressed while another tab sends an import (USE-155). */
const ELSEWHERE_TEXT = "Another tab is importing now, so nothing was imported here. Try again once it's done.";

type ChosenProps = {
  chosen: Chosen;
  /** What fits now (USE-102), or null when the limits are not known or everything is unusable. */
  fit?: FitNow | null;
  /** The note before starting (USE-56), or null for none. It follows the switch. */
  note: ImportNote | null;
  summaryRef: RefObject<HTMLParagraphElement | null>;
  starting: boolean;
  /** "elsewhere": another tab sends an import now (USE-155). */
  error: StartError | "elsewhere" | null;
  onImport(): void;
  onChooseAgain(): void;
};

/** Exported for tests. */
export function ChosenBlock({ chosen, fit = null, note, summaryRef, starting, error, onImport, onChooseAgain }: ChosenProps) {
  const { choice } = chosen;
  const fitNote = fit?.note ?? null;
  // Nothing fits now: there is no Import button, and "Choose again" is the only way on.
  const blocked = fitNote?.blocking === true;
  const usable = fit ? fit.fit.fits : (importCount(choice) ?? 0);
  // With no Import button, the summary line carries the note, so it is heard when focus lands there.
  const summaryNotes = [choice.kind !== "ok" || choice.unusable > 0 ? "import-chosen-note" : null, blocked ? FIT_NOTE_ID : null].filter(Boolean).join(" ");
  // The space note (USE-101) shows only when something is imported now.
  const spaceNote = blocked ? null : (fit?.space ?? null);
  // The fit note, then the space note, then the estimate note, in that order (USE-102, USE-101).
  const buttonNotes = [fitNote ? FIT_NOTE_ID : null, spaceNote ? SPACE_NOTE_ID : null, note ? START_NOTE_ID : null].filter(Boolean).join(" ");
  return (
    <div className="mt-6">
      <p
        ref={summaryRef}
        tabIndex={-1}
        aria-describedby={summaryNotes || undefined}
        className="text-body font-medium text-foreground outline-none"
      >
        {images(choice.chosen)} chosen
      </p>
      {choice.kind === "ok" && choice.unusable > 0 ? (
        <p id="import-chosen-note" className="mt-1 text-meta text-muted">
          {n(choice.unusable)} of them {choice.unusable === 1 ? "isn't" : "aren't"} JPEG, PNG or WebP and will be skipped.
        </p>
      ) : null}
      {choice.kind === "none_usable" ? (
        <div id="import-chosen-note" className="mt-2">
          {/* "Choose JPEG, PNG or WebP images." stays plural: the next choice can be any number. */}
          <ErrorLine>{choice.chosen === 1 ? "This image can't be imported." : "None of these can be imported."} Choose JPEG, PNG or WebP images.</ErrorLine>
        </div>
      ) : null}
      {choice.kind === "too_many" ? (
        <div id="import-chosen-note" className="mt-2">
          <ErrorLine>
            You chose {images(choice.chosen)}. Import up to {n(MAX_FILES)} at a time: choose fewer, such as one folder or one month.
          </ErrorLine>
        </div>
      ) : null}
      {choice.kind === "ok" && fitNote ? (
        <div className="mt-3">
          <FitNoteLine note={fitNote} />
        </div>
      ) : null}
      {choice.kind === "ok" && spaceNote ? (
        <div className="mt-3">
          <SpaceNoteLine note={spaceNote} />
        </div>
      ) : null}
      {choice.kind === "ok" && note && !blocked ? (
        <div className="mt-3">
          <StartNoteLine note={note} id={START_NOTE_ID} />
        </div>
      ) : null}
      {/* Always present, so a failure is announced when it appears. */}
      <div role="alert" className="mt-3 empty:hidden">
        <KeptMessage waiting={starting} shown={error === "elsewhere" ? null : error}>
          {(said) =>
            said === "signed_out" ? (
              <SignedOut />
            ) : said === "session_busy" ? (
              <BusyLine>{BUSY_IMPORT_START_TEXT}</BusyLine>
            ) : said === "import_limit" ? (
              <ErrorLine>Couldn&apos;t start the import. Too many were started in the last 8 days. Try again in about a week.</ErrorLine>
            ) : (
              <ErrorLine>Couldn&apos;t start the import. Check your connection and try again.</ErrorLine>
            )
          }
        </KeptMessage>
      </div>
      {/* Known at once, with no request, so TalkBack is still landing on the pressed button and would
          drop an alert: the notice is none itself, and is said 2 seconds later (USE-423). */}
      <div className="mt-3 empty:hidden">
        <KeptMessage waiting={starting} shown={error === "elsewhere" ? error : null}>
          {() => <BusyLine>{ELSEWHERE_TEXT}</BusyLine>}
        </KeptMessage>
      </div>
      {error === "elsewhere" ? <LateAlert words={ELSEWHERE_TEXT} answer={null} /> : null}
      <div className={BUTTONS}>
        {choice.kind === "ok" && !blocked ? (
          <>
            {/* The note is heard when the button is reached; the button itself is unchanged. */}
            <Button
              variant="primary"
              onClick={onImport}
              aria-disabled={starting || undefined}
              aria-describedby={buttonNotes || undefined}
              className={`aria-disabled:bg-disabled aria-disabled:text-muted ${BUTTON_WIDTH}`}
            >
              <KeptSize waiting={starting}>{starting ? "Starting…" : `Import ${images(usable)}`}</KeptSize>
            </Button>
            <Button variant="outlined" onClick={onChooseAgain} className={BUTTON_WIDTH}>
              Choose again
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={onChooseAgain} className={BUTTON_WIDTH}>
            Choose again
          </Button>
        )}
      </div>
    </div>
  );
}

type RechosenProps = {
  view: Extract<View, { kind: "rechosen" }>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Lines under the paragraph (USE-149). */
  notes?: ReactNode;
  /** The note before starting for `chosen` images (USE-56). */
  noteFor(analyzed: boolean, chosen: number): ImportNote | null;
  /** What fits now of `wanted` images (USE-102), or null when the limits are not known. */
  fitFor?(wanted: number): FitNow | null;
  withExtras: boolean;
  onExtras(value: boolean): void;
  onImport(): void;
  onChooseAgain(): void;
  onStartNew(): void;
  onDone(): void;
};

/** After the same images were chosen again (docs/DESIGN.md, "Interrupted import found"). Exported for tests. */
export function Rechosen({ view, headingRef, notes = null, noteFor, fitFor = () => null, withExtras, onExtras, onImport, onChooseAgain, onStartNew, onDone }: RechosenProps) {
  const { match, files, record } = view;
  const toImport = match.toImport.size;
  const extras = match.extras.length;
  // An import holds at most 1,000 images, however it grows (threat 109).
  const { extrasFit } = continueRoom(entriesOf(record), match);
  const wanted = toImport + (withExtras && extrasFit ? extras : 0);
  // Only what fits now is imported (USE-102); the button and the estimate follow it.
  const fit = fitFor(wanted);
  const fitNote = fit?.note ?? null;
  const total = fit ? fit.fit.fits : wanted;
  // "Also import the 12 that weren't in it" changes the count, so the number can change.
  const note = total > 0 ? noteFor(!record.skipAi && record.analysisStopped !== true, total) : null;
  const spaceNote = total > 0 ? (fit?.space ?? null) : null;
  const buttonNotes = [fitNote ? FIT_NOTE_ID : null, spaceNote ? SPACE_NOTE_ID : null, note ? START_NOTE_ID : null].filter(Boolean).join(" ");
  // The analyze note follows the import's images, those that join included (USE-88).
  const importImages = entriesOf(record).length + (withExtras && extrasFit ? extras : 0);
  // The lines of the two screens below follow the images chosen (USE-83).
  const one = files.length === 1;

  if (match.matched === 0) {
    return (
      <>
        <Heading headingRef={headingRef} afterStatus={false}>
          {one ? "This image wasn't in your last import" : "None of these were in your last import"}
        </Heading>
        {/* "The same image(s)" follows the last import's images, as the button of that name does (USE-88); "this one" follows the images chosen. */}
        <p className="mt-3 text-body-sm text-muted">
          Choose {entriesOf(record).length === 1 ? "the same image" : "the same images"} to carry on, or start a new import with {one ? "this one" : "these"}.
        </p>
        {notes}
        <div className={BUTTONS}>
          <Button variant="primary" onClick={onChooseAgain} className={BUTTON_WIDTH}>
            Choose again
          </Button>
          <Button variant="outlined" onClick={onStartNew} className={BUTTON_WIDTH}>
            Start a new import
          </Button>
        </div>
      </>
    );
  }

  if (toImport === 0 && extras === 0) {
    return (
      <>
        <Heading headingRef={headingRef} afterStatus={false}>
          {one ? "This image is imported already" : "These are all imported already"}
        </Heading>
        <p className="mt-3 text-body-sm text-muted">Nothing is left to import from your last import.</p>
        {notes}
        <div className={BUTTONS}>
          <Button variant="primary" onClick={onDone} className={BUTTON_WIDTH}>
            Done
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <Heading headingRef={headingRef} afterStatus={false}>
        Continue your last import
      </Heading>
      {/* Follows Already saved, not the record's Saved: "0 were saved … and are skipped" would skip nothing (USE-91). */}
      {/* With no Import button when nothing fits, the paragraph carries the fit note (USE-102), as Chosen's summary line does. */}
      <p className="mt-3 text-body-sm text-muted" aria-describedby={fitNote?.blocking ? FIT_NOTE_ID : undefined}>
        {match.alreadySaved > 0 ? (
          <>
            You chose {images(files.length)}. {n(match.alreadySaved)} {match.alreadySaved === 1 ? "was" : "were"} saved last time and {match.alreadySaved === 1 ? "is" : "are"} skipped.
          </>
        ) : one ? (
          <>You chose 1 image. It wasn&apos;t saved last time.</>
        ) : (
          <>You chose {images(files.length)}. None of them were saved last time.</>
        )}
      </p>
      {notes}
      <Counts
        rows
        className="mt-4"
        counts={[
          { label: "To import", value: toImport },
          { label: "Already saved, skipped", value: match.alreadySaved },
          { label: "Not in the last import", value: extras },
        ]}
      />
      {extras > 0 && !extrasFit ? (
        <div className="mt-4">
          <Note icon={<InfoIcon />}>
            The {n(extras)} that {extras === 1 ? "wasn't" : "weren't"} in it can&apos;t join: an import holds up to {n(MAX_FILES)} images. Import {extras === 1 ? "it on its own" : "them on their own"} afterwards.
          </Note>
        </div>
      ) : null}
      {extras > 0 && extrasFit ? (
        <div className="mt-4">
          <Switch
            id="import-extras"
            label={`Also import the ${n(extras)} that ${extras === 1 ? "wasn't" : "weren't"} in it`}
            helper={`${extras === 1 ? "It joins this import and follows" : "They join this import and follow"} its choice: ${record.skipAi || record.analysisStopped ? "not analyzed" : "analyzed"}.`}
            checked={withExtras}
            settingsRow
            onChange={onExtras}
          />
        </div>
      ) : null}
      <div className="mt-4 flex flex-col gap-2">
        <AnalyzeNote skipAi={record.skipAi} stopped={record.analysisStopped === true} interrupted count={importImages} />
        {fitNote ? <FitNoteLine note={fitNote} /> : null}
        {spaceNote ? <SpaceNoteLine note={spaceNote} /> : null}
        {note ? <StartNoteLine note={note} id={START_NOTE_ID} /> : null}
      </div>
      <div className={BUTTONS}>
        {total > 0 ? (
          <Button variant="primary" onClick={onImport} aria-describedby={buttonNotes || undefined} className={BUTTON_WIDTH}>
            Import {images(total)}
          </Button>
        ) : null}
        <Button variant={total > 0 ? "outlined" : "primary"} onClick={onChooseAgain} className={BUTTON_WIDTH}>
          Choose again
        </Button>
      </div>
    </>
  );
}
