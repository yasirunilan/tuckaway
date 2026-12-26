import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, sealedItem } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The item page's first frame across accounts (USE-313, decision 236; threat
// 53), in Chrome with the built app, on a 320px phone with touch:
// - the empty frame that a touch asks for holds no account's id or email and
//   no item's id or words, is the same bytes for two accounts, and is
//   `private, no-store`;
// - after a sign-out and another account's sign-in in the same tab, no
//   heading of the first account's is ever drawn;
// - a tap in a tab still showing one account's rows, after another account
//   signed in from a second tab, may draw the row's heading it showed a moment
//   before, and the answer takes it away.
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

const ROW_COUNT = 4;
const A_TITLE = (n: number) => `Alpha made-up heading ${n}`;
const B_TITLE = (n: number) => `Bravo made-up heading ${n}`;
const A_NOTE = "Alpha's own private note words";
const B_NOTE = "Bravo's own private note words";

let app: BuiltApp;
let chrome: Chrome;
let alice: SessionUser;
let bob: SessionUser;
const ids: string[] = [];
const emails: string[] = [];

async function titledNotes(owner: { id: string }, title: (n: number) => string, note: string) {
  for (let n = 1; n <= ROW_COUNT; n++) {
    const item = await sealedItem({ user_id: owner.id, kind: "note", user_note: `${note} ${n}`, status: "ready", skip_ai: false, created_at: new Date(Date.parse("2026-12-05T12:00:00Z") - n * 1000).toISOString() });
    const saved = await admin.from("items").insert(item);
    if (saved.error) throw new Error(`note ${n}: ${saved.error.message}`);
    // An AI title on an analysed item: only `correct_item` may write the owner's title.
    const titled = await admin.from("item_content").insert(await sealedContent({ user_id: owner.id, item_id: item.id, title: title(n) }));
    if (titled.error) throw new Error(`title ${n}: ${titled.error.message}`);
    ids.push(item.id);
  }
  // The insert makes an analysed item wait, whatever it names: the client
  // never chooses the status. Finished here, as the worker would finish them,
  // so home has no waiting row to ask about (USE-336).
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", owner.id);
  if (ready.error) throw new Error(`ready: ${ready.error.message}`);
}

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const a = await createUserWithData("frame-cross-a");
  const b = await createUserWithData("frame-cross-b");
  for (const account of [a, b]) {
    const { error } = await admin.from("items").delete().eq("user_id", account.id);
    if (error) throw new Error(`empty the library: ${error.message}`);
    const found = await admin.auth.admin.getUserById(account.id);
    if (!found.data.user?.email) throw new Error("the test account has no email");
    emails.push(found.data.user.email);
    ids.push(account.id);
  }
  await titledNotes(a, A_TITLE, A_NOTE);
  await titledNotes(b, B_TITLE, B_NOTE);
  await parkQueuedJobs(a, b);
  alice = await signIn(a, { secure: true });
  bob = await signIn(b, { secure: true });
}, 180_000);

afterAll(async () => {
  app?.stop();
  for (const account of [alice, bob]) if (account) await deleteUser(account);
});

// A Chrome for each case: with the display asleep, headless Chrome stops
// drawing frames, and answering touch input, about a minute after it starts.
beforeEach(async () => {
  chrome = await launchChrome();
});

afterEach(async () => {
  await chrome?.close();
});

const ROWS = `[...document.querySelectorAll('main li a[href^="/items/"]')].filter((a) => a.checkVisibility())`;

// The router's requests for an item's address, in the page's own fetch, with
// each answer to an ask at a touch; the answer to the tap held while asked.
const WATCH = `(() => {
  const frame = { asks: [], answers: [], held: [], headings: [] };
  window.__frame = frame;
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    const headers = new Headers(init && init.headers);
    if (!url.pathname.startsWith("/items/") || headers.get("rsc") !== "1") return original(input, init);
    const ask = headers.get("next-router-prefetch") === "1";
    const segment = headers.get("next-router-segment-prefetch");
    const send = () =>
      original(input, init).then((response) => {
        if (ask) response.clone().text().then((text) => frame.answers.push({ segment, status: response.status, cacheControl: response.headers.get("cache-control"), text }));
        return response;
      });
    if (ask) frame.asks.push(segment);
    return !ask && window.__holdAnswer ? new Promise((done) => frame.held.push(() => done(send()))) : send();
  };
  new MutationObserver(() => {
    // Home's own heading, hidden from view, is not the item page's.
    const h1 = [...document.querySelectorAll("main h1:not([data-home-heading])")].find((h) => h.checkVisibility());
    if (h1 && frame.headings[frame.headings.length - 1] !== h1.textContent) frame.headings.push(h1.textContent);
  }).observe(document, { subtree: true, childList: true, characterData: true });
  return true;
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function phone(tab: ChromeTab) {
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
}

/** Home in `tab`, signed in as whoever its cookies say, with the router watched. */
async function openHome(tab: ChromeTab) {
  await tab.open(`${app.base}/`, { until: `${ROWS}.length >= ${ROW_COUNT}` });
  await tab.run(WATCH);
}

async function phoneHome(who: SessionUser): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await phone(tab);
  await tab.setCookies(app.base, who.jar);
  await openHome(tab);
  return tab;
}

/** The session cookies of `from` taken away, as a sign-out does, and those of `to` put in, as a sign-in does. */
async function switchSession(tab: ChromeTab, from: SessionUser, to: SessionUser) {
  for (const name of from.jar.keys()) await tab.send("Network.deleteCookies", { name, url: `${app.base}/` });
  await tab.setCookies(app.base, to.jar);
}

async function rowTitled(tab: ChromeTab, title: string): Promise<string> {
  const href = await tab.run(`${ROWS}.find((a) => a.textContent.includes(${JSON.stringify(title)}))?.getAttribute("href") ?? null`);
  expect(href).toMatch(/^\/items\/[0-9a-f-]{36}$/);
  return String(href);
}

async function touch(tab: ChromeTab, href: string, tap: boolean) {
  const { x, y } = (await tab.run(`(() => {
    const link = ${ROWS}.find((a) => a.getAttribute("href") === ${JSON.stringify(href)});
    link.scrollIntoView({ block: "center", behavior: "instant" });
    const box = link.getBoundingClientRect();
    return { x: Math.round(box.left + Math.min(box.width / 2, 120)), y: Math.round(box.top + box.height / 2) };
  })()`)) as { x: number; y: number };
  await tab.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  if (!tap) {
    for (let step = 1; step <= 6; step++) {
      await tab.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 25 }] });
      await sleep(16);
    }
  }
  await tab.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

type Answer = { segment: string | null; status: number; cacheControl: string | null; text: string };

async function frameAnswers(tab: ChromeTab): Promise<Answer[]> {
  await tab.waitFor(`window.__frame.asks.length > 0 && window.__frame.answers.length === window.__frame.asks.length`, "the empty frame's answers");
  await sleep(300);
  const answers = (await tab.run(`window.__frame.answers`)) as Answer[];
  return [...answers].sort((x, y) => String(x.segment).localeCompare(String(y.segment)));
}

const visibleText = (tab: ChromeTab) => tab.run(`document.body.innerText`) as Promise<string>;

it("is an empty frame that holds nothing of either account, the same bytes for both, and is not kept by any cache", async () => {
  const aTab = await phoneHome(alice);
  await touch(aTab, await rowTitled(aTab, A_TITLE(1)), false);
  const aAnswers = await frameAnswers(aTab);
  const bTab = await phoneHome(bob);
  await touch(bTab, await rowTitled(bTab, B_TITLE(2)), false);
  const bAnswers = await frameAnswers(bTab);

  expect(aAnswers).toHaveLength(2);
  expect(bAnswers.map((answer) => answer.segment)).toEqual(aAnswers.map((answer) => answer.segment));
  for (const [n, answer] of aAnswers.entries()) {
    expect(answer.status).toBe(200);
    expect(answer.cacheControl).toBe("private, no-store");
    expect(bAnswers[n].cacheControl).toBe("private, no-store");
    expect(bAnswers[n].text).toBe(answer.text);
  }
  const held = [...aAnswers, ...bAnswers].map((answer) => answer.text).join("\n");
  for (const secret of [...ids, ...emails, "Alpha", "Bravo", "private note words"]) expect(held).not.toContain(secret);
});

it("never draws the earlier account's heading after a sign-out and another account's sign-in in the same tab", async () => {
  const tab = await phoneHome(alice);
  const href = await rowTitled(tab, A_TITLE(3));
  await touch(tab, href, false);
  await touch(tab, href, true);
  await tab.waitFor(`location.pathname === ${JSON.stringify(href)} && [...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility())`, "Alice's item page");
  expect(await tab.run(`window.__frame.headings`)).toEqual([`Note: ${A_TITLE(3)}`]);

  await switchSession(tab, alice, bob);
  await openHome(tab);
  const bobs = await rowTitled(tab, B_TITLE(3));
  await touch(tab, bobs, false);
  await tab.run(`(window.__holdAnswer = true, true)`);
  await touch(tab, bobs, true);
  await tab.waitFor(`window.__frame.headings.length > 0`, "Bob's first frame");
  await tab.run(`(window.__holdAnswer = false, window.__frame.held.splice(0).forEach((go) => go()), true)`);
  await tab.waitFor(`[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.getAttribute("tabindex") === "-1")`, "Bob's item page");
  expect(await tab.run(`window.__frame.headings`)).toEqual([`Note: ${B_TITLE(3)}`]);
  expect(await visibleText(tab)).not.toContain("Alpha");
});

it("takes the row's heading away with the answer when another account signed in from a second tab before the tap", async () => {
  const tab = await phoneHome(alice);
  const href = await rowTitled(tab, A_TITLE(4));
  await touch(tab, href, false);
  await frameAnswers(tab);
  // Bob signs in from another tab of the same browser: the browser's one cookie
  // jar changes and this page is told nothing. The jar is changed through this
  // tab's connection, because a second tab would send this one to the back,
  // and its return to the front runs the session check, which is another case.
  await switchSession(tab, alice, bob);
  await touch(tab, href, true);
  // The heading Alice's row showed a moment before may be drawn (threat 53, "Not covered (a)"); the answer takes it away.
  await tab.waitFor(`!document.body.innerText.includes(${JSON.stringify(A_TITLE(4))}) && [...document.querySelectorAll("main h1")].some((h) => h.checkVisibility() && h.textContent === "Page not found")`, "the answer for Bob's session");
  await sleep(1000);
  const shown = await visibleText(tab);
  expect(shown).not.toContain("Alpha");
  expect(shown).not.toContain(A_NOTE);
  expect(shown).not.toContain("Bravo");
});
