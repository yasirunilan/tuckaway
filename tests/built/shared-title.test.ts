import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { createAiAdapter } from "@/lib/ai/adapter";
import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { createFakeEmbeddingModel, createFakeLanguageModel, createFakeMeter } from "@/lib/ai/fake";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";
import { enrichImage } from "@/lib/worker/enrichers/image";
import { createLinkEnricher } from "@/lib/worker/enrichers/link";
import { enrichNote } from "@/lib/worker/enrichers/note";
import { createQueue } from "@/lib/worker/queue";
import { runWorker } from "@/lib/worker/run";

import { signIn, type SessionUser } from "../db/app-session";
import { admin, createAccount, deleteAccount, keyOf, type TestUser } from "../db/helpers";

import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A link marked "don't analyze" shows the title its sharing app sent, and is
// found by it (USE-261), in Chrome with the built app, on a phone:
// - shared with the setting on, it has that title in the share page's "Saved"
//   row, on home, on its own page and in search, and Edit starts from it
//   without sending it back;
// - "Analyze this" shows the address while the page is read, then the page's
//   own title, or the shared title again if the page can't be read, and no
//   model is sent the shared title;
// - a link that waits when the setting is turned on gets its title by itself,
//   on home and on its open page;
// - a title that holds markup, hidden characters or one very long word is
//   drawn as text, inside the page.
// tests/db/shared-title.test.ts has the rule itself and the other accounts.
//
// The worker runs in this test, with fake models and a pretend web, and claims
// from the job queue, so the file runs alone on the stack
// (tests/db/stack-alone.json). Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const NAMED = "Not analyzed. There is no summary, tags or page text, and search finds this only by its title, its link and your note.";
const NAMED_WITH_TAGS = "Not analyzed. There is no summary or page text, and search finds this only by its title, its link, your note and your tags.";
const HELPER = "New items are never sent to an AI provider, and search finds them only by their link, your note and any title the sharing app sent.";
/**
 * The app's own AI settings, blank whatever .env.local holds. The worker run
 * it starts after each save then stops before it claims the job, which is left
 * for the run in this test, and a search asks no provider.
 */
const NO_AI = { AI_DESCRIBE_PROVIDER: "", AI_DESCRIBE_MODEL: "", AI_DESCRIBE_API_KEY: "", AI_EMBED_PROVIDER: "", AI_EMBED_MODEL: "" };
/** For what the page asks about by itself, up to every 10 seconds. */
const BY_ITSELF_MS = 45_000;

const HEADING = `document.querySelector("article h1").textContent`;
const ARTICLE = `document.querySelector("article").innerText`;
const DIALOG = `document.querySelector("dialog[open]")`;

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });
let app: BuiltApp;
let chrome: Chrome;
let owner: SessionUser;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

beforeAll(async () => {
  // A server of its own with this run's made-up main key, so the worker below can open what it seals.
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey, ...NO_AI });
  const id = await createAccount(`shared-title-${randomUUID()}@example.test`);
  await keyOf(id);
  owner = await signIn({ id } as TestUser, { secure: true });
  chrome = await launchChrome();
}, 120_000);

afterAll(async () => {
  await chrome?.close();
  app?.stop();
  if (owner) await deleteAccount(owner.id);
  await sql.end();
});

/** "Don't analyze new items", as it stands before a case starts. */
const setting = (on: boolean) => sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${owner.id}, ${on}) on conflict (user_id) do update set skip_ai_by_default = ${on}`;
const stored = async (id: string) => (await sql`select status, skip_ai, read_failure is not null as unreadable, shared_title_sealed is not null as kept from public.items where id = ${id}`)[0];

async function asPhone(tab: ChromeTab, width: number) {
  await tab.bringToFront();
  await tab.send("Emulation.setDeviceMetricsOverride", { width, height: 780, deviceScaleFactor: 1, mobile: true });
  return tab;
}
/** The installed app's window, where a share is saved without asking. */
async function phone(width = 360): Promise<ChromeTab> {
  const tab = await chrome.newTab();
  await tab.actAsAndroidApp();
  await asPhone(tab, width);
  await tab.setCookies(app.base, owner.jar);
  await tab.open(`${app.base}/`);
  return tab;
}

/** Posts a share as Chrome's share sheet does, the page's title and its address as the text, and gives the saved item's id. */
async function share(tab: ChromeTab, title: string, url: string): Promise<string> {
  await tab.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
  await tab.run(`(() => {
    const form = Object.assign(document.createElement("form"), { method: "post", enctype: "multipart/form-data", action: "/share-target" });
    for (const [name, value] of ${JSON.stringify([["title", title], ["text", url]])}) form.append(Object.assign(document.createElement("textarea"), { name, value }));
    document.body.append(form);
    form.submit();
  })()`);
  await tab.waitFor(`location.pathname === "/share" && document.querySelector("h1")?.textContent === "Saved to Tuckaway"`, "The share page never said it was saved");
  return (await tab.run(`new URLSearchParams(location.search).get("id")`)) as string;
}

const savedRow = async (tab: ChromeTab) => (await tab.run(`document.querySelector("main ul li").innerText`)) as string;
const rowOf = (id: string) => `[...document.querySelectorAll('main li a[href="/items/${id}"]')].find((link) => link.checkVisibility())?.closest("li").innerText`;
async function homeRow(tab: ChromeTab, id: string): Promise<string> {
  await tab.open(`${app.base}/`, { until: `Boolean(${rowOf(id)})` });
  return (await tab.run(rowOf(id))) as string;
}
async function itemPage(tab: ChromeTab, id: string): Promise<{ heading: string; text: string }> {
  await tab.open(`${app.base}/items/${id}`, { until: `document.querySelector("article h1") !== null` });
  return (await tab.run(`({ heading: ${HEADING}, text: ${ARTICLE} })`)) as { heading: string; text: string };
}
/** Searches from home's own box: the item's row, or null when the search has ended without it. */
async function searched(tab: ChromeTab, words: string, id: string): Promise<string | null> {
  await tab.open(`${app.base}/`, { until: `document.getElementById("search-box") !== null` });
  await tab.run(`(document.getElementById("search-box").focus(), true)`);
  await tab.send("Input.insertText", { text: words });
  await tab.waitFor(
    `[...document.querySelectorAll("main h2, main p")].some((one) => one.checkVisibility() && /^(No matches|\\d+ (result|match)|Results|Best matches)/i.test(one.textContent.trim()))`,
    `The search for "${words}" never ended`,
  );
  return (await tab.run(`${rowOf(id)} ?? null`)) as string | null;
}
/** Presses a button by the start of its name: some names go on for screen readers alone. */
async function press(tab: ChromeTab, label: string, within = "document") {
  const button = `[...${within}.querySelectorAll("button")].find((one) => one.textContent.trim().startsWith(${JSON.stringify(label)}) && one.checkVisibility())`;
  await tab.waitFor(`Boolean(${button})`, `No button "${label}"`);
  await tab.run(`(${button}.click(), true)`);
}
async function byItself(tab: ChromeTab, holds: string, what: string) {
  const end = Date.now() + BY_ITSELF_MS;
  while ((await tab.run(`Boolean(${holds})`).catch(() => false)) !== true) {
    if (Date.now() > end) throw new Error(`${what} within ${BY_ITSELF_MS / 1000} seconds.`);
    await pause(250);
  }
}
/** Changes the setting with its switch in Settings. */
async function flip(tab: ChromeTab, on: boolean) {
  await tab.bringToFront();
  await tab.open(`${app.base}/settings`, { until: `Object.keys(document.getElementById("setting-skip-ai") ?? {}).some((key) => key.startsWith("__reactProps"))` });
  expect(await tab.run(`document.getElementById("setting-skip-ai-helper").textContent`)).toBe(HELPER);
  expect(await tab.run(`document.getElementById("setting-skip-ai").checked`)).toBe(!on);
  await tab.run(`(document.getElementById("setting-skip-ai").click(), true)`);
  await expect.poll(async () => (await sql`select skip_ai_by_default as is_on from public.user_settings where user_id = ${owner.id}`)[0].is_on, { timeout: 15_000 }).toBe(on);
}
/** "Analyze this", up to the moment its page shows the address. */
async function analyze(tab: ChromeTab, site: string) {
  await press(tab, "Analyze this");
  await tab.waitFor(`${HEADING}.includes(${JSON.stringify(site)})`, "The heading never became the address");
}

/** One run of the worker with `pages` for a web, and everything the models were sent. */
async function readBy(pages: Record<string, FakePage>): Promise<string> {
  const meter = createFakeMeter();
  const sent: string[] = [];
  const recorded = <Model>(model: Model, method: string): Model =>
    new Proxy(model as unknown as object, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name, target);
        if (name !== method || typeof value !== "function") return value;
        return (options: unknown) => {
          sent.push(JSON.stringify(options));
          return value.call(target, options);
        };
      },
    }) as unknown as Model;
  const ai = createAiAdapter({
    describe: { model: recorded(createFakeLanguageModel({ meter }), "doGenerate"), id: "fake/describe-v1" },
    embed: { model: recorded(createFakeEmbeddingModel({ meter }), "doEmbed"), id: "fake/embed-v2" },
  });
  const queue = createQueue(admin);
  const result = await runWorker({
    queue,
    embedOnly: queue,
    createAi: () => ai,
    readBudget: () => FAR_CEILINGS,
    now: Date.now,
    log: () => {},
    enrichers: { note: enrichNote, link: createLinkEnricher(createFakeWeb(pages).fetchPage), image: enrichImage },
  });
  expect(result).toMatchObject({ status: "ok", claimed: 1 });
  return sent.join("\n");
}

describe("a link marked \"don't analyze\" (USE-261)", () => {
  it("shows its shared title from the share page to search and Edit, its address while \"Analyze this\" reads it, and then the page's own title", async () => {
    const [title, address] = ["Storm lantern repair", "https://workshop.test/tamarind-page"];
    await setting(true);
    const tab = await phone();
    const id = await share(tab, title, address);
    for (const row of [await savedRow(tab), await homeRow(tab, id)]) {
      expect(row).toContain(title);
      expect(row).toContain("workshop.test");
      expect(row).not.toContain("tamarind-page");
    }
    const shown = await itemPage(tab, id);
    expect(shown.heading).toContain(title);
    expect(shown.text).toContain(address);
    expect(shown.text).toContain(NAMED);

    const byTitle = await searched(tab, "lantern", id);
    expect(byTitle).toContain(title);
    expect(byTitle).not.toContain("Found in");
    const byAddress = await searched(tab, "tamarind", id);
    expect(byAddress).toContain(title);
    expect(byAddress).toContain("Found in the link");

    // Edit starts from it. Saved with only a tag added, it isn't sent, so it stays the shared title.
    await itemPage(tab, id);
    await tab.run(`(() => { const own = window.fetch; window.bodies = []; window.fetch = (input, init) => { if (init?.method === "PATCH") window.bodies.push(init.body); return own(input, init); }; })()`);
    await press(tab, "Edit title and tags");
    expect(await tab.run(`${DIALOG}.querySelector("textarea[name=title]").value`)).toBe(title);
    await tab.run(`(${DIALOG}.querySelector("input[name=tag]").focus(), true)`);
    await tab.send("Input.insertText", { text: "workshop" });
    await press(tab, "Add", DIALOG);
    await press(tab, "Save", DIALOG);
    await tab.waitFor(`${DIALOG} === null && ${ARTICLE}.includes(${JSON.stringify(NAMED_WITH_TAGS)})`, "The tag was not saved, or the paragraph doesn't name the tags");
    const bodies = (await tab.run(`window.bodies`)) as string[];
    expect(bodies).toHaveLength(1);
    expect(Object.keys(JSON.parse(bodies[0]))).toEqual(["tagsAdded"]);
    expect(await tab.run(HEADING)).toContain(title);

    await flip(tab, false);
    expect((await itemPage(tab, id)).heading).toContain(title);
    await analyze(tab, "workshop.test");
    expect(await tab.run(ARTICLE)).not.toContain(title);
    expect(await stored(id)).toMatchObject({ status: "pending", skip_ai: false, kept: true });
    const beside = await asPhone(await tab.besideIt(), 360);
    expect(await homeRow(beside, id)).toContain("workshop.test/tamarind-page");
    expect(await searched(beside, "lantern", id)).toBeNull();

    await tab.bringToFront();
    const sent = await readBy({ [address]: { body: `<!doctype html><title>Quokka harbour</title><article><p>Persimmon orchards along the estuary.</p></article>` } });
    expect(sent).toContain("Persimmon");
    expect(sent).not.toMatch(/storm|lantern/i);
    await byItself(tab, `${HEADING}.includes("Quokka harbour")`, "The page's own title never came");
    expect(await stored(id)).toMatchObject({ status: "ready", skip_ai: false, kept: false });
    expect(await searched(tab, "lantern", id)).toBeNull();
    expect(await searched(tab, "quokka", id)).toContain("Quokka harbour");
  }, 180_000);

  it("shows its shared title by itself once the setting is turned on while it waits, and again when \"Analyze this\" can't read its page", async () => {
    const [title, address] = ["Copper kettle sale", "https://market.test/rhubarb-page"];
    await setting(false);
    const home = await phone();
    const id = await share(home, title, address);
    for (const row of [await savedRow(home), await homeRow(home, id)]) {
      expect(row).toContain("market.test/rhubarb-page");
      expect(row).not.toContain(title);
    }
    const open = await asPhone(await home.besideIt(), 360);
    expect((await itemPage(open, id)).text).not.toContain(title);
    for (const tab of [home, open]) await tab.run(`(window.sameLoad = true)`);

    const settings = await asPhone(await home.besideIt(), 360);
    await flip(settings, true);
    expect(await stored(id)).toMatchObject({ status: "ready", skip_ai: true, kept: true });
    await home.bringToFront();
    await byItself(home, `${rowOf(id)}?.includes(${JSON.stringify(title)})`, "Home's row never got the title");
    await open.bringToFront();
    await byItself(open, `${HEADING}.includes(${JSON.stringify(title)}) && ${ARTICLE}.includes(${JSON.stringify(NAMED)})`, "The open page never got the title");
    for (const tab of [home, open]) expect(await tab.run(`window.sameLoad`)).toBe(true);

    await flip(settings, false);
    await open.bringToFront();
    await itemPage(open, id);
    await analyze(open, "market.test");
    expect(await readBy({ [address]: { status: 404, body: "Not here" } })).not.toMatch(/copper|kettle/i);
    await byItself(open, `${HEADING}.includes(${JSON.stringify(title)})`, "The shared title never came back");
    expect(await open.run(ARTICLE)).not.toContain("Not analyzed");
    expect(await stored(id)).toMatchObject({ status: "failed", skip_ai: false, unreadable: true, kept: true });
  }, 180_000);

  it("draws a title of markup, hidden characters or one very long word as text, inside the page", async () => {
    await setting(true);
    const tab = await phone(320);
    const markup = `<img src=x onerror="window.hit=1"><script>window.hit=1</script>`;
    for (const [number, sent, drawn] of [
      [1, markup, markup],
      [2, "Pay\u{202E}gnp.exe\u{200B}\u{2066} now\u{0007}", "Paygnp.exe now"],
      [3, "W".repeat(700), "W".repeat(200)],
    ] as const) {
      await tab.open(`${app.base}/`);
      const id = await share(tab, sent, `https://tries.test/${number}`);
      const places = [async () => savedRow(tab), async () => homeRow(tab, id), async () => (await itemPage(tab, id)).text];
      for (const place of places) {
        const text = await place();
        expect(text).toContain(drawn);
        expect(text).toContain("tries.test");
        const page = await tab.run(`({
          hit: window.hit ?? null,
          pictures: document.querySelectorAll('img[src="x"]').length,
          wider: document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth,
          hidden: /[\\u202A-\\u202E\\u2066-\\u2069\\u200B\\u0007]/.test(document.body.innerText),
        })`);
        expect(page, `title ${number}`).toEqual({ hit: null, pictures: 0, wider: false, hidden: false });
      }
    }
  }, 180_000);
});
