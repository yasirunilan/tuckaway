import { describe, expect, it } from "vitest";

import { PAGE_SIZE } from "@/lib/items/list";

import { CHANGES, PARTS, SIZES, firstRowOnScreen, focusedRow, heldHome, pressEnter, pressTab, release, settle, tabFromBox } from "./added-above-clear-page";

// Where something drawn above home's focused control leaves the page as it
// is (USE-297; docs/DESIGN.md, "Save button"), on a 320 by 640 phone, after
// Back, as in added-above-clear.test.ts, which has the cases where the page
// moves. The page doesn't move, within 1px:
// - where Chrome's scroll anchoring holds the control, further down the list;
//   when focus is on the search box above the change; when the row stays in
//   the room; when it was below the screen; and from 768px, where the button
//   isn't shown;
// - nor when "Show more"'s own page, with more pages after it, brings its
//   rows in above it, with the notice or with none: they are the ones asked
//   for, and focus stays on it, as on main (USE-240).

const { home, awayAndBack } = heldHome("added-above-clear-holds", { long: true });

describe("something drawn above home's focused control, where the page holds still", () => {
  describe("on a 320 by 640 phone at 100 per cent text, after Back, the page doesn't move", () => {
    for (const [name, change] of CHANGES) {
      it(`with ${name}, focus on row 8 by Tab, further down: Chrome holds the row`, async () => {
        const tab = await home(100);
        await awayAndBack(tab, change, async () => {
          await tabFromBox(tab, 8);
          expect(await focusedRow(tab)).toBe(8);
          expect(await firstRowOnScreen(tab), "the change is drawn above the top of the screen").toBe(false);
          const result = await release(tab, change);
          expect(result.same).toBe(true);
          expect(Math.abs(result.shifted), `the row moved ${result.shifted}px on screen`).toBeLessThanOrEqual(1);
          expect(result.clear).toBeGreaterThanOrEqual(11);
        });
      });

      it(`with ${name}, focus in the search box above it`, async () => {
        const tab = await home(100);
        await awayAndBack(tab, change, async () => {
          await tabFromBox(tab, 0);
          const result = await release(tab, change);
          expect(result.same).toBe(true);
          expect(Math.abs(result.moved), `the page moved ${result.moved}px`).toBeLessThanOrEqual(1);
          expect(Math.abs(result.shifted)).toBeLessThanOrEqual(1);
        });
      });
    }

    it("with a row saved elsewhere, focus on row 1 by Tab, which stays in the room", async () => {
      const tab = await home(100);
      await awayAndBack(tab, "row", async () => {
        await tabFromBox(tab, 1);
        const result = await release(tab, "row");
        expect(result.same).toBe(true);
        expect(result.shifted, "the row was pushed down").toBeGreaterThan(40);
        expect(Math.abs(result.moved), `the page moved ${result.moved}px`).toBeLessThanOrEqual(1);
        expect(result.clear).toBeGreaterThanOrEqual(12);
      });
    });

    it("with the notice, focus on row 8 by Tab and the page then scrolled back to the top, leaving the row below the screen", async () => {
      const tab = await home(100);
      await awayAndBack(tab, "notice", async () => {
        await tabFromBox(tab, 8);
        await tab.run(`(() => { ${PARTS} scrollTo(0); return true; })()`);
        expect(await tab.run(`document.activeElement.getBoundingClientRect().top >= innerHeight`), "row 8 is below the screen").toBe(true);
        const result = await release(tab, "notice");
        expect(result).toMatchObject({ same: true, below: true });
        expect(Math.abs(result.moved), `the page moved ${result.moved}px`).toBeLessThanOrEqual(1);
      });
    });
  });

  // Not "Show more"'s own answer: its rows are the ones asked for (the
  // product owner's ruling on USE-297), and a notice that comes with that
  // page is part of it.
  for (const [percent] of SIZES) {
    for (const withNotice of [false, true]) {
      it(`on a 320 by 640 phone at ${percent} per cent text, Show more pressed after Tab and answered with more pages after it${withNotice ? " and the allowance's notice" : ""}: the page doesn't move, and focus stays on it`, async () => {
        const tab = await home(percent, 320, "long");
        await tab.run(`(() => { ${PARTS} window.pageNotice = ${withNotice}; scrollTo(document.documentElement.scrollHeight); links().at(-1).focus({ preventScroll: true }); return true; })()`);
        await pressTab(tab);
        await settle(tab);
        expect(await tab.run(`(() => { ${PARTS} return document.activeElement === more(); })()`)).toBe(true);
        await tab.run(`(() => { ${PARTS} window.before = { scrollY, top: links().at(-1).getBoundingClientRect().top }; return true; })()`);
        await pressEnter(tab);
        await tab.waitFor(
          `(() => { ${PARTS} return links().length >= ${2 * PAGE_SIZE} && more()?.textContent.trim() === "Show more" && notice() === ${withNotice}; })()`,
          "the second page drawn above Show more",
        );
        await settle(tab);
        const result = (await tab.run(`(() => { ${PARTS}
          return { focused: document.activeElement === more(), moved: Math.round(scrollY - window.before.scrollY), shifted: Math.round(links()[${PAGE_SIZE - 1}].getBoundingClientRect().top - window.before.top), below: more().getBoundingClientRect().top >= innerHeight };
        })()`)) as { focused: boolean; moved: number; shifted: number; below: boolean };
        // The last row of the first page stays where it was on screen. "Show
        // more" is below the screen, after the new rows, not under the Save
        // button. A notice drawn above the screen is held by Chrome's anchoring,
        // which scrolls by its height, so only the rows' place is measured then.
        expect(result).toMatchObject({ focused: true, below: true });
        expect(Math.abs(result.shifted), `the rows moved ${result.shifted}px on screen`).toBeLessThanOrEqual(1);
        if (!withNotice) expect(Math.abs(result.moved), `the page moved ${result.moved}px`).toBeLessThanOrEqual(1);
      });
    }
  }

  it("from 768px, where the Save button isn't shown, a row saved elsewhere pushing the last row wholly on screen below it doesn't move the page", async () => {
    const tab = await home(100, 768);
    await awayAndBack(tab, "row", async () => {
      expect(await tab.run(`(() => { ${PARTS} return save() === undefined && !matchMedia("(width < 48rem)").matches; })()`)).toBe(true);
      // The last row wholly on screen, reached by Tab from the box.
      const last = (await tab.run(`(() => { ${PARTS} return links().filter((a) => a.closest("li").getBoundingClientRect().bottom <= innerHeight).length; })()`)) as number;
      await tabFromBox(tab, last);
      expect(await focusedRow(tab)).toBe(last);
      const result = await release(tab, "row");
      expect(result.same).toBe(true);
      expect(result.shifted, "the row was pushed down").toBeGreaterThan(40);
      expect(Math.abs(result.moved), `the page moved ${result.moved}px`).toBeLessThanOrEqual(1);
    });
  });
});
