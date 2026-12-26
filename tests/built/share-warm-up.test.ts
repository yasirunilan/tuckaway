import { randomUUID } from "node:crypto";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { shareCheckHandler } from "../../scripts/share-check.mjs";
import { signIn, type SessionUser } from "../db/app-session";
import { createAccount, deleteAccount, keyOf, PNG, type TestUser } from "../db/helpers";
import { type Chrome, type ChromeTab, launchChrome } from "./chrome";
import { startBuiltApp, type BuiltApp } from "./start-app";

// A share starts the function that will save it (USE-172, decision 209,
// threat 98). At every post to /share-target the share worker sends
// GET /api/capture, and GET /api/capture/upload when it keeps a picture, with
// no cookie and nothing from the share. Another site's form post sends the
// same, and still saves nothing (decision 187).
//
// The built app runs in headless Chrome (./chrome.ts) with the worker
// registered and an account signed in, behind a pass-through on this
// computer that records every request that reaches the server: its method,
// its address, whether it carried a cookie and how many bytes of body. The
// worker's own requests are not the page's, so the pass-through is where they
// show. A running worker warms each path at most once a minute, so each test
// stops it first, and the share starts it afresh.
//
// Needs `pnpm build`, the local stack, and Google Chrome or Chromium
// (README, "Checks").

const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const ASK = "Save this to Tuckaway?";
const HEADING = `document.querySelector("h1")?.textContent ?? ""`;
const SETTLED = `(${HEADING}) !== "" && (${HEADING}) !== "Saving to Tuckaway"`;
const PICTURE = PNG.toString("base64");
const WARM_UPS = ["GET /api/capture", "GET /api/capture/upload"];

/** A request as it reached the server through the pass-through. */
type Arrived = { method: string; path: string; cookie: boolean; bodyBytes: number };

let app: BuiltApp;
let front: Server;
let base: string;
let origin: string;
const arrived: Arrived[] = [];
let site: string;
let siteServer: Server;
let accountId: string | undefined;
let user: SessionUser;
let chrome: Chrome;
/** The phone's browser: a normal tab. */
let browser: ChromeTab;
/** The installed app's window on an Android phone, in the same browser. */
let appWindow: ChromeTab;

/** Passes every request on to the app unchanged, and its reply back, noting what arrived. */
function passThrough(to: URL) {
  return (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const entry: Arrived = { method: incoming.method ?? "", path: incoming.url ?? "", cookie: incoming.headers.cookie !== undefined, bodyBytes: 0 };
    arrived.push(entry);
    incoming.on("data", (chunk: Buffer) => (entry.bodyBytes += chunk.length));
    const onward = request({ host: to.hostname, port: to.port, method: incoming.method, path: incoming.url, headers: incoming.headers }, (reply) => {
      outgoing.writeHead(reply.statusCode ?? 502, reply.rawHeaders);
      reply.pipe(outgoing);
    });
    onward.on("error", () => outgoing.destroy());
    incoming.pipe(onward);
  };
}

beforeAll(async () => {
  app = await startBuiltApp({ CONTENT_KEY: process.env.CONTENT_KEY!, CONTENT_KEY_CHECK: process.env.CONTENT_KEY_CHECK!, SUPABASE_SECRET_KEY: local.serviceRoleKey });
  front = createServer(passThrough(new URL(app.base)));
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  origin = new URL(base).origin;

  const id = (accountId = await createAccount(`share-warm-up-${randomUUID()}@example.com`));
  await keyOf(id);
  // "Don't analyze" by default, so the one save queues no job.
  await sql`insert into public.user_settings (user_id, skip_ai_by_default) values (${id}, true)`;
  user = await signIn({ id } as TestUser, { secure: true });

  siteServer = createServer(shareCheckHandler(base));
  await new Promise<void>((resolve) => siteServer.listen(0, "127.0.0.1", resolve));
  site = `http://localhost:${(siteServer.address() as AddressInfo).port}`;

  chrome = await launchChrome();
  browser = await chrome.newTab();
  await browser.setCookies(base, user.jar);
  appWindow = await browser.besideIt();
  await appWindow.actAsAndroidApp();
  await browser.open(`${base}/`);
  await browser.waitFor(`navigator.serviceWorker.getRegistration("/share").then((found) => Boolean(found?.active))`, "The share worker was not registered and active");
  await appWindow.open(`${base}/`);
  await browser.send("ServiceWorker.enable");
}, 90_000);

afterAll(async () => {
  await chrome?.close();
  await new Promise((resolve) => (front ? front.close(resolve) : resolve(undefined)));
  app?.stop();
  await new Promise((resolve) => (siteServer ? siteServer.close(resolve) : resolve(undefined)));
  if (accountId) await deleteAccount(accountId);
  await sql.end();
});

async function itemCount(): Promise<number> {
  const [{ count }] = await sql<{ count: number }[]>`select count(*)::int as count from public.items where user_id = ${user.id}`;
  return count;
}

/** The worker of this browser stopped, so the next share starts it with nothing warmed. */
async function freshWorker() {
  await browser.send("ServiceWorker.stopAllWorkers");
}

/** What reached the server since `since` requests had, to the save's two paths. */
const toTheSave = (since: number) => arrived.slice(since).filter((entry) => new URL(entry.path, base).pathname.startsWith("/api/capture"));

/** Waits until the warm-ups `expected` have reached the server since `since`. */
async function warmUpsArrive(since: number, expected: string[]) {
  const deadline = Date.now() + 10_000;
  const seen = () => toTheSave(since).filter((entry) => entry.method === "GET").map((entry) => `${entry.method} ${entry.path}`);
  while (Date.now() < deadline && expected.some((one) => !seen().includes(one))) await new Promise((resolve) => setTimeout(resolve, 100));
  expect(seen().sort()).toEqual([...expected].sort());
}

describe("the share worker's warm-ups (USE-172)", () => {
  it("at another site's form with a picture, warm both paths with no cookie and no body, and nothing is saved", async () => {
    await freshWorker();
    const before = await itemCount();
    const since = arrived.length;
    const sent = browser.requests().length;
    await browser.bringToFront();
    await browser.load(`${site}/`, `document.getElementById("f") !== null`);
    await browser.run(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(PICTURE)}), (char) => char.charCodeAt(0));
      const files = new DataTransfer();
      files.items.add(new File([bytes], "made-up.png", { type: "image/png" }));
      document.getElementById("f-file").files = files.files;
      document.getElementById("f").submit();
    })()`);
    await browser.waitFor(`location.origin === ${JSON.stringify(origin)} && location.pathname === "/share" && ${SETTLED}`, "The share page did not settle");
    expect(await browser.run(HEADING)).toBe(ASK);

    await warmUpsArrive(since, WARM_UPS);
    for (const entry of toTheSave(since)) expect(entry).toMatchObject({ method: "GET", cookie: false, bodyBytes: 0 });
    // The worker's, not the page's: the page sent neither.
    expect(browser.requests().slice(sent).filter((one) => new URL(one.url).pathname.startsWith("/api/capture"))).toEqual([]);
    expect(await itemCount()).toBe(before);

    await browser.run(`[...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Discard").click()`);
    await browser.waitFor(`(${HEADING}) === "Discarded"`, "Discard did not discard");
  });

  it("at a note shared in the app's window, warm only the save's path, before the page's own save", async () => {
    await freshWorker();
    const before = await itemCount();
    await appWindow.bringToFront();
    await appWindow.open(`${base}/`);
    const since = arrived.length;
    // Chrome's share sheet posts to the share target from the app's own window; a form on the app's page does the same.
    await appWindow.run(`(() => {
      const form = document.createElement("form");
      form.method = "post";
      form.enctype = "multipart/form-data";
      form.action = "/share-target";
      for (const [name, value] of [["title", "Warm-up check"], ["text", "A made-up note, shared inside the app's window"]]) {
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = name;
        field.value = value;
        form.append(field);
      }
      document.body.append(form);
      form.submit();
    })()`);
    await appWindow.waitFor(`location.origin === ${JSON.stringify(origin)} && location.pathname === "/share" && ${SETTLED}`, "The share page did not settle");
    expect(await appWindow.run(HEADING)).toBe("Saved to Tuckaway");

    await warmUpsArrive(since, ["GET /api/capture"]);
    const order = toTheSave(since).map((entry) => `${entry.method} ${entry.path} ${entry.cookie ? "with" : "without"} a cookie`);
    expect(order).toEqual(["GET /api/capture without a cookie", "POST /api/capture with a cookie"]);
    expect(toTheSave(since)[0].bodyBytes).toBe(0);
    expect(await itemCount()).toBe(before + 1);
  });
});
