import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";

import { afterAll, beforeAll, expect, it } from "vitest";

import { type Chrome, describeOpen, launchChrome, type LoadLimits, type OpenRequest } from "./chrome";

// What the error of a page load that runs out of time says (USE-421), with the
// installed Chrome and a small server of this file's own: twice on 30 December
// 2026 a page didn't come through, and the error couldn't say whether a file,
// the page or Chrome was stuck. The limit that a case is about is a second
// here, not 15 or 20, and the error isn't made before Chrome has reported what
// it is to name: these cases don't test how fast Chrome is (USE-425).
// Needs Google Chrome or Chromium (README, "Checks"); the built app and the
// stack aren't used.

const HEADER = "MADE-UP-HEADER";
const QUERY = "MADE-UP-QUERY";
const WORDS = "MADE-UP-WORDS";
const page = (title: string, script: string) => `<!doctype html><title>${title}</title><p>${WORDS}</p>${script}`;
/** Runs `script` once the page has been read: a request that it sends shows that `document.readyState` is past "loading". */
const onceRead = (script: string) => `<script>addEventListener("DOMContentLoaded", () => { ${script} })</script>`;
const PAGES: Record<string, string> = {
  // Its script's answer begins and never ends.
  "/waits": page("Waits", `<script async src="/never.js?${QUERY}"></script>${onceRead(`void fetch("/silent?${QUERY}")`)}`),
  // It stops while it is being read, so its load never ends. The server hears of it just before.
  "/stuck": page("Stuck", `<script>navigator.sendBeacon("/silent-stop"); for (;;);</script>`),
  // A frame in it is never answered.
  "/framed": page("Framed", `<iframe src="/silent-frame?${QUERY}"></iframe>`),
  // It moves on before its load has ended, with a request still open.
  "/moves": page("Moves", `<script>void fetch("/silent-before?${QUERY}"); location.replace("/moved")</script>`),
  "/moved": page("Moved", onceRead(`document.body.append(Object.assign(new Image(), { src: "/silent-after?${QUERY}" }))`)),
};

let server: Server;
const asked: string[] = [];
let base = "";
let chrome: Chrome;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url!.split("?")[0];
    asked.push(path);
    if (path.startsWith("/silent")) return;
    if (path === "/never.js") response.writeHead(200, { "content-type": "text/javascript", "content-length": "10", "x-made-up": HEADER }).write("//");
    else response.writeHead(200, { "content-type": "text/html", "x-made-up": HEADER }).end(PAGES[path] ?? page("Plain", ""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  chrome = await launchChrome();
});

afterAll(async () => {
  await chrome?.close();
  server?.closeAllConnections();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
});

/** The lines of the error that loading `address`, or waiting for `condition` after it, ends with. Nothing private is in any of them. */
async function errorOf(address: string, limits: LoadLimits, condition = "true"): Promise<string[]> {
  const tab = await chrome.newTab();
  const error = await tab.load(`${base}${address}`, condition, limits).then(
    () => new Error("nothing went wrong"),
    (thrown: Error) => thrown,
  );
  for (const secret of [HEADER, QUERY, WORDS]) expect(error.message.replaceAll(`${base}${address}`, "")).not.toContain(secret);
  return error.message.split("\n");
}

/** Without the seconds, which differ from run to run, and in one order. */
const timeless = (lines: string[]) => lines.map((line) => line.replace(/open for \d+\.\d s/, "open for N s")).sort();

/** Whether Chrome has reported all that an error is to say of the open requests, and nothing else: `lines`. */
const reported = (lines: string[]) => (open: readonly OpenRequest[]) => isDeepStrictEqual(timeless(describeOpen(open, Date.now()).split("\n").slice(1)), lines);

it("names the requests that never ended, and says that the page still answers", async () => {
  const lines = ["  /never.js (Script), open for N s, its answer had begun", "  /silent (Fetch), open for N s, no answer seen"];
  const [first, state, heading, ...open] = await errorOf("/waits", { loadMs: 1_000, explainOnce: reported(lines) });
  expect([first, state, heading]).toEqual([`Chrome gave no load event for ${base}/waits within 1 seconds.`, 'The page still answered: its document.readyState was "interactive".', "Requests that hadn't ended:"]);
  expect(timeless(open)).toEqual(lines);
});

it("names the page's own request when the server never answers it", async () => {
  const lines = ["  /silent (Document), open for N s, no answer seen"];
  const [first, state, heading, ...open] = await errorOf(`/silent?${QUERY}`, { navigateMs: 1_000, explainOnce: reported(lines) });
  expect([first, state, heading]).toEqual(["Chrome did not answer Page.navigate within 1 seconds.", "The page wasn't asked how far it had loaded: it hadn't begun.", "Requests that hadn't ended:"]);
  expect(timeless(open)).toEqual(lines);
});

it("names the request of a frame in the page", async () => {
  const lines = ["  /silent-frame (Document), open for N s, no answer seen"];
  const [, , heading, ...open] = await errorOf("/framed", { loadMs: 1_000, explainOnce: reported(lines) });
  expect(heading).toBe("Requests that hadn't ended:");
  expect(timeless(open)).toEqual(lines);
});

it("once a page has moved on to another, names what that one waits for, and nothing that the first left behind", async () => {
  const lines = ["  /silent-after (Image), open for N s, no answer seen"];
  const [first, state, heading, ...open] = await errorOf("/moves", { loadMs: 1_000, explainOnce: reported(lines) });
  expect([first, state, heading]).toEqual([`Chrome gave no load event for ${base}/moves within 1 seconds.`, 'The page still answered: its document.readyState was "interactive".', "Requests that hadn't ended:"]);
  expect(timeless(open)).toEqual(lines);
});

it("says that a page gives no answer, when it stops before its load has ended", async () => {
  const [first, state] = await errorOf("/stuck", { loadMs: 1_000, explainOnce: () => asked.includes("/silent-stop") });
  expect([first, state]).toEqual([`Chrome gave no load event for ${base}/stuck within 1 seconds.`, "The page gave no answer within 2 seconds when asked how far it had loaded."]);
});

it("says so too when it stops after its load has ended", async () => {
  // What is waited for is what stops the page here, so that it stops neither before its load has ended nor too late.
  const stop = "(() => { for (;;); })()";
  const [first, state] = await errorOf("/plain", { untilMs: 1_000 }, stop);
  expect([first, state]).toEqual([`${base}/plain did not reach ${stop} within 1 seconds.`, "The page gave no answer within 2 seconds when asked how far it had loaded."]);
  // That call has 15 seconds of its own.
}, 60_000);

it("says that the page still answers, when only what is waited for doesn't come", async () => {
  const [first, state] = await errorOf("/plain", { untilMs: 1_000 }, `document.title === "Another page"`);
  expect([first, state]).toEqual([`${base}/plain did not reach document.title === "Another page" within 1 seconds.`, 'The page still answered: its document.readyState was "complete".']);
});
