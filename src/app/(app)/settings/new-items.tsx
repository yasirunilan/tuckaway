"use client";

import { useReducer, useRef, useState } from "react";

import { Button } from "@/components/button";
import { LateAlert } from "@/components/late-alert";
import { Switch, SwitchBlockLoading } from "@/components/switch";
import { BUSY_SETTING_CHANGE_TEXT, BUSY_SETTING_LOAD_TEXT } from "@/lib/auth/busy-words";
import { AI_NOTE_HEADING } from "@/lib/guide/ai-note";
import { getSkipAiByDefault, setSkipAiByDefault } from "@/lib/settings/manage";
import { changeFailedMessage, initialSkipAiSection, shownSkipAi, skipAiReducer, type SkipAiSection } from "@/lib/settings/screen";
import { callServer } from "@/lib/tokens/call";

import { BusyLine } from "../busy-line";
import { useFocusHandOver } from "../focus-hand-over";
import { useSave } from "../save-provider";
import { ErrorLine, SignedOut, SignedOutAnswer } from "./messages";

// The "What's sent to an AI provider" section: the owner's "Don't analyze new
// items" setting, on a block of its own (USE-322). Its ids and its fragment
// keep the name it had before, "New items". Wording and measurements in
// docs/DESIGN.md, "Don't analyze by default" and A5's "Settings".
// The rules are in src/lib/settings/screen.ts; this draws them and makes the
// calls. The server applies the stored setting to every save, so nothing else
// depends on this page.

const SWITCH_ID = "setting-skip-ai";
const HEADING_ID = "new-items-heading";
const LABEL = "Don't analyze new items";
const UNREADABLE = "Couldn't load this setting. Check your connection and try again.";
const HELPER = "New items are never sent to an AI provider, and search finds them only by their link, your note and any title the sharing app sent.";
// Shown on and off alike, so it is read before the switch is pressed (USE-54).
// Turning the setting on also stops items still waiting; the database does
// that in the same step as the change. Turning it off analyzes nothing by
// itself: "Analyze this" on an item's page does, one item at a time (USE-61).
const NOTE = "Turning this on also stops items that are still waiting, including the rest of an import in progress. Turning it off later doesn't analyze them: use “Analyze this” on an item's page for that. While it's on, “Try again” and “Analyze this” are paused.";
// The switch is about items. Without this an owner could read it as covering
// search too, which it does not (threat 27).
const SEARCH_SENT = "This doesn't cover searching: what you type in the search box is sent to the AI provider to find items by meaning.";

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/**
 * The section heading: the same style as every other on the page, and the same
 * words as the guide's AI note. Focused, without an outline, after that note's
 * "Don't analyze new items" link (USE-107), and while "Try again" reads the
 * setting (USE-250).
 */
export function NewItemsHeading({ className }: { className: string }) {
  return (
    <h2 id={HEADING_ID} tabIndex={-1} className={`outline-none ${className}`}>
      {AI_NOTE_HEADING}
    </h2>
  );
}

/** The setting's block with nothing in it, while the page or the setting is read. */
export function SettingLoading() {
  return (
    <div className="mt-4 px-4 md:px-0">
      <SwitchBlockLoading label={LABEL} helper={HELPER} note={NOTE} />
    </div>
  );
}

type NewItemsProps = {
  owner: string;
  /** What the server held when the page was drawn, or null when it could not be read. */
  initial: boolean | null;
  /** Whether search sends what is typed to the AI provider (`searchSendsQueries`). */
  searchSendsQueries: boolean;
  headingClassName: string;
  /** For tests: the state to start from. */
  state?: SkipAiSection;
};

export function NewItems({ owner, initial, searchSendsQueries, headingClassName, state }: NewItemsProps) {
  const { dispatch: tell } = useSave();
  const [section, act] = useReducer(skipAiReducer, state ?? initialSkipAiSection(initial));
  const shown = shownSkipAi(section);
  const saving = section.pending !== null;
  const tryAgain = useRef<HTMLButtonElement>(null);
  const signInAgain = useRef<HTMLAnchorElement>(null);
  const handOver = useFocusHandOver(section);
  // "Try again" was pressed: only its answers are said, not what the page came with.
  const [asked, setAsked] = useState(false);

  /** A refusal that is not this section's to show: the whole screen goes. */
  function changed(error: string): boolean {
    if (error !== "account_changed") return false;
    tell({ type: "account_changed" });
    return true;
  }

  async function change(value: boolean) {
    if (section.held === null || saving) return;
    act({ type: "change_start", value });
    const result = await callServer(() => setSkipAiByDefault(owner, value), fetcher, owner);
    if (result.ok) {
      act({ type: "changed", value: result.value });
      // The add sheet starts from the new value, even on a home page that Back shows again with older props.
      tell({ type: "setting", owner, skipAiByDefault: result.value, updatedAt: result.updatedAt });
      return;
    }
    if (changed(result.error)) return;
    act({ type: "change_failed", error: result.error === "signed_out" || result.error === "session_busy" ? result.error : "failed" });
  }

  async function reload() {
    if (section.load.busy) return;
    const heading = document.getElementById(HEADING_ID);
    // The empty block that takes the place of "Try again" can't have focus: the heading keeps it until the answer.
    const waits = handOver(tryAgain.current, () => heading?.focus({ preventScroll: true }));
    setAsked(true);
    act({ type: "load_start" });
    const result = await callServer(() => getSkipAiByDefault(owner), fetcher, owner);
    if (waits) handOver(heading, () => (document.getElementById(SWITCH_ID) ?? tryAgain.current ?? signInAgain.current)?.focus());
    if (result.ok) {
      act({ type: "loaded", value: result.value });
      tell({ type: "setting", owner, skipAiByDefault: result.value, updatedAt: result.updatedAt });
      return;
    }
    if (changed(result.error)) return;
    act({ type: "load_failed", error: result.error === "signed_out" || result.error === "session_busy" ? result.error : "failed" });
  }

  const unread = section.load.error === "session_busy" ? BUSY_SETTING_LOAD_TEXT : UNREADABLE;
  return (
    <section aria-labelledby={HEADING_ID} className="mt-6">
      <NewItemsHeading className={headingClassName} />
      {shown === null ? (
        section.load.busy ? (
          <SettingLoading />
        ) : (
          <div className="mt-4 px-4 md:px-0">
            {section.load.error === "signed_out" ? (
              <SignedOutAnswer ref={signInAgain} answer={section.load} />
            ) : (
              <>
                {section.load.error === "session_busy" ? <BusyLine>{unread}</BusyLine> : <ErrorLine>{unread}</ErrorLine>}
                {/* Focus goes back to "Try again" as this shows, so the line is said after that (USE-392). */}
                {asked ? <LateAlert words={unread} answer={section.load} /> : null}
                <Button ref={tryAgain} variant="outlined" onClick={() => void reload()} className="mt-3 w-auto!">
                  Try again
                  {/* Another "Try again" on this page reloads the tokens. */}
                  <span className="sr-only"> loading this setting</span>
                </Button>
              </>
            )}
          </div>
        )
      ) : (
        <div className="mt-4 px-4 md:px-0">
          <Switch
            id={SWITCH_ID}
            label={LABEL}
            helper={HELPER}
            note={saving ? "Saving…" : NOTE}
            noteInPlaceOf={saving ? NOTE : undefined}
            checked={shown}
            busy={saving}
            settingsRow
            block
            onChange={(checked) => void change(checked)}
          />
          {/* Always present, so a failure is announced when it appears. */}
          <div role="alert" className="mt-2 empty:hidden">
            {section.error === "signed_out" ? (
              <SignedOut />
            ) : section.error === "session_busy" && section.held !== null ? (
              <BusyLine>{BUSY_SETTING_CHANGE_TEXT[section.held ? "on" : "off"]}</BusyLine>
            ) : section.error === "failed" && section.held !== null ? (
              <ErrorLine>{changeFailedMessage(section.held)}</ErrorLine>
            ) : null}
          </div>
        </div>
      )}
      {/* About search, not the setting: shown however the setting stands, even when it could not be read. */}
      {searchSendsQueries ? <p className="mt-2 px-4 text-meta text-muted md:px-0">{SEARCH_SENT}</p> : null}
      <p role="status" className="sr-only">
        {section.announcement}
      </p>
    </section>
  );
}
