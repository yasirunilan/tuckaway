import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, sealedItem, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// The item page's waiting item changes by itself (USE-172's PR (b), the
// architect's refresh 2bc35931, section 7; docs/DESIGN.md, "Saving feels
// instant (USE-172)", section 5), in Chrome with the built app, on a 320px
// phone:
// - an item page left on screen turns into the finished item without a
//   reload, within 12 seconds of the worker finishing it, after asks about
//   that item alone and one read of it, and says "Ready";
// - while the tab is hidden it asks nothing, and shown again the page reads
//   the item itself and shows it finished;
// - an item page past its item's first 10 minutes, left by Back while the
//   item finishes and shown again by Forward, shows the finished item within
//   12 seconds, without a reload;
// - once the browser is signed in as B in A's own tab, with no signal to it,
//   A's next ask about its waiting item is refused with 409, the page shows
//   the out-of-date notice without a reload and asks no more, and nothing of
//   B's is drawn.
// The worker's part is played by the test: it writes the item's sealed title
// and summary and its state, as the worker writes them. No model is called.
// Each case has a Chrome of its own, so none runs near a minute in one
// (headless Chrome can stop drawing about then with the Mac's display
// asleep). Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

// Made-up words only.
const NOTE = "Made-up note the item page waits on";
const FINISHED = "Made-up title the worker wrote";
const SUMMARY = "Made-up summary the worker wrote.";
const B_NAME = "item-live-b";
// Line 2 as the architect's refresh words it: within 12 seconds of being processed.
const LINE_TWO_MS = 12_000;

let app: BuiltApp;
let madeA: TestUser;
let a: SessionUser;
let b: SessionUser;
let chrome: Chrome | undefined;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A note of A's that waits to be read, saved at `savedAt`, just now by default, with its job parked: this test plays the worker. */
async function waitingNote(savedAt = Date.now()): Promise<string> {
  const row = await sealedItem({ user_id: madeA.id, kind: "note", user_note: NOTE, created_at: new Date(savedAt).toISOString() });
  const { error } = await admin.from("items").insert(row);
  if (error) throw new Error(`note: ${error.message}`);
  await parkQueuedJobs(madeA);
  const saved = await admin.from("items").select("status").eq("id", row.id).single();
  if (saved.error) throw new Error(`saved: ${saved.error.message}`);
  expect(saved.data.status, "the note waits to be read").toBe("pending");
  return row.id;
}

/** The item finished as the worker finishes it: its title and summary, sealed with the account's key, then its state. */
async function finish(id: string) {
  const content = await admin.from("item_content").insert(await sealedContent({ item_id: id, user_id: madeA.id, title: FINISHED, summary: SUMMARY }));
  if (content.error) throw new Error(`content: ${content.error.message}`);
  const done = await admin.from("items").update({ status: "ready" }).eq("id", id);
  if (done.error) throw new Error(`ready: ${done.error.message}`);
}

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the words sealed here are drawn.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  madeA = await createUserWithData("item-live-a");
  const madeB = await createUserWithData(B_NAME);
  // Nothing of A's waits but the notes the cases save, so home asks about nothing else.
  const ready = await admin.from("items").update({ status: "ready" }).eq("user_id", madeA.id);
  if (ready.error) throw new Error(`ready: ${ready.error.message}`);
  await parkQueuedJobs(madeA);
  a = await signIn(madeA, { secure: true });
  b = await signIn(madeB, { secure: true });
}, 120_000);

afterEach(async () => {
  await chrome?.close();
  chrome = undefined;
});

afterAll(async () => {
  app?.stop();
  await deleteUser(a);
  await deleteUser(b);
});

/** The item page shown, as against one the router keeps hidden: its heading holds `text`. */
const shownHeading = (text: string) => `[...document.querySelectorAll("main article h1")].some((h) => h.checkVisibility() && h.textContent.includes(${JSON.stringify(text)}))`;
const checkNowShown = `[...document.querySelectorAll("button")].some((button) => button.checkVisibility() && button.textContent.trim() === "Check now")`;

/**
 * A's page for item `id` in a new Chrome, 320 by 640, with every status ask
 * recorded in `window.asks` and every read of the item in `window.reads`, as
 * each is sent. `from: "home"` opens home and taps the item's row, so the
 * router keeps home behind it for Back.
 */
async function itemPage(id: string, from: "address" | "home" = "address"): Promise<ChromeTab> {
  chrome = await launchChrome();
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.setCookies(app.base, a.jar);
  if (from === "home") {
    const row = `document.querySelector('main li a[href="/items/${id}"]')`;
    await tab.open(`${app.base}/`, { until: `!!${row}` });
    await tab.run(`(${row}.click(), true)`);
    await tab.waitFor(`location.pathname === "/items/${id}" && ${checkNowShown}`, "the item page");
  } else {
    await tab.open(`${app.base}/items/${id}`, { until: checkNowShown });
  }
  await tab.run(`(() => {
    // Gone if the document is loaded again.
    window.sameDocument = true;
    window.asks = [];
    window.reads = [];
    window.said = [];
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const address = new URL(String(input), location.href);
      if (address.pathname === "/api/items/status") {
        const ask = { at: Date.now(), ids: address.searchParams.getAll("id"), account: new Headers(init?.headers).get("x-tuckaway-account"), status: null };
        window.asks.push(ask);
        return real(input, init).then((reply) => ((ask.status = reply.status), reply));
      }
      if (address.pathname === "/api/items/${id}") window.reads.push({ at: Date.now() });
      return real(input, init);
    };
    // What the page's status region says, as it says it.
    const region = [...document.querySelectorAll('article > p[role="status"]')].find((p) => p.closest("article").checkVisibility());
    new MutationObserver(() => region.textContent && window.said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
    return true;
  })()`);
  return tab;
}

type Ask = { at: number; ids: string[]; account: string | null; status: number | null };
const asks = (tab: ChromeTab) => tab.run(`window.asks`) as Promise<Ask[]>;
const heading = (tab: ChromeTab) => tab.run(`document.querySelector("h1")?.textContent ?? ""`) as Promise<string>;

describe("an item page left on screen while its item waits", () => {
  it("turns into the finished item without a reload within 12 seconds of the worker finishing it, after asks about it alone and one read", async () => {
    const id = await waitingNote();
    const tab = await itemPage(id);
    await wait(3_000);
    await finish(id);
    const finishedAt = Date.now();
    await tab.waitFor(shownHeading(FINISHED), "the page turned ready");
    const turnedIn = Date.now() - finishedAt;
    expect(turnedIn, `the page turned ${turnedIn} ms after the worker finished`).toBeLessThanOrEqual(LINE_TWO_MS);
    expect(await tab.run(`document.body.innerText.includes(${JSON.stringify(SUMMARY)})`)).toBe(true);
    const sent = await asks(tab);
    expect(sent.length).toBeGreaterThanOrEqual(1);
    for (const ask of sent) expect(ask).toMatchObject({ ids: [id], account: a.id, status: 200 });
    expect(await tab.run(`window.reads.length`), "one read of the item, after the answer that found it finished").toBe(1);
    expect(await tab.run(`window.said`)).toEqual(["Ready"]);
    expect(await tab.run(checkNowShown)).toBe(false);
    expect(await tab.run(`location.pathname`)).toBe(`/items/${id}`);
    expect(await tab.run(`window.sameDocument === true`), "no reload").toBe(true);
  }, 60_000);

  it("asks nothing while the tab is hidden, and shown again reads the item itself and shows it finished", async () => {
    const id = await waitingNote();
    const tab = await itemPage(id);
    // Another tab of the same window in front hides this one (a tab of another window would not).
    const front = await tab.besideIt();
    await front.bringToFront();
    await tab.waitFor(`document.visibilityState === "hidden"`, "the item page hidden");
    const hiddenAt = Date.now();
    await finish(id);
    await wait(15_000);
    expect((await asks(tab)).filter((ask) => ask.at >= hiddenAt), "asks while hidden").toEqual([]);
    expect(await heading(tab)).not.toContain(FINISHED);

    const shownAt = Date.now();
    await tab.bringToFront();
    await tab.waitFor(shownHeading(FINISHED), "the page turned once shown");
    expect(Date.now() - shownAt, "shown at once").toBeLessThan(3_000);
    expect((await asks(tab)).filter((ask) => ask.at >= hiddenAt), "the page's own read showed it").toEqual([]);
    expect(await tab.run(`window.reads.length`)).toBe(1);
    expect(await tab.run(`window.sameDocument === true`), "no reload").toBe(true);
  }, 60_000);
});

describe("an item page shown again by the router", () => {
  it("past its item's first 10 minutes, left by Back while the item finishes and shown again by Forward, shows the finished item within 12 seconds, without a reload", async () => {
    // Saved an hour ago: the page asks about it every 14 minutes.
    const id = await waitingNote(Date.now() - 3_600_000);
    const tab = await itemPage(id, "home");
    // Longer than 10 s after the page's own read, so being shown again asks at once.
    await wait(11_000);
    expect(await asks(tab)).toEqual([]);
    await tab.run(`(history.back(), true)`);
    await tab.waitFor(`location.pathname === "/"`, "home shown again");
    await finish(id);
    await wait(2_000);
    const forwardAt = Date.now();
    await tab.run(`(history.forward(), true)`);
    await tab.waitFor(`location.pathname === "/items/${id}" && ${shownHeading(FINISHED)}`, "the item page turned ready");
    const turnedIn = Date.now() - forwardAt;
    expect(turnedIn, `the page showed the finished item ${turnedIn} ms after Forward`).toBeLessThanOrEqual(LINE_TWO_MS);
    const sent = (await asks(tab)).filter((ask) => ask.at >= forwardAt);
    expect(sent.map((ask) => ({ ids: ask.ids, status: ask.status }))).toEqual([{ ids: [id], status: 200 }]);
    expect(sent[0].at - forwardAt, "asked at once").toBeLessThan(3_000);
    expect(await tab.run(`window.reads.length`), "one read of the item, after the answer that found it finished").toBe(1);
    expect(await tab.run(`window.sameDocument === true`), "no reload").toBe(true);
  }, 60_000);
});

describe("another account (threat 53)", () => {
  // A sign-in in another tab tells A's tab, which loads its document again
  // (session-watch.tsx, threat 53). Until a signal comes (none comes without
  // BroadcastChannel, or to a suspended tab), A's page is still A's: here the
  // browser's session becomes B's with no signal and with A's tab never
  // hidden, and A's next ask is what finds it, as on home (live-rows).
  it("once the browser is signed in as B with no signal to A's tab, A's next ask is refused, the page shows the out-of-date notice without a reload and asks no more, and nothing of B's is drawn", async () => {
    const id = await waitingNote();
    const tab = await itemPage(id);
    await tab.run(`(() => {
      window.sawB = false;
      new MutationObserver(() => { if (document.body.textContent.includes(${JSON.stringify(B_NAME)})) window.sawB = true; }).observe(document.body, { childList: true, characterData: true, subtree: true });
      return true;
    })()`);
    expect(await tab.run(`document.body.innerText.includes(${JSON.stringify(NOTE)})`)).toBe(true);
    // As B's sign-in leaves the browser: B's session cookies, and none of A's that B's don't replace. The tab stays in front, and no page is loaded.
    await tab.setCookies(app.base, b.jar);
    for (const name of a.jar.keys()) if (!b.jar.has(name)) await tab.send("Network.deleteCookies", { name, url: `${app.base}/` });
    const switched = Date.now();
    try {
      await tab.waitFor(`document.body.textContent.includes("This tab is out of date")`, "A's tab out of date");
    } catch (error) {
      // What A's tab shows instead, and what its asks were answered, without any of the item's words.
      const state = await tab.run(`JSON.stringify({ at: location.pathname, sameDocument: window.sameDocument === true, visibility: document.visibilityState, headings: [...document.querySelectorAll("h1, h2")].length, asks: (window.asks ?? []).map((ask) => ({ at: ask.at, status: ask.status })) })`);
      throw new Error(`${(error as Error).message} A's tab: ${String(state)}`);
    }
    // Taken down: nothing of A's item is left.
    expect(await tab.run(`document.body.innerText.includes(${JSON.stringify(NOTE)})`)).toBe(false);
    // Longer than the fast pace, with the note still waiting, for any ask that would still come.
    await wait(13_000);
    const after = (await asks(tab)).filter((ask) => ask.at >= switched);
    expect(after).toEqual([{ at: after[0]?.at, ids: [id], account: a.id, status: 409 }]);
    expect(await tab.run(`window.reads.length`), "nothing read for B").toBe(0);
    expect(await tab.run(`window.sameDocument === true`), "no reload").toBe(true);
    expect(await tab.run(`window.sawB`)).toBe(false);
  }, 60_000);
});
