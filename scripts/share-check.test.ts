import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { autoPage, mainPage, parseOptions, shareCheckHandler, TEST_E_URL } from "./share-check.mjs";

// Health check 50's pages (USE-212): what another site's forms send to the
// share target, and nothing more. The handler is called with requests made in
// memory, so no test opens a port or reaches the network.

const APP = "https://app.example.com";
const TARGET = `${APP}/share-target`;

type Reply = { status: number; headers: Record<string, string>; body: string; logs: string[] };

/** One request to the handler, answered in memory. */
function send(method: string, url: string, body = ""): Promise<Reply> {
  const logs: string[] = [];
  const handle = shareCheckHandler(APP, { log: (line: string) => logs.push(line) });
  const request = Object.assign(Readable.from(body === "" ? [] : [Buffer.from(body)]), { method, url, headers: {} });
  return new Promise((resolve) => {
    let status = 0;
    let headers: Record<string, string> = {};
    const response = {
      writeHead(code: number, given: Record<string, string>) {
        status = code;
        headers = given;
      },
      end(text: string, then?: () => void) {
        resolve({ status, headers, body: text, logs });
        then?.();
      },
    };
    handle(request as unknown as IncomingMessage, response as unknown as ServerResponse);
  });
}

const unescape = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const attributes = (tag: string) => Object.fromEntries([...tag.matchAll(/([a-z][a-z-]*)="([^"]*)"/g)].map(([, name, value]) => [name, unescape(value)]));

/** Each form on a page: its attributes, and its inputs' attributes. */
function forms(html: string) {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map(([, tag, inside]) => ({
    ...attributes(tag),
    inputs: [...inside.matchAll(/<input\b([^>]*)>/g)].map(([, input]) => attributes(input)),
  }));
}

const fields = (test: string, how: string) => [
  { type: "hidden", name: "title", value: `Tuckaway health check 50, test ${test}` },
  { type: "hidden", name: "text", value: `Tuckaway health check 50, test ${test}: a form on another site sent this ${how}. If it was saved without asking first, the check failed. Delete this item.` },
];
const FORM = { method: "post", enctype: "multipart/form-data", "accept-charset": "utf-8" };

describe("the main page", () => {
  it("is sent with no referrer, no caching and no indexing, and its own policy", async () => {
    const page = await send("GET", "/");
    expect(page.status).toBe(200);
    expect(page.headers).toMatchObject({ "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer", "cache-control": "no-store", "x-robots-tag": "noindex" });
    expect(page.body).toContain('<meta name="referrer" content="no-referrer">');
    expect(page.body).toBe(mainPage(APP));
  });

  it("holds no script and loads nothing, and its policy allows no script", async () => {
    const { body, headers } = await send("GET", "/");
    expect(body).not.toMatch(/<script/i);
    expect(body).not.toMatch(/\bsrc=/i);
    expect(body).not.toMatch(/<link|<img|<iframe|url\(|@import/i);
    const style = /<style>([\s\S]*?)<\/style>/.exec(body)![1];
    const digest = createHash("sha256").update(style).digest("base64");
    expect(headers["content-security-policy"]).toBe(`default-src 'none'; style-src 'sha256-${digest}'; base-uri 'none'; frame-ancestors 'none'`);
  });

  it("answers HEAD with the headers and no body", async () => {
    const head = await send("HEAD", "/");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    expect(head.headers["content-length"]).toBe(String(Buffer.byteLength(mainPage(APP))));
  });

  it("has tests A to F as forms that post multipart to the share target or a bounce, with fixed fields", () => {
    expect(forms(mainPage(APP))).toEqual([
      { id: "a", ...FORM, action: TARGET, inputs: fields("A", "straight to the share address") },
      { id: "b", ...FORM, action: "/bounce-307", inputs: fields("B", "through that site's own 307 redirect") },
      { id: "c", ...FORM, action: "/bounce-308", inputs: fields("C", "through that site's own 308 redirect") },
      { id: "d", ...FORM, action: TARGET, target: "_blank", inputs: fields("D", "in a new tab") },
      {
        id: "e",
        ...FORM,
        action: TARGET,
        inputs: [
          { type: "hidden", name: "title", value: "Tuckaway health check 50, test E" },
          { type: "hidden", name: "url", value: TEST_E_URL },
        ],
      },
      {
        id: "f",
        ...FORM,
        action: TARGET,
        inputs: [
          { type: "hidden", name: "title", value: "Tuckaway health check 50, test F" },
          { id: "f-file", type: "file", name: "file", accept: "image/jpeg,image/png,image/webp" },
        ],
      },
    ]);
    expect(TEST_E_URL).toBe("https://health-check-50.invalid/");
  });

  it("has tests G and I as plain links: the share target, and the page that sends by itself", () => {
    const links = [...mainPage(APP).matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].map(([, tag, text]) => [attributes(tag).href, text]);
    expect(links).toEqual([
      [TARGET, "Open test G"],
      ["/auto", "Open test I"],
    ]);
  });

  it("names the app by its host, in the words that say how to tell a pass from a fail", () => {
    const text = mainPage(APP);
    expect(text).toContain("<code>app.example.com/share</code>");
    expect(text).toContain("Save this to Tuckaway?");
    expect(text).toContain("This wasn't saved");
    expect(text).toContain("Any page says “Saved” or “Saved to Tuckaway”.");
  });
});

describe("test I's page", () => {
  it("is A's form with one inline script that sends it once loaded, allowed by its hash and nothing else", async () => {
    const page = await send("GET", "/auto");
    expect(page.status).toBe(200);
    expect(page.body).toBe(autoPage(APP));
    expect(page.headers).toMatchObject({ "referrer-policy": "no-referrer", "cache-control": "no-store", "x-robots-tag": "noindex" });
    const scripts = [...page.body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    const [[, scriptAttributes, script]] = scripts;
    expect(scriptAttributes).toBe("");
    expect(script).toBe('addEventListener("load", () => document.getElementById("i").submit());');
    const digest = createHash("sha256").update(script).digest("base64");
    expect(page.headers["content-security-policy"]).toBe(`default-src 'none'; script-src 'sha256-${digest}'; base-uri 'none'; frame-ancestors 'none'`);
    expect(page.body).not.toMatch(/\bsrc=/i);
    expect(forms(page.body)).toEqual([{ id: "i", ...FORM, action: TARGET, inputs: fields("I", "by itself, as its page loaded") }]);
  });
});

describe("the addresses in the pages", () => {
  it.each([
    ["the main page", mainPage(APP)],
    ["test I's page", autoPage(APP)],
  ])("%s hold none but the share target, the two bounces, test I's page and test E's link", (_page, html) => {
    const linked = [...html.matchAll(/\b(?:href|action|src|formaction)="([^"]*)"/g)].map(([, value]) => unescape(value));
    expect(new Set(linked).size).toBeGreaterThan(0);
    for (const value of linked) expect([TARGET, "/bounce-307", "/bounce-308", "/auto"]).toContain(value);
    const written = [...html.matchAll(/\b(?:https?:)?\/\/[^\s"'<>]+/g)].map(([found]) => unescape(found));
    for (const value of written) expect([TARGET, TEST_E_URL]).toContain(value);
  });
});

describe("the bounces", () => {
  it.each([
    ["/bounce-307", 307],
    ["/bounce-308", 308],
  ])("POST %s reads the form and answers %i to exactly the share target", async (path, status) => {
    const reply = await send("POST", path, "--x\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nmade-up\r\n--x--\r\n");
    expect(reply.status).toBe(status);
    expect(reply.headers.location).toBe(TARGET);
    expect(reply.headers).toMatchObject({ "referrer-policy": "no-referrer", "cache-control": "no-store" });
  });

  it("refuses a body over 64 KB", async () => {
    const reply = await send("POST", "/bounce-307", "x".repeat(64 * 1024 + 1));
    expect(reply.status).toBe(413);
    expect(reply.headers.location).toBeUndefined();
  });

  it.each([
    ["GET", "/bounce-307"],
    ["GET", "/bounce-308"],
    ["POST", "/"],
    ["POST", "/auto"],
    ["POST", "/share-target"],
    ["GET", "/share-target"],
    ["GET", "/index.html"],
    ["PUT", "/bounce-307"],
    ["DELETE", "/"],
  ])("answers 404 to %s %s", async (method, path) => {
    const reply = await send(method, path, method === "GET" ? "" : "made-up");
    expect(reply.status).toBe(404);
    expect(reply.headers.location).toBeUndefined();
  });
});

describe("what it logs", () => {
  it("only the method, its own path and the status: never a query, a field or an unknown path", async () => {
    const marker = "marker-7f3a";
    expect((await send("POST", `/bounce-307?${marker}`, `title=${marker}`)).logs).toEqual(["POST /bounce-307 307"]);
    expect((await send("GET", `/?${marker}`)).logs).toEqual(["GET / 200"]);
    expect((await send("GET", `/${marker}`)).logs).toEqual(["GET (other) 404"]);
    expect((await send(marker, "/")).logs).toEqual(["(other) / 404"]);
  });
});

describe("the options", () => {
  it("take the app's https address, with or without a slash, and a port and host", () => {
    expect(parseOptions(["--app", APP])).toEqual({ app: APP, port: 8765, host: "0.0.0.0" });
    expect(parseOptions(["--app", `${APP}/`, "--port", "9000", "--host", "127.0.0.1"])).toEqual({ app: APP, port: 9000, host: "127.0.0.1" });
    expect(parseOptions(["--app", "https://app.example.com:8443"]).app).toBe("https://app.example.com:8443");
  });

  it.each([
    ["http:", "http://app.example.com"],
    ["a path", "https://app.example.com/share"],
    ["a query", "https://app.example.com/?x=1"],
    ["an empty query", "https://app.example.com/?"],
    ["a fragment", "https://app.example.com/#x"],
    ["a user name", "https://someone@app.example.com"],
    ["junk", "not an address"],
    ["another scheme", "javascript:alert(1)"],
  ])("refuse --app with %s, naming the option and never the value", (_what, value) => {
    let message = "";
    try {
      parseOptions(["--app", value]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^--app must be the app's https address/);
    expect(message).not.toContain(value);
  });

  it.each([
    ["no --app", [], /^--app is required\./],
    ["--app with no value", ["--app"], /^--app needs a value\./],
    ["--app followed by another option", ["--app", "--port", "9000"], /^--app needs a value\./],
    ["a port that is not a number", ["--app", APP, "--port", "eighty"], /^--port must be a number from 1 to 65535\./],
    ["port 0", ["--app", APP, "--port", "0"], /^--port must be a number from 1 to 65535\./],
    ["a port too large", ["--app", APP, "--port", "70000"], /^--port must be a number from 1 to 65535\./],
    ["a blank host", ["--app", APP, "--host", " "], /^--host needs an address to listen on\./],
    ["an unknown option", ["--app", APP, "--secret-thing", "x"], /^Unexpected argument\./],
  ])("stop on %s", (_what, argv, message) => {
    expect(() => parseOptions(argv as string[])).toThrow(message);
    try {
      parseOptions(argv as string[]);
    } catch (error) {
      expect((error as Error).message).not.toContain("secret-thing");
      expect((error as Error).message).not.toContain("eighty");
    }
  });
});
