import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isPublicAddress } from "./address";
import { createPageFetcher, type FetchLimits } from "./index";
import { pinnedRequest } from "./transport";
import { checkUrl } from "./url";

// Added by QA for USE-13. These cover gaps found while attacking the fetcher:
// rules that could be removed without any test failing, odd spellings of
// internal addresses, and hostile servers talking to the real transport.
// Like transport.test.ts, the socket tests stay on this machine's loopback.

describe("address spellings that must stay refused", () => {
  it.each([
    // A zone names a local interface. Node's isIP accepts these, so the rule
    // is the only thing that keeps a "public" address with a zone out.
    "2606:4700:4700::1111%eth0",
    "2606:4700:4700::1111%25eth0",
    "::ffff:8.8.8.8%1",
    "fe80::1%lo0",
    // Other ways to write an internal IPv4 address inside IPv6.
    "0:0:0:0:0:ffff:7f00:1",
    "0000:0000:0000:0000:0000:ffff:7f00:0001",
    "::FFFF:10.0.0.1",
    "::ffff:0:7f00:1",
    "64:ff9b:1::7f00:1",
    "::ffff:a9fe:a9fe",
    // Other providers' metadata addresses.
    "100.100.100.200",
    "192.0.0.192",
    // Not addresses at all.
    "1.1.1.1\n",
    "1.1.1.1\u0000",
    "１.１.１.１",
  ])("refuses %j", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe("URL spellings that must stay refused", () => {
  it.each([
    ["http://127.0.0.1./", "blocked_address"],
    ["http://169.254.169.254./", "blocked_address"],
    ["http://0xa9fea9fe/", "blocked_address"],
    ["http://2852039166/", "blocked_address"],
    ["http://0251.0376.0251.0376/", "blocked_address"],
    ["http://0/", "blocked_address"],
    ["http://１２７.０.０.１/", "blocked_address"],
    ["http://①②⑦.⓪.⓪.①/", "blocked_address"],
    ["http://127。0。0。1/", "blocked_address"],
    ["http://127.0.0.1%2e/", "blocked_address"],
    ["http://[0:0:0:0:0:0:0:1]/", "blocked_address"],
    ["http://[::FFFF:7F00:1]/", "blocked_address"],
    ["http://[0:0:0:0:0:ffff:a9fe:a9fe]/", "blocked_address"],
    ["http://[64:ff9b::169.254.169.254]/", "blocked_address"],
    ["http://[::ffff:0:127.0.0.1]/", "blocked_address"],
    ["http://[2001:0:7f00:1::]/", "blocked_address"],
    ["http://[fe80::1%25eth0]/", "invalid_url"],
    ["http://[fe80::1%eth0]/", "invalid_url"],
    ["http://ｌｏｃａｌｈｏｓｔ/", "blocked_address"],
    ["http://loc­alhost/", "blocked_address"],
    ["http://local%68ost/", "blocked_address"],
    ["http://localhost%2e/", "blocked_address"],
    ["http://METADATA.GOOGLE.INTERNAL./", "blocked_address"],
    ["http://x.LOCAL./", "blocked_address"],
    ["http://127.0.0.1#@example.com/", "blocked_address"],
    ["http://127.0.0.1\\@example.com/", "blocked_address"],
    ["http:\\\\127.0.0.1\\", "blocked_address"],
    ["http:127.0.0.1/", "blocked_address"],
    ["http:///127.0.0.1/", "blocked_address"],
    [" http://127.0.0.1/ ", "blocked_address"],
    ["ht\ntp://127.0.0.1/", "blocked_address"],
    ["http://127.0.0.1:80/", "blocked_address"],
    ["http://example.com:0/", "port_not_allowed"],
    ["http://[2606:4700:4700::1111]:81/", "port_not_allowed"],
    ["FILE:///etc/passwd", "scheme_not_allowed"],
    ["blob:http://example.com/x", "scheme_not_allowed"],
    ["view-source:http://example.com/", "scheme_not_allowed"],
    ["http+unix://%2Fvar%2Frun%2Fdocker.sock/", "scheme_not_allowed"],
    ["wss://example.com/", "scheme_not_allowed"],
  ])("refuses %j with %s", (raw, reason) => {
    expect(checkUrl(raw)).toEqual({ ok: false, reason });
  });

  it("reads a backslash before an @ as part of the path, not as credentials for an internal host", () => {
    const checked = checkUrl("http://example.com\\@127.0.0.1/");
    expect(checked).toMatchObject({ ok: true, host: "example.com", literal: null });
  });

  it("turns an international name into its ASCII form before it is resolved", () => {
    expect(checkUrl("http://exämple.com/")).toMatchObject({ ok: true, host: "xn--exmple-cua.com" });
  });
});

describe("resolver answers that must stay refused", () => {
  it.each([["2606:4700:4700::1111%eth0"], ["::ffff:127.0.0.1"], ["0:0:0:0:0:ffff:a9fe:a9fe"], ["64:ff9b::a00:1"], ["127.1"], [""]])(
    "refuses a name that resolves to %j without connecting",
    async (address) => {
      let connections = 0;
      const fetchPage = createPageFetcher({
        resolve: async () => [
          { address: "93.184.216.34", family: 4 },
          { address, family: 6 },
        ],
        request: async () => {
          connections += 1;
          throw new Error("must not connect");
        },
      });
      expect(await fetchPage("https://example.com/")).toEqual({ ok: false, reason: "blocked_address", retryable: false });
      expect(connections).toBe(0);
    },
  );
});

describe("the real transport against a hostile server", () => {
  type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => void;
  const routes = new Map<string, Handler>();
  const seen: string[] = [];
  let closedSockets = 0;
  let server: http.Server;
  let port = 0;
  // A second server that speaks raw bytes, for answers Node's server will not send.
  let raw: net.Server;
  let rawPort = 0;
  let rawAnswer = "";

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      seen.push(request.url ?? "");
      request.socket.once("close", () => (closedSockets += 1));
      const handler = routes.get(request.url ?? "");
      if (handler) return handler(request, response);
      response.writeHead(404);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;

    raw = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.once("data", () => socket.end(rawAnswer));
    });
    await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
    rawPort = (raw.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => raw.close(resolve));
  });

  /**
   * The real policy layer and the real transport. Only the last step is bent:
   * a request that passed every check is sent to the local server instead of
   * the public address it was checked against.
   */
  function fetcher(target: () => number, limits?: Partial<FetchLimits>) {
    return createPageFetcher({
      limits,
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      request: (request) => {
        const url = new URL(request.url.href);
        url.protocol = "http:";
        url.port = String(target());
        return pinnedRequest({ ...request, url, address: "127.0.0.1", family: 4 });
      },
    });
  }

  const html = { "Content-Type": "text/html; charset=utf-8" };

  it("refuses to talk to an address other than the pinned one, and sends it nothing", async () => {
    // The host is an IP literal, so Node connects to it without calling the
    // lookup hook. Only the comparison after connecting can catch this.
    routes.set("/second-lock", (_request, response) => {
      response.writeHead(200, html);
      response.end("internal");
    });
    const outcome = await pinnedRequest({
      url: new URL(`http://127.0.0.1:${port}/second-lock`),
      address: "93.184.216.34",
      family: 4,
      signal: new AbortController().signal,
    }).then(
      () => "answered",
      () => "refused",
    );
    expect(outcome).toBe("refused");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(seen).not.toContain("/second-lock");
  });

  it.each([
    ["gzip", gzipSync(Buffer.alloc(64 * 1024 * 1024, 0x61))],
    ["br", brotliCompressSync(Buffer.alloc(64 * 1024 * 1024, 0x61), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })],
  ])("cuts a 64 MiB %s bomb at the cap", async (encoding, bomb) => {
    routes.set(`/bomb-${encoding}`, (_request, response) => {
      response.writeHead(200, { ...html, "Content-Encoding": encoding });
      response.end(bomb);
    });
    const result = await fetcher(() => port)(`https://example.com/bomb-${encoding}`);
    expect(result).toMatchObject({ ok: true, truncated: true });
    if (result.ok) expect(result.text.length).toBeLessThanOrEqual(200_000);
  });

  it("cuts a body that never ends and hangs up on the server", async () => {
    routes.set("/endless", (_request, response) => {
      response.writeHead(200, html);
      const chunk = Buffer.alloc(65_536, 0x61);
      const pump = () => {
        while (!response.destroyed && response.write(chunk));
        if (!response.destroyed) response.once("drain", pump);
      };
      pump();
    });
    const before = closedSockets;
    const result = await fetcher(() => port)("https://example.com/endless");
    expect(result).toMatchObject({ ok: true, truncated: true });
    await expect.poll(() => closedSockets).toBeGreaterThan(before);
  });

  it("gives up on a body that drips, at the deadline", async () => {
    routes.set("/drip", (_request, response) => {
      response.writeHead(200, html);
      const timer = setInterval(() => (response.destroyed ? clearInterval(timer) : response.write("a")), 20);
    });
    const started = Date.now();
    const result = await fetcher(() => port, { totalTimeoutMs: 300 })("https://example.com/drip");
    expect(result).toEqual({ ok: false, reason: "page_timeout", retryable: true });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("stops mid-body when the caller aborts, and the server sees the connection close", async () => {
    const before = closedSockets;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const result = await fetcher(() => port)("https://example.com/drip", { signal: controller.signal });
    expect(result).toEqual({ ok: false, reason: "aborted", retryable: true });
    await expect.poll(() => closedSockets).toBeGreaterThan(before);
  });

  it.each([
    ["a 200 KB header", `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nX-Big: ${"a".repeat(200_000)}\r\n\r\nhi`],
    ["5000 headers", `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n${"X-A: 1\r\n".repeat(5000)}\r\nhi`],
    ["bytes that are not HTTP", "SSH-2.0-OpenSSH_9.6\r\n"],
    ["a bare page with no status line", "<html><title>internal</title></html>"],
    ["a broken chunked body", "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nTransfer-Encoding: chunked\r\n\r\nZZZ\r\nhello\r\n"],
    ["a body shorter than its Content-Length", "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 500\r\n\r\n<p>partial"],
  ])("reports %s as connection_failed and returns nothing from it", async (_name, answer) => {
    rawAnswer = answer;
    const result = await fetcher(() => rawPort)("https://example.com/");
    expect(result).toEqual({ ok: false, reason: "connection_failed", retryable: true });
  });

  it.each([
    ["http://169.254.169.254/latest/meta-data/", "blocked_address"],
    ["http://[::ffff:7f00:1]/", "blocked_address"],
    ["http://localhost/", "blocked_address"],
    ["//example.com:8080/", "port_not_allowed"],
    ["https://user:pass@example.com/", "credentials_not_allowed"],
    ["file:///etc/passwd", "scheme_not_allowed"],
    ["gopher://example.com/", "scheme_not_allowed"],
    [`/${"a".repeat(3000)}`, "bad_redirect"],
  ])("refuses a real redirect to %s with %s and makes no second request", async (location, reason) => {
    routes.set("/redirect", (_request, response) => {
      response.writeHead(302, { Location: location });
      response.end();
    });
    const before = seen.length;
    const result = await fetcher(() => port)("https://example.com/redirect");
    expect(result).toEqual({ ok: false, reason, retryable: false });
    expect(seen.length - before).toBe(1);
  });

  it("ends a real redirect loop after the limit, with one request per hop", async () => {
    routes.set("/loop", (_request, response) => {
      response.writeHead(302, { Location: "/loop" });
      response.end();
    });
    const before = seen.length;
    const result = await fetcher(() => port)("https://example.com/loop");
    expect(result).toEqual({ ok: false, reason: "too_many_redirects", retryable: false });
    expect(seen.length - before).toBe(6);
  });

  it("does not follow a Refresh header or a meta refresh, and keeps markup and NUL out of the text", async () => {
    routes.set("/page", (_request, response) => {
      response.writeHead(200, { ...html, Refresh: "0; url=http://127.0.0.1/" });
      response.end(
        '<meta http-equiv="refresh" content="0;url=http://169.254.169.254/"><title>T</title>' +
          "<p>a\u0000b\u0007c</p><script>alert(1)</script><img src=x onerror=alert(1)>",
      );
    });
    const before = seen.length;
    const result = await fetcher(() => port)("https://example.com/page");
    expect(result).toMatchObject({ ok: true, title: "T", text: "abc", redirects: 0 });
    expect(seen.length - before).toBe(1);
  });
});
