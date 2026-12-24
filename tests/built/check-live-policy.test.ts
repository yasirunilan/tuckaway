import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";

import { findChrome } from "./chrome";

// `pnpm check:live <address>` loads the sign-in page once in headless Chrome
// and fails on any content security policy violation there (USE-186), run as
// the deployer runs it, against the built app on this computer, never the
// live site. The app is reached through a small proxy here, which passes
// every request on and counts Chrome's page loads. For the failing case it
// plants a picture from another site and a script with no nonce in the
// sign-in page, under the page's own policy; for a page that doesn't load,
// it closes the connection of Chrome's request for it, or answers with
// something that isn't HTTP. A made-up program stands in for a Chrome that
// won't start. Chrome is started through ./chrome-relay.mjs, which notes the
// method of each command check:live sends it: each run must ask for one tab
// and one load of the page, whatever the page does (USE-186 line 4). The run
// gets its own temporary folder, where Chrome's profile goes, and nothing of
// it must be left there. Needs `pnpm build`, the local stack, and Google
// Chrome or Chromium (README, "Checks").

const APP = inject("builtApp");
// The command as package.json runs it, with this Node.
const COMMAND = (JSON.parse(readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["check:live"].split(" ");
// The planted parts carry what a line must never show: a query string and the page's text.
const SECRET_QUERY = "token=made-up-never-shown";
const PAGE_WORDS = "made-up page words never shown";
const PLANTED = `<img src="https://blocked.example/planted.png?${SECRET_QUERY}" alt=""><script>window.__planted = true</script><p hidden>${PAGE_WORDS}</p>`;
const RUN_MS = 90_000;

type Mode = "pass" | "plant" | "drop" | "garble";

let mode: Mode = "pass";
let pageLoads = 0;
let proxy: Server;
let base: string;
let temp: string;
// The relay's launcher, and the file it notes the commands in.
let relayFolder: string;
let relay: string;
let commandsNoted: string;

/** What a request asks for, passed on to the built app as it came, less what describes this hop. */
function passedOn(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (["host", "connection", "content-length", "accept-encoding"].includes(name) || value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

beforeAll(async () => {
  proxy = createServer(async (request, response) => {
    const signIn = request.url === "/sign-in";
    // Chrome's load of a page says so; check:live's own read of it, from Node, doesn't.
    const chromeLoad = signIn && request.headers["sec-fetch-dest"] === "document";
    if (chromeLoad) pageLoads += 1;
    if (chromeLoad && mode === "drop") {
      request.socket.destroy();
      return;
    }
    if (chromeLoad && mode === "garble") {
      request.socket.end("not an answer\r\n\r\n");
      return;
    }
    try {
      const reply = await fetch(`${APP}${request.url}`, { method: request.method, headers: passedOn(request), redirect: "manual" });
      const headers: Record<string, string> = {};
      reply.headers.forEach((value, name) => {
        if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name)) headers[name] = value;
      });
      let body = Buffer.from(await reply.arrayBuffer());
      if (signIn && mode === "plant") body = Buffer.from(body.toString("utf8").replace("</body>", `${PLANTED}</body>`));
      response.writeHead(reply.status, headers);
      response.end(body);
    } catch {
      response.writeHead(502);
      response.end();
    }
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  // The Chrome the other built tests use, behind the relay. Outside the run's
  // temporary folder, which must be left with nothing of Chrome's.
  relayFolder = mkdtempSync(path.join(tmpdir(), "tuckaway-chrome-relay-"));
  relay = path.join(relayFolder, "chrome");
  commandsNoted = path.join(relayFolder, "commands");
  const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const script = path.join(process.cwd(), "tests", "built", "chrome-relay.mjs");
  writeFileSync(relay, `#!/bin/sh\nexec ${[process.execPath, script, findChrome(), commandsNoted].map(quoted).join(" ")} "$@"\n`);
  chmodSync(relay, 0o755);
});

afterAll(async () => {
  await new Promise((resolve) => proxy?.close(resolve));
  if (relayFolder) rmSync(relayFolder, { recursive: true, force: true });
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

/** check:live against the proxy, as the deployer runs it, with no secret set and a temporary folder of its own. */
function checkLive(chromePath = relay): Promise<{ status: number | null; out: string; printed: string }> {
  temp = mkdtempSync(path.join(tmpdir(), "tuckaway-check-live-policy-"));
  pageLoads = 0;
  rmSync(commandsNoted, { force: true });
  // NODE_ENV only because the project's types require it; HOME for where Chrome is looked for.
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "", NODE_ENV: "test", HOME: process.env.HOME ?? "", TMPDIR: temp, ...(chromePath ? { CHROME_PATH: chromePath } : {}) };
  return new Promise((resolve, reject) => {
    expect(COMMAND[0]).toBe("node");
    const child = spawn(process.execPath, [...COMMAND.slice(1), base], { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`check:live took more than ${RUN_MS / 1000} seconds`));
    }, RUN_MS);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, out, printed: `${out}\n${err}` });
    });
  });
}

/** The lines check:live printed about the sign-in page in Chrome. */
const chromeLines = (out: string) => out.split("\n").filter((line) => /^ {2}(VIOLATION|NOT RUN|no violation)/.test(line));
const profilesLeft = () => readdirSync(temp).filter((name) => name.startsWith("tuckaway-chrome-"));
/** The methods of the commands check:live sent Chrome, in order. */
const commandsSent = () => (existsSync(commandsNoted) ? readFileSync(commandsNoted, "utf8").split("\n").filter(Boolean) : []);

/** One tab, one load of the page and no reload, as check:live asked of Chrome. */
function expectOneLoadAsked() {
  const sent = commandsSent();
  expect(sent.filter((method) => method === "Target.createTarget")).toHaveLength(1);
  expect(sent.filter((method) => method === "Page.navigate")).toHaveLength(1);
  expect(sent).not.toContain("Page.reload");
  expect(sent).not.toContain("Page.navigateToHistoryEntry");
  expect(sent).not.toContain("?");
  expect(sent).toContain("Browser.close");
}

describe("pnpm check:live in Chrome, against the built app on this computer", { timeout: RUN_MS + 15_000 }, () => {
  it("passes the built sign-in page, in one load in Chrome, and leaves no profile behind", async () => {
    mode = "pass";
    const run = await checkLive();
    expect(chromeLines(run.out)).toEqual(["  no violation, in one load of the sign-in page"]);
    expect(run.out).toContain("Nothing secret was found.");
    expect(run.status).toBe(0);
    expect(pageLoads).toBe(1);
    expectOneLoadAsked();
    expect(profilesLeft()).toEqual([]);
  });

  it("fails on a planted picture from another site and a script with no nonce, naming each by directive, origin and path only", async () => {
    mode = "plant";
    const run = await checkLive();
    const lines = chromeLines(run.out);
    expect(lines).toEqual(["  VIOLATION: img-src refused https://blocked.example/planted.png", "  VIOLATION: script-src-elem refused inline"]);
    expect(run.printed).toContain("Chrome refused something on the sign-in page under its content security policy.");
    expect(run.printed).not.toContain("made-up-never-shown");
    expect(run.printed).not.toContain(PAGE_WORDS);
    expect(run.out).not.toContain("Nothing secret was found.");
    expect(run.status).toBe(1);
    expect(pageLoads).toBe(1);
    expectOneLoadAsked();
    expect(profilesLeft()).toEqual([]);
  });

  it("says the policy check wasn't run, and fails, when the page doesn't load in Chrome, with no retry", async () => {
    mode = "garble";
    const run = await checkLive();
    expect(chromeLines(run.out)).toEqual([expect.stringMatching(/^ {2}NOT RUN: Chrome could not load http:\/\/127\.0\.0\.1:\d+\/sign-in: net::ERR_INVALID_HTTP_RESPONSE$/)]);
    expect(run.printed).toContain("The policy check in Chrome was not run, so it is not known whether the sign-in page keeps to its policy.");
    expect(run.out).not.toContain("Nothing secret was found.");
    expect(run.status).toBe(1);
    expect(pageLoads).toBe(1);
    expectOneLoadAsked();
    expect(profilesLeft()).toEqual([]);
  });

  it("says the policy check wasn't run, and fails, when the connection closes with no answer; Chrome's own network code sends that request once more", async () => {
    mode = "drop";
    const run = await checkLive();
    expect(chromeLines(run.out)).toEqual([expect.stringMatching(/^ {2}NOT RUN: Chrome could not load http:\/\/127\.0\.0\.1:\d+\/sign-in: net::ERR_EMPTY_RESPONSE$/)]);
    expect(run.status).toBe(1);
    // One load asked for. Chrome's network code resends a request whose
    // connection closed before any byte of an answer, once, on a new
    // connection: part of the one load, and no more (USE-186 line 4, 21:03).
    expectOneLoadAsked();
    expect(pageLoads).toBeGreaterThanOrEqual(1);
    expect(pageLoads).toBeLessThanOrEqual(2);
    expect(profilesLeft()).toEqual([]);
  });

  it("says the policy check wasn't run, and fails, when Chrome won't start", async () => {
    mode = "pass";
    const folder = mkdtempSync(path.join(tmpdir(), "tuckaway-no-chrome-"));
    try {
      const program = path.join(folder, "chrome");
      writeFileSync(program, "#!/bin/sh\nexit 1\n");
      chmodSync(program, 0o755);
      const run = await checkLive(program);
      expect(chromeLines(run.out)).toEqual([expect.stringMatching(/^ {2}NOT RUN: Chrome did not start from /)]);
      expect(run.status).toBe(1);
      expect(pageLoads).toBe(0);
      expect(profilesLeft()).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
