import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PAGE_SIZE } from "@/lib/items/list";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { savedJustNow } from "./saved-just-now";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A line drawn above "Try again" never leaves it under the floating Save
// button (USE-258; docs/DESIGN.md, "Save button"), in Chrome with the built
// app's styles, on a 320 by 640 phone at 100% and 200% text. At the end of
// home's list, "Show more" is pressed and its answer held; the answer is then
// "Couldn't load more." or the minute's line, both drawn above the button,
// which then reads "Try again":
// - pressed after Tab reached it, or tapped after a scroll to the end, with
//   focus on it or on nothing: the page moves just enough that its ring ends
//   at least 12px above the Save button at 100% text and 28px at 200% (each
//   less the pixel Chrome may stop short by, as in floating-save.test.ts),
//   and a tap on its centre tries again, not Save. Without the move, the
//   line leaves it under the Save button;
// - with focus moved elsewhere while the answer was awaited, or the page
//   scrolled up away from it, the page doesn't move;
// - at 200% text, "Couldn't load more." and then a press of "Try again"
//   answered by the minute's line, which needs more room: the same ring
//   check;
// - where "Try again" stays clear anyway, as on a screen tall enough for the
//   whole list, the page doesn't move.
// The answer is held by the page's own fetch, replaced in the page for the
// "Show more" request only. 200% text is the root at 200%, as in
// floating-save.test.ts. Light only: colour plays no part. Needs
// `pnpm build`, the local stack, and Google Chrome or Chromium (README,
// "Checks").

// The root's text size, and how far above the Save button the ring ends at least.
const SIZES = [
  [100, 12],
  [200, 28],
] as const;
// The focus ring is a 2px outline 2px outside the button (FOCUS in src/components/button.tsx).
const RING = 4;
const LINES = [
  ["Couldn't load more.", "failed"],
  ["the minute's line", "minute"],
] as const;
type Answer = (typeof LINES)[number][1];

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the notes sealed here are drawn as saved items.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  // One more item than home's first page, so that the page ends with "Show more".
  const owner = await createUserWithData("try-again-clear");
  for (let n = 1; n <= PAGE_SIZE + 1; n++) {
    const { error } = await admin.from("items").insert(await sealedItem({ user_id: owner.id, kind: "note", user_note: `Made-up note ${n}`, skip_ai: true }));
    if (error) throw new Error(`note ${n}: ${error.message}`);
  }
  await parkQueuedJobs(owner);
  user = await signIn(owner, { secure: true });
  chrome = await launchChrome();
}, 120_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (user) await deleteUser(user);
});

/** Two frames, for the page to settle. */
async function settle(tab: ChromeTab) {
  await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
}

// The page's parts this test reads, as functions in the page.
const PARTS = `
  const save = () => [...document.querySelectorAll("main > button")].find((b) => b.textContent.trim() === "Save" && b.checkVisibility());
  const more = () => [...document.querySelectorAll("main section button")].find((b) => ["Show more", "Loading…", "Try again"].includes(b.textContent.trim()));
  const links = () => [...document.querySelectorAll("main li a")].filter((a) => a.checkVisibility());
  const scrollTo = (top) => window.scrollTo({ top, behavior: "instant" });
`;

/**
 * A new tab `height` tall and 320px wide, signed in, on home with its root
 * text at `percent`, and the page's fetch replaced for "Show more" only: its
 * requests are counted and held until `answer` sends one of them its reply.
 */
async function home(percent: number, height = 640): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height, deviceScaleFactor: 1, mobile: true });
  await tab.setCookies(app.base, user.jar);
  // As if saved just now, so that no row's time words, and so its height, change during the case (USE-352).
  await savedJustNow(user);
  await tab.open(`${app.base}/`, { until: `document.querySelectorAll("main li a").length >= ${PAGE_SIZE}` });
  await tab.run(`(() => {
    window.held = [];
    window.asked = 0;
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (String(input).startsWith("/api/items?cursor=")) {
        window.asked += 1;
        return new Promise((resolve) => window.held.push(resolve));
      }
      return real(input, init);
    };
    return true;
  })()`);
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
  await settle(tab);
  return tab;
}

const WORDS: Record<Answer, string> = { failed: "Couldn't load more.", minute: "Too many requests at once." };

/** Sends the held "Show more" request `answer`, and waits until its line is drawn above "Try again". */
async function answer(tab: ChromeTab, reply: Answer) {
  await tab.run(`(() => {
    window.before = scrollY;
    const send = window.held.shift();
    send(${reply === "failed" ? `new Response(null, { status: 500 })` : `Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "60" } })`});
    return true;
  })()`);
  await tab.waitFor(
    `(() => { ${PARTS} const alert = document.querySelector('main [role="alert"]'); return more()?.textContent.trim() === "Try again" && [...(alert?.querySelectorAll("p") ?? [])].some((p) => !p.closest(".invisible") && p.textContent.startsWith(${JSON.stringify(WORDS[reply])})); })()`,
    "the answer's line",
  );
  await settle(tab);
}

/** Tab, as a keyboard presses it. */
async function pressKey(tab: ChromeTab, key: "Tab" | "Enter") {
  const code = key === "Tab" ? 9 : 13;
  await tab.send("Input.dispatchKeyEvent", { type: key === "Tab" ? "rawKeyDown" : "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : {}) });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
  await settle(tab);
}

/** A tap at a point of the window, as a press of the mouse. */
async function tapAt(tab: ChromeTab, x: number, y: number) {
  await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await settle(tab);
}

/** The centre of "Show more", as the window has it now. */
async function centreOfMore(tab: ChromeTab): Promise<{ x: number; y: number }> {
  return (await tab.run(`(() => { ${PARTS} const box = more().getBoundingClientRect(); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; })()`)) as { x: number; y: number };
}

/**
 * "Show more" placed 8px under the Save button's top, focus put on the last
 * row's Delete, the last control in it (USE-214), without scrolling, then
 * Tab, which scrolls it clear by the room alone (USE-184), then Enter.
 */
async function pressAfterTab(tab: ChromeTab) {
  await tab.run(`(() => { ${PARTS}
    scrollTo(0);
    scrollTo(scrollY + more().getBoundingClientRect().bottom - (save().getBoundingClientRect().top + 8));
    links().at(-1).closest("li").querySelector("[data-row-delete]").focus({ preventScroll: true });
    return true;
  })()`);
  await pressKey(tab, "Tab");
  expect(await tab.run(`(() => { ${PARTS} return document.activeElement === more(); })()`)).toBe(true);
  await pressKey(tab, "Enter");
}

/** Scrolled to the end, "Show more" tapped at its centre. */
async function tapAfterScrollToEnd(tab: ChromeTab) {
  await tab.run(`(() => { ${PARTS} scrollTo(document.documentElement.scrollHeight); return true; })()`);
  await settle(tab);
  const { x, y } = await centreOfMore(tab);
  await tapAt(tab, x, y);
}

type Where = { focused: boolean; nothing: boolean; moved: number; clear: number; label: string; asked: number };

/** Where "Try again" is now: whether it has focus, how far the page moved since the answer was sent, and how far its ring ends above the Save button. */
async function where(tab: ChromeTab): Promise<Where> {
  return (await tab.run(`(() => { ${PARTS}
    const button = more();
    return {
      focused: document.activeElement === button,
      nothing: document.activeElement === document.body,
      moved: Math.round(scrollY - window.before),
      clear: Number((save().getBoundingClientRect().top - (button.getBoundingClientRect().bottom + ${RING})).toFixed(1)),
      label: button.textContent.trim(),
      asked: window.asked,
    };
  })()`)) as Where;
}

/** A tap on the centre of "Try again": it sends "Show more" again, and the add sheet stays shut. */
async function expectTapTriesAgain(tab: ChromeTab) {
  const before = (await where(tab)).asked;
  const { x, y } = await centreOfMore(tab);
  const hit = await tab.run(`(() => { ${PARTS} return document.elementFromPoint(${x}, ${y})?.closest("button") === more(); })()`);
  expect(hit, "the centre of Try again is Try again, not the Save button").toBe(true);
  await tapAt(tab, x, y);
  const after = (await tab.run(`(() => { ${PARTS} return { asked: window.asked, label: more().textContent.trim(), sheet: document.querySelector("dialog[open]") !== null }; })()`)) as { asked: number; label: string; sheet: boolean };
  expect(after).toEqual({ asked: before + 1, label: "Loading…", sheet: false });
}

describe("on a 320 by 640 phone, a line drawn above Try again", () => {
  for (const [percent, clearance] of SIZES) {
    describe(`at ${percent} per cent text`, () => {
      for (const [name, reply] of LINES) {
        it(`with ${name}, after Tab reached Show more: the page moves just enough, focus stays, and a tap on its centre tries again`, async () => {
          const tab = await home(percent);
          await pressAfterTab(tab);
          await answer(tab, reply);
          const result = await where(tab);
          expect(result).toMatchObject({ focused: true, label: "Try again" });
          expect(result.moved, "the page moved down").toBeGreaterThan(0);
          expect(result.clear, `its ring ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
          await expectTapTriesAgain(tab);
        });

        for (const focus of ["on it", "on nothing"] as const) {
          it(`with ${name}, tapped after a scroll to the end, focus ${focus}: the page moves just enough, and a tap on its centre tries again`, async () => {
            const tab = await home(percent);
            await tapAfterScrollToEnd(tab);
            // Chrome on Android gives a tapped button focus; on an iPhone focus stays on nothing.
            expect(await tab.run(`(() => { ${PARTS} return document.activeElement === more(); })()`)).toBe(true);
            if (focus === "on nothing") await tab.run(`(document.activeElement.blur(), true)`);
            await answer(tab, reply);
            const result = await where(tab);
            expect(result).toMatchObject({ focused: focus === "on it", nothing: focus === "on nothing", label: "Try again" });
            expect(result.moved, "the page moved down").toBeGreaterThan(0);
            expect(result.clear, `its ring ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(clearance - 1);
            await expectTapTriesAgain(tab);
          });
        }

        it(`with ${name}, after focus moved to the wordmark while it waited: the page doesn't move`, async () => {
          const tab = await home(percent);
          await tapAfterScrollToEnd(tab);
          await tab.run(`(document.querySelector('header a[href="/"]').focus({ preventScroll: true }), true)`);
          await answer(tab, reply);
          const result = await where(tab);
          expect(result.moved).toBe(0);
          expect(result.focused).toBe(false);
          // The line pushed it under the Save button: the move is what the rule does, and here it isn't wanted.
          expect(result.clear).toBeLessThan(clearance - 1);
        });

        it(`with ${name}, after the page was scrolled up away from it while it waited: the page doesn't move`, async () => {
          const tab = await home(percent);
          await tapAfterScrollToEnd(tab);
          await tab.run(`(() => { ${PARTS} scrollTo(scrollY - 400); return true; })()`);
          await answer(tab, reply);
          const result = await where(tab);
          expect(result.moved).toBe(0);
          expect(result.focused).toBe(true);
          expect(await tab.run(`(() => { ${PARTS} return more().getBoundingClientRect().top >= innerHeight; })()`), "Try again is below the screen").toBe(true);
        });
      }
    });
  }

  it("at 200 per cent text, Couldn't load more. and then a press of Try again answered by the minute's line: Try again ends clear again", async () => {
    const tab = await home(200);
    await pressAfterTab(tab);
    await answer(tab, "failed");
    expect((await where(tab)).clear).toBeGreaterThanOrEqual(27);
    await pressKey(tab, "Enter");
    expect((await where(tab)).label).toBe("Loading…");
    await answer(tab, "minute");
    const result = await where(tab);
    expect(result).toMatchObject({ focused: true, label: "Try again" });
    // The minute's line needs more room than the one before: it pushed the button down, and the page followed.
    expect(result.moved, "the page moved down").toBeGreaterThan(0);
    expect(result.clear, `its ring ends ${result.clear}px above the Save button`).toBeGreaterThanOrEqual(27);
    await expectTapTriesAgain(tab);
  });

  it("where Try again stays clear anyway, on a screen tall enough for the whole list: the page doesn't move", async () => {
    const tab = await home(100, 4000);
    const room = (await tab.run(`(() => { ${PARTS} return save().getBoundingClientRect().top - more().getBoundingClientRect().bottom; })()`)) as number;
    expect(room, "Show more ends well above the Save button").toBeGreaterThan(100);
    const { x, y } = await centreOfMore(tab);
    await tapAt(tab, x, y);
    await answer(tab, "failed");
    const result = await where(tab);
    expect(result).toMatchObject({ moved: 0, focused: true, label: "Try again" });
    expect(result.clear).toBeGreaterThanOrEqual(12);
  });
});
