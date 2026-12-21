import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { INVALID_EMAIL_MESSAGE } from "@/lib/auth/sign-in-state";

import { signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Two fits on a 320px screen, measured in Chrome with the built app's styles
// (docs/DESIGN.md, "Text field" and the Search box's "Placeholder").
// - USE-164: the email error under the Text field, at 200% text, on sign-in
//   and on the create-account step, in light and dark: nothing scrolls
//   sideways, every line ends inside the column, and "name@example.com"
//   breaks only after its "@" or before a ".". At 100% text the address
//   stays whole.
// - USE-185: home's search placeholder shows whole at 100% text, and at 200%
//   it ends in an ellipsis.
// 200% text is the root at 200%, as the design's renders were made. The
// shared app draws sign-in and home; a second app has sign-ups open for the
// create-account step. Needs `pnpm build`, the local stack, and Google Chrome
// or Chromium (README, "Checks").

const SHARED = inject("builtApp");
const OPEN_SIGN_UPS = { SIGN_UPS: "open", TERMS_URL: "https://example.com/terms", PRIVACY_URL: "https://example.com/privacy", TERMS_VERSION: "2026-12-01" };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

let chrome: Chrome;
let open: BuiltApp;
let user: SessionUser;

beforeAll(async () => {
  open = await startBuiltApp(OPEN_SIGN_UPS);
  user = await signIn(await createUserWithData("field-fit"), { secure: true });
  await parkQueuedJobs(user);
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  open?.stop();
  if (user) await deleteUser(user);
});

/** A tab the size of a 320px phone, in `theme`. */
async function phone(theme: Theme): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  return tab;
}

/** The root text at `percent`, once the app's fonts have loaded. */
async function textAt(tab: ChromeTab, percent: 100 | 200) {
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
};

// The email error's lines, from the top of each character's box: their text,
// where each ends (spaces left out, as they hang past the edge), and the two
// characters on each side of every break inside "name@example.com".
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
  const at = text.indexOf("name@example.com");
  const breaksInAddress = lines.slice(1).map((line) => line.start).filter((start) => start > at && start < at + "name@example.com".length).map((start) => text.slice(start - 1, start + 1));
  return {
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    rootFont: getComputedStyle(document.documentElement).fontSize,
    scrollWidth: document.documentElement.scrollWidth,
    text,
    contentRight: main.getBoundingClientRect().right - parseFloat(getComputedStyle(main).paddingRight),
    lines: lines.map(({ text, right }) => ({ text, right })),
    breaksInAddress,
  };
})()`;

/** Types "name@" in the email field and presses "Send code", then reads the error's layout. */
async function emailError(tab: ChromeTab, url: string, percent: 100 | 200): Promise<ErrorLayout> {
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
      // The address is wider than the line, so it breaks, and only where the design allows.
      expect(layout.breaksInAddress.length).toBeGreaterThan(0);
      for (const pair of layout.breaksInAddress) expect(pair[0] === "@" || pair[1] === ".", `a break between "${pair[0]}" and "${pair[1]}"`).toBe(true);
    });
  });

  it("at 100% text: the address stays whole", async () => {
    const layout = await emailError(await phone("light"), `${SHARED}/sign-in`, 100);
    expect(layout.rootFont).toBe("16px");
    expect(layout.text).toBe(INVALID_EMAIL_MESSAGE);
    expect(layout.breaksInAddress).toEqual([]);
    expect(layout.scrollWidth).toBeLessThanOrEqual(320);
  });
});

type PlaceholderLayout = { dark: boolean; placeholderFont: string; typedFont: string; width: number; room: number; textOverflow: string; scrollWidth: number };

// The placeholder's width in its own font, against the room for text inside the box.
const PLACEHOLDER_LAYOUT = `(() => {
  const box = document.getElementById("search-box");
  const field = getComputedStyle(box);
  const placeholder = getComputedStyle(box, "::placeholder");
  const context = document.createElement("canvas").getContext("2d");
  context.font = [placeholder.fontStyle, placeholder.fontWeight, placeholder.fontSize, placeholder.fontFamily].join(" ");
  return {
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    placeholderFont: placeholder.fontSize,
    typedFont: field.fontSize,
    width: context.measureText(box.placeholder).width,
    // From the border box: Chrome gives an input's clientWidth without its padding.
    room: box.getBoundingClientRect().width - parseFloat(field.borderLeftWidth) - parseFloat(field.borderRightWidth) - parseFloat(field.paddingLeft) - parseFloat(field.paddingRight),
    textOverflow: field.textOverflow,
    scrollWidth: document.documentElement.scrollWidth,
  };
})()`;

describe("home's search placeholder at 320px (USE-185)", () => {
  async function placeholderAt(theme: Theme, percent: 100 | 200): Promise<PlaceholderLayout> {
    const tab = await phone(theme);
    await tab.setCookies(SHARED, user.jar);
    await tab.open(`${SHARED}/`, { until: `!!document.getElementById("search-box")` });
    await textAt(tab, percent);
    return (await tab.run(PLACEHOLDER_LAYOUT)) as PlaceholderLayout;
  }

  it.each(THEMES)("at the default text size, in %s: shows whole, a size below the typed text", async (theme) => {
    const layout = await placeholderAt(theme, 100);
    expect([layout.dark, layout.placeholderFont, layout.typedFont]).toEqual([theme === "dark", "15px", "16px"]);
    expect(layout.width).toBeLessThanOrEqual(layout.room);
    expect(layout.scrollWidth).toBeLessThanOrEqual(320);
  });

  it.each(THEMES)("at twice the text size, in %s: ends in an ellipsis, and nothing scrolls sideways", async (theme) => {
    const layout = await placeholderAt(theme, 200);
    expect([layout.dark, layout.placeholderFont, layout.typedFont]).toEqual([theme === "dark", "30px", "32px"]);
    // Too wide for the box, so the ellipsis is what shows its end.
    expect(layout.width).toBeGreaterThan(layout.room);
    expect(layout.textOverflow).toBe("ellipsis");
    expect(layout.scrollWidth).toBeLessThanOrEqual(320);
  });
});
