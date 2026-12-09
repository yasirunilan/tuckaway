"use client";

import { useState } from "react";

import { Button } from "@/components/button";
import { getMyLimits } from "@/lib/limits/actions";
import type { MyLimits } from "@/lib/limits/limits";
import { DAILY_COUNT_LINE, dailyCountRestarts, LIMITS_INTRO, LIMITS_UNREADABLE, limitRows, SPACE_LINE } from "@/lib/limits/words";
import { callServer } from "@/lib/tokens/call";

import type { BudgetStatus } from "@/lib/budget/status";

import { usePauseClock } from "../budget-notice";
import { useSave } from "../save-provider";
import { ErrorLine, SignedOut } from "./messages";
import { SettingsReadingNotice } from "./reading-notice";

// Settings, section "Limits" (USE-102): the fifth section, after "Export".
// The account's items, today's new items and the space its images use
// (USE-101) against the limits every account has, from `my_limits()`.
// Nothing here can change a limit. Wording is in docs/DESIGN.md, "Limits",
// section 6.
// The reading notice (USE-100) is the section's last part, whether or not
// the limits could be read: it reads `ai_budget_for_me` on its own.

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

type Load = { busy: boolean; error: "signed_out" | "failed" | null };

export function LimitsSection({
  owner,
  initial,
  budget = null,
  serverNow,
  headingClassName,
}: {
  owner: string;
  initial: MyLimits | null;
  budget?: BudgetStatus | null;
  serverNow: number;
  headingClassName: string;
}) {
  const { dispatch: tell } = useSave();
  const [limits, setLimits] = useState(initial);
  const [load, setLoad] = useState<Load>({ busy: false, error: null });
  // The server's render leaves out the time; the browser adds it in its own time zone.
  const clock = usePauseClock(serverNow);

  async function reload() {
    if (load.busy) return;
    setLoad({ busy: true, error: null });
    const result = await callServer(() => getMyLimits(owner), fetcher, owner);
    if (result.ok) {
      setLimits(result.value);
      setLoad({ busy: false, error: null });
      return;
    }
    // Another account's session: the whole screen goes, and nothing from the reply is kept.
    if (result.error === "account_changed") return tell({ type: "account_changed" });
    setLoad({ busy: false, error: result.error === "signed_out" ? "signed_out" : "failed" });
  }

  return (
    <section aria-labelledby="limits-heading" className="mt-10">
      <h2 id="limits-heading" className={headingClassName}>
        Limits
      </h2>
      <p className="mt-4 px-4 text-body-sm text-muted md:px-0">{LIMITS_INTRO}</p>
      {limits ? (
        <>
          <LimitRows limits={limits} />
          <p className="mt-3 px-4 text-meta text-muted md:px-0">
            {DAILY_COUNT_LINE}
            {clock.inBrowser ? dailyCountRestarts(limits.resetsAt, clock.now) : null}
          </p>
          {/* With the space row only (USE-101). */}
          {limits.filesBytes !== null && limits.filesBytesMax !== null ? <p className="mt-2 px-4 text-meta text-muted md:px-0">{SPACE_LINE}</p> : null}
        </>
      ) : (
        <div className="mt-4 px-4 md:px-0">
          <div role="alert">{load.error === "signed_out" ? <SignedOut /> : <ErrorLine>{LIMITS_UNREADABLE}</ErrorLine>}</div>
          {load.error === "signed_out" ? null : (
            <Button variant="outlined" onClick={() => void reload()} aria-disabled={load.busy || undefined} className="mt-3 w-auto! px-5 aria-disabled:text-muted">
              {load.busy ? "Loading…" : "Try again"}
            </Button>
          )}
        </div>
      )}
      <SettingsReadingNotice budget={budget} serverNow={serverNow} />
    </section>
  );
}

/** The rows: a `dl`, not live. A screen reader hears "Items, Full: 500 of 500". Exported for tests. */
export function LimitRows({ limits }: { limits: MyLimits }) {
  return (
    <dl className="mt-4 divide-y divide-border border-y border-border">
      {limitRows(limits).map((row) => (
        <div key={row.label} className="flex items-baseline justify-between gap-3 px-4 py-3 md:px-0">
          <dt className="text-body-sm text-muted">{row.label}</dt>
          {/* The value stays on one line ("Full: 25.0 MB of 25 MB" at 320px); the label wraps instead. */}
          <dd className="text-right font-sans text-body font-medium whitespace-nowrap text-foreground tabular-nums">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** While the page is read: the fixed words, then stand-ins for the rows. */
export function LimitsLoading({ headingClassName }: { headingClassName: string }) {
  return (
    <section aria-labelledby="limits-heading" aria-busy="true" className="mt-10">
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
