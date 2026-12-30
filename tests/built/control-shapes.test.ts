import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { PAGE_SIZE } from "@/lib/items/list";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedItem } from "../db/helpers";
import { totp } from "../db/totp";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { type Control, CONTROLS } from "./control-shapes";
import { startBuiltApp, type BuiltApp } from "./start-app";

// One shape for controls, pictures and sheets (USE-320; docs/DESIGN.md, A2's
// "Shape" and "Sizes" and A3), in Chrome with the built app. On a 360px phone
// at 100% text in light, a 320px phone at 200% in dark, and a 1024px computer:
// - every control is at least 48px tall and wide, but for links in a
//   sentence, and the ring of each, focused in turn, shows whole on the
//   screen and in its sheet, also when Shift+Tab goes back up to one that is
//   half above the screen, and a press on the middle of each reaches it;
// - "Show full address" and "Show less" answer a mouse and a finger over
//   their whole box, which covers none of the address;
// - fields and buttons have 10px corners, and the search box and both Save
//   buttons are pills;
// - a text button's fill reaches 8px past its label, which stays in line with
//   what is above it;
// - the hairline between two rows stops 16px from each edge on a phone and at
//   the text on a computer, with none below the last row, and a swiped Delete
//   covers the row's full height;
// - a sheet has 20px corners and, on a phone only, a grab handle that a
//   screen reader skips. While "Deleting…" shows the handle goes, nothing
//   else in the sheet moves, and it comes back when the delete fails. A new
//   token's sheet never has one;
// - in every sheet with a close button, its cross is level with the heading's
//   first line (USE-380), and beside it "Tuckaway" is whole on one line at
//   320px with 200% text (USE-387).
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const SCREENS = [
  { name: "a 360px phone, 100% text, light", width: 360, percent: 100, theme: "light" },
  { name: "a 320px phone, 200% text, dark", width: 320, percent: 200, theme: "dark" },
  { name: "a 1024px computer, 100% text, light", width: 1024, percent: 100, theme: "light" },
] as const;
type Screen = { name: string; width: number; percent: number; theme: "light" | "dark" };
const HEIGHT = 640;

let app: BuiltApp;
let chrome: Chrome;
let user: SessionUser;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the seeded items open, and the stack's service key, which a new token needs. Sign-ups are open for the create step.
  app = await startBuiltApp({
    CONTENT_KEY: process.env.CONTENT_KEY!,
    CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!,
    SUPABASE_SECRET_KEY: local.serviceRoleKey,
    SIGN_UPS: "open",
    TERMS_URL: "https://example.com/terms",
    PRIVACY_URL: "https://example.com/privacy",
    TERMS_VERSION: "2026-12-01",
    // The security check off, as in sign-up.test.ts: no test reaches Cloudflare.
    BOT_CHECK: "off",
    TURNSTILE_SECRET_KEY: "",
    VERCEL_ENV: "",
  });
  const owner = await createUserWithData("control-shapes");
  user = await signIn(owner, { secure: true });
  const note = await admin.from("items").insert(await sealedItem({ user_id: owner.id, kind: "note", user_note: "A made-up note", skip_ai: true }));
  if (note.error) throw new Error(`the note: ${note.error.message}`);
  await parkQueuedJobs(owner);
}, 90_000);

// A Chrome of its own for each case: with the Mac's display asleep, headless
// Chrome stops drawing about a minute into its life. With a mouse, so that a
// computer's rows show their trash icon on CI's computer too; the phone tabs
// emulate touch over it.
beforeEach(async () => {
  chrome = await launchChrome({ mouse: true });
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  if (user) await deleteUser(user);
});

async function open(screen: Screen, path: string, until: string, who: SessionUser | null = user): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  const phone = screen.width < 768;
  await tab.send("Emulation.setDeviceMetricsOverride", { width: screen.width, height: HEIGHT, deviceScaleFactor: 1, mobile: phone });
  await tab.emulate({ touch: phone, reducedMotion: true });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: screen.theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
  if (who) await tab.setCookies(app.base, who.jar);
  await tab.open(`${app.base}${path}`, { until });
  await tab.run(`(document.documentElement.style.fontSize = "${screen.percent}%", document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))))`);
  return tab;
}

const button = (words: string) => `[...document.querySelectorAll("button")].find((one) => one.checkVisibility() && one.textContent.trim() === ${JSON.stringify(words)})`;
const IN_SHEET = `document.querySelector("dialog:modal") !== null`;

/** Opens the sheet that `opener`, an expression, opens. */
async function openSheet(tab: ChromeTab, opener: string) {
  await tab.waitFor(`Boolean(${opener})`, "the control that opens the sheet");
  await tab.run(`(${opener}.click(), true)`);
  await tab.waitFor(IN_SHEET, "the open sheet");
  // Past the 100ms fade that reduced motion gives it.
  await tab.run(`new Promise((done) => setTimeout(() => done(true), 250))`);
}

/** Every control that shows is big enough, with its ring whole, and nothing scrolls sideways. */
async function controlsHold(tab: ChromeTab, at: string, atLeast: number) {
  const controls = (await tab.run(CONTROLS)) as Control[];
  // So that the checks below can't pass on a page that drew nothing.
  expect(controls.length, `${at}: controls`).toBeGreaterThanOrEqual(atLeast);
  expect({ at, small: controls.filter((one) => !one.inSentence && (one.height < 47.9 || one.width < 47.9)) }).toEqual({ at, small: [] });
  // Chrome scrolls by whole pixels, so an edge can be up to half of one out. A row taller than the screen can't show whole.
  expect({ at, cut: controls.filter((one) => one.height + 16 <= HEIGHT && (!one.ring || one.cut > 0.5)) }).toEqual({ at, cut: [] });
  const covered = controls.filter((one) => one.height + 16 <= HEIGHT && one.under !== "").map((one) => `"${one.name}": a press on its middle finds ${one.under}`);
  expect(covered, `${at}: ${covered.join("; ")}`).toEqual([]);
  const sideways = await tab.run(`[document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll("dialog:modal")].map((sheet) => sheet.scrollWidth - sheet.clientWidth)]`);
  expect({ at, sideways: (sideways as number[]).filter((by) => by > 0) }).toEqual({ at, sideways: [] });
}

/** Every save from here on fails, as a save does when the server is down. */
const FAIL_SAVES = `(() => {
  const real = window.fetch.bind(window);
  window.fetch = (input, init) => (init?.method ?? "GET") === "GET" ? real(input, init) : Promise.resolve(new Response(null, { status: 500 }));
  return true;
})()`;

/** How far "Discard", by its label, is from "Try again" beside it, or by its box when it has wrapped below. */
const DISCARD = `(() => {
  const words = document.createRange();
  words.selectNodeContents(${button("Discard")});
  const [again, box] = [${button("Try again")}, ${button("Discard")}].map((one) => one.getBoundingClientRect());
  return { across: words.getBoundingClientRect().left - again.right, down: box.top - again.bottom, sameLine: box.top < again.bottom };
})()`;

const HOME = `document.querySelectorAll("main li a").length >= 3`;
const SETTINGS = `document.querySelector("#tokens-heading") !== null && document.querySelector('main [aria-busy="true"]') === null`;
const ITEM = button("Delete item");

type Place = { name: string; path: () => string; until: string; opener?: () => string; atLeast: number; signedOut?: boolean };
const PLACES: Place[] = [
  { name: "home", path: () => "/", until: HOME, atLeast: 6 },
  { name: "the add sheet", path: () => "/", until: HOME, opener: () => button("Save"), atLeast: 4 },
  { name: "an item", path: () => `/items/${user.itemId}`, until: `Boolean(${ITEM})`, atLeast: 5 },
  { name: "the edit sheet", path: () => `/items/${user.itemId}`, until: `Boolean(${ITEM})`, opener: () => button("Edit title and tags"), atLeast: 7 },
  { name: "the delete confirmation", path: () => `/items/${user.itemId}`, until: `Boolean(${ITEM})`, opener: () => ITEM, atLeast: 3 },
  { name: "Settings", path: () => "/settings", until: SETTINGS, atLeast: 10 },
  { name: "the token sheet", path: () => "/settings", until: SETTINGS, opener: () => `document.getElementById("token-create")`, atLeast: 3 },
  { name: "sign out everywhere", path: () => "/settings", until: SETTINGS, opener: () => button("Sign out everywhere"), atLeast: 3 },
  { name: "the authenticator app's sheet", path: () => "/settings", until: SETTINGS, opener: () => `document.getElementById("second-step-opener")`, atLeast: 3 },
  { name: "the ways to save", path: () => "/guide", until: `document.querySelectorAll("main li").length >= 3`, atLeast: 3 },
  { name: "the import page", path: () => "/import", until: `document.querySelector('input[type="file"]') !== null`, atLeast: 3 },
  { name: "the delete-account page", path: () => "/delete-account", until: `document.querySelector("main h1") !== null && document.querySelector('main [aria-busy="true"]') === null`, atLeast: 3 },
  { name: "sign-in", path: () => "/sign-in", until: `document.querySelector('input[name="email"]') !== null`, atLeast: 4, signedOut: true },
  { name: "create an account", path: () => "/sign-in/create", until: `document.querySelector('input[type="checkbox"]') !== null`, atLeast: 5, signedOut: true },
];

describe("every control is at least 48px, and its focus ring shows whole", () => {
  for (const place of PLACES) {
    it(`on ${place.name}`, async () => {
      for (const screen of SCREENS) {
        const tab = await open(screen, place.path(), place.until, place.signedOut ? null : user);
        if (place.opener) await openSheet(tab, place.opener());
        await controlsHold(tab, `${place.name}, ${screen.name}`, place.atLeast);
      }
    }, 90_000);
  }

  it("on a row that wasn't saved, whose Discard keeps 16px from Try again", async () => {
    for (const screen of SCREENS) {
      const tab = await open(screen, "/", HOME);
      await tab.run(FAIL_SAVES);
      await openSheet(tab, button("Save"));
      await tab.run(`(document.getElementById("save-text").focus(), true)`);
      await tab.send("Input.insertText", { text: "A made-up note that isn't saved" });
      await tab.run(`(document.querySelector('dialog:modal button[type="submit"]').click(), true)`);
      // Gone, not only closing: for its 100ms fade the sheet still shows, and its buttons take no focus.
      await tab.waitFor(`Boolean(${button("Discard")}) && ![...document.querySelectorAll("dialog")].some((one) => one.checkVisibility())`, "the row that wasn't saved, with the sheet gone");
      await controlsHold(tab, `not saved, ${screen.name}`, 7);
      const { across, down, sameLine } = (await tab.run(DISCARD)) as { across: number; down: number; sameLine: boolean };
      const scale = screen.percent / 100;
      expect([screen.name, sameLine ? across : down]).toEqual([screen.name, (sameLine ? 16 : 8) * scale]);
    }
  }, 90_000);

  it("in search, with its clear button", async () => {
    for (const screen of SCREENS) {
      const tab = await open(screen, "/", HOME);
      // A built test has no AI to match by meaning, so the search fails, which shows its buttons.
      await tab.run(`(() => {
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => String(input) !== "/api/search" ? real(input, init) : Promise.resolve(new Response(null, { status: 500 }));
        document.querySelector('[role="search"] input').focus();
        return true;
      })()`);
      await tab.send("Input.insertText", { text: "made-up" });
      await tab.waitFor(`Boolean(${button("Clear search")})`, "the failed search");
      await controlsHold(tab, `search, ${screen.name}`, 5);
      // The clear button's fill is a circle inside the pill's round end.
      const ends = await tab.run(`(() => {
        const [pill, clear] = ['[role="search"] input', '[aria-label="Clear search"]'].map((one) => document.querySelector(one).getBoundingClientRect());
        const style = getComputedStyle(document.querySelector('[aria-label="Clear search"]'));
        const corners = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((one) => Math.min(parseFloat(style["border" + one + "Radius"]), clear.height / 2));
        return { width: clear.width, height: clear.height, fromEnd: Math.round(pill.right - clear.right), corners };
      })()`);
      // A full circle: each corner is half its 48px (USE-380).
      expect([screen.name, ends]).toEqual([screen.name, { width: 48, height: 48, fromEnd: 4, corners: [24, 24, 24, 24] }]);
    }
  }, 90_000);
});

describe("the ring of a control that Shift+Tab goes back up to", () => {
  let reader: SessionUser;
  beforeAll(async () => {
    const owner = await createUserWithData("controls-back");
    // More than home's first page, so that it ends with "Show more".
    for (let n = 1; n <= PAGE_SIZE + 1; n++) {
      const { error } = await admin.from("items").insert(await sealedItem({ user_id: owner.id, kind: "note", user_note: `Made-up note ${n}`, skip_ai: true }));
      if (error) throw new Error(`note ${n}: ${error.message}`);
    }
    await parkQueuedJobs(owner);
    reader = await signIn(owner, { secure: true });
  }, 90_000);
  afterAll(async () => {
    if (reader) await deleteUser(reader);
  });

  /** Tab, or Shift+Tab, as a keyboard presses it, and two frames for the page to settle. */
  async function press(tab: ChromeTab, back: boolean) {
    for (const type of ["rawKeyDown", "keyUp"]) await tab.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: back ? 8 : 0 });
    await tab.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
  }

  const LOGO = `document.querySelector('header a[aria-label="Tuckaway, home"]')`;
  const LARGE_PHONE = { name: "a 412px phone, 100% text, light", width: 412, percent: 100, theme: "light" } as const;

  it.each([...SCREENS, LARGE_PHONE])("shows whole when the control was half above the screen, on $name", async (screen) => {
    const tab = await open(screen, "/", `document.querySelectorAll("main li a").length >= ${PAGE_SIZE}`, reader);
    await tab.run(FAIL_SAVES);
    await openSheet(tab, button("Save"));
    await tab.run(`(document.getElementById("save-text").focus(), true)`);
    await tab.send("Input.insertText", { text: "A made-up note that isn't saved" });
    await tab.run(`(document.querySelector('dialog:modal button[type="submit"]').click(), true)`);
    await tab.waitFor(`Boolean(${button("Discard")}) && ![...document.querySelectorAll("dialog")].some((one) => one.checkVisibility())`, "the row that wasn't saved, with the sheet gone");
    // Room under the list, or its last control could never be scrolled up to the screen's top edge.
    await tab.run(`(document.body.style.paddingBottom = "100vh", true)`);

    const controls = [["Try again", button("Try again")], ["Discard", button("Discard")], ["Show more", button("Show more")], ["the logo", LOGO]];
    const cut: [string, number][] = [];
    for (const [words, control] of controls) {
      // On to whatever comes after it, then the page is scrolled until its top half is off the screen, then back.
      await tab.run(`(${control}.focus({ preventScroll: true }), true)`);
      await press(tab, false);
      const before = await tab.run(`(() => {
        const box = ${control}.getBoundingClientRect();
        window.scrollTo({ top: scrollY + box.top + box.height / 2, behavior: "instant" });
        return { left: document.activeElement !== ${control}, above: ${control}.getBoundingClientRect().top < -20 };
      })()`);
      expect([words, before]).toEqual([words, { left: true, above: true }]);
      await press(tab, true);
      const { focused, ring, top } = (await tab.run(`(() => {
        const style = getComputedStyle(${control});
        const ring = style.outlineStyle === "none" ? 0 : parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
        return { focused: document.activeElement === ${control}, ring, top: ${control}.getBoundingClientRect().top - ring };
      })()`)) as { focused: boolean; ring: number; top: number };
      expect([words, focused, ring]).toEqual([words, true, 4]);
      // Chrome scrolls by whole pixels, so an edge can be up to half of one out.
      if (top < -0.5) cut.push([words, top]);
    }
    expect(cut).toEqual([]);
  }, 90_000);
});

describe("a long address's button", () => {
  const ADDRESS = `https://www.example.com/made-up?${"long-".repeat(60)}end`;
  let saver: SessionUser;
  let link: string;
  beforeAll(async () => {
    const owner = await createUserWithData("long-address");
    const item = await sealedItem({ user_id: owner.id, kind: "link", source_url: ADDRESS, skip_ai: true });
    const { error } = await admin.from("items").insert(item);
    if (error) throw new Error(`the link: ${error.message}`);
    link = item.id;
    await parkQueuedJobs(owner);
    saver = await signIn(owner, { secure: true });
  }, 90_000);
  afterAll(async () => {
    if (saver) await deleteUser(saver);
  });

  const address = (words: string) => `${button(words)}.parentElement.querySelector("bdi")`;

  for (const how of ["mouse", "finger"] as const) {
    it.each(SCREENS)(`answers a ${how} on its middle, on $name`, async (screen) => {
      const tab = await open(screen, `/items/${link}`, `Boolean(${button("Show full address")})`, saver);
      for (const [words, next, shown] of [["Show full address", "Show less", ADDRESS], ["Show less", "Show full address", `${ADDRESS.slice(0, 200)}…`]] as const) {
        const { x, y, missed, covers } = (await tab.run(`(() => {
          const control = ${button(words)};
          control.scrollIntoView({ block: "center", behavior: "instant" });
          const box = control.getBoundingClientRect();
          const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
          // Its middle, and just inside each of its edges.
          const missed = [[x, y], [box.left + 1, y], [box.right - 1, y], [x, box.top + 1], [x, box.bottom - 1]].filter(([left, top]) => !control.contains(document.elementFromPoint(left, top))).length;
          const covers = [...${address(words)}.getClientRects()].filter((line) => line.right > box.left && line.left < box.right && line.bottom > box.top && line.top < box.bottom).length;
          return { x: Math.round(x), y: Math.round(y), missed, covers };
        })()`)) as { x: number; y: number; missed: number; covers: number };
        if (how === "finger") await tab.touch([{ x, y }]);
        else for (const type of ["mousePressed", "mouseReleased"]) await tab.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
        await tab.waitFor(`Boolean(${button(next)})`, `"${next}" after a press on "${words}"`);
        expect(await tab.run(`${address(next)}.textContent`)).toBe(shown);
        expect([words, { missed, covers }]).toEqual([words, { missed: 0, covers: 0 }]);
      }
      await controlsHold(tab, `a long address, ${screen.name}`, 5);
    }, 60_000);
  }
});

/** The corner Chrome draws on the element `expression` finds: its radius, at most half its height. */
const corner = (expression: string) => `(() => {
  const element = ${expression};
  const box = element.getBoundingClientRect();
  return { height: box.height, corner: Math.min(parseFloat(getComputedStyle(element).borderTopLeftRadius), box.height / 2) };
})()`;

describe("shapes", () => {
  it.each(SCREENS)("a pill for the search box and Save, 10px for pictures, fields and buttons, on $name", async (screen) => {
    const scale = screen.percent / 100;
    const tab = await open(screen, "/", HOME);
    const save = `[...document.querySelectorAll("button")].find((one) => one.checkVisibility() && one.textContent.trim() === "Save")`;
    expect(await tab.run(corner(`document.querySelector('[role="search"] input')`))).toEqual({ height: 56 * scale, corner: 28 * scale });
    expect(await tab.run(corner(save))).toEqual(screen.width < 768 ? { height: 56 * scale, corner: 28 * scale } : { height: 48, corner: 24 });
    // The first row with a picture: a note has none.
    expect(await tab.run(`getComputedStyle(document.querySelector("main li > span:not([data-delete-space])")).borderTopLeftRadius`)).toBe("10px");
    if (screen.width >= 768) {
      // Its label is 16px from Save, so its fill and ring keep clear of it.
      const apart = await tab.run(`(() => {
        const settings = [...document.querySelectorAll("header a")].find((one) => one.textContent.trim() === "Settings");
        const label = settings.querySelector("svg").getBoundingClientRect().left;
        const from = ${save}.getBoundingClientRect().right;
        return [label - from, settings.getBoundingClientRect().left - from];
      })()`);
      expect(apart).toEqual([16, 8]);
    }
    if (screen.width < 768) {
      const place = await tab.run(`(() => { const box = ${save}.getBoundingClientRect(); return [document.documentElement.clientWidth - box.right, innerHeight - box.bottom]; })()`);
      expect(place).toEqual([16 * scale, 16 * scale]);
    }
    await openSheet(tab, button("Save"));
    expect(((await tab.run(corner(`document.getElementById("save-text")`))) as { corner: number }).corner).toBe(10);
    expect(((await tab.run(corner(button("Choose an image")))) as { corner: number }).corner).toBe(10);
  }, 60_000);

  it.each(SCREENS)("a text button's fill reaches 8px past its label, which doesn't move, on $name", async (screen) => {
    // The page for an address with no item: its one link is drawn as a text button.
    const link = `document.querySelector('main a[href="/"]')`;
    const tab = await open(screen, `/items/${randomUUID()}`, `Boolean(${link})`);
    const read = await tab.run(`(() => {
      const link = ${link};
      const words = document.createRange();
      words.selectNodeContents(link);
      const [box, label, column] = [link.getBoundingClientRect(), words.getBoundingClientRect(), document.querySelector("main h1").getBoundingClientRect()];
      return { left: label.left - box.left, right: box.right - label.right, inLine: label.left - column.left };
    })()`) as { left: number; right: number; inLine: number };
    const past = 8 * (screen.percent / 100);
    expect(read.left).toBeCloseTo(past, 0);
    expect(read.right).toBeCloseTo(past, 0);
    expect(read.inLine).toBeCloseTo(0, 0);
  }, 60_000);

  it.each(SCREENS)("a tag's cross is 48px and level with the tag's first line, on $name", async (screen) => {
    const tab = await open(screen, `/items/${user.itemId}`, `Boolean(${ITEM})`);
    await openSheet(tab, button("Edit title and tags"));
    const read = (await tab.run(`(() => {
      const cross = [...document.querySelectorAll("dialog:modal li button")][0];
      const line = document.createRange();
      line.selectNodeContents(cross.parentElement.querySelector("bdi"));
      const [box, words] = [cross.getBoundingClientRect(), line.getClientRects()[0]];
      return { width: box.width, height: box.height, off: Math.abs(box.top + box.height / 2 - (words.top + words.height / 2)) };
    })()`)) as { width: number; height: number; off: number };
    expect(read).toMatchObject({ width: 48, height: 48 });
    expect(read.off).toBeLessThan(2);
  }, 60_000);

  it.each(SCREENS)("hairlines between rows, inset, and none after the last, on $name", async (screen) => {
    const inset = (screen.width < 768 ? 16 : 12) * (screen.percent / 100);
    const tab = await open(screen, "/", HOME);
    const lists = (await tab.run(`[...document.querySelectorAll("main ul")].map((list) => ({
      above: getComputedStyle(list).borderTopWidth,
      rows: [...list.children].map((row) => {
        const line = getComputedStyle(row, "::after");
        return line.display === "none" ? null : { left: parseFloat(line.left), right: parseFloat(line.right), bottom: parseFloat(line.bottom), width: line.borderBottomWidth, border: getComputedStyle(row).borderBottomWidth };
      }),
      text: list.querySelector("a").getBoundingClientRect().left - list.getBoundingClientRect().left,
    }))`)) as { above: string; rows: unknown[]; text: number }[];
    expect(lists.length).toBeGreaterThan(0);
    for (const { above, rows, text } of lists) {
      expect(above).toBe("0px");
      expect(text).toBe(inset);
      expect(rows.at(-1)).toBeNull();
      expect(rows.slice(0, -1)).toEqual(rows.slice(0, -1).map(() => ({ left: inset, right: inset, bottom: 0, width: "1px", border: "0px" })));
    }
    expect(Math.max(...lists.map(({ rows }) => rows.length))).toBeGreaterThanOrEqual(3);
  }, 60_000);

  it("a swiped Delete covers its row's full height, its hairline's end included", async () => {
    const tab = await open(SCREENS[0], "/", HOME);
    const from = (await tab.run(`(() => { const box = document.querySelector("[data-swipe-row]").getBoundingClientRect(); return { x: Math.round(box.left + box.width * 0.6), y: Math.round(box.top + box.height / 2) }; })()`)) as { x: number; y: number };
    await tab.touch([0, 12, 30, 90].map((by) => ({ x: from.x - by, y: from.y })));
    await tab.waitFor(`document.querySelector("[data-swipe-row]").hasAttribute("data-row-open")`, "the open row");
    const drawn = await tab.run(`(() => {
      const row = document.querySelector("[data-swipe-row]");
      const [whole, red] = [row, row.querySelector("[data-row-delete] > span")].map((one) => one.getBoundingClientRect());
      const over = document.elementFromPoint(whole.right - 40, whole.bottom - 0.5);
      return { top: red.top - whole.top, bottom: whole.bottom - red.bottom, right: whole.right - red.right, over: over?.closest("[data-row-delete]") !== null, corner: getComputedStyle(row.querySelector("[data-row-delete] > span")).borderTopLeftRadius };
    })()`);
    expect(drawn).toEqual({ top: 0, bottom: 0, right: 0, over: true, corner: "0px" });
  }, 60_000);
});

/** The open sheet: its corners, its handle, and where each part of its content is. */
const SHEET = `(() => {
  const sheet = document.querySelector("dialog:modal");
  const box = sheet.getBoundingClientRect();
  const handle = sheet.querySelector("[data-sheet-handle]");
  const shown = handle !== null && handle.checkVisibility();
  const at = shown ? handle.getBoundingClientRect() : null;
  const inner = box.top + sheet.clientTop;
  return {
    corners: getComputedStyle(sheet).borderTopLeftRadius,
    handle: at && { width: at.width, height: at.height, top: at.top - inner, middle: Math.abs(at.left + at.width / 2 - (box.left + sheet.clientLeft + sheet.clientWidth / 2)) < 1, hidden: handle.getAttribute("aria-hidden"), focus: handle.tabIndex },
    content: Math.round(Math.min(...[...sheet.querySelectorAll("h2, button")].slice(0, 2).map((one) => one.getBoundingClientRect().top)) - inner),
    parts: [...sheet.querySelectorAll("h2, p, button")].map((one) => { const r = one.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }),
  };
})()`;
type Sheet = { corners: string; handle: Record<string, unknown> | null; content: number; parts: number[][] };
const HANDLE = { width: 32, height: 4, top: 12, middle: true, hidden: "true", focus: -1 };

describe("sheets", () => {
  it.each(SCREENS)("have 20px corners, and a handle on a phone, on $name", async (screen) => {
    const tab = await open(screen, "/", HOME);
    await openSheet(tab, button("Save"));
    const { corners, handle, content } = (await tab.run(SHEET)) as Sheet;
    const phone = screen.width < 768;
    expect({ corners, handle, content }).toEqual({ corners: "20px", handle: phone ? HANDLE : null, content: phone ? 32 : 24 });
  }, 60_000);

  it("lose the handle while they work and nothing else moves, and have it back when the delete fails", async () => {
    const tab = await open(SCREENS[0], `/items/${user.itemId}`, `Boolean(${ITEM})`);
    await tab.run(`(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => init?.method !== "DELETE" ? real(input, init) : new Promise((answer) => { window.failDelete = () => answer(new Response(null, { status: 500 })); });
      return true;
    })()`);
    await openSheet(tab, ITEM);
    const before = (await tab.run(SHEET)) as Sheet;
    expect(before.handle).toEqual(HANDLE);
    await tab.run(`(${button("Delete")}.click(), true)`);
    await tab.waitFor(`Boolean(${button("Deleting…")})`, "Deleting…");
    const working = (await tab.run(SHEET)) as Sheet;
    expect(working).toEqual({ ...before, handle: null });
    // A tap on the dimmed page doesn't close it now.
    await tab.touch([{ x: 180, y: 20 }]);
    await tab.run(`new Promise((done) => setTimeout(() => done(true), 300))`);
    expect(await tab.run(IN_SHEET)).toBe(true);
    await tab.run(`(window.failDelete(), true)`);
    await tab.waitFor(`document.querySelector('dialog:modal [role="alert"]').textContent.trim() !== ""`, "the failure's words");
    expect(((await tab.run(SHEET)) as Sheet).handle).toEqual(HANDLE);
    // And now a tap does.
    await tab.touch([{ x: 180, y: 20 }]);
    await tab.waitFor(`!(${IN_SHEET})`, "the closed sheet");
  }, 60_000);

  it("have none for a new token, whose space is 20px", async () => {
    const tab = await open(SCREENS[0], "/settings", SETTINGS);
    await openSheet(tab, `document.getElementById("token-create")`);
    expect(((await tab.run(SHEET)) as Sheet).handle).toEqual(HANDLE);
    await tab.run(`(document.getElementById("token-label").focus(), true)`);
    await tab.send("Input.insertText", { text: "A made-up phone" });
    await tab.run(`(${button("Create token")}.click(), true)`);
    await tab.waitFor(`Boolean(${button("Copy token")})`, "the new token");
    const { handle, content } = (await tab.run(SHEET)) as Sheet;
    expect({ handle, content }).toEqual({ handle: null, content: 20 });
  }, 60_000);
});

/** The open sheet's close button, how far its cross is below the middle of the heading's first line, and the room between the heading's words and the button. */
const LEVEL = `(() => {
  const [heading, close] = ["h2", '[aria-label="Close"]'].map((one) => document.querySelector("dialog:modal " + one));
  const words = document.createRange();
  words.selectNodeContents(heading);
  const lines = [...words.getClientRects()];
  const [box, cross] = [close, close.querySelector("svg")].map((one) => one.getBoundingClientRect());
  return {
    heading: heading.textContent,
    size: [box.width, box.height],
    below: (cross.top + cross.bottom) / 2 - (lines[0].top + lines[0].bottom) / 2,
    room: box.left - Math.max(...lines.map((line) => line.right)),
  };
})()`;

/** On how many lines the name stands in the open sheet's heading, the gap before the close button, and how far the sheet scrolls sideways. */
const NAME = `(() => {
  const heading = document.querySelector("dialog:modal h2");
  const sheet = heading.closest("dialog");
  const at = heading.firstChild.data.indexOf("Tuckaway");
  const name = document.createRange();
  name.setStart(heading.firstChild, at);
  name.setEnd(heading.firstChild, at + "Tuckaway".length);
  return { lines: name.getClientRects().length, gap: parseFloat(getComputedStyle(heading.parentElement).columnGap), sideways: sheet.scrollWidth - sheet.clientWidth };
})()`;

describe("the close button's cross is level with its heading's first line (USE-380)", () => {
  const LEVELS: Screen[] = [...SCREENS, { ...SCREENS[1], name: "a 320px phone, 200% text, light", theme: "light" }];
  let owner: SessionUser;
  beforeAll(async () => {
    const account = await createUserWithData("sheet-headings");
    await parkQueuedJobs(account);
    owner = await signIn(account, { secure: true });
  }, 90_000);
  afterAll(async () => {
    if (owner) await deleteUser(owner);
  });

  /** On every screen in turn, the sheet that is open under `heading`. */
  async function level(tab: ChromeTab, heading: string) {
    await tab.waitFor(`document.querySelector("dialog:modal h2")?.textContent === ${JSON.stringify(heading)}`, `the sheet "${heading}"`);
    for (const screen of LEVELS) {
      await tab.send("Emulation.setDeviceMetricsOverride", { width: screen.width, height: HEIGHT, deviceScaleFactor: 1, mobile: screen.width < 768 });
      await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: screen.theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
      await tab.run(`(document.documentElement.style.fontSize = "${screen.percent}%", new Promise((done) => setTimeout(() => done(true), 250)))`);
      const at = `"${heading}", ${screen.name}`;
      const read = (await tab.run(LEVEL)) as { heading: string; size: number[]; below: number; room: number };
      expect({ at, heading: read.heading, size: read.size }).toEqual({ at, heading, size: [48, 48] });
      expect(Math.abs(read.below), `${at}: the cross is ${read.below}px below the middle of the first line`).toBeLessThanOrEqual(1);
      expect(read.room, `${at}: from the heading's words to the button`).toBeGreaterThanOrEqual(0);
      await controlsHold(tab, at, 2);
    }
  }

  /** The name in the open sheet's heading is whole, with the gap that leaves it the room (USE-387). */
  async function nameWhole(tab: ChromeTab) {
    // No scrollbar takes room, and two pixels to each CSS pixel, so that the letters have the same widths on every system.
    await tab.send("Emulation.setScrollbarsHidden", { hidden: true });
    for (const [width, percent, theme, gap] of [
      [320, 200, "light", 6],
      [320, 200, "dark", 6],
      [320, 100, "light", 12],
      [360, 200, "light", 12],
    ] as const) {
      await tab.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 2, mobile: true });
      await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
      await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => new Promise((done) => setTimeout(() => done(true), 250))))`);
      const at = `${width}px, ${percent}% text, ${theme}`;
      expect({ at, ...((await tab.run(NAME)) as object) }).toEqual({ at, lines: 1, gap, sideways: 0 });
    }
    await tab.send("Emulation.setScrollbarsHidden", { hidden: false });
  }

  /** Each heading, the page it is on, when that page is ready, and what opens the sheet. */
  const SHEETS: [string, () => string, string, string][] = [
    ["Save something", () => "/", `document.querySelector("main li a") !== null`, button("Save")],
    ["Edit title and tags", () => `/items/${owner.itemId}`, `Boolean(${ITEM})`, button("Edit title and tags")],
    ["Delete this item?", () => `/items/${owner.itemId}`, `Boolean(${ITEM})`, ITEM],
    ["Revoke this token?", () => "/settings", SETTINGS, `document.querySelector('[id^="token-revoke-"]')`],
    ["Sign out everywhere?", () => "/settings", SETTINGS, button("Sign out everywhere")],
  ];
  it.each(SHEETS)("in %s", async (heading, path, until, opener) => {
    const tab = await open(SCREENS[0], path(), until, owner);
    await openSheet(tab, opener);
    await level(tab, heading);
  }, 60_000);

  it("in Create a token, then Copy your token", async () => {
    const tab = await open(SCREENS[0], "/settings", SETTINGS, owner);
    await openSheet(tab, `document.getElementById("token-create")`);
    await level(tab, "Create a token");
    await tab.run(`(document.getElementById("token-label").focus(), true)`);
    await tab.send("Input.insertText", { text: "A made-up phone" });
    await tab.run(`(${button("Create token")}.click(), true)`);
    await level(tab, "Copy your token");
  }, 60_000);

  // One setup that ends early and one that is finished, then turning it off. "Setup took too long" is the ended step's other heading.
  it("in every step of the authenticator app's sheet", async () => {
    const tab = await open(SCREENS[0], "/settings", SETTINGS, owner);
    const press = async (words: string) => {
      await tab.waitFor(`Boolean(${button(words)})`, `"${words}"`);
      await tab.run(`(${button(words)}.click(), true)`);
    };
    /** The setup key as the sheet shows it. */
    const key = async () => {
      await tab.waitFor(`document.querySelector('dialog:modal [role="group"]') !== null`, "the setup key");
      return (await tab.run(`document.querySelector('dialog:modal [role="group"]').textContent`)) as string;
    };
    const enter = async (code: string) => {
      await tab.run(`(document.getElementById("second-step-code").focus(), true)`);
      await tab.send("Input.insertText", { text: code });
      await press("Turn on");
    };

    await openSheet(tab, `document.getElementById("second-step-opener")`);
    await level(tab, "Turn on the authenticator app?");
    await press("Continue");
    const first = await key();
    await level(tab, "Add Tuckaway to your authenticator app");
    await nameWhole(tab);
    await press("Next");
    await level(tab, "Enter the code from your app");

    // The setup is removed meanwhile, so its code ends it.
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId: owner.id });
    if (error) throw new Error(`the factors: ${error.message}`);
    expect(data.factors).toHaveLength(1);
    const removed = await admin.auth.admin.mfa.deleteFactor({ userId: owner.id, id: data.factors[0].id });
    if (removed.error) throw new Error(`the setup: ${removed.error.message}`);
    await enter(totp(first));
    await level(tab, "Setup ended");
    await tab.run(`(document.querySelector('dialog:modal [aria-label="Close"]').click(), true)`);
    await tab.waitFor(`!(${IN_SHEET})`, "the closed sheet");

    await openSheet(tab, `document.getElementById("second-step-opener")`);
    await press("Continue");
    const second = await key();
    await press("Next");
    await tab.waitFor(`document.getElementById("second-step-code") !== null`, "the code field");
    await enter(totp(second));
    await tab.waitFor(`!(${IN_SHEET}) && document.getElementById("second-step-opener")?.textContent.startsWith("Turn off")`, "the authenticator app on");
    await openSheet(tab, `document.getElementById("second-step-opener")`);
    await level(tab, "Turn off the authenticator app?");
  }, 120_000);
});
