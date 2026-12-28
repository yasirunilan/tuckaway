import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { createAccount, deleteAccount, keyOf, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The share page's status line (USE-325; docs/DESIGN.md, A5, "Share page"),
// in Chrome with the built app's styles, on a 320px phone, in light and dark,
// at 100% and 200% text:
// - it is 40px tall in every state, with a 40px box for its icon, so the
//   heading is in the same place while saving, saved, not saved and asked;
// - for a note and a link saved without a wait, what was shared is where the
//   saved row will be;
// - once saved, the box is a circle in `accent-tint` with a 24px check in
//   `accent`, at least 3 to 1, and "Saved" keeps the text's colour;
// - nothing scrolls sideways or is cut off;
// - the new line fades in over 100ms, its circle with it, already in its
//   place, and shows at once with "Remove animations" on.
//
// Each is shared inside the installed app's window, as in share-gate. The
// page's save is held in the page until the test lets it go to the app, or
// answers it itself as a failure. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

type Theme = "light" | "dark";
const COLORS = {
  light: { tint: "rgb(228, 238, 233)", accent: "rgb(47, 93, 80)" },
  dark: { tint: "rgb(36, 53, 47)", accent: "rgb(143, 199, 180)" },
} as const;

/** Added before the page's own scripts: a save waits in `heldSaves` until the test answers it. */
const HOLD_SAVES = `(() => {
  const own = window.fetch.bind(window);
  window.heldSaves = [];
  window.fetch = (input, init) => {
    const address = new URL(typeof input === "string" ? input : (input.url ?? input), location.href);
    if (address.pathname !== "/api/capture" || init?.method !== "POST") return own(input, init);
    return new Promise((resolve) => window.heldSaves.push((reply) => resolve(reply ?? own(input, init))));
  };
})();`;

const HEADING = `document.querySelector("h1")?.textContent ?? ""`;
const LINE = `document.querySelector("h1").previousElementSibling`;

type Box = { top: number; height: number; width: number };
type Drawn = {
  words: string;
  line: Box;
  icon: Box;
  /** The icon's own size, as laid out: the spinner's box on screen grows as it turns. */
  mark: { width: string; height: string };
  heading: Box;
  /** The top of what comes after the heading: what was shared, or the saved row. */
  shared: number | null;
  lines: number;
  round: boolean;
  fill: string;
  stroke: string;
  wordColor: string;
  headingColor: string;
  /** How far the page can scroll sideways, and which of its texts are wider than their box. */
  sideways: number;
  cut: string[];
};

const MEASURE = `(() => {
  const box = (element) => { const { top, height, width } = element.getBoundingClientRect(); return { top: top + scrollY, height, width }; };
  const heading = document.querySelector("h1");
  const line = ${LINE};
  const [icon, words] = line.children;
  const mark = [...icon.querySelectorAll("svg")].find((one) => one.checkVisibility());
  const shared = document.querySelector('[aria-labelledby="shared-label"], main ul');
  return {
    words: words.textContent,
    line: box(line), icon: box(icon), mark: { width: getComputedStyle(mark).width, height: getComputedStyle(mark).height }, heading: box(heading),
    shared: shared && box(shared).top,
    lines: Math.round(words.getBoundingClientRect().height / parseFloat(getComputedStyle(words).lineHeight)),
    round: parseFloat(getComputedStyle(icon).borderTopLeftRadius) >= 20,
    fill: getComputedStyle(icon).backgroundColor,
    stroke: getComputedStyle(mark).color,
    wordColor: getComputedStyle(words).color,
    headingColor: getComputedStyle(heading).color,
    sideways: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
    cut: [...document.querySelectorAll("main h1, main p, main a, main button")].filter((one) => !one.classList.contains("sr-only") && one.checkVisibility() && one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== "inline").map((one) => one.textContent),
  };
})()`;

/** WCAG's contrast of two colours, each as `rgb(r, g, b)`. */
function contrast(one: string, other: string): number {
  const light = (color: string) => {
    const [r, g, b] = color.match(/\d+/g)!.map((part) => {
      const value = Number(part) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [high, low] = [light(one), light(other)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

let app: BuiltApp;
let accountId: string | undefined;
let user: SessionUser;
let chrome: Chrome;

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  const id = (accountId = await createAccount(`share-saved-check-${randomUUID()}@example.com`));
  await keyOf(id);
  // "Don't analyze" by default, so a save queues no job.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, true)`;
  user = await signIn({ id } as TestUser, { secure: true });
  chrome = await launchChrome();
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (accountId) await deleteAccount(accountId);
  await sql.end();
});

const NOTE = "A made-up note, shared to see its status line";
const LINK = "https://share-saved-check.invalid/a-made-up-page";

/** The installed app's window on a 320px phone, showing the share page with the save of `text` held. */
async function sharing(theme: Theme, text = NOTE, reduced = false): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.actAsAndroidApp();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" },
    ],
  });
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: HOLD_SAVES });
  await tab.setCookies(app.base, user.jar);
  await tab.open(`${app.base}/`);
  await tab.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
  // Chrome's share sheet posts to the share target from the app's own window; a form on the app's page does the same.
  await tab.run(`(() => {
    const form = document.createElement("form");
    form.method = "post";
    form.enctype = "multipart/form-data";
    form.action = "/share-target";
    const field = document.createElement("input");
    field.type = "hidden";
    field.name = "text";
    field.value = ${JSON.stringify(text)};
    form.append(field);
    document.body.append(form);
    form.submit();
  })()`);
  await saving(tab);
  return tab;
}

const saving = (tab: ChromeTab) => tab.waitFor(`location.pathname === "/share" && (${HEADING}) === "Saving to Tuckaway" && window.heldSaves?.length === 1`, "The save was not on its way");
const headed = (tab: ChromeTab, heading: string) => tab.waitFor(`(${HEADING}) === ${JSON.stringify(heading)}`, `The page never said "${heading}"`);
/** Lets the held save go to the app. */
const letGo = (tab: ChromeTab) => tab.run(`(window.heldSaves.shift()(), true)`);
/** Answers the held save in the page, without sending it. */
const refuse = (tab: ChromeTab, status: number, body: object) => tab.run(`(window.heldSaves.shift()(Response.json(${JSON.stringify(body)}, { status: ${status} })), true)`);
const press = (tab: ChromeTab, name: string) => tab.run(`([...document.querySelectorAll("main button")].find((button) => button.textContent.trim() === ${JSON.stringify(name)}).click(), true)`);

/** The page as drawn, at 100% and at 200% text. */
async function measured(tab: ChromeTab): Promise<Record<"100%" | "200%", Drawn>> {
  const at = async (percent: string) => {
    await tab.run(`(document.documentElement.style.fontSize = ${JSON.stringify(percent)}, document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => done(true)))))`);
    return (await tab.run(MEASURE)) as Drawn;
  };
  const drawn = { "200%": await at("200%"), "100%": await at("100%") };
  return drawn;
}

describe.each([
  ["light", "a note", NOTE],
  ["dark", "a link", LINK],
] as const)("the share page's status line at 320px, in %s, for %s", (theme, _what, text) => {
  it("has one height in every state, so the heading never moves, and shows a check in a circle once saved", async () => {
    const tab = await sharing(theme, text);
    const states: Record<string, Record<"100%" | "200%", Drawn>> = {};
    states["Saving…"] = await measured(tab);

    // After a reload the page asks first.
    await tab.run(`(location.reload(), true)`);
    await headed(tab, "Save this to Tuckaway?");
    states["Not saved yet"] = await measured(tab);
    await press(tab, "Save");
    await saving(tab);

    await refuse(tab, 500, {});
    await headed(tab, "This wasn't saved");
    states["Not saved"] = await measured(tab);
    await press(tab, "Try again");
    await saving(tab);

    await letGo(tab);
    await headed(tab, "Saved to Tuckaway");
    states.Saved = await measured(tab);

    for (const percent of ["100%", "200%"] as const) {
      const first = states["Saving…"][percent];
      for (const [words, at] of Object.entries(states)) {
        const drawn = at[percent];
        const where = `${words}, ${percent}`;
        expect(drawn.words, where).toBe(words);
        expect(drawn.lines, where).toBe(1);
        expect(drawn.line.height, where).toBeCloseTo(40, 1);
        expect([drawn.icon.width, drawn.icon.height], where).toEqual([40, 40]);
        expect(drawn.line.top, where).toBeCloseTo(first.line.top, 1);
        expect(drawn.heading.top, where).toBeCloseTo(first.heading.top, 1);
        expect(drawn.sideways, where).toBe(0);
        expect(drawn.cut, where).toEqual([]);
        // Only "Saved" has the circle; every other icon keeps its size.
        const saved = words === "Saved";
        expect(drawn.fill, where).toBe(saved ? COLORS[theme].tint : "rgba(0, 0, 0, 0)");
        expect(drawn.round, where).toBe(saved);
        expect([drawn.mark.width, drawn.mark.height], where).toEqual(saved ? ["24px", "24px"] : ["20px", "20px"]);
      }
      const saved = states.Saved[percent];
      expect(saved.stroke).toBe(COLORS[theme].accent);
      expect(contrast(saved.stroke, saved.fill)).toBeGreaterThanOrEqual(3);
      expect(saved.wordColor).toBe(saved.headingColor);
      // The saved row starts where what was shared did.
      expect(first.shared).not.toBeNull();
      expect(saved.shared).toBeCloseTo(first.shared!, 1);
    }
  }, 120_000);
});

describe("the line as a share is saved", () => {
  const FADES = `${LINE}.getAnimations({ subtree: true }).map((one) => { const { duration, easing } = one.effect.getTiming(); return { on: one.effect.target === ${LINE} ? "the line" : one.effect.target.tagName, duration, easing, frames: one.effect.getKeyframes().map((frame) => frame.opacity) }; })`;

  it("fades in over 100ms with its circle, already in its place", async () => {
    const tab = await sharing("light");
    const before = (await tab.run(MEASURE)) as Drawn;
    // The "Saving…" line fades in the same way: slowed down while it still runs, its fade would be taken for the "Saved" line's.
    await tab.waitFor(`${LINE}.getAnimations().length === 0`, 'The "Saving…" line never finished fading in');
    // At a hundredth of its speed, so it is read while it is under way.
    await tab.send("Animation.enable");
    await tab.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
    await letGo(tab);
    await headed(tab, "Saved to Tuckaway");
    expect(await tab.run(FADES)).toEqual([{ on: "the line", duration: 100, easing: "cubic-bezier(0.2, 0, 0, 1)", frames: ["0"] }]);
    const during = (await tab.run(MEASURE)) as Drawn;
    expect(during.words).toBe("Saved");
    expect(during.fill).toBe(COLORS.light.tint);
    expect(during.line).toEqual(before.line);
    expect(during.heading.top).toBe(before.heading.top);
  }, 60_000);

  it('shows at once with "Remove animations" on', async () => {
    const tab = await sharing("light", NOTE, true);
    await tab.send("Animation.enable");
    await tab.send("Animation.setPlaybackRate", { playbackRate: 0.01 });
    await letGo(tab);
    await headed(tab, "Saved to Tuckaway");
    expect(await tab.run(FADES)).toEqual([]);
  }, 60_000);
});
