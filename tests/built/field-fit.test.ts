import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { INVALID_EMAIL_MESSAGE } from "@/lib/auth/sign-in-state";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Two fits on a narrow screen, measured in Chrome with the built app's styles
// (docs/DESIGN.md, "Text field" and the Search box's "Placeholder").
// - USE-164: the email error under the Text field, at 320px with 200% text,
//   on sign-in and on the create-account step, in light and dark: nothing
//   scrolls sideways, every line ends inside the column, and the address,
//   wider than the line, starts its own line and breaks only after its "@"
//   or before a ".". At 100% text the address stays whole with its closing
//   dot at every width from 320px to 412px.
// - USE-185: home's search placeholder at 320px shows whole at 100% text, and
//   at 150% and 200% it ends in an ellipsis. While the box has focus, where
//   Chrome draws no ellipsis, it is hidden exactly when it doesn't fit.
// 200% text is the root at 200%, as the design's renders were made. The
// shared app draws sign-in. Home is drawn by an app with this run's made-up
// main key, so that its rows are the account's saved items, not rows that
// can't be read (USE-274). A third app has sign-ups open for the
// create-account step. Needs `pnpm build`, the local stack, and Google Chrome
// or Chromium (README, "Checks").

const SHARED = inject("builtApp");
const OPEN_SIGN_UPS = { SIGN_UPS: "open", TERMS_URL: "https://example.com/terms", PRIVACY_URL: "https://example.com/privacy", TERMS_VERSION: "2026-12-01" };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

let chrome: Chrome;
let app: BuiltApp;
let open: BuiltApp;
let user: SessionUser;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  open = await startBuiltApp(OPEN_SIGN_UPS);
  user = await signIn(await createUserWithData("field-fit"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  open?.stop();
  if (user) await deleteUser(user);
});

/** A tab the size of a phone `width` wide, 320px unless told, in `theme`. */
async function phone(theme: Theme, width = 320): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  return tab;
}

/** The root text at `percent`, once the app's fonts have loaded. */
async function textAt(tab: ChromeTab, percent: number) {
  await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
}

type ErrorLayout = {
  dark: boolean;
  rootFont: string;
  scrollWidth: number;
  text: string;
  contentRight: number;
  lines: { text: string; right: number }[];
  breaksInAddress: string[];
  addressStartsLine: boolean;
};

// The email error's lines, from the top of each character's box: their text,
// where each ends (spaces left out, as they hang past the edge), the two
// characters on each side of every break inside "name@example.com." with its
// closing dot, and whether the address starts a line.
const ERROR_LAYOUT = `(() => {
  const span = document.getElementById("email-note").querySelector("span");
  const main = document.querySelector("main");
  const chars = [];
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.length; i++) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = range.getBoundingClientRect();
      chars.push({ char: node.data[i], top: Math.round(box.top), right: box.right });
    }
  }
  const lines = [];
  chars.forEach((c, i) => {
    if (i === 0 || Math.abs(c.top - chars[i - 1].top) > 4) lines.push({ text: "", right: 0, start: i });
    const line = lines[lines.length - 1];
    line.text += c.char;
    if (c.char.trim()) line.right = Math.max(line.right, c.right);
  });
  const text = chars.map((c) => c.char).join("");
  const address = "name@example.com.";
  const at = text.indexOf(address);
  const breaksInAddress = lines.slice(1).map((line) => line.start).filter((start) => start > at && start < at + address.length).map((start) => text.slice(start - 1, start + 1));
  return {
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    rootFont: getComputedStyle(document.documentElement).fontSize,
    scrollWidth: document.documentElement.scrollWidth,
    text,
    contentRight: main.getBoundingClientRect().right - parseFloat(getComputedStyle(main).paddingRight),
    lines: lines.map(({ text, right }) => ({ text, right })),
    breaksInAddress,
    addressStartsLine: lines.some((line) => line.start === at),
  };
})()`;

/** Types "name@" in the email field and presses "Send code", then reads the error's layout. */
async function emailError(tab: ChromeTab, url: string, percent: number): Promise<ErrorLayout> {
  await tab.open(url);
  await textAt(tab, percent);
  await tab.run(`document.getElementById("email").focus()`);
  await tab.send("Input.insertText", { text: "name@" });
  await tab.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Send code").click()`);
  await tab.waitFor(`document.getElementById("email-note")?.textContent?.includes("like name@example.com") === true`, "the email error");
  return (await tab.run(ERROR_LAYOUT)) as ErrorLayout;
}

const PAGES = [
  ["sign-in", () => `${SHARED}/sign-in`],
  ["the create-account step", () => `${open.base}/sign-in/create`],
] as const;

describe("the email error at 320px (USE-164)", () => {
  describe.each(PAGES)("on %s", (_page, url) => {
    it.each(THEMES)("at twice the text size, in %s: wraps inside the column, and the address breaks only after its @ or before a dot", async (theme) => {
      const layout = await emailError(await phone(theme), url(), 200);
      expect([layout.dark, layout.rootFont]).toEqual([theme === "dark", "32px"]);
      expect(layout.text).toBe(INVALID_EMAIL_MESSAGE);
      expect(layout.scrollWidth).toBeLessThanOrEqual(320);
      for (const line of layout.lines) expect(line.right, `"${line.text}" ends past the column`).toBeLessThanOrEqual(layout.contentRight + 0.5);
      // The address is wider than the line, so it starts its own line and
      // breaks, and only where the design allows.
      expect(layout.addressStartsLine).toBe(true);
      expect(layout.breaksInAddress.length).toBeGreaterThan(0);
      for (const pair of layout.breaksInAddress) expect(pair[0] === "@" || pair[1] === ".", `a break between "${pair[0]}" and "${pair[1]}"`).toBe(true);
    });
  });
});

describe("the email error at the default text size (USE-164)", () => {
  // Before the address was kept whole, 360px to 390px broke it after its "@" or before ".com".
  it.each([320, 360, 375, 390, 412])("%ipx wide: the address stays whole, with its closing dot", async (width) => {
    const layout = await emailError(await phone("light", width), `${SHARED}/sign-in`, 100);
    expect(layout.rootFont).toBe("16px");
    expect(layout.text).toBe(INVALID_EMAIL_MESSAGE);
    expect(layout.breaksInAddress, layout.lines.map((line) => line.text).join(" / ")).toEqual([]);
    expect(layout.scrollWidth).toBeLessThanOrEqual(width);
  });
});

type PlaceholderLayout = {
  dark: boolean;
  focused: boolean;
  placeholderFont: string;
  typedFont: string;
  width: number;
  room: number;
  textOverflow: string;
  color: string;
  scrollWidth: number;
};

// The placeholder's width in its own font, against the room for text inside
// the box, and the colour it is drawn in.
const PLACEHOLDER_LAYOUT = `(() => {
  const box = document.getElementById("search-box");
  const field = getComputedStyle(box);
  const placeholder = getComputedStyle(box, "::placeholder");
  const context = document.createElement("canvas").getContext("2d");
  context.font = [placeholder.fontStyle, placeholder.fontWeight, placeholder.fontSize, placeholder.fontFamily].join(" ");
  return {
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    focused: box.matches(":focus"),
    placeholderFont: placeholder.fontSize,
    typedFont: field.fontSize,
    width: context.measureText(box.placeholder).width,
    // From the border box: Chrome gives an input's clientWidth without its padding.
    room: box.getBoundingClientRect().width - parseFloat(field.borderLeftWidth) - parseFloat(field.borderRightWidth) - parseFloat(field.paddingLeft) - parseFloat(field.paddingRight),
    textOverflow: field.textOverflow,
    color: placeholder.color,
    scrollWidth: document.documentElement.scrollWidth,
  };
})()`;

const TRANSPARENT = "rgba(0, 0, 0, 0)";

describe("home's search placeholder at 320px (USE-185)", () => {
  async function placeholderAt(theme: Theme, percent: number, focused = false): Promise<PlaceholderLayout> {
    const tab = await phone(theme);
    await tab.setCookies(app.base, user.jar);
    await tab.open(`${app.base}/`, { until: `!!document.getElementById("search-box")` });
    await textAt(tab, percent);
    if (focused) {
      // Of several tabs only the one in front has focus; this one is given it.
      await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await tab.run(`(document.getElementById("search-box").focus(), true)`);
    }
    return (await tab.run(PLACEHOLDER_LAYOUT)) as PlaceholderLayout;
  }

  it.each(THEMES)("at the default text size, in %s: shows whole, a size below the typed text", async (theme) => {
    const layout = await placeholderAt(theme, 100);
    expect([layout.dark, layout.focused, layout.placeholderFont, layout.typedFont]).toEqual([theme === "dark", false, "15px", "16px"]);
    expect(layout.width).toBeLessThanOrEqual(layout.room);
    expect(layout.color).not.toBe(TRANSPARENT);
    expect(layout.scrollWidth).toBeLessThanOrEqual(320);
  });

  describe.each(THEMES)("in %s", (theme) => {
    it.each([
      [150, "22.5px", "24px"],
      [200, "30px", "32px"],
    ] as const)("at %i per cent text: ends in an ellipsis, and nothing scrolls sideways", async (percent, placeholderFont, typedFont) => {
      const layout = await placeholderAt(theme, percent);
      expect([layout.dark, layout.focused, layout.placeholderFont, layout.typedFont]).toEqual([theme === "dark", false, placeholderFont, typedFont]);
      // Too wide for the box, so the ellipsis is what shows its end.
      expect(layout.width).toBeGreaterThan(layout.room);
      expect(layout.textOverflow).toBe("ellipsis");
      expect(layout.color).not.toBe(TRANSPARENT);
      expect(layout.scrollWidth).toBeLessThanOrEqual(320);
    });

    // Chrome draws no ellipsis while the box has focus, so a placeholder
    // that doesn't fit whole isn't shown then (qa113's finding 2).
    it.each([
      [100, false],
      [150, true],
      [200, true],
    ] as const)("focused and empty, at %i per cent text: the placeholder is hidden exactly when it doesn't fit whole", async (percent, hidden) => {
      const layout = await placeholderAt(theme, percent, true);
      expect([layout.dark, layout.focused]).toEqual([theme === "dark", true]);
      expect(layout.width > layout.room).toBe(hidden);
      expect(layout.color === TRANSPARENT).toBe(hidden);
      expect(layout.scrollWidth).toBeLessThanOrEqual(320);
    });
  });
});
