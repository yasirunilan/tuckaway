import { useEffect, useState } from "react";

import { announce, type News, type SaveState } from "@/lib/save/state";

/** How long an answer waits after the add sheet closes, or after another line went in, before it goes into the region. */
export const LANDING_MS = 1400;

type Region = {
  /** The save state as last taken in. */
  save: SaveState;
  /** What the region holds. */
  text: string;
  /** The answers that wait, in order. Null while an answer needn't wait. */
  waiting: readonly News[] | null;
  /** How many times the wait has started, so that each start is a whole wait. */
  starts: number;
};

/** Whether nothing newer has been said of the same item: a "Not saved." is over once its row is discarded or tried again. */
const newest = (save: SaveState, news: News) => !save.news.slice(save.news.indexOf(news) + 1).some(({ id }) => id === news.id);
const words = (news: readonly News[]) => news.map((each) => each.words).join(" ");

function taken(now: Region, save: SaveState): Region {
  // The page is another account's now, or out of date: nothing of before is said.
  if (save.news.length === 0) return { ...now, save, text: "", waiting: null };
  const closed = now.save.open && !save.open;
  const came = save.news.filter((news) => !now.save.news.includes(news) && (!news.answer || newest(save, news)));
  // What a press says goes in at once, and what comes after it waits, even when both are drawn together.
  const wait = closed || now.waiting !== null || came.some((news) => !news.answer);
  const atOnce = came.filter((news) => !news.answer || !wait);
  const waiting = [...(now.waiting ?? []), ...came.filter((news) => !atOnce.includes(news))].filter((news) => newest(save, news));
  const starts = closed || atOnce.length > 0;
  return {
    save,
    text: atOnce.length === 0 ? now.text : announce(now.text, words(atOnce)),
    waiting: wait || starts ? waiting : null,
    starts: now.starts + (starts ? 1 : 0),
  };
}

/** The wait is over: every answer that came meanwhile goes in, and the next waits as long after them. */
function landed(now: Region): Region {
  if (!now.waiting?.length) return { ...now, waiting: null };
  return { ...now, text: announce(now.text, words(now.waiting)), waiting: [], starts: now.starts + 1 };
}

/**
 * What the add sheet's live region holds: the state's news as it comes,
 * except that an answer which comes within `LANDING_MS` of the sheet closing,
 * or of a "Try again" or "Discard", goes in when that time is up (USE-358).
 *
 * As the sheet closes, TalkBack lands on the Save button, sometimes twice.
 * Each landing drops every line still waiting to be spoken that is longer
 * than 30 characters. A save with no network fails within that time, so its
 * "Not saved." and the reason were dropped every time.
 *
 * A "Try again" with no network fails 6 to 16ms after the press. When the
 * same "Not saved." was back within 5ms of "Saving…", Chrome told TalkBack of
 * neither, in 6 presses of 6: the words were as they had been before. A first
 * press was heard all the same, because TalkBack reads the row as focus moves
 * to it. A second wasn't: focus is on the row already. With the wait, Chrome
 * has time to see "Saving…". TalkBack lands after such a press too, and after
 * a "Discard", which moves focus.
 *
 * The length: in 26 saves on an Android emulator the last landing came within
 * 312ms of the close in 21, and 434 to 891ms after it in 5. It could come
 * later than that. TalkBack was up to 691ms late to take in a close there,
 * and its public source lets it put a landing off by 550ms more: 1,241ms in
 * all, worked out and never seen. After a "Try again" the last landing came
 * within 335ms, in 12 presses. The wait must also stay shorter than home's
 * own region waits (`REGION_HOLD_MS` in live-region.ts), which speaks after
 * this one.
 *
 * Only what is still true goes in: "Discard" or "Try again" meanwhile drops
 * the row's old answer. And no answer is lost to another: those that wait go
 * in together, and none replaces a line that went in less than `LANDING_MS` before.
 * What still waits when home is left (the router keeps it, hidden) goes in
 * the whole wait after home is shown again, because TalkBack lands then too.
 */
export function useSaveRegion(save: SaveState): string {
  const [region, setRegion] = useState<Region>({ save, text: save.announcement, waiting: null, starts: 0 });
  // Taken during the render, as the sheet's own `leaving` is.
  if (region.save !== save) setRegion(taken(region, save));

  const waits = region.waiting !== null;
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setRegion(landed), LANDING_MS);
    return () => clearTimeout(timer);
  }, [waits, region.starts]);

  return region.text;
}
