import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { announce, type News, type SaveState } from "@/lib/save/state";

/** How long an answer waits after a sheet closes, home is shown again, or another line went in, before it goes into the region. */
export const LANDING_MS = 1400;
/** A "Not saved." that went in less than this before a sheet opened, or home was left, may have been cut off: it is said again. */
export const CUT_OFF_MS = 10_000;

type Region = {
  /** The save state as last taken in. */
  save: SaveState;
  /** Whether a sheet was open over home then. */
  covered: boolean;
  /** What the region holds. */
  text: string;
  /** The answers in `text`. */
  holds: readonly News[];
  /** Whether an answer that comes now has to wait. */
  waits: boolean;
  /** How many times the wait has started, so that each start is a whole wait. */
  starts: number;
};

const NONE: readonly News[] = [];

// When each answer went into the region. One that was cut off is taken out
// again, so an answer that isn't here is still to be said. Outside the
// component, because the router may let home go and draw it afresh.
const wentIn = new WeakMap<News, number>();

/**
 * Whether an answer is still true. "Not saved." is while its row says so, and
 * nothing newer was said of it: "Try again" or "Discard" ends it. "Saved." is
 * for as long as the state has it: the add sheet, opening, takes it out.
 */
function stands(save: SaveState, news: News): boolean {
  if (save.news.slice(save.news.indexOf(news) + 1).some(({ id }) => id === news.id)) return false;
  return news.answer !== "failed" || (save.attempts.get(news.id)?.error ?? null) !== null;
}

/** The answers still to be said, in order. */
const unsaid = (save: SaveState) => save.news.filter((news) => news.answer !== null && !wentIn.has(news) && stands(save, news));

/** Answers as one line: "Saved." first and only once, because after a failure it would sound as if that one was saved in the end. Then every failure. */
function line(answers: readonly News[]): string {
  const failed = answers.filter(({ answer }) => answer === "failed").map(({ words }) => words.trim());
  return [...(failed.length < answers.length ? ["Saved."] : []), ...failed].join(" ");
}

/** The answers go in, and the next waits as long after them. With none, the next needn't wait. */
function said(now: Region, answers: readonly News[]): Region {
  if (answers.length === 0) return { ...now, waits: false };
  return { ...now, text: announce(now.text, line(answers)), holds: answers, waits: true, starts: now.starts + 1 };
}

/** The save state has changed, or a sheet has opened or closed. */
function taken(now: Region, save: SaveState, covered: boolean): Region {
  const came = save.news.filter((news) => !now.save.news.includes(news));
  const pressed = came.filter(({ answer }) => answer === null);
  const starts = (now.covered && !covered) || pressed.length > 0;
  const next: Region = { ...now, save, covered, waits: covered || starts || now.waits, starts: now.starts + (starts ? 1 : 0) };
  // Nothing is heard under a sheet, and what the region still holds is read
  // again as the sheet closes. With no news, the page is another account's
  // now, or out of date: nothing of before is said.
  if (covered || save.news.length === 0) return { ...next, text: "", holds: NONE };
  // What a press says goes in at once, and what comes after it waits, even when both are drawn together.
  if (pressed.length > 0) return { ...next, text: announce(now.text, pressed.map(({ words }) => words).join(" ")), holds: NONE };
  return next.waits ? next : said(next, came.filter((news) => stands(save, news)));
}

/**
 * What the add sheet's live region holds: the state's news as it comes,
 * except that an answer waits (docs/DESIGN.md, "When a save's answer is
 * said"; USE-358, USE-359):
 * - while a sheet is open over home (`covered`), and while another page is
 *   shown;
 * - until `LANDING_MS` after the last of these: the sheet closes, home is
 *   shown again, "Try again" or "Discard" is pressed, another answer goes in.
 *
 * As the sheet closes, TalkBack lands on the Save button, sometimes twice.
 * Each landing drops every line still waiting to be spoken that is longer
 * than 30 characters. A save with no network fails within that time, so its
 * "Not saved." and the reason were dropped every time.
 *
 * Under an open sheet the rest of the page is inert, and TalkBack is told
 * nothing. As the sheet closes it reads what the region still holds, and the
 * landing drops that too: a failure that came under the sheet was never
 * heard, and an old line can be heard again. So the region is emptied as a
 * sheet opens and as home is left. A "Not saved." that went in less than
 * `CUT_OFF_MS` before waits again: TalkBack usually began one within 4s of
 * its going in, and took 4.5s to read it.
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
 * Only what is still true goes in, and no failure is lost to another answer:
 * those that wait go in together, and none replaces an answer that went in
 * less than `LANDING_MS` before.
 */
export function useSaveRegion(save: SaveState, covered: boolean): string {
  // Home drawn afresh, after the router let it go, says what wasn't said yet, after the wait.
  const [region, setRegion] = useState<Region>({ save, covered, text: "", holds: NONE, waits: save.news.length > 0, starts: 0 });
  // Taken during the render, as the sheet's own `leaving` is.
  if (region.save !== save || region.covered !== covered) setRegion(taken(region, save, covered));

  const drawn = useRef(save);
  useLayoutEffect(() => {
    drawn.current = region.save;
    for (const news of region.holds) if (!wentIn.has(news)) wentIn.set(news, Date.now());
  }, [region]);

  // The clean-up runs as a sheet opens, and as the router hides home. It
  // changes no state: that would make React draw again at once, and a sheet
  // coming back to copy first would take focus before the out-of-date
  // notice's heading has had it (USE-248).
  useLayoutEffect(() => {
    if (covered) return;
    return () => {
      const now = Date.now();
      for (const news of drawn.current.news) if (news.answer === "failed" && now - (wentIn.get(news) ?? -Infinity) < CUT_OFF_MS) wentIn.delete(news);
    };
  }, [covered]);

  // Home is left: the region is emptied, and answers wait.
  useEffect(() => () => setRegion((now) => ({ ...now, text: "", holds: NONE, waits: true })), []);

  // A layout effect, so that no wait ends once home is hidden. A whole one
  // starts when home is shown again.
  const waits = region.waits && !region.covered;
  useLayoutEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => {
      const answers = unsaid(drawn.current);
      setRegion((now) => said(now, answers));
    }, LANDING_MS);
    return () => clearTimeout(timer);
  }, [waits, region.starts]);

  return region.text;
}
