"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, TEXT_LINK } from "@/components/button";
import { CheckCircleIcon, ErrorIcon, ExternalLinkIcon, PhoneIcon } from "@/components/icons";
import type { PlayTestLinks } from "@/lib/android/play-test";
import { invitationDone, noteInvitationDone, sendPlayTestClose } from "@/lib/android/play-test-client";
import { BUSY_INVITATION_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { watchDoneLinesGo } from "@/lib/items/opened";

import { BusyLine } from "./busy-line";
import { useSave } from "./save-provider";
import { ACTION } from "./ways-to-save";

// The invitation to the Android app's closed test on Google Play
// (docs/DESIGN.md, "Play test invitation (USE-174)"). The server decides
// whether it is drawn at all: both settings usable, an Android user agent,
// not closed, and at least one item. Nothing here looks at the device.

const WORDS = {
  heading: "Help bring Tuckaway to Google Play",
  paragraph: "Before Tuckaway can be on Google Play, it needs testers. It's the same Tuckaway, with your Tuckaway account and items.",
  step1: "First, join the test's Google Group. Joining shows whoever runs this Tuckaway your name, profile picture, email address, the date you joined and your email setting for the group.",
  group: "Join the group",
  groupHidden: " on Google Groups (opens in a new tab)",
  between: "Opened in a new tab. When you've joined the group, go on to the next step.",
  step2: "Then, once you're in the group, become a tester with the same Google account. Install Tuckaway from Google Play and stay in the test for 14 days.",
  play: "Become a tester",
  playHidden: " on Google Play (opens in a new tab)",
  noThanks: "No thanks",
  followed: "Opened in a new tab. This invitation won't show again.",
  hint: 'If Google Play won\'t let you in, join the group above, then press "Become a tester" again.',
  closed: "Invitation closed. It won't show again.",
  failed: "Invitation closed for now, but that couldn't be saved. It may show again next time.",
  signedOut: "You've been signed out. Sign in again to continue.",
  signIn: "Sign in again",
} as const;

type Phase =
  /**
   * The invitation. `groupOpened`: "Join the group" was pressed. `play`: what
   * the record sent by "Become a tester" has come to so far.
   */
  | { kind: "open"; groupOpened: boolean; play: "unconfirmed" | "closed" | "signed_out" }
  /** After "No thanks": one line in its place. `session_busy`: Tuckaway was busy (USE-226). */
  | { kind: "line"; line: "closed" | "failed" | "session_busy" | "signed_out" }
  | { kind: "gone" };

const OPEN: Phase = { kind: "open", groupOpened: false, play: "unconfirmed" };
const GONE: Phase = { kind: "gone" };

/** A click, or the middle button's, which opens a link in a new tab. A right click only opens a menu. */
const opensLink = (event: MouseEvent) => event.button === 0 || event.button === 1;

type Props = {
  /** Whose home this is. The record is sent for this account's page only. */
  owner: string;
  /**
   * The links home was first drawn with. They stay while home is on screen,
   * so that home's data read again after a record does not take the
   * invitation away mid-visit.
   */
  links: PlayTestLinks;
  /** The links as the server last sent them: null once it no longer draws the invitation. */
  current: PlayTestLinks | null;
  /** Whether another notice is drawn just above it, 20px over its own next block: then it moves up 4px, to sit 16px below it. */
  afterNotice: boolean;
};

export function PlayTestInvitation({ owner, links, current, afterNotice }: Props) {
  const { dispatch } = useSave();
  const headingId = useId();
  const [phase, setPhase] = useState<Phase>(() => (invitationDone(owner) ? GONE : OPEN));

  const latest = useRef(current);
  useLayoutEffect(() => {
    latest.current = current;
  });
  // React runs this again each time the router shows home again: an
  // invitation this tab is done with, or one the server no longer draws,
  // stays away.
  useLayoutEffect(() => {
    if (invitationDone(owner) || latest.current === null) setPhase(GONE);
  }, [owner]);

  // The line after "No thanks" goes when the person types in search, saves,
  // asks for more or leaves home, as "Item deleted." does.
  const showingLine = phase.kind === "line";
  useEffect(() => (showingLine ? watchDoneLinesGo(() => setPhase(GONE)) : undefined), [showingLine]);

  // Focus goes to that line only when a press or its answer put it there,
  // never when home is shown again.
  const line = useRef<HTMLParagraphElement>(null);
  const focusLine = useRef(false);
  useLayoutEffect(() => {
    if (!focusLine.current) return;
    focusLine.current = false;
    line.current?.focus();
  });

  /** The one record, the same request for both ways out (decision 169), sent without waiting for it. */
  function record(way: "no_thanks" | "play") {
    void sendPlayTestClose(owner).then((answer) => {
      if (answer === "account_changed") {
        dispatch({ type: "account_changed" });
        return;
      }
      if (way === "play") {
        if (answer === "closed" || answer === "off") noteInvitationDone(owner);
        // A failure, or the invitation turned off, changes nothing on screen:
        // the person is in the other tab, and "No thanks" still works.
        if (answer === "closed" || answer === "signed_out") setPhase((now) => (now.kind === "open" ? { ...now, play: answer } : now));
        return;
      }
      // "No thanks" has already drawn its line. Only a failure changes it,
      // and only while it is still there. A 404 means the invitation was
      // turned off meanwhile, so the line stays true.
      if (answer === "failed" || answer === "signed_out" || answer === "session_busy") {
        // The answer can come up to 10 seconds later: focus follows only if
        // the done line still has it, never pulled back from where the
        // person has moved on to.
        focusLine.current = line.current !== null && document.activeElement === line.current;
        setPhase((now) => (now.kind === "line" ? { kind: "line", line: answer } : now));
      }
    });
  }

  function noThanks() {
    noteInvitationDone(owner);
    focusLine.current = true;
    setPhase({ kind: "line", line: "closed" });
    record("no_thanks");
  }

  const onGroup = (event: MouseEvent) => {
    if (opensLink(event)) setPhase((now) => (now.kind === "open" && !now.groupOpened ? { ...now, groupOpened: true } : now));
  };
  const onPlay = (event: MouseEvent) => {
    if (opensLink(event)) record("play");
  };

  if (phase.kind === "gone") return null;
  // 16px below the search box or the notice above, 20px above "Recent".
  const place = `${afterNotice ? "-mt-1" : "mt-4"} mb-5 px-4 md:px-3`;

  if (phase.kind === "line") {
    if (phase.line === "signed_out") {
      return (
        <div className={place}>
          <SignedOut line={line} />
        </div>
      );
    }
    // Keyed, so that a failure draws a new element rather than new words in
    // the one that has focus: focusing that again would not be announced.
    if (phase.line === "session_busy") {
      // Busy is never red (USE-226): the clock and `pending`, in the failure line's place, taking focus as it does.
      return (
        <BusyLine key="session_busy" ref={line} tabIndex={-1} className={place}>
          {BUSY_INVITATION_TEXT}
        </BusyLine>
      );
    }
    return phase.line === "closed" ? (
      <p key="closed" ref={line} tabIndex={-1} data-fade-in className={`flex items-start gap-2 text-label font-medium text-foreground outline-none ${place}`}>
        <BesideLine>
          <CheckCircleIcon />
        </BesideLine>
        <span>{WORDS.closed}</span>
      </p>
    ) : (
      <p key="failed" ref={line} tabIndex={-1} data-fade-in className={`flex items-start gap-2 text-label text-danger outline-none ${place}`}>
        <BesideLine>
          <ErrorIcon />
        </BesideLine>
        <span>{WORDS.failed}</span>
      </p>
    );
  }

  return (
    <section aria-labelledby={headingId} className={`@container flex flex-wrap items-start gap-x-2 gap-y-2 ${place}`}>
      {/* Above the words once their column would be narrower than 200px: then it has no line to be level with. */}
      <BesideLine text="label" className="@max-[calc(100px+8rem)]:min-h-0 @max-[calc(100px+8rem)]:pt-0.5">
        <PhoneIcon size={20} className="text-muted" />
      </BesideLine>
      <div className="min-w-0 flex-1 basis-[calc(80px+7.5rem)]">
        <h2 id={headingId} className="text-label font-medium text-foreground">
          {WORDS.heading}
        </h2>
        <p className="mt-1 text-meta text-muted">{WORDS.paragraph}</p>
        <p className="mt-3 text-meta text-muted">{WORDS.step1}</p>
        <div className="mt-2 flex">
          {/* Records nothing: someone who joins can come back for the second step. */}
          <a href={links.group} target="_blank" rel="noopener noreferrer" onClick={onGroup} onAuxClick={onGroup} className={ACTION}>
            {WORDS.group}
            <span className="sr-only">{WORDS.groupHidden}</span>
            <ExternalLinkIcon />
          </a>
        </div>
        {/* In the page from the start, so the line is read when it fills. Empty, it takes no space. */}
        <div role="status">{phase.groupOpened ? <p data-fade-in className="mt-2 text-meta text-muted">{WORDS.between}</p> : null}</div>
        <p className="mt-4 text-meta text-muted">{WORDS.step2}</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          {/* Never `preventDefault`: the browser opens the link as it would any other. */}
          <a href={links.optIn} target="_blank" rel="noopener noreferrer" onClick={onPlay} onAuxClick={onPlay} className={ACTION}>
            {WORDS.play}
            <span className="sr-only">{WORDS.playHidden}</span>
            <ExternalLinkIcon />
          </a>
          {phase.play === "closed" ? null : (
            <Button variant="text-muted" onClick={noThanks} className="mx-0!">
              {WORDS.noThanks}
            </Button>
          )}
        </div>
        <div role="status">
          {phase.play === "closed" ? (
            // One text column beside the icon, as home's notices: the hint
            // lines up with the line's words at any text size, while the
            // icon stays 16px.
            <div data-fade-in className="mt-3 flex items-start gap-2">
              <BesideLine text="label">
                <CheckCircleIcon />
              </BesideLine>
              <div className="min-w-0">
                <p className="text-label font-medium text-foreground">{WORDS.followed}</p>
                <p className="mt-1 text-meta text-muted">{WORDS.hint}</p>
              </div>
            </div>
          ) : phase.play === "signed_out" ? (
            <div className="mt-3">
              <SignedOut />
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** As for home's other actions. `line`: the line takes focus, after "No thanks". */
function SignedOut({ line }: { line?: RefObject<HTMLParagraphElement | null> }) {
  return (
    <>
      <p ref={line} tabIndex={line ? -1 : undefined} data-fade-in className="flex items-start gap-2 text-label text-danger outline-none">
        <BesideLine>
          <ErrorIcon />
        </BesideLine>
        <span>{WORDS.signedOut}</span>
      </p>
      {/* A plain link, so the sign-in page loads as a new document. */}
      <a href={SIGN_IN_PATH} className={TEXT_LINK}>
        {WORDS.signIn}
      </a>
    </>
  );
}
