"use client";

import Link from "next/link";

import { BesideLine } from "@/components/beside-line";
import { ImagesIcon } from "@/components/icons";
import { rowEstimate } from "@/lib/budget/notice";
import type { ImportBacklog } from "@/lib/import/backlog";
import { noteLeftBy } from "@/lib/items/opened";
import { relativeTime } from "@/lib/items/time";

import { ReadingPaused, WaitingIcon } from "./budget-notice";
import { DeleteSpace } from "./row-delete";
import { ROW_SHAPE } from "./row-shape";
import { focusShowsWholeRow } from "./whole-row";

// Home's import row (docs/DESIGN.md, "Home during an import", variant B):
// imported images still waiting to be read, folded into one row that is
// always first under "Recent". Each image is its own row once it is read.
// The counts come from the server when home loads; the row does not refresh
// on its own.

const ROW_LINK = "press-row hover:bg-sunken has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-accent";

const n = (value: number) => value.toLocaleString("en-GB");

/** "Imported today"-style wording: "Imported just now", "Imported 2 hours ago", "Imported yesterday", "Imported 3 Dec". */
export function importedWhen(latest: string, now: number, timeZone: string | undefined): string {
  const when = relativeTime(latest, now, timeZone);
  if (when === "") return "Imported";
  const lower = /^[A-Z][a-z]/.test(when) ? `${when[0].toLowerCase()}${when.slice(1)}` : when;
  return `Imported ${lower}`;
}

type ImportRowProps = {
  backlog: ImportBacklog;
  /** Reading of imported images is held back by a pause, of any kind: the still clock (USE-38, USE-56). */
  paused?: boolean;
  /** How many days the rest may take (USE-56), or null for no estimate. */
  days?: number | null;
  now: number;
  timeZone: string | undefined;
};

export function ImportRow({ backlog, paused = false, days = null, now, timeZone }: ImportRowProps) {
  const read = Math.max(0, backlog.total - backlog.waiting);
  return (
    <li className={`${ROW_SHAPE} items-center ${ROW_LINK}`}>
      <div className="min-w-0 flex-1">
        <p className="font-sans text-body font-medium">
          {/* The whole row is the link, as item rows are. Its name is line 1; line 2 is read after it. */}
          <Link ref={focusShowsWholeRow} href="/import" prefetch={false} onNavigate={() => noteLeftBy("/import")} className="outline-none after:absolute after:inset-0 after:z-1">
            Reading {n(backlog.waiting)} imported {backlog.waiting === 1 ? "image" : "images"}
          </Link>
        </p>
        <p className="mt-1 flex items-start gap-1.5 text-meta text-pending">
          {/* Icons keep their size and sit on the first line, however the words wrap. */}
          <BesideLine>
            {/* Under "imports" only this row stops: other rows keep their spinner. */}
            <ReadingPaused value={paused}>
              <WaitingIcon />
            </ReadingPaused>
          </BesideLine>
          <span>
            {n(read)} of {n(backlog.total)} read · {importedWhen(backlog.latest, now, timeZone)}
          </span>
        </p>
        {days !== null && days >= 1 ? <p className="mt-1 text-meta text-muted">{rowEstimate(days)}</p> : null}
      </div>
      <span className="flex size-[64px] shrink-0 items-center justify-center rounded-control bg-sunken text-muted">
        <ImagesIcon size={20} />
      </span>
      {/* Not an item, so no Delete: its space, so the thumbnails line up (USE-214). */}
      <DeleteSpace />
    </li>
  );
}
