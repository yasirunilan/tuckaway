"use client";

import { Fragment, useRef, useState, type Ref } from "react";

import { Button } from "@/components/button";
import { BUSY_LIMITS_TEXT } from "@/lib/auth/busy-words";
import { getMyLimits } from "@/lib/limits/actions";
import type { DataBudget } from "@/lib/limits/data-budget";
import { ALLOWANCE_LABEL, allowanceLine, allowanceTime, allowanceValue } from "@/lib/limits/data-budget-words";
import type { MyLimits } from "@/lib/limits/limits";
import { DAILY_COUNT_LINE, dailyCountRestarts, LIMITS_INTRO, LIMITS_UNREADABLE, limitRows, SPACE_LINE } from "@/lib/limits/words";
import { callServer } from "@/lib/tokens/call";

import type { BudgetStatus } from "@/lib/budget/status";

import { AllowanceNotice } from "../allowance-notice";
import { usePauseClock } from "../budget-notice";
import { BusyLine } from "../busy-line";
import { useFocusHandOver } from "../focus-hand-over";
import { useSave } from "../save-provider";
import { ErrorLine, SignedOutLine, SignInAgain } from "./messages";
import { SettingsReadingNotice } from "./reading-notice";
import { SECTION } from "./section-styles";

// Settings, section "Limits" (USE-102): the fifth section, after "Export".
// The account's items, today's new items and the space its images use
// (USE-101) against the limits every account has, from `my_limits()`.
// Nothing here can change a limit. Wording is in docs/DESIGN.md, "Limits",
// section 6.
// The reading notice (USE-100) is the section's last part, whether or not
// the limits could be read: it reads `ai_budget_for_me` on its own.
// The image allowance (USE-166) is a fourth row, with a line of its own
// under the others and, when it is reached, home's notice before the reading
// notice. It reads `data_budget_for_me` on its own, and is left out when
// that could not be read.

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** `answers` counts the answers to "Try again". */
type Load = { busy: boolean; error: "signed_out" | "session_busy" | "failed" | null; answers: number };

export function LimitsSection({
  owner,
  initial,
  budget = null,
  dataBudget = null,
  serverNow,
  headingClassName,
}: {
  owner: string;
  initial: MyLimits | null;
  budget?: BudgetStatus | null;
  dataBudget?: DataBudget | null;
  serverNow: number;
  headingClassName: string;
}) {
  const { dispatch: tell } = useSave();
  const [limits, setLimits] = useState(initial);
  const [load, setLoad] = useState<Load>({ busy: false, error: null, answers: 0 });
  const tryAgain = useRef<HTMLButtonElement>(null);
  const signInAgain = useRef<HTMLAnchorElement>(null);
  const firstRow = useRef<HTMLDivElement>(null);
  const handOver = useFocusHandOver(load);
  // The server's render leaves out the time; the browser adds it in its own time zone.
  const clock = usePauseClock(serverNow);

  async function reload() {
    if (load.busy) return;
    // The line above the button is still true while it loads, so it stays as it is (USE-241).
    setLoad((now) => ({ ...now, busy: true }));
    const result = await callServer(() => getMyLimits(owner), fetcher, owner);
    // Another failure leaves "Try again" there, with focus on it.
    handOver(tryAgain.current, () => (firstRow.current ?? signInAgain.current)?.focus());
    if (result.ok) {
      setLimits(result.value);
      setLoad((now) => ({ busy: false, error: null, answers: now.answers + 1 }));
      return;
    }
    // Another account's session: the whole screen goes, and nothing from the reply is kept.
    if (result.error === "account_changed") return tell({ type: "account_changed" });
    const error = result.error === "signed_out" || result.error === "session_busy" ? result.error : "failed";
    setLoad((now) => ({ busy: false, error, answers: now.answers + 1 }));
  }

  return (
    <section aria-labelledby="limits-heading" className={SECTION}>
      <h2 id="limits-heading" className={headingClassName}>
        Limits
      </h2>
      <p className="mt-4 px-4 text-body-sm text-muted md:px-0">{LIMITS_INTRO}</p>
      {limits ? (
        <>
          <LimitRows limits={limits} dataBudget={dataBudget} firstRow={firstRow} />
          <p className="mt-3 px-4 text-meta text-muted md:px-0">
            {DAILY_COUNT_LINE}
            {clock.inBrowser ? dailyCountRestarts(limits.resetsAt, clock.now) : null}
          </p>
          {/* With the space row only (USE-101). */}
          {limits.filesBytes !== null && limits.filesBytesMax !== null ? <p className="mt-2 px-4 text-meta text-muted md:px-0">{SPACE_LINE}</p> : null}
          {/* The server's render stops before the time; the browser adds it in its own time zone. */}
          {dataBudget ? <p className="mt-2 px-4 text-meta text-muted md:px-0">{allowanceLine(clock.inBrowser ? allowanceTime(dataBudget.resetsAt, clock.now) : null)}</p> : null}
        </>
      ) : (
        <div className="mt-4 px-4 md:px-0">
          <div role="alert">
            {/* Each answer's line is a new one, so it is said even when its words are the same. */}
            <Fragment key={load.answers}>
              {load.error === "signed_out" ? <SignedOutLine /> : load.error === "session_busy" ? <BusyLine>{BUSY_LIMITS_TEXT}</BusyLine> : <ErrorLine>{LIMITS_UNREADABLE}</ErrorLine>}
            </Fragment>
          </div>
          {load.error === "signed_out" ? (
            <SignInAgain ref={signInAgain} />
          ) : (
            <Button ref={tryAgain} variant="outlined" onClick={() => void reload()} aria-disabled={load.busy || undefined} className="mt-3 w-auto! px-5 aria-disabled:text-muted">
              {load.busy ? "Loading…" : "Try again"}
            </Button>
          )}
        </div>
      )}
      {/* Only on the server's word. Not ended by the clock: it goes when the page is read again. */}
      {dataBudget?.reached ? <AllowanceNotice dataBudget={dataBudget} now={clock.now} inBrowser={clock.inBrowser} className="mt-4 px-4 md:px-0" /> : null}
      <SettingsReadingNotice budget={budget} serverNow={serverNow} />
    </section>
  );
}

/**
 * The rows: a `dl`, not live. A screen reader hears "Items, Full: 500 of
 * 500", or "Image allowance, Reached: about 302 MB of 300 MB". The image
 * allowance's row comes last, only when it could be read. The first row takes
 * focus, without an outline, from the "Try again" that it replaces (USE-250).
 * Exported for tests.
 */
export function LimitRows({ limits, dataBudget = null, firstRow }: { limits: MyLimits; dataBudget?: DataBudget | null; firstRow?: Ref<HTMLDivElement> }) {
  const rows = limitRows(limits);
  if (dataBudget) rows.push({ label: ALLOWANCE_LABEL, value: allowanceValue(dataBudget.usedBytes, dataBudget.budgetBytes, dataBudget.reached) });
  return (
    <dl className="mt-4 divide-y divide-border border-y border-border">
      {rows.map((row, index) => (
        // When the label and the value don't fit on one line (320px with
        // 200% text), the value drops below the label, left aligned: the
        // export's summary-row rule (USE-166).
        <div key={row.label} ref={index === 0 ? firstRow : undefined} tabIndex={index === 0 ? -1 : undefined} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-3 outline-none md:px-0">
          <dt className="text-body-sm text-muted">{row.label}</dt>
          <dd className="font-sans text-body font-medium text-foreground tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** While the page is read: the fixed words, then stand-ins for the rows. */
export function LimitsLoading({ headingClassName }: { headingClassName: string }) {
  return (
    <section aria-labelledby="limits-heading" aria-busy="true" className={SECTION}>
      <h2 id="limits-heading" className={headingClassName}>
        Limits
      </h2>
      <p className="mt-4 px-4 text-body-sm text-muted md:px-0">{LIMITS_INTRO}</p>
      <div aria-hidden="true" className="mt-4 divide-y divide-border border-y border-border">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex items-center justify-between px-4 py-3 md:px-0">
            <span className="h-3.5 w-1/3 bg-sunken" />
            <span className="h-3.5 w-16 bg-sunken" />
          </div>
        ))}
      </div>
    </section>
  );
}
