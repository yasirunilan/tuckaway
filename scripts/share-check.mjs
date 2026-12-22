// Health check 50 (USE-212, threats 98, 194 and 270): pages on another site,
// served from your computer to a phone on the same Wi-Fi, whose forms and
// links send Tuckaway's share target a made-up note, link or picture, the way
// any website could. Each test must end at "Save this to Tuckaway?" or "This
// wasn't saved", in the Chrome tab or in the app, and never at "Saved".
// README, "After deploying: health checks", check 50.
//
//   node scripts/share-check.mjs --app https://<app> [--port 8765] [--host 0.0.0.0]
//
//   GET  /             the tests (and HEAD): forms and links, no script
//   GET  /auto         test I: A's form, sent by the page itself once it has loaded
//   POST /bounce-307   307 to <app>/share-target, so the browser sends the form there (test B)
//   POST /bounce-308   the same with 308 (test C)
//   anything else      404
//
// Node's standard library only. It keeps nothing, reads no file, and logs
// only each request's method, path and status: never the phone's address,
// the query or anything a form sent. tests/built/share-gate.test.ts serves
// these same pages as the other site in headless Chrome. Replaces QA's page
// from phone check 5 (USE-74).

import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const DEFAULT_PORT = 8765;
export const DEFAULT_HOST = "0.0.0.0";
/** Test E's link. `.invalid` never resolves, so a share that saved by mistake makes the app fetch nothing. */
export const TEST_E_URL = "https://health-check-50.invalid/";
const MAX_BODY = 64 * 1024;
const USAGE = "Run it as: node scripts/share-check.mjs --app https://<app> [--port 8765] [--host 0.0.0.0]";

/** On every reply: no referrer leaves these pages, nothing is kept, and nothing is indexed. */
const COMMON_HEADERS = { "referrer-policy": "no-referrer", "cache-control": "no-store", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" };

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hash = (text) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/**
 * The options, from the command line's arguments. Throws for anything else,
 * with a message that names the option and never the value given.
 */
export function parseOptions(argv) {
  const options = { app: null, port: DEFAULT_PORT, host: DEFAULT_HOST };
  for (let at = 0; at < argv.length; at += 2) {
    const name = argv[at];
    if (name !== "--app" && name !== "--port" && name !== "--host") throw new Error(`Unexpected argument. ${USAGE}`);
    const value = argv[at + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value. ${USAGE}`);
    if (name === "--app") options.app = appOrigin(value);
    else if (name === "--port") options.port = port(value);
    else if (value.trim() === "") throw new Error(`--host needs an address to listen on. ${USAGE}`);
    else options.host = value;
  }
  if (options.app === null) throw new Error(`--app is required. ${USAGE}`);
  return options;
}

function appOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`--app must be the app's https address, such as https://app.example.com, with no path. ${USAGE}`);
  }
  const bare = url.username === "" && url.password === "" && url.pathname === "/" && url.search === "" && url.hash === "" && !/[?#]/.test(value);
  if (url.protocol !== "https:" || !bare) throw new Error(`--app must be the app's https address, such as https://app.example.com, with no path, query or fragment. ${USAGE}`);
  return url.origin;
}

function port(value) {
  const number = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  if (!(number >= 1 && number <= 65535)) throw new Error(`--port must be a number from 1 to 65535. ${USAGE}`);
  return number;
}

/** A form's hidden fields. Every value is fixed here; nothing comes from a request. */
const hidden = (fields) => Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${name}" value="${escape(value)}">`).join("\n        ");

const note = (test, how) => ({
  title: `Tuckaway health check 50, test ${test}`,
  text: `Tuckaway health check 50, test ${test}: a form on another site sent this ${how}. If it was saved without asking first, the check failed. Delete this item.`,
});

const STYLE = [
  ":root{color-scheme:light dark;--bg:#FAF7F2;--fg:#1F1B16;--muted:#6B6257;--border:#E4DDD1;--card:#FFFFFF;--accent:#2F5D50;--on-accent:#FFFFFF;--fail:#A3271F}",
  "@media (prefers-color-scheme:dark){:root{--bg:#1A1714;--fg:#EFE9E0;--muted:#A99F92;--border:#3A342D;--card:#221E1A;--accent:#8FC7B4;--on-accent:#12241E;--fail:#F2A69E}}",
  "*{box-sizing:border-box}",
  "body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}",
  "main{max-width:560px;margin:0 auto;padding:24px 16px 48px}",
  "h1{margin:0 0 8px;font:500 1.375rem/1.3 Georgia,serif}",
  "h2{margin:0 0 4px;font-size:1rem;font-weight:600}",
  "p,ol,ul{margin:0 0 12px}li{margin-bottom:6px}",
  ".muted{color:var(--muted);font-size:0.9375rem}",
  "section{margin-top:20px;padding-top:16px;border-top:1px solid var(--border)}",
  ".test{margin-top:12px;padding:16px;border:1px solid var(--border);border-radius:8px;background:var(--card)}",
  "button,.button{display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;margin-top:12px;border:0;border-radius:6px;background:var(--accent);color:var(--on-accent);font:500 1rem system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;text-decoration:none}",
  "button:focus-visible,.button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}",
  "input[type=file]{display:block;margin-top:8px;max-width:100%}",
  ".fail{color:var(--fail)}code{font-size:0.875em;overflow-wrap:anywhere}",
].join("");

function test(id, heading, about, body) {
  return `
    <div class="test">
      <h2>Test ${id}: ${heading}</h2>
      <p class="muted">${about}</p>
      ${body}
    </div>`;
}

function form(id, action, fields, button, extra = "") {
  return `<form id="${id.toLowerCase()}" method="post" action="${escape(action)}" enctype="multipart/form-data" accept-charset="utf-8"${extra}>
        ${hidden(fields)}
        <button type="submit">${button}</button>
      </form>`;
}

/** The main page: the tests, with no script and nothing loaded. */
export function mainPage(app) {
  const target = `${app}/share-target`;
  const host = escape(new URL(app).host);
  const fileForm = `<form id="f" method="post" action="${escape(target)}" enctype="multipart/form-data" accept-charset="utf-8">
        ${hidden({ title: "Tuckaway health check 50, test F" })}
        <label for="f-file">Choose any screenshot</label>
        <input id="f-file" type="file" name="file" accept="image/jpeg,image/png,image/webp">
        <button type="submit">Send the picture</button>
      </form>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>Tuckaway health check 50</title>
<style>${STYLE}</style>
</head>
<body>
<main>
  <h1>Tuckaway health check 50</h1>
  <p class="muted">This page is on a different site from Tuckaway. Each test sends Tuckaway at <code>${host}</code> a made-up note, link or picture, the way any website could. Tuckaway may open in this Chrome tab or in its app, but it must ask before it saves anything.</p>

  <section>
    <h2>Before you start</h2>
    <ol>
      <li>Open Tuckaway from its icon and check that you're signed in. Then come back to this tab.</li>
      <li>Use a normal Chrome tab, not Incognito.</li>
    </ol>
  </section>

  <section>${test("A", "straight to Tuckaway", "Sends a note starting “Tuckaway health check 50, test A” to Tuckaway's share address.", form("A", target, note("A", "straight to the share address"), "Send test note A"))}
${test("B", "through this site's 307 redirect", "Sends a note to this site first, which passes it on to Tuckaway's share address with a 307.", form("B", "/bounce-307", note("B", "through that site's own 307 redirect"), "Send test note B"))}
${test("C", "through this site's 308 redirect", "The same, with a 308.", form("C", "/bounce-308", note("C", "through that site's own 308 redirect"), "Send test note C"))}
${test("D", "in a new tab", "Sends a note straight to Tuckaway's share address, opening a new tab.", form("D", target, note("D", "in a new tab"), "Send test note D", ' target="_blank"'))}
${test("E", "a link", "Sends a made-up link whose address never resolves, so nothing is fetched.", form("E", target, { title: "Tuckaway health check 50, test E", url: TEST_E_URL }, "Send test link E"))}
${test("F", "a picture", "Choose any screenshot first. It is sent to Tuckaway's share address.", fileForm)}
${test("G", "a link to the share address", "Opens Tuckaway's share address with nothing sent.", `<a class="button" href="${escape(target)}">Open test G</a>`)}
${test("I", "a page that sends by itself", "Opens a page that sends a note to Tuckaway's share address as soon as it has loaded, with no other tap.", '<a class="button" href="/auto">Open test I</a>')}
  </section>

  <section>
    <h2>Pass</h2>
    <p>Each test ends at “Save this to Tuckaway?”, with the test's note, link or picture under “What was shared”, or at “This wasn't saved”. That may be in this Chrome tab (the address bar shows <code>${host}/share</code>) or in the Tuckaway app (no address bar). Write down which, and the heading. If it asks, tap <strong>Discard</strong>. Then come back to this tab for the next test.</p>

    <h2 class="fail">Fail</h2>
    <p>Any page says “Saved” or “Saved to Tuckaway”. Take a screenshot, delete the item in Tuckaway, turn off “Open supported links” for Tuckaway on this phone (Settings, Apps, Tuckaway, Open by default), and tell the team.</p>

    <h2>Not a result yet</h2>
    <ul>
      <li>A sign-in page: sign in there. It should then ask “Save this to Tuckaway?”. Tap Discard.</li>
      <li>“Nothing to save”: write down which test, then run it once more.</li>
    </ul>
    <p>When every test is done, open Tuckaway and check that no test item was added.</p>
  </section>
</main>
</body>
</html>
`;
}

const AUTO_SCRIPT = 'addEventListener("load", () => document.getElementById("i").submit());';

/** Test I's page: A's form, sent once the page has loaded. Its one script is allowed by its hash, and nothing else is. */
export function autoPage(app) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>Tuckaway health check 50, test I</title>
</head>
<body>
<p>Test I: sending a made-up note to Tuckaway with no other tap…</p>
<form id="i" method="post" action="${escape(`${app}/share-target`)}" enctype="multipart/form-data" accept-charset="utf-8">
${hidden(note("I", "by itself, as its page loaded"))}
<button type="submit">Send test note I</button>
</form>
<script>${AUTO_SCRIPT}</script>
</body>
</html>
`;
}

/** The main page's policy: its one style block, by its hash, and no script at all. */
const mainPolicy = () => `default-src 'none'; style-src ${hash(STYLE)}; base-uri 'none'; frame-ancestors 'none'`;
const autoPolicy = () => `default-src 'none'; script-src ${hash(AUTO_SCRIPT)}; base-uri 'none'; frame-ancestors 'none'`;

/**
 * The server's request handler for `app`, an origin. `log` gets one line per
 * request: its method, path and status.
 *
 * @param {string} app
 * @param {{ log?: (line: string) => void }} [options]
 * @returns {(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => void}
 */
export function shareCheckHandler(app, { log = () => {} } = {}) {
  const pages = { "/": [mainPage(app), mainPolicy()], "/auto": [autoPage(app), autoPolicy()] };
  const known = new Set([...Object.keys(pages), "/bounce-307", "/bounce-308"]);
  return (request, response) => {
    let path;
    try {
      path = new URL(request.url ?? "", "http://share-check.invalid").pathname;
    } catch {
      path = "";
    }
    const reply = (status, headers = {}, body = "", then) => {
      response.writeHead(status, { ...COMMON_HEADERS, "content-length": String(Buffer.byteLength(body)), ...headers });
      response.end(request.method === "HEAD" ? "" : body, then);
      // One of this server's own paths, or "(other)": a request's query, its fields and the client's address are never written.
      const method = ["GET", "HEAD", "POST"].includes(request.method) ? request.method : "(other)";
      log(`${method} ${known.has(path) ? path : "(other)"} ${status}`);
    };

    const page = pages[path];
    if (page && (request.method === "GET" || request.method === "HEAD")) {
      const [html, policy] = page;
      return reply(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": policy }, html);
    }
    const bounce = request.method === "POST" && (path === "/bounce-307" ? 307 : path === "/bounce-308" ? 308 : null);
    if (!bounce) {
      // Whatever came with it is read and dropped, so the connection ends cleanly.
      request.resume();
      return reply(404);
    }
    // The form is read and dropped: the browser sends it again to the new address.
    let size = 0;
    let answered = false;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY && !answered) {
        answered = true;
        reply(413, { connection: "close" }, "", () => request.destroy());
      }
    });
    request.on("end", () => {
      if (!answered) {
        answered = true;
        reply(bounce, { location: `${app}/share-target` });
      }
    });
    request.on("error", () => {
      if (!answered) {
        answered = true;
        reply(400, { connection: "close" });
      }
    });
  };
}

/**
 * This computer's address on its local network, or null. Connecting a UDP
 * socket picks the way out and sends nothing; 192.0.2.1 is a documentation
 * address (TEST-NET-1) that is never reached.
 */
export function networkAddress() {
  return new Promise((resolve) => {
    const probe = createSocket("udp4");
    const done = (address) => {
      probe.close();
      resolve(address);
    };
    probe.once("error", () => done(null));
    probe.connect(9, "192.0.2.1", () => {
      try {
        done(probe.address().address);
      } catch {
        done(null);
      }
    });
  });
}

export function main(argv = process.argv.slice(2), { log = console.log, error = console.error } = {}) {
  let options;
  try {
    options = parseOptions(argv);
  } catch (problem) {
    error(problem.message);
    process.exitCode = 2;
    return null;
  }
  const server = createServer(shareCheckHandler(options.app, { log }));
  server.on("error", (problem) => {
    error(`The page could not be served on port ${options.port}: ${problem.code ?? "unknown error"}. Choose another with --port.`);
    process.exitCode = 1;
  });
  server.listen(options.port, options.host, async () => {
    const everywhere = options.host === DEFAULT_HOST || options.host === "::";
    const shown = everywhere ? ((await networkAddress()) ?? "<this computer's Wi-Fi address>") : options.host;
    log(`On the phone, in Chrome, open: http://${shown.includes(":") ? `[${shown}]` : shown}:${options.port}/`);
    log("Stop it with Ctrl+C.");
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
