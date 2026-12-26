import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createUserWithData, deleteUser, parkQueuedJobs, sealedContent, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// Home's waiting rows turn by themselves (USE-336, decision 237; docs/DESIGN.md,
// "Home's waiting rows"), in Chrome with the built app, on a 320px phone:
// - a note saved from home, then finished as the worker finishes it, turns
//   ready without a reload, within 12 seconds of its save (line 1). The tab
//   asked nothing before the save, and at most twice for it, each time about
//   that row alone;
// - while the tab is hidden it asks nothing, and shown again it asks at once,
//   and the row finished meanwhile turns;
// - from A's page, an ask that names B's rows answers none of them, and one
//   whose header names B is refused with 409; once the browser is signed in
//   as B in A's own tab, with no signal to it, A's next ask about its waiting
//   row is refused with 409, the page is taken down without a reload and asks
//   no more, and nothing of B's is drawn.
// The worker's part is played by the test: it writes the row's state and
// sealed title as the worker writes them. No model is called. Each case has a
// Chrome of its own, so none runs near a minute in one (headless Chrome can
// stop drawing about then with the Mac's display asleep). Needs `pnpm build`,
// the local stack, and Google Chrome or Chromium (README, "Checks").

// Made-up words only.
const FIRST = "Made-up live note one";
const SECOND = "Made-up live note two";
const THIRD = "Made-up live note three";
const FINISHED = "Made-up finished title";
const LATER = "Made-up title finished while hidden";
const B_NAME = "live-rows-b";
// Line 1: a saved item shows as ready within 12 seconds.
const LINE_ONE_MS = 12_000;

let app: BuiltApp;
let a: SessionUser;
let b: SessionUser;
let chrome: Chrome | undefined;

/** The account's rows made finished, so home starts with none waiting, and its jobs parked. */
async function nothingWaits(user: TestUser) {
  const { error } = await admin.from("items").update({ status: "ready" }).eq("user_id", user.id);
  if (error) throw new Error(`ready: ${error.message}`);
  await parkQueuedJobs(user);
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the titles sealed here are drawn.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK! });
  const madeA = await createUserWithData("live-rows-a");
  const madeB = await createUserWithData(B_NAME);
  await nothingWaits(madeA);
  await nothingWaits(madeB);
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

// The page's parts the cases read, as functions in the page.
const PARTS = `
  const sheet = () => document.querySelector('dialog[aria-labelledby="save-heading"]');
  const field = () => document.getElementById("save-text");
  const shownSave = () => [...document.querySelectorAll("button")].find((button) => button.closest("dialog") === null && button.textContent.trim() === "Save" && button.checkVisibility());
  const rowSaying = (text) => [...document.querySelectorAll('main li a[href^="/items/"]')].find((link) => link.textContent.includes(text));
`;

/** A's home in a new Chrome, 320 by 640, with every status ask recorded in `window.asks` as it is sent. */
async function home(): Promise<ChromeTab> {
  chrome = await launchChrome();
  const tab = await chrome.newTab();
  await tab.bringToFront();
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await tab.setCookies(app.base, a.jar);
  await tab.open(`${app.base}/`, { until: `(() => { ${PARTS} return !!shownSave() && !!sheet(); })()` });
  await tab.run(`(() => {
    // Gone if the document is loaded again.
    window.sameDocument = true;
    window.asks = [];
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const address = String(input);
      if (!address.startsWith("/api/items/status")) return real(input, init);
      const ask = { at: Date.now(), ids: new URL(address, location.href).searchParams.getAll("id"), account: new Headers(init?.headers).get("x-tuckaway-account"), status: null };
      window.asks.push(ask);
      return real(input, init).then((reply) => ((ask.status = reply.status), reply));
    };
    return true;
  })()`);
  return tab;
}

/** A note saved through the add sheet, analyzed, as a person saves one. Returns its id once its row is drawn, and when Save was pressed. */
async function saveNote(tab: ChromeTab, note: string): Promise<{ id: string; savedAt: number }> {
  await tab.run(`(() => { ${PARTS} shownSave().focus(); shownSave().click(); return true; })()`);
  await tab.waitFor(`(() => { ${PARTS} return sheet().open && document.activeElement === field(); })()`, "the add sheet open");
  await tab.run(`(() => { for (const a of document.getAnimations()) if (a.transitionProperty) a.finish(); return true; })()`);
  await tab.send("Input.insertText", { text: note });
  const savedAt = Date.now();
  await tab.run(`(() => { ${PARTS} sheet().querySelector('button[type="submit"]').click(); return true; })()`);
  await tab.waitFor(`(() => { ${PARTS} return !sheet().open && !!rowSaying(${JSON.stringify(note)}); })()`, `the row of "${note}"`);
  const href = (await tab.run(`(() => { ${PARTS} return rowSaying(${JSON.stringify(note)}).getAttribute("href"); })()`)) as string;
  const id = href.replace("/items/", "");
  // No worker elsewhere on the stack may claim its job: this test plays the worker.
  await parkQueuedJobs(a);
  const { data, error } = await admin.from("items").select("status").eq("id", id).single();
  if (error) throw new Error(`saved: ${error.message}`);
  expect(data.status, "the note waits to be read").toBe("pending");
  return { id, savedAt };
}

/** The row finished as the worker finishes it: its title, sealed with the account's key, then its state. */
async function finish(owner: { id: string }, id: string, title: string) {
  const content = await admin.from("item_content").insert(await sealedContent({ item_id: id, user_id: owner.id, title }));
  if (content.error) throw new Error(`content: ${content.error.message}`);
  const done = await admin.from("items").update({ status: "ready" }).eq("id", id);
  if (done.error) throw new Error(`ready: ${done.error.message}`);
}

const asks = (tab: ChromeTab) => tab.run(`window.asks`) as Promise<{ at: number; ids: string[]; account: string | null; status: number | null }[]>;

describe("a note saved from home, finished by the worker", () => {
  it("turns ready without a reload within 12 seconds of its save, after at most two asks about it alone, and none before it", async () => {
    const tab = await home();
    // Nothing waits, so nothing is asked, however long home is on screen.
    await wait(11_000);
    expect(await asks(tab)).toEqual([]);

    const { id, savedAt } = await saveNote(tab, FIRST);
    await finish(a, id, FINISHED);
    await tab.waitFor(`(() => { ${PARTS} return !!rowSaying(${JSON.stringify(FINISHED)}); })()`, "the row turned ready");
    const turnedIn = Date.now() - savedAt;
    expect(turnedIn, `the row turned ${turnedIn} ms after its save`).toBeLessThanOrEqual(LINE_ONE_MS);
    const sent = await asks(tab);
    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent.length).toBeLessThanOrEqual(2);
    for (const ask of sent) expect(ask.ids).toEqual([id]);
    // The same row, turned: its link still leads to the item, and the note's words gave way to the title.
    expect(await tab.run(`(() => { ${PARTS} return rowSaying(${JSON.stringify(FINISHED)}).getAttribute("href"); })()`)).toBe(`/items/${id}`);
    expect(await tab.run(`location.pathname`)).toBe("/");
    expect(await tab.run(`window.sameDocument === true`), "no reload").toBe(true);
  }, 60_000);

  it("asks nothing while the tab is hidden, and once at once when it is shown again, which turns the row finished meanwhile", async () => {
    const tab = await home();
    const { id } = await saveNote(tab, SECOND);
    // Another tab of the same window in front hides this one (a tab of another window would not).
    const front = await tab.besideIt();
    await front.bringToFront();
    await tab.waitFor(`document.visibilityState === "hidden"`, "home hidden");
    const hiddenAt = Date.now();
    await finish(a, id, LATER);
    await wait(15_000);
    const whileHidden = (await asks(tab)).filter((ask) => ask.at >= hiddenAt);
    expect(whileHidden, "asks while hidden").toEqual([]);
    expect(await tab.run(`(() => { ${PARTS} return !!rowSaying(${JSON.stringify(SECOND)}); })()`)).toBe(true);

    const shownAt = Date.now();
    await tab.bringToFront();
    await tab.waitFor(`(() => { ${PARTS} return !!rowSaying(${JSON.stringify(LATER)}); })()`, "the row turned once shown");
    const afterShow = (await asks(tab)).filter((ask) => ask.at >= shownAt - 1000);
    expect(afterShow).toHaveLength(1);
    expect(afterShow[0].at - shownAt, "asked at once").toBeLessThan(2000);
    expect(afterShow[0].ids).toEqual([id]);
  }, 60_000);
});

describe("another account's rows (threat 53)", () => {
  it("from A's page: B's ids answer nothing, and a header naming B gets 409", async () => {
    const tab = await home();
    const { data, error } = await admin.from("items").select("id").eq("user_id", b.id);
    if (error) throw new Error(`b's rows: ${error.message}`);
    const ids = data.map((row) => row.id as string);
    expect(ids.length).toBeGreaterThan(0);
    const query = ids.map((id) => `id=${id}`).join("&");
    const own = (await tab.run(`fetch("/api/items/status?${query}", { headers: { "x-tuckaway-account": ${JSON.stringify(a.id)} } }).then(async (reply) => ({ status: reply.status, text: await reply.text() }))`)) as { status: number; text: string };
    expect(own.status).toBe(200);
    expect(JSON.parse(own.text)).toMatchObject({ items: [], owner: a.id });
    for (const id of [b.id, ...ids]) expect(own.text).not.toContain(id);
    const named = (await tab.run(`fetch("/api/items/status?${query}", { headers: { "x-tuckaway-account": ${JSON.stringify(b.id)} } }).then(async (reply) => ({ status: reply.status, text: await reply.text() }))`)) as { status: number; text: string };
    expect(named.status).toBe(409);
    expect(JSON.parse(named.text)).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
    for (const id of ids) expect(named.text).not.toContain(id);
  }, 60_000);

  // A sign-in in another tab tells A's tab, which loads its document again
  // and so becomes B's own home (session-watch.tsx, threat 53). Until a
  // signal comes (none comes without BroadcastChannel, or to a suspended tab),
  // A's page is still A's: here the browser's session becomes B's with no
  // signal and with A's tab never hidden, and A's next ask is what finds it.
  it("once the browser is signed in as B with no signal to A's tab, A's next ask is refused, the page is taken down without a reload and asks no more, and nothing of B's is drawn", async () => {
    const tab = await home();
    // Anything of B's drawn in A's tab, from now on.
    await tab.run(`(() => {
      window.sawB = false;
      new MutationObserver(() => { if (document.body.textContent.includes(${JSON.stringify(B_NAME)})) window.sawB = true; }).observe(document.body, { childList: true, characterData: true, subtree: true });
      return true;
    })()`);
    // The note stays waiting: its job is parked, and nothing finishes it.
    const { id } = await saveNote(tab, THIRD);
    // A's own rows, before: the note and the rows A had.
    const shown = () => tab.run(`(() => { ${PARTS} return { note: !!rowSaying(${JSON.stringify(THIRD)}), had: document.body.innerText.includes("live-rows-a title"), rows: document.querySelectorAll('main li a[href^="/items/"]').length }; })()`) as Promise<{ note: boolean; had: boolean; rows: number }>;
    const before = await shown();
    expect(before.note).toBe(true);
    expect(before.had).toBe(true);
    expect(before.rows).toBeGreaterThan(1);
    // As B's sign-in leaves the browser: B's session cookies, and none of A's that B's don't replace. The tab stays in front, and no page is loaded.
    await tab.setCookies(app.base, b.jar);
    for (const name of a.jar.keys()) if (!b.jar.has(name)) await tab.send("Network.deleteCookies", { name, url: `${app.base}/` });
    const switched = Date.now();
    try {
      await tab.waitFor(`document.body.textContent.includes("This tab is out of date")`, "A's tab out of date");
    } catch (error) {
      // What A's tab shows instead, and what its asks were answered, without any row's words.
      const state = await tab.run(`JSON.stringify({ at: location.pathname, sameDocument: window.sameDocument === true, visibility: document.visibilityState, headings: [...document.querySelectorAll("h1, h2")].map((h) => h.textContent.slice(0, 60)), asks: (window.asks ?? []).map((ask) => ({ at: ask.at, status: ask.status })) })`);
      throw new Error(`${(error as Error).message} A's tab: ${String(state)}`);
    }
    // Taken down: none of A's rows is left, the note's or the ones A had.
    expect(await shown()).toEqual({ note: false, had: false, rows: 0 });
    // Longer than the fast pace, with the note still waiting, for any ask that would still come. A connection
    // that comes back restarts the asks after a failure; the tab hears no session signal from it.
    await wait(6000);
    await tab.run(`(window.dispatchEvent(new Event("online")), true)`);
    await wait(7000);
    // One ask after the switch: the page's own, about its waiting note, for A, refused.
    const after = (await asks(tab)).filter((ask) => ask.at >= switched);
    expect(after).toEqual([{ at: after[0]?.at, ids: [id], account: a.id, status: 409 }]);
    // In the same document: no reload drew any of this.
    expect(await tab.run(`window.sameDocument === true`), "no reload").toBe(true);
    expect(await tab.run(`window.sawB`)).toBe(false);
    expect(await tab.run(`document.body.textContent.includes(${JSON.stringify(B_NAME)})`)).toBe(false);
  }, 60_000);
});
