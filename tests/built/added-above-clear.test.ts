import { describe, expect, it } from "vitest";

import { CHANGES, PARTS, SIZES, failSave, firstRowOnScreen, firstRowPastRoom, focusedRow, heldHome, placeFocusedRow, pressTab, release, saveHeld, savingRowPlace, searchFor, settle, tabFromBox } from "./added-above-clear-page";

// Something drawn above the focused control on home never leaves it under
// the floating Save button (USE-297; docs/DESIGN.md, "Save button"), on a
// 320 by 640 phone at 100% and 200% text, after Back: a row saved elsewhere
// or the image allowance's notice drawn above the list, or the notice above
// search results (added-above-clear-page.ts says how):
// - from the starting points the designer measured, the fourth row at 100%
//   and the first at 200%, the page moves just enough that the row ends whole
//   on screen and at least 12px above the Save button at 100% text and 28px
//   at 200% (each less the pixel Chrome may stop short by, as in
//   floating-save.test.ts), with focus still on it. Without the move, the
//   change leaves it under the Save button, or below the screen;
// - the page doesn't move, within 1px, when focus is on nothing, or on "Show
//   more" at the end of the list, where Chrome's scroll anchoring holds it.
// And a row above that grows, at both text sizes, without Back (USE-172): a
// note saved from the add sheet reads "Saving…" at the top of the list, and
// Tab puts focus on the first row it has pushed out of the room. The page is
// then scrolled so that row ends 2px clear of the room, as in
// rows-grow.test.ts, so the growth alone would leave it short: at 200% text
// the row saving and the one below it only just fit above the room, and
// Chrome centres a row that Tab reaches part hidden. The save fails, so that
// the row turns "Not saved" with its reason and buttons. The page moves just
// enough, as above. The row saving is whole on screen, so Chrome's anchoring
// doesn't hold the row with focus.
// The other cases where the page holds still are in
// added-above-holds.test.ts. A row that grows as it fills in by itself is in
// rows-grow.test.ts (USE-336).

const { home, awayAndBack } = heldHome("added-above-clear");

describe("something drawn above home's focused control", () => {
  for (const [percent, clearance, start] of SIZES) {
    describe(`on a 320 by 640 phone at ${percent} per cent text, after Back`, () => {
      for (const [name, change] of CHANGES) {
        it(`with ${name}, focus on row ${start} by Tab: the page moves just enough, and focus stays`, async () => {
          const tab = await home(percent);
          await awayAndBack(tab, change, async () => {
            await tabFromBox(tab, start);
            expect(await focusedRow(tab)).toBe(start);
            expect(await firstRowOnScreen(tab), "the change is drawn on screen").toBe(true);
            const result = await release(tab, change);
            expect(result, JSON.stringify(result)).toMatchObject({ same: true, below: false });
            expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
            expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
            expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
          });
        });

        it(`with ${name}, focus on nothing after Tab to row ${start}: the page doesn't move`, async () => {
          const tab = await home(percent);
          await awayAndBack(tab, change, async () => {
            await tabFromBox(tab, start);
            await tab.run(`(document.activeElement.blur(), true)`);
            const result = await release(tab, change);
            expect(result.nothing).toBe(true);
            expect(Math.abs(result.moved), `the page moved ${result.moved}px`).toBeLessThanOrEqual(1);
          });
        });

        it(`with ${name}, focus on Show more at the end of the list: Chrome holds it, and the page doesn't move it`, async () => {
          const tab = await home(percent);
          await awayAndBack(tab, change, async () => {
            await tab.run(`(() => { ${PARTS} scrollTo(document.documentElement.scrollHeight); links().at(-1).focus({ preventScroll: true }); return true; })()`);
            await pressTab(tab);
            await settle(tab);
            expect(await tab.run(`(() => { ${PARTS} return document.activeElement === more(); })()`)).toBe(true);
            const result = await release(tab, change);
            expect(result.same).toBe(true);
            expect(Math.abs(result.shifted), `Show more moved ${result.shifted}px on screen`).toBeLessThanOrEqual(1);
            expect(result.clear).toBeGreaterThanOrEqual(clearance - 1);
          });
        });
      }

      it(`with the notice above search results, focus on result ${start} by Tab: the page moves just enough, and focus stays`, async () => {
        const tab = await home(percent);
        await searchFor(tab);
        await awayAndBack(tab, "notice", async () => {
          // One more press: "Clear search" comes first.
          await tabFromBox(tab, start + 1);
          expect(await focusedRow(tab)).toBe(start);
          expect(await firstRowOnScreen(tab), "the change is drawn on screen").toBe(true);
          const result = await release(tab, "notice");
          expect(result, JSON.stringify(result)).toMatchObject({ same: true, below: false });
          expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
          expect(result.top, "the result is whole on screen").toBeGreaterThanOrEqual(0);
          expect(result.clear, `the result ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
        });
      });
    });

    it(`on a 320 by 640 phone at ${percent} per cent text, focus by Tab on a row below a row still saving, 2px clear of the room: the save fails, the row grows to "Not saved", the page moves just enough, and focus stays`, async () => {
      const tab = await home(percent);
      await saveHeld(tab);
      const first = await firstRowPastRoom(tab, clearance);
      expect(first, "a row the row saving has pushed out of the room").toBeGreaterThan(0);
      await tabFromBox(tab, first);
      expect(await focusedRow(tab)).toBe(first);
      const placed = await placeFocusedRow(tab, clearance + 2);
      // Within a pixel: the page scrolls by whole pixels, and a row may end half way through one.
      expect(Math.abs(placed - (clearance + 2)), `the row placed where the case starts: ${placed} px above Save`).toBeLessThanOrEqual(1);
      const saving = await savingRowPlace(tab);
      expect(saving.top >= 0 && saving.bottom <= saving.screen, `the row saving is drawn whole on screen: ${JSON.stringify(saving)}`).toBe(true);
      const result = await failSave(tab);
      expect(result, JSON.stringify(result)).toMatchObject({ same: true, below: false });
      expect(result.grew, "the row grew").toBeGreaterThan(0);
      // Without the move the growth would leave the row short of the room.
      expect(result.clearBefore - result.grew, JSON.stringify(result)).toBeLessThan(clearance - 1);
      expect(result.moved, `the page moved down: ${JSON.stringify(result)}`).toBeGreaterThan(0);
      expect(result.top, "the row is whole on screen").toBeGreaterThanOrEqual(0);
      expect(result.clear, `the row ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
    });
  }
});
