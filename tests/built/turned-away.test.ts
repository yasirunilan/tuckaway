import postgres from "postgres";
import { afterAll, afterEach, describe, expect, inject, it } from "vitest";

import { PARTS, SIZES, firstRowOnScreen, focusedRow, heldHome, letGo, pressTab, settle, tabFromBox } from "./added-above-clear-page";
import type { ChromeTab } from "./chrome";

// Home shown again by Back, and its read turned away for the account's
// request limits (USE-303; docs/DESIGN.md, "When home shown again is turned
// away"), in Chrome with the built app's styles. The refusals are the
// server's own: the account's count of item requests is put past the minute's
// limit or the day's as home's read is let go, and taken away again.
// - The line sits 4px under "Recent" and 12px above the first row, with
//   side margins of 16px, or 12px from 768px, in the look of a wait, and
//   pushes the rows down by its own height and that space. Focus on nothing,
//   the page doesn't move. For the day the same line takes "Show more"'s
//   place. An answered Back takes both away, and every row is back where it
//   was.
// - It never leaves the focused control under the floating Save button, or
//   below the screen (USE-297): not a row, not the day's line that takes the
//   focus of "Show more", and not the guide's own link, which gets focus back
//   as the guide replaces the loading rows.
// - Further down the list, Chrome holds the rows on screen where they are.
// - Home that the router let go of starts with the line, so that the browser
//   puts the view back at the place it was left.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
const { home, awayAndBack, account } = heldHome("turned-away", { empty: true });

type Limit = "minute" | "day";
const LIMITS: Limit[] = ["minute", "day"];
const MINUTE = "Too many requests at once. Wait a minute, then try again.";
const WORDS = { minute: /^Too many requests at once\. Wait a minute, then try again\.$/, day: /^You've reached today's limit for loading items\. It works again from .+\.$/ };

/** Past any limit a deployment can set. */
const PAST = 10_000_000;

/** The account's item requests as they are when the limit is used up. */
async function spend(who: "owner" | "empty", limit: Limit) {
  const day = limit === "day" ? PAST : 0;
  await sql`
    insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)
    values (${account(who)}, 'item', now(), ${PAST}, (now() at time zone 'utc')::date, ${day})
    on conflict (user_id, kind) do update set minute_start = excluded.minute_start, minute_count = excluded.minute_count, day = excluded.day, day_count = excluded.day_count`;
}
const freeAgain = (who: "owner" | "empty") => sql`delete from private.request_counts where user_id = ${account(who)} and kind = 'item'`;

afterEach(async () => {
  for (const who of ["owner", "empty"] as const) await freeAgain(who);
});
afterAll(async () => {
  await sql.end();
});

// The line above the rows, and the one at the end of the list.
const LINES = `
  const label = () => [...document.querySelectorAll("main h2")].find((h) => h.textContent.trim() === "Recent" && h.checkVisibility());
  const list = () => document.querySelector("main section ul");
  const guide = () => [...document.querySelectorAll("main h2")].find((h) => h.textContent.trim() === "Save your first item" && h.checkVisibility());
  const above = () => (guide() ? guide().closest("section").previousElementSibling : label().nextElementSibling === list() ? null : label().nextElementSibling)?.querySelector("p") ?? null;
  const end = () => [...(list()?.nextElementSibling?.querySelectorAll("p") ?? [])].find((p) => p.checkVisibility()) ?? null;
  const colorOf = (name) => { const probe = document.createElement("span"); probe.className = name; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; };
  const look = (line) => {
    if (!line) return null;
    const icon = line.querySelector("svg").getBoundingClientRect();
    const words = line.querySelector("span").getBoundingClientRect();
    const style = getComputedStyle(line);
    return {
      words: line.textContent,
      wait: getComputedStyle(line.querySelector("svg")).color === colorOf("text-pending") && style.color === colorOf("text-foreground"),
      icon: icon.width,
      gap: Math.round(words.left - icon.right),
      // Beside the first line of the words, at its top.
      beside: icon.top >= words.top && icon.bottom <= words.top + parseFloat(style.lineHeight),
    };
  };
`;

/** Home's held read let go and turned away, and the limit's line drawn above the rows, whichever was there before. */
const refuse = async (tab: ChromeTab, who: "owner" | "empty", limit: Limit) => {
  await spend(who, limit);
  return letGo(tab, `(() => { ${LINES} return ${WORDS[limit]}.test(above()?.textContent ?? ""); })()`, `the ${limit}'s line above the rows`);
};

type Seen = {
  above: { words: string; wait: boolean; icon: number; gap: number; beside: boolean } | null;
  end: Seen["above"];
  place: { under: number; over: number; left: number; right: number; height: number } | null;
  first: number;
  more: boolean;
  sideways: number;
};
const see = (tab: ChromeTab) =>
  tab.run(`(() => { ${PARTS} ${LINES}
    const line = above()?.getBoundingClientRect();
    const main = document.querySelector("main").getBoundingClientRect();
    return {
      above: look(above()),
      end: look(end()),
      place: line ? {
        under: line.top - label().getBoundingClientRect().bottom,
        over: list().getBoundingClientRect().top - line.bottom,
        left: line.left - main.left,
        right: main.right - line.right,
        height: line.height,
      } : null,
      first: links()[0].getBoundingClientRect().top + scrollY,
      more: more() !== undefined,
      sideways: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
    };
  })()`) as Promise<Seen>;

describe("home shown again, and turned away", () => {
  for (const [width, percent, margin] of [
    [360, 100, 16],
    [320, 200, 32],
    [1024, 100, 12],
  ] as const) {
    it(`at ${width}px and ${percent} per cent text, says so for the minute, then for the day, between "Recent" and the first row, and an answered Back puts every row back`, async () => {
      const tab = await home(percent, width);
      const before = await see(tab);
      expect(before).toMatchObject({ above: null, end: null, more: true });
      for (const limit of LIMITS) {
        await awayAndBack(tab, "nothing", async () => {
          await tab.run(`(document.activeElement.blur(), true)`);
          const where = await refuse(tab, "owner", limit);
          expect(where).toMatchObject({ nothing: true, moved: 0 });
          const seen = await see(tab);
          const scale = percent / 100;
          const wait = { words: expect.stringMatching(WORDS[limit]), wait: true, icon: 16, gap: 8 * scale, beside: true };
          expect(seen, JSON.stringify(seen)).toMatchObject({ above: wait, end: limit === "day" ? wait : null, more: limit === "minute", sideways: 0 });
          expect(seen.place!.under).toBeCloseTo(4 * scale, 0);
          expect(seen.place!.over).toBeCloseTo(12 * scale, 0);
          expect([seen.place!.left, seen.place!.right]).toEqual([margin, margin]);
          expect(seen.first - before.first, "how far the rows are pushed down").toBeCloseTo(seen.place!.height + 16 * scale, 0);
        });
        await freeAgain("owner");
      }
      await awayAndBack(tab, "nothing", async () => {
        await letGo(tab, `(() => { ${LINES} return above() === null; })()`, "the line gone");
        expect(await see(tab)).toEqual(before);
      });
    });
  }

  for (const [percent, clearance, start] of SIZES) {
    describe(`on a 320 by 640 phone at ${percent} per cent text`, () => {
      it.each(LIMITS)(`the %s's line pushes row ${start}, which has focus, down: the page moves just enough to keep it above the Save button`, async (limit) => {
        const tab = await home(percent);
        await awayAndBack(tab, "nothing", async () => {
          await tabFromBox(tab, start);
          expect(await focusedRow(tab)).toBe(start);
          expect(await firstRowOnScreen(tab), "the line is drawn on screen").toBe(true);
          const where = await refuse(tab, "owner", limit);
          expect(where, JSON.stringify(where)).toMatchObject({ same: true, below: false });
          expect(where.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
          expect(where.clear, `the row ends ${where.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
        });
      });

      it("focus on Show more stays on it for the minute, held where it is, and for the day moves to the line that takes its place, whole and clear of the Save button", async () => {
        const tab = await home(percent);
        await awayAndBack(tab, "nothing", async () => {
          await focusShowMore(tab);
          const where = await refuse(tab, "owner", "minute");
          expect(where.same).toBe(true);
          expect(Math.abs(where.shifted), `Show more moved ${where.shifted}px on screen`).toBeLessThanOrEqual(1);
        });
        await awayAndBack(tab, "nothing", async () => {
          await focusShowMore(tab);
          await refuse(tab, "owner", "day");
          const line = (await tab.run(`(() => { ${PARTS} ${LINES}
            const rect = end().getBoundingClientRect();
            return { focused: document.activeElement === end(), top: rect.top, clear: save().getBoundingClientRect().top - rect.bottom };
          })()`)) as { focused: boolean; top: number; clear: number };
          expect(line.focused).toBe(true);
          expect(line.top).toBeGreaterThanOrEqual(0);
          expect(line.clear, `the line ends ${line.clear}px above the Save button`).toBeGreaterThanOrEqual(0);
        });
      });

      it("on the guide, the line comes first, and the guide's own link has focus back, whole and clear of the Save button", async () => {
        const tab = await home(percent, 320, "empty");
        const left = (await leaveByImport(tab, clearance)) as { top: number };
        await refuse(tab, "empty", "minute");
        const seen = (await tab.run(`(() => { ${PARTS} ${LINES}
          const line = above().getBoundingClientRect();
          const link = document.activeElement.getBoundingClientRect();
          return {
            line: look(above()),
            under: line.top - document.querySelector("main").getBoundingClientRect().top,
            over: guide().getBoundingClientRect().top - line.bottom,
            left: line.left - document.querySelector("main").getBoundingClientRect().left,
            focused: document.activeElement.getAttribute("href"),
            top: link.top,
            clear: save().getBoundingClientRect().top - link.bottom,
            sideways: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
          };
        })()`)) as { line: Seen["above"]; under: number; over: number; left: number; focused: string; top: number; clear: number; sideways: number };
        const scale = percent / 100;
        expect(seen.line).toMatchObject({ words: MINUTE, wait: true });
        expect(seen.under).toBeCloseTo(24 * scale, 0);
        expect(seen.over).toBeCloseTo(24 * scale, 0);
        expect(seen).toMatchObject({ left: 24 * scale, focused: "/import", sideways: 0 });
        expect(seen.top, `the link is whole on screen: ${JSON.stringify({ left, seen })}`).toBeGreaterThanOrEqual(0);
        expect(seen.clear, `the link ends ${seen.clear}px above the Save button: ${JSON.stringify({ left, seen })}`).toBeGreaterThanOrEqual(clearance - 1);
      });
    });
  }

  it("further down the list, the line leaves the row that has focus where it is on screen", async () => {
    const tab = await home(100);
    await awayAndBack(tab, "nothing", async () => {
      await tabFromBox(tab, 8);
      expect(await focusedRow(tab)).toBe(8);
      expect(await firstRowOnScreen(tab), "the line is drawn above the top of the screen").toBe(false);
      const where = await refuse(tab, "owner", "minute");
      expect(where.same).toBe(true);
      expect(Math.abs(where.shifted), `the row moved ${where.shifted}px on screen`).toBeLessThanOrEqual(1);
    });
  });

  it("focus on the day's line that Show more's press brought stays there when home's own read is then turned away too", async () => {
    const tab = await home(100);
    await awayAndBack(tab, "nothing", async () => {
      await focusShowMore(tab);
      await spend("owner", "day");
      const end = `(() => { ${PARTS} ${LINES} return document.activeElement === end() && ${WORDS.day}.test(document.activeElement.textContent); })()`;
      await tab.run(`(document.activeElement.click(), true)`);
      await tab.waitFor(end, "the day's line, with focus");
      const where = await refuse(tab, "owner", "day");
      expect(where).toMatchObject({ same: true, nothing: false });
      expect(await tab.run(end)).toBe(true);
    });
  });

  it("home that the router let go of starts with the line, at the place it was left", async () => {
    const tab = await home(200);
    await awayAndBack(tab, "nothing", async () => {
      await refuse(tab, "owner", "day");
    });
    await freeAgain("owner");
    const row = `document.querySelectorAll('main li a[href^="/items/"]')[12]`;
    const left = (await tab.run(`(() => { ${row}.scrollIntoView({ block: "center", behavior: "instant" }); window.homeList = document.querySelector("main ul"); return { scrollY, top: ${row}.getBoundingClientRect().top }; })()`)) as { scrollY: number; top: number };
    expect(left.scrollY).toBeGreaterThan(0);
    const shown = (path: string) => `location.pathname === "${path}" && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility())`;
    for (const path of ["/settings", "/delete-account", "/export"]) {
      const link = `[...document.querySelectorAll('a[href="${path}"]')].find((a) => a.checkVisibility())`;
      await tab.waitFor(`${link} !== undefined`, `the link to ${path}`);
      await tab.run(`(${link}.click(), true)`);
      await tab.waitFor(shown(path), `the page at ${path}`);
    }
    expect(await tab.run(`window.homeList.isConnected`), "the router has let home go").toBe(false);
    // Its answer is held, so this is home as it starts.
    await tab.run(`(window.held = [], true)`);
    for (const path of ["/delete-account", "/settings"]) {
      await tab.run(`(history.back(), true)`);
      await tab.waitFor(shown(path), `${path} shown again`);
    }
    await tab.run(`(history.back(), true)`);
    await tab.waitFor(`(() => { ${PARTS} return location.pathname === "/" && links().length > 0 && window.held.length > 0; })()`, "home made again, its first page asked for");
    await settle(tab);
    const seen = await see(tab);
    expect(seen.above?.words ?? "no line above the rows").toMatch(WORDS.day);
    expect(seen.end?.words ?? "no line at the end of the list").toMatch(WORDS.day);
    const back = (await tab.run(`({ scrollY, top: ${row}.getBoundingClientRect().top })`)) as { scrollY: number; top: number };
    expect(Math.abs(back.top - left.top), JSON.stringify({ left, back })).toBeLessThanOrEqual(1);
  });
});

/** Focus on "Show more" by Tab, from the last row, at the end of the page. */
async function focusShowMore(tab: ChromeTab) {
  await tab.run(`(() => { ${PARTS} scrollTo(document.documentElement.scrollHeight); links().at(-1).focus({ preventScroll: true }); return true; })()`);
  await pressTab(tab);
  await settle(tab);
  expect(await tab.run(`(() => { ${PARTS} return document.activeElement === more(); })()`)).toBe(true);
}

/**
 * The guide left by "Import screenshots", with the link just clear of the
 * room above the Save button, so that anything drawn above it pushes it out,
 * and shown again by Back, with its read held. Where the link was.
 */
async function leaveByImport(tab: ChromeTab, clearance: number) {
  const left = await tab.run(`(() => { ${PARTS}
    window.holding = true;
    window.change = "nothing";
    const link = document.querySelector('main a[href="/import"]');
    scrollTo(scrollY + link.getBoundingClientRect().bottom - save().getBoundingClientRect().top + ${clearance + 2});
    link.focus({ preventScroll: true });
    const left = { top: link.getBoundingClientRect().top, scrollY };
    link.click();
    return left;
  })()`);
  await tab.waitFor(`location.pathname === "/import" && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility())`, "the import page");
  await tab.run(`(history.back(), true)`);
  await tab.waitFor(`location.pathname === "/" && window.held.length > 0`, "home shown again, its first page asked for again");
  // Focus waits on home's heading while the loading rows show.
  await tab.run(`new Promise((done) => setTimeout(() => done(true), 300))`);
  return left;
}
