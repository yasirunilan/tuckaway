import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, expect, it } from "vitest";

import { type Chrome, launchChrome } from "./chrome";

// What the error of a page load that runs out of time says (USE-421), with the
// installed Chrome and a small server of this file's own: twice on 30 December
// 2026 a page didn't come through, and the error couldn't say whether a file,
// the page or Chrome was stuck. The load's limit is a second here, not 20.
// Needs Google Chrome or Chromium (README, "Checks"); the built app and the
// stack aren't used.

const HEADER = "MADE-UP-HEADER";
const QUERY = "MADE-UP-QUERY";
const WORDS = "MADE-UP-WORDS";
const page = (title: string, script: string) => `<!doctype html><title>${title}</title><p>${WORDS}</p>${script}`;
const PAGES: Record<string, string> = {
  // Its script's answer begins and never ends.
  "/waits": page("Waits", `<script async src="/never.js?${QUERY}"></script><script>void fetch("/silent?${QUERY}")</script>`),
  // It stops while it is being read, so its load never ends.
  "/stuck": page("Stuck", "<script>for (;;);</script>"),
  // It stops just after its load has ended.
  "/stops": page("Stops", `<script>addEventListener("load", () => setTimeout(() => { for (;;); }, 50))</script>`),
  // A frame in it is never answered.
  "/framed": page("Framed", `<iframe src="/silent-frame?${QUERY}"></iframe>`),
  // It moves on before its load has ended, with a request still open.
  "/moves": page("Moves", `<script>void fetch("/silent-before?${QUERY}"); location.replace("/moved")</script>`),
  "/moved": page("Moved", `<img src="/silent-after?${QUERY}">`),
};

let server: Server;
let base = "";
let chrome: Chrome;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url!.split("?")[0];
    if (path.startsWith("/silent")) return;
    if (path === "/never.js") response.writeHead(200, { "content-type": "text/javascript", "content-length": "10", "x-made-up": HEADER }).write("//");
    else response.writeHead(200, { "content-type": "text/html", "x-made-up": HEADER }).end(PAGES[path] ?? page("Plain", ""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  chrome = await launchChrome({ loadMs: 1_000 });
});

afterAll(async () => {
  await chrome?.close();
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
});

/** The lines of the error that loading `address`, or waiting for `condition` after it, ends with. Nothing private is in any of them. */
async function errorOf(address: string, condition = "true", by = chrome): Promise<string[]> {
  const tab = await by.newTab();
  const error = await tab.load(`${base}${address}`, condition).then(
    () => new Error("nothing went wrong"),
    (thrown: Error) => thrown,
  );
  for (const secret of [HEADER, QUERY, WORDS]) expect(error.message.replaceAll(`${base}${address}`, "")).not.toContain(secret);
  return error.message.split("\n");
}

/** Without the seconds, which differ from run to run. */
const timeless = (lines: string[]) => lines.map((line) => line.replace(/open for \d+\.\d s/, "open for N s"));

it("names the requests that never ended, and says that the page still answers", async () => {
  const [first, state, heading, ...open] = await errorOf("/waits");
  expect([first, state, heading]).toEqual([`Chrome gave no load event for ${base}/waits within 1 seconds.`, 'The page still answered: its document.readyState was "interactive".', "Requests that hadn't ended:"]);
  expect(timeless(open).sort()).toEqual(["  /never.js (Script), open for N s, its answer had begun", "  /silent (Fetch), open for N s, no answer seen"]);
});

it("names the page's own request when the server never answers it", async () => {
  // Its own Chrome: in the other cases a slow answer to the navigation must not end the load.
  const hurried = await launchChrome({ navigateMs: 1_000 });
  try {
    expect(timeless(await errorOf(`/silent?${QUERY}`, "true", hurried))).toEqual([
      "Chrome did not answer Page.navigate within 1 seconds.",
      "The page wasn't asked how far it had loaded: it hadn't begun.",
      "Requests that hadn't ended:",
      "  /silent (Document), open for N s, no answer seen",
    ]);
  } finally {
    await hurried.close();
  }
});

it("names the request of a frame in the page", async () => {
  const [, , ...open] = await errorOf("/framed");
  expect(timeless(open)).toEqual(["Requests that hadn't ended:", "  /silent-frame (Document), open for N s, no answer seen"]);
});

it("once a page has moved on to another, names what that one waits for, and nothing that the first left behind", async () => {
  const [first, state, ...open] = await errorOf("/moves");
  expect([first, state]).toEqual([`Chrome gave no load event for ${base}/moves within 1 seconds.`, 'The page still answered: its document.readyState was "interactive".']);
  expect(timeless(open)).toEqual(["Requests that hadn't ended:", "  /silent-after (Image), open for N s, no answer seen"]);
});

it("says that a page gives no answer, when it stops before its load has ended", async () => {
  const [first, state] = await errorOf("/stuck");
  expect([first, state]).toEqual([`Chrome gave no load event for ${base}/stuck within 1 seconds.`, "The page gave no answer within 2 seconds when asked how far it had loaded."]);
});

it("says so too when it stops after its load has ended", async () => {
  const [first, state] = await errorOf("/stops", `document.title === "Another page"`);
  expect([first, state]).toEqual([`${base}/stops did not reach document.title === "Another page" within 1 seconds.`, "The page gave no answer within 2 seconds when asked how far it had loaded."]);
  // The page is asked first whether the condition holds, and that call has 15 seconds of its own.
}, 60_000);

it("says that the page still answers, when only what is waited for doesn't come", async () => {
  const [first, state] = await errorOf("/plain", `document.title === "Another page"`);
  expect([first, state]).toEqual([`${base}/plain did not reach document.title === "Another page" within 1 seconds.`, 'The page still answered: its document.readyState was "complete".']);
});
