// Makes the Play listing's phone screenshots (USE-215) from a local stack, as
// docs/design/play-listing/README.md describes. It signs in to the made-up
// account through the app's own sign-in page, saves the made-up items through
// the app's own save endpoints, runs the app's own worker route, and
// photographs seven screens in a phone-sized window that acts as the
// installed Android app on a touch screen: no address bar and no status bar.
//
//   node scripts/play-listing/make-screenshots.mjs
//
// From .env.local it picks out two settings and drops every other line before
// parsing, so the stack's keys never become values here, and it makes no call
// with them: CRON_SECRET, to run the worker route as the schedule does, and
// AI_DESCRIBE_BASE_URL, where it starts the stand-in describe server. It also
// needs PLAY_LISTING_MAIL_URL (the stack's mail catcher, from `pnpm exec
// supabase status`), and the app built and started on PLAY_LISTING_APP_URL
// (default http://127.0.0.1:3000) with the same .env.local. Both must be http
// on 127.0.0.1 or localhost: it refuses any other address. Run it once per
// fresh stack: it saves the items every time.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { launchChrome } from "../../tests/built/chrome.ts";
import { startDescribeStandIn } from "./describe-stand-in.mjs";
import { ACCOUNT, ITEMS, SEARCH_WORD, TYPED_ADDRESS } from "./items.mjs";
import { localAddress, pickSettings } from "./settings.mjs";

const APP = localAddress("PLAY_LISTING_APP_URL", process.env.PLAY_LISTING_APP_URL ?? "http://127.0.0.1:3000");
const MAIL = localAddress("PLAY_LISTING_MAIL_URL", need("PLAY_LISTING_MAIL_URL", process.env.PLAY_LISTING_MAIL_URL));
const SETTINGS = pickSettings(readFileSync(path.join(process.cwd(), ".env.local"), "utf8"), ["CRON_SECRET", "AI_DESCRIBE_BASE_URL"]);
const OUT = path.join(process.cwd(), "docs/design/play-listing/screenshots");
// 360 × 640 CSS pixels at 3 device pixels each: 1,080 × 1,920, as Play takes.
const PHONE = { width: 360, height: 640, deviceScaleFactor: 3, mobile: true };
const SETTLE_MS = 1_000;
const WORKER_TRIES = 12;
const COPY_TRIES = 20;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (value) => JSON.stringify(value);
const pageShows = (...words) => words.map((word) => `document.body.innerText.includes(${text(word)})`).join(" && ");

function need(name, value) {
  if (!value) throw new Error(`${name} is not set. See docs/design/play-listing/README.md.`);
  return value;
}

/** A made-up picture, drawn by Chrome from a few lines of text, as JPEG bytes. */
async function drawPicture(chrome, { width, height, lines }) {
  const [heading, ...rest] = lines;
  const wide = width > height;
  const style = wide
    ? "body{margin:0;width:100vw;height:100vh;background:#1d3557;color:#f1faee;font:56px Helvetica,Arial,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 96px;box-sizing:border-box}h1{font-size:88px;margin:0 0 12px}h2{font-size:52px;font-weight:400;margin:0 0 48px;color:#a8dadc}p{margin:8px 0;font-variant-numeric:tabular-nums;border-top:2px solid #457b9d;padding-top:16px}"
    : "body{margin:0;width:100vw;height:100vh;background:#e9f1e4;color:#1f3d2b;font:64px Georgia,serif;display:flex;flex-direction:column;justify-content:space-between;align-items:center;text-align:center;padding:220px 80px;box-sizing:border-box}h1{font-size:104px;line-height:1.1;margin:0}p{margin:16px 0}";
  // The poster's details sit low, so they still show on screen 4, which is
  // scrolled down to the text read from the picture.
  const body = wide ? `<h1>${heading}</h1><h2>${rest[0]}</h2>${rest.slice(1).map((line) => `<p>${line}</p>`).join("")}` : `<h1>${heading}</h1><div>${rest.map((line) => `<p>${line}</p>`).join("")}</div>`;
  const html = `<!doctype html><meta charset="utf-8"><style>${style}</style><body>${body}</body>`;
  const tab = await chrome.newTab();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await tab.load(`data:text/html;base64,${Buffer.from(html).toString("base64")}`, "document.readyState === 'complete'");
  const { data } = await tab.send("Page.captureScreenshot", { format: "jpeg", quality: 90 });
  return Buffer.from(data, "base64");
}

/** The ids of the emails the mail catcher holds for the account. */
async function mailIds() {
  const found = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${ACCOUNT}"`)}`)).json();
  return found.messages.map((message) => message.ID);
}

/** The code in the first email to the account that isn't one of `known`. */
async function newCode(known) {
  for (let tries = 0; tries < 40; tries += 1) {
    const fresh = (await mailIds()).find((id) => !known.includes(id));
    if (fresh) {
      const message = await (await fetch(`${MAIL}/api/v1/message/${fresh}`)).json();
      // The app's email prints the code one digit at a time, with a zero-width non-joiner between digits.
      const code = /\d(?:\u200C\d){5,}/.exec(message.Text)?.[0].replaceAll("\u200C", "");
      if (!code) throw new Error("The sign-in email has no code in it. For a few seconds after the stack starts, its sign-in service can send its own default email: wait a minute and run this again.");
      return code;
    }
    await sleep(250);
  }
  throw new Error("No sign-in email arrived in the mail catcher. The local stack sends an address at most one email a minute: wait a minute and run this again.");
}

/** Clicks the shown button with this text. A hidden one has no boxes; offsetParent would also miss the floating Save button. */
async function click(tab, buttonText) {
  await tab.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === ${text(buttonText)} && button.getClientRects().length > 0).click()`);
}

async function type(tab, selector, value) {
  await tab.run(`document.querySelector(${text(selector)}).focus()`);
  await tab.send("Input.insertText", { text: value });
}

async function signIn(tab) {
  await tab.open(`${APP}/sign-in`);
  await type(tab, 'input[type="email"]', ACCOUNT);
  const known = await mailIds();
  await click(tab, "Send code");
  await tab.waitFor(`!!document.querySelector('input[autocomplete="one-time-code"]')`, "the code step");
  await type(tab, 'input[autocomplete="one-time-code"]', await newCode(known));
  await click(tab, "Sign in");
  // An empty library shows "Save your first item" and no search box. Items
  // already there would be saved twice and spoil the pictures.
  await tab.waitFor(`location.pathname === "/" && ${pageShows("Save your first item")}`, "the empty home of a new account after signing in (use a fresh stack: see the README)");
}

/** Saves one item through the app's own endpoints, as the add box does. */
async function save(tab, item, pictures) {
  const id = randomUUID();
  const post = (body) =>
    tab.run(`fetch("/api/capture", { method: "POST", headers: { "content-type": "application/json" }, body: ${text(JSON.stringify(body))} }).then((reply) => reply.status)`);
  const skipAi = item.skipAi ? { skipAi: true } : {};
  let status;
  if (item.kind === "image") {
    const bytes = pictures.get(item.letter).toString("base64");
    const uploaded = await tab.run(
      `fetch("/api/capture/upload?id=${id}", { method: "POST", headers: { "content-type": "image/jpeg" }, body: Uint8Array.from(atob(${text(bytes)}), (c) => c.charCodeAt(0)) }).then((reply) => reply.status)`,
    );
    if (uploaded !== 201 && uploaded !== 200) throw new Error(`Uploading ${item.letter}'s picture answered ${uploaded}.`);
    status = await post({ kind: "image", id, contentType: "image/jpeg", ...skipAi });
  } else {
    status = await post(item.kind === "link" ? { kind: "link", id, url: item.url, ...skipAi } : { kind: "note", id, note: item.note, ...skipAi });
  }
  if (status !== 201 && status !== 200) throw new Error(`Saving ${item.letter} answered ${status}.`);
  // Well inside the capture endpoint's limit on requests a minute.
  await sleep(1_500);
  return id;
}

/**
 * Gives a saved picture the small copy that its row on home shows (USE-115).
 * The add box sends one with every picture, and `save` above doesn't. The
 * item page then makes it from the picture it shows, so this opens that page,
 * and leaves it only once the app says the copy is stored.
 */
async function makeSmallCopy(tab, id) {
  await tab.open(`${APP}/items/${id}`, { until: `(document.querySelector('img[alt="Saved image"]')?.naturalWidth ?? 0) > 0` });
  for (let tries = 0; tries < COPY_TRIES; tries += 1) {
    if (await tab.run(`fetch("/api/items/${id}").then((reply) => reply.json()).then((body) => body.item?.image?.small === true)`)) return;
    await sleep(500);
  }
  throw new Error("The item page didn't store a picture's small copy.");
}

/**
 * Waits until every item to describe shows its title on home. A save starts a
 * worker run once it has answered; the app's own worker route is run as well,
 * as the schedule would, in case one of those runs was lost.
 */
async function waitForDescriptions(tab) {
  const secret = need("CRON_SECRET", SETTINGS.CRON_SECRET);
  const titles = ITEMS.filter((item) => item.description).map((item) => item.description.title);
  for (let tries = 0; tries < WORKER_TRIES; tries += 1) {
    await tab.open(`${APP}/`);
    if (await tab.run(pageShows(...titles))) return;
    const reply = await fetch(`${APP}/api/worker/run`, { method: "POST", headers: { authorization: `Bearer ${secret}` } });
    if (!reply.ok) throw new Error(`The worker run answered ${reply.status}.`);
    await sleep(2_000);
  }
  throw new Error("The worker didn't describe every item.");
}

/** Photographs what the phone shows now, as a 24-bit PNG with no alpha. */
async function shoot(tab, name) {
  await tab.run(`document.fonts.ready.then(() => true)`);
  await sleep(SETTLE_MS);
  const { data } = await tab.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const scratch = mkdtempSync(path.join(tmpdir(), "play-listing-"));
  try {
    const raw = path.join(scratch, "raw.png");
    writeFileSync(raw, Buffer.from(data, "base64"));
    execFileSync("magick", [raw, "-alpha", "off", "-define", "png:color-type=2", "-define", "png:bit-depth=8", `PNG24:${path.join(OUT, `${name}.png`)}`]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.info(`  ${name}.png`);
}

async function main() {
  const standIn = await startDescribeStandIn(need("AI_DESCRIBE_BASE_URL", SETTINGS.AI_DESCRIBE_BASE_URL));
  const chrome = await launchChrome();
  try {
    const pictures = new Map();
    for (const item of ITEMS.filter((candidate) => candidate.kind === "image")) pictures.set(item.letter, await drawPicture(chrome, item.picture));

    const tab = await chrome.newTab();
    await tab.actAsAndroidApp();
    await tab.send("Emulation.setDeviceMetricsOverride", PHONE);
    // With a mouse, home keeps room for Delete at the end of every row (USE-214); a phone has only touch.
    await tab.emulate({ touch: true, reducedMotion: false });
    // After `emulate`, whose own media settings this replaces: so it names the motion one again.
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }, { name: "prefers-reduced-motion", value: "no-preference" }] });
    await signIn(tab);

    const ids = new Map();
    for (const item of ITEMS.filter((candidate) => !candidate.hold)) ids.set(item.letter, await save(tab, item, pictures));
    for (const item of ITEMS.filter((candidate) => candidate.kind === "image")) await makeSmallCopy(tab, ids.get(item.letter));
    await waitForDescriptions(tab);
    // The worker gives up on a held item after a minute: the screens that
    // show it come first.
    for (const item of ITEMS.filter((candidate) => candidate.hold)) ids.set(item.letter, await save(tab, item, pictures));

    mkdirSync(OUT, { recursive: true });
    console.info(`Screenshots in ${path.relative(process.cwd(), OUT)}:`);
    const blur = `document.activeElement?.blur(); window.scrollTo(0, 0)`;
    const g = ITEMS.find((item) => item.letter === "G");
    const a = ITEMS.find((item) => item.letter === "A");

    const poster = `(document.querySelector('img[src="/api/items/${ids.get("G")}/image?size=small"]')?.naturalWidth ?? 0) > 0`;
    await tab.open(`${APP}/`, { until: `${pageShows(g.description.title, "Reading this page")} && ${poster}` });
    await tab.run(blur);
    await shoot(tab, "1-home");

    await click(tab, "Save");
    await tab.waitFor(`!!document.querySelector("dialog[open] #save-text")`, "the Add sheet");
    await type(tab, "#save-text", TYPED_ADDRESS);
    await shoot(tab, "5-add");

    await tab.open(`${APP}/`, { until: pageShows(g.description.title) });
    await type(tab, "#search-box", SEARCH_WORD);
    // G is found by its picture's text alone: the word is in neither its title, its summary nor its tags.
    await tab.waitFor(`${pageShows(g.description.title, "Found in the text in the image")} && !${pageShows(a.description.title)}`, "the search's one result, found in the text in the image");
    await tab.run(`document.activeElement?.blur()`);
    await shoot(tab, "2-search");

    await tab.open(`${APP}/items/${ids.get("A")}`, { until: pageShows(a.description.title, a.description.summary) });
    await tab.run(blur);
    await shoot(tab, "3-link");

    await tab.open(`${APP}/items/${ids.get("G")}`, { until: `(document.querySelector('img[alt="Saved image"]')?.naturalWidth ?? 0) > 0` });
    // The picture and the text read from it don't both fit on one screen: it
    // ends 24px below the text in the image (the paragraph after its label),
    // with the picture's lower part above.
    const textInImage = `[...document.querySelectorAll("h2")].find((label) => label.textContent.trim() === "Text in the image").parentElement.nextElementSibling`;
    await tab.run(`document.activeElement?.blur(); window.scrollTo(0, ${textInImage}.getBoundingClientRect().bottom + scrollY + 24 - innerHeight)`);
    await shoot(tab, "4-screenshot");

    await tab.open(`${APP}/settings`, { until: pageShows("Don't analyze new items") });
    await tab.run(blur);
    await shoot(tab, "6-settings");

    // The end of Settings: the authenticator app, who is signed in, and Delete
    // account. It starts with the "Authenticator app" line 8px below the top,
    // and Delete account must show whole (the designer's review, 9bb8074a). The
    // "Sign-in" label above that line doesn't fit as well.
    const authenticatorLine = `[...document.querySelectorAll("p")].find((line) => line.textContent.trim() === "Authenticator app")`;
    const deleteAccount = `[...document.querySelectorAll("a")].find((link) => link.textContent.trim() === "Delete account")`;
    await tab.waitFor(`${pageShows(`Signed in as ${ACCOUNT}`)} && !!${authenticatorLine} && !!${deleteAccount}`, "the end of Settings");
    await tab.run(`window.scrollTo(0, ${authenticatorLine}.getBoundingClientRect().top + scrollY - 8)`);
    if (!(await tab.run(`${deleteAccount}.getBoundingClientRect().bottom <= innerHeight`))) throw new Error("Delete account doesn't show whole on screen 7.");
    await shoot(tab, "7-settings-account");
  } finally {
    await chrome.close();
    await standIn.close();
  }
}

await main();
