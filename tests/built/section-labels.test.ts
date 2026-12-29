import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";

import { clientWithJar, signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, PNG, sealedContent, sealedItem, type TestUser } from "../db/helpers";
import { totp } from "../db/totp";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Section labels in sentence case, and larger titles and headings (USE-314;
// docs/DESIGN.md, A2's type and A3's "Labels" and "Settings section
// headings"), on the built app. In Chrome at 320px wide, in light and dark,
// at 100% and 200% text:
// - each label shows the words it has, not capitals, at 14px and weight 500,
//   at least 4.5 to 1 against the page, with what it heads 8px below;
// - a label that is a heading is one, and a screen reader is told its words;
// - item titles are 18px on home and in search, and 24px on their own page,
//   where a long one wraps whole;
// - Settings' section headings are 20px and serif, 24px under a hairline that
//   only the first goes without;
// - no page scrolls sideways, and no label, heading or title is cut off.
// 200% text is the root at 200%. Needs `pnpm build`, the local stack, and
// Google Chrome or Chromium (README, "Checks").

const local = inject("supabase");
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const SIZES = [100, 200] as const;
const WIDTH = 320;
// Longer than two lines, with a word wider than the screen at 200% text.
const LONG_TITLE = "A made-up page about keeping sourdough alive through a long winter, and hydrationpercentagesexplained";

let app: BuiltApp;
let chrome: Chrome;
let owner: TestUser;
let user: SessionUser;
let halfway: TestUser;
let emailCodeOnly: SessionUser;
let link: string;

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so that the item sealed here opens there with its title, summary, tags and text.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  owner = await createUserWithData("section-labels");
  const item = await sealedItem({ user_id: owner.id, kind: "link", source_url: "https://example.com/made-up", user_note: "A made-up note" });
  link = item.id;
  const saved = await admin.from("items").insert(item);
  if (saved.error) throw new Error(`the link: ${saved.error.message}`);
  const content = await admin
    .from("item_content")
    .insert(await sealedContent({ user_id: owner.id, item_id: link, title: LONG_TITLE, summary: "A made-up summary.", tags: ["bread", "winter"], extracted_text: "A made-up first paragraph." }));
  if (content.error) throw new Error(`its content: ${content.error.message}`);
  await parkQueuedJobs(owner);
  const ready = await admin.from("items").update({ status: "ready" }).eq("id", link);
  if (ready.error) throw new Error(`its status: ${ready.error.message}`);
  user = await signIn(owner, { secure: true });

  // Someone with the authenticator app on, who has given only the code from their email: the app-code step.
  halfway = await createUserWithData("section-labels-halfway");
  await parkQueuedJobs(halfway);
  const complete = await signIn(halfway, { secure: true });
  const service = clientWithJar(complete.jar, complete.cookieOptions);
  const enrolled = await service.auth.mfa.enroll({ factorType: "totp" });
  if (enrolled.error) throw new Error(`enrol: ${enrolled.error.message}`);
  const verified = await service.auth.mfa.challengeAndVerify({ factorId: enrolled.data.id, code: totp(enrolled.data.totp.secret) });
  if (verified.error) throw new Error(`verify: ${verified.error.message}`);
  emailCodeOnly = await signIn(halfway, { secure: true });
}, 90_000);

// A Chrome of its own for each case: with the Mac's display asleep, headless
// Chrome stops drawing about a minute into its life.
beforeEach(async () => {
  chrome = await launchChrome();
}, 60_000);

afterEach(async () => {
  await chrome?.close();
});

afterAll(async () => {
  app?.stop();
  if (owner) await deleteUser(owner);
  if (halfway) await deleteUser(halfway);
});

/** A 320px phone on `path`, once `until` holds. */
async function phone(path: string, until: string, who: SessionUser = user): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.emulate({ touch: true, reducedMotion: true });
  await tab.setCookies(app.base, who.jar);
  await tab.open(`${app.base}${path}`, { until });
  return tab;
}

type Drawn = {
  /** As a reader sees it: `innerText` follows `text-transform`. */
  shown: string;
  tag: string;
  size: number;
  weight: string;
  spacing: string;
  font: string;
  colour: string;
  page: string;
  /** Whether every line of it is inside the window, and nothing of it is hidden by its own box. */
  whole: boolean;
  /** From the bottom of its words' box to the top of what follows it. */
  below: number | null;
};

/** The visible element whose own words are `words`, as drawn. */
const drawnAs = (words: string) => `(() => {
  const element = [...document.querySelectorAll("main h1, main h2, main p")].find((one) => one.textContent.trim() === ${JSON.stringify(words)} && one.checkVisibility() && one.getBoundingClientRect().width > 1);
  if (!element) return null;
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(element);
  let after = element;
  while (after && !after.nextElementSibling && after.tagName !== "MAIN") after = after.parentElement;
  const next = after?.nextElementSibling?.getBoundingClientRect();
  return {
    shown: element.innerText.trim(),
    tag: element.tagName.toLowerCase(),
    size: parseFloat(style.fontSize),
    weight: style.fontWeight,
    spacing: style.letterSpacing,
    font: style.fontFamily,
    colour: style.color,
    page: getComputedStyle(document.body).backgroundColor,
    whole: [...range.getClientRects()].every((r) => r.left >= -0.5 && r.right <= innerWidth + 0.5) && element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 2,
    below: next ? next.top - (box.bottom - parseFloat(style.paddingBottom)) : null,
  };
})()`;

/** WCAG's contrast between two `rgb()` colours. */
function contrast(a: string, b: string): number {
  const light = (colour: string) => {
    const [r, g, bl] = colour.match(/[\d.]+/g)!.map((value) => Number(value) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** Runs `check` in both themes at both text sizes, and checks that the page never scrolls sideways. */
async function everyWay(tab: ChromeTab, check: (at: { theme: Theme; label: string; scale: number }) => Promise<void>) {
  for (const theme of THEMES) {
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    for (const percent of SIZES) {
      await tab.run(`(document.documentElement.style.fontSize = "${percent}%", document.fonts.ready.then(() => true))`);
      const label = `${theme}, ${percent}%`;
      await check({ theme, label, scale: percent / 100 });
      expect({ label, sideways: await tab.run("document.documentElement.scrollWidth") }).toEqual({ label, sideways: WIDTH });
    }
  }
}

/** Each of `labels`, its words and its tag, is drawn as a section label. */
async function labelsAre(tab: ChromeTab, labels: readonly (readonly [string, "h2" | "p"])[]) {
  await everyWay(tab, async ({ label, scale }) => {
    for (const [words, tag] of labels) {
      const drawn = (await tab.run(drawnAs(words))) as Drawn | null;
      expect({ label, words, drawn: drawn !== null }).toEqual({ label, words, drawn: true });
      const { shown, size, weight, spacing, whole } = drawn!;
      expect({ label, shown, tag: drawn!.tag, size, weight, spacing, whole }).toEqual({ label, shown: words, tag, size: 14 * scale, weight: "500", spacing: "normal", whole: true });
      expect(drawn!.font, words).toMatch(/geist/i);
      expect(contrast(drawn!.colour, drawn!.page), `${label}, ${words}`).toBeGreaterThanOrEqual(4.5);
      expect({ label, words, below: Math.round(drawn!.below!) }).toEqual({ label, words, below: 8 * scale });
    }
  });
  for (const [words, tag] of labels) {
    if (tag === "h2") expect(await tab.accessibleName(`[...document.querySelectorAll("main h2")].find((one) => one.textContent.trim() === ${JSON.stringify(words)})`)).toBe(words);
  }
}

const label = (words: string) => `[...document.querySelectorAll("main h2, main p")].some((one) => one.textContent.trim() === ${JSON.stringify(words)})`;

describe("section labels (USE-314)", () => {
  it("on home: Recent, over 18px titles", async () => {
    const tab = await phone("/", label("Recent"));
    await labelsAre(tab, [["Recent", "h2"]]);
    await everyWay(tab, async ({ label, scale }) => {
      const title = await tab.run(`(() => { const s = getComputedStyle([...document.querySelectorAll("main li p")].find((one) => one.textContent.includes("sourdough"))); return [parseFloat(s.fontSize), s.fontWeight, /newsreader/i.test(s.fontFamily)]; })()`);
      expect([label, title]).toEqual([label, [18 * scale, "500", true]]);
    });
  }, 60_000);

  it("in search: the count of matches", async () => {
    const tab = await phone("/", label("Recent"));
    // A built test has no AI to match by meaning, so search's answer is home's first page, as in press-shows.test.ts.
    await tab.run(`(() => {
      const real = window.fetch.bind(window);
      window.fetch = (input, init) => String(input) !== "/api/search" ? real(input, init) : real("/api/items", { headers: init?.headers })
        .then((response) => response.json())
        .then((page) => Response.json({ owner: page.owner, more: false, items: page.items.map((item) => ({ ...item, titleFrom: "note", match: { in: ["note"], meaning: false } })) }));
      document.querySelector('[role="search"] input').focus();
      return true;
    })()`);
    await tab.send("Input.insertText", { text: "made-up" });
    const count = `[...document.querySelectorAll("main h2")].map((h) => h.textContent.trim()).find((words) => /^\\d+ matches$/.test(words))`;
    await tab.waitFor(`${count} !== undefined`, "the search's answer");
    await labelsAre(tab, [[(await tab.run(count)) as string, "h2"]]);
  }, 60_000);

  it("on an item: Your note, Summary, Tags and Text from the page, under a 24px title that wraps whole", async () => {
    const tab = await phone(`/items/${link}`, label("Text from the page"));
    await labelsAre(tab, [["Your note", "h2"], ["Summary", "h2"], ["Tags", "h2"], ["Text from the page", "h2"]]);
    await everyWay(tab, async ({ label, scale }) => {
      const title = (await tab.run(drawnAs(`Link: ${LONG_TITLE}`))) as Drawn | null;
      expect({ label, tag: title?.tag, size: title?.size, weight: title?.weight, serif: /newsreader/i.test(title?.font ?? ""), whole: title?.whole }).toEqual({ label, tag: "h1", size: 24 * scale, weight: "500", serif: true, whole: true });
    });
  }, 60_000);

  it("on the share page: What was shared", async () => {
    // Any page of the app registers the worker that keeps a share, for the scope /share.
    const tab = await phone("/", label("Recent"));
    await tab.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
    await tab.run(`(() => {
      const form = document.createElement("form");
      form.method = "post";
      form.enctype = "multipart/form-data";
      form.action = "/share-target";
      const field = document.createElement("input");
      field.name = "text";
      field.value = "A made-up note from another app";
      form.append(field);
      document.body.append(form);
      form.submit();
      return true;
    })()`);
    await tab.waitFor(`location.pathname === "/share" && ${label("What was shared")}`, "The share page did not show the share");
    await labelsAre(tab, [["What was shared", "h2"]]);
  }, 60_000);

  it("on the import page: the failures, and Reading once images are saved", async () => {
    const tab = await phone("/import", `document.querySelector('input[type="file"]') !== null`);
    await tab.run(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(PNG.toString("base64"))}), (char) => char.charCodeAt(0));
      const files = new DataTransfer();
      files.items.add(new File([bytes], "made-up.png", { type: "image/png" }));
      // Listed as a failure only if its type is an image's: any other file is left out before the import starts.
      files.items.add(new File(["not an image"], "made-up-broken.png", { type: "image/png" }));
      const input = document.querySelector('input[type="file"]');
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`);
    const start = `[...document.querySelectorAll("main button")].find((one) => /^Import \\d+ image/.test(one.textContent.trim()))`;
    await tab.waitFor(`${start} !== undefined && !${start}.disabled`, "The import page did not offer to start");
    await tab.run(`(${start}.click(), true)`);
    await tab.waitFor(`${label("Reading")} && ${label("Can't be imported · 1")}`, "The import did not finish, or listed no failure");
    await labelsAre(tab, [["Can't be imported · 1", "h2"], ["Reading", "h2"]]);
  }, 60_000);

  it("on the export page: Your export", async () => {
    await labelsAre(await phone("/export", label("Your export")), [["Your export", "p"]]);
  }, 60_000);

  it("on the delete-account page: Keep a copy and What is deleted", async () => {
    await labelsAre(await phone("/delete-account", label("What is deleted")), [["Keep a copy", "p"], ["What is deleted", "p"]]);
  }, 60_000);
});

describe("Settings' section headings (USE-314)", () => {
  it("are 20px and serif, each but the first under a hairline of the window's width, with the design's spaces", async () => {
    const tab = await phone("/settings", `document.querySelector("#tokens-heading") !== null && document.querySelector('main [aria-busy="true"]') === null`);
    await everyWay(tab, async ({ label, scale }) => {
      const sections = (await tab.run(`(() => {
        const heading = getComputedStyle(document.querySelector("main h1")).color;
        return [...document.querySelectorAll("main section > h2")].map((h2, n, all) => {
          const style = getComputedStyle(h2);
          const section = h2.parentElement;
          const box = section.getBoundingClientRect();
          const line = parseFloat(getComputedStyle(section).borderTopWidth);
          const before = n === 0 ? document.querySelector("main h1") : all[n - 1].parentElement;
          return {
            words: h2.innerText.trim(),
            size: parseFloat(style.fontSize),
            weight: style.fontWeight,
            serif: /newsreader/i.test(style.fontFamily),
            foreground: style.color === heading,
            whole: h2.scrollWidth <= h2.clientWidth + 1 && h2.getBoundingClientRect().right <= innerWidth,
            line: [line, line ? box.left : null, line ? box.width : null],
            above: Math.round(box.top - before.getBoundingClientRect().bottom),
            under: Math.round(h2.getBoundingClientRect().top - box.top - line),
            content: Math.round(h2.nextElementSibling.getBoundingClientRect().top - h2.getBoundingClientRect().bottom),
          };
        });
      })()`)) as Record<string, unknown>[];
      const words = ["What's sent to an AI provider", "Save from other apps", "Import", "Export", "Limits", "Capture tokens", "Sign-in", "Account"];
      expect({ label, sections }).toEqual({
        label,
        sections: words.map((words, n) => ({
          words,
          size: 20 * scale,
          weight: "500",
          serif: true,
          foreground: true,
          whole: true,
          line: n === 0 ? [0, null, null] : [1, 0, WIDTH],
          above: (n === 0 ? 24 : 40) * scale,
          under: n === 0 ? 0 : 24 * scale,
          content: 16 * scale,
        })),
      });
    });
    for (const words of ["What's sent to an AI provider", "Capture tokens"]) expect(await tab.accessibleName(`[...document.querySelectorAll("main h2")].find((one) => one.textContent.trim() === ${JSON.stringify(words)})`)).toBe(words);
  }, 60_000);
});

describe("the authenticator app's sign-in step, whose heading has the longest word (USE-314)", () => {
  it("breaks the word at a syllable instead of scrolling sideways", async () => {
    const words = "Check your authenticator app";
    const tab = await phone("/sign-in/app-code", label(words).replaceAll("main h2, main p", "main h1"), emailCodeOnly);
    await everyWay(tab, async ({ label, scale }) => {
      const heading = (await tab.run(drawnAs(words))) as Drawn | null;
      expect({ label, size: heading?.size, whole: heading?.whole }).toEqual({ label, size: 24 * scale, whole: true });
    });
  }, 60_000);
});
