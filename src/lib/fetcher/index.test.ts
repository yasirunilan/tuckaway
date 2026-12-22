import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkUrl,
  createPageFetcher,
  FETCH_LIMITS,
  TransportError,
  type FetchLimits,
  type Request,
  type ResolvedAddress,
  type TransportRequest,
  type TransportResponse,
} from "./index";

const PUBLIC_V4 = "93.184.216.34";
const OTHER_V4 = "93.184.216.35";
const PUBLIC_V6 = "2606:4700:4700::1111";
const never = new Promise<never>(() => {});

type FakeResponse = TransportResponse & { closed: boolean; pulled: number };

type ResponseInit = {
  status?: number;
  headers?: Record<string, string | undefined>;
  body?: string | Uint8Array | (() => AsyncIterable<Uint8Array>);
  chunkSize?: number;
};

function respond(init: ResponseInit = {}): FakeResponse {
  const { status = 200, body = "", chunkSize = 1024 } = init;
  const headers = { "content-type": "text/html; charset=utf-8", ...init.headers };
  const state = { closed: false, pulled: 0 };
  async function* chunks() {
    if (typeof body === "function") {
      for await (const chunk of body()) {
        state.pulled += chunk.length;
        yield chunk;
      }
      return;
    }
    const bytes = typeof body === "string" ? Buffer.from(body) : body;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, offset + chunkSize);
      state.pulled += chunk.length;
      yield chunk;
    }
  }
  const response: FakeResponse = {
    status,
    headers,
    body: chunks(),
    get closed() {
      return state.closed;
    },
    get pulled() {
      return state.pulled;
    },
    destroy() {
      state.closed = true;
    },
  };
  return response;
}

const redirectTo = (location: string | undefined, status = 302) =>
  respond({ status, headers: { location, "content-type": undefined } });

type Answers = Record<string, string[] | Error>;

/** A fetcher wired to fakes, with a record of every resolver and transport call. */
function setup(options: {
  dns?: Answers | ((host: string, call: number) => Promise<ResolvedAddress[]>);
  request?: (request: TransportRequest, call: number) => TransportResponse | Promise<TransportResponse>;
  limits?: Partial<FetchLimits>;
}) {
  const resolved: string[] = [];
  const requests: TransportRequest[] = [];
  const responses: FakeResponse[] = [];
  const dns = options.dns ?? { "example.com": [PUBLIC_V4] };

  const fetchPage = createPageFetcher({
    limits: options.limits,
    resolve: async (host) => {
      resolved.push(host);
      if (typeof dns === "function") return dns(host, resolved.length);
      const answer = dns[host];
      if (answer === undefined) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      if (answer instanceof Error) throw answer;
      return answer.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    request: async (request) => {
      requests.push(request);
      const response = await (options.request ?? (() => respond({ body: "<title>Hi</title><p>Hello</p>" })))(
        request,
        requests.length,
      );
      responses.push(response as FakeResponse);
      return response;
    },
  });
  return { fetchPage, resolved, requests, responses };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchPage, a public page", () => {
  it("returns the title, description and readable text", async () => {
    const { fetchPage, resolved, requests, responses } = setup({
      request: () =>
        respond({
          body: '<html><head><title>A page</title><meta name="description" content="About it"></head><body><nav>Menu</nav><p>Readable text.</p><script>x()</script></body></html>',
        }),
    });
    expect(await fetchPage("https://example.com/a?b=1#frag")).toEqual({
      ok: true,
      finalUrl: "https://example.com/a?b=1#frag",
      kind: "html",
      title: "A page",
      description: "About it",
      text: "Readable text.",
      truncated: false,
      redirects: 0,
    });
    expect(resolved).toEqual(["example.com"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ address: PUBLIC_V4, family: 4 });
    expect(requests[0].url.href).toBe("https://example.com/a?b=1#frag");
    expect(responses[0].closed).toBe(true);
  });

  it("returns plain text with no title", async () => {
    const { fetchPage } = setup({
      request: () => respond({ headers: { "content-type": "text/plain" }, body: "Just <b>text</b>." }),
    });
    expect(await fetchPage("http://example.com/notes.txt")).toMatchObject({
      ok: true,
      kind: "text",
      title: null,
      text: "Just <b>text</b>.",
    });
  });

  it("accepts XHTML and an empty body", async () => {
    const { fetchPage } = setup({
      request: () => respond({ headers: { "content-type": "Application/XHTML+XML" }, body: "" }),
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: true, kind: "html", title: null, text: "" });
  });

  it("decodes a compressed page in the declared character set", async () => {
    // "café" in windows-1252.
    const page = Buffer.concat([Buffer.from("<title>"), Buffer.from([0x63, 0x61, 0x66, 0xe9]), Buffer.from("</title>")]);
    const { fetchPage } = setup({
      request: () =>
        respond({
          headers: { "content-type": "text/html; charset=windows-1252", "content-encoding": "gzip" },
          body: gzipSync(page),
        }),
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: true, title: "café" });
  });

  it("goes to a public IP literal without asking the resolver", async () => {
    const { fetchPage, resolved, requests } = setup({});
    expect(await fetchPage("http://93.184.216.34/")).toMatchObject({ ok: true });
    expect(await fetchPage(`http://[${PUBLIC_V6}]/`)).toMatchObject({ ok: true });
    expect(resolved).toEqual([]);
    expect(requests.map(({ address, family }) => [address, family])).toEqual([
      [PUBLIC_V4, 4],
      [PUBLIC_V6, 6],
    ]);
  });
});

describe("fetchPage, refused before any network use", () => {
  it.each([
    ["ftp://example.com/", "scheme_not_allowed"],
    ["file:///etc/passwd", "scheme_not_allowed"],
    ["javascript:alert(1)", "scheme_not_allowed"],
    ["data:text/html,<p>hi", "scheme_not_allowed"],
    ["gopher://example.com/", "scheme_not_allowed"],
    ["http://0x7f.1/", "blocked_address"],
    ["http://2130706433/", "blocked_address"],
    ["http://017700000001/", "blocked_address"],
    ["http://127.1/", "blocked_address"],
    ["http://[::1]/", "blocked_address"],
    ["http://[::ffff:127.0.0.1]/", "blocked_address"],
    ["http://169.254.169.254/latest/meta-data/", "blocked_address"],
    ["http://[fd00:ec2::254]/", "blocked_address"],
    ["http://10.0.0.5/", "blocked_address"],
    ["http://localhost/", "blocked_address"],
    ["http://localhost./", "blocked_address"],
    ["http://LOCALHOST/", "blocked_address"],
    ["http://a.localhost/", "blocked_address"],
    ["http://intranet/", "blocked_address"],
    ["http://x.internal/", "blocked_address"],
    ["http://user:pass@example.com/", "credentials_not_allowed"],
    ["http://example.com@127.0.0.1/", "credentials_not_allowed"],
    ["http://example.com:8080/", "port_not_allowed"],
    ["http://example.com:22/", "port_not_allowed"],
    [`http://example.com/${"a".repeat(2048)}`, "invalid_url"],
    ["not a url", "invalid_url"],
    ["", "invalid_url"],
  ])("refuses %s with %s and makes no resolver or transport call", async (url, reason) => {
    const { fetchPage, resolved, requests } = setup({});
    expect(await fetchPage(url)).toEqual({ ok: false, reason, retryable: false });
    expect(resolved).toEqual([]);
    expect(requests).toEqual([]);
  });
});

describe("fetchPage, resolution and pinning", () => {
  it.each([
    ["a private address", ["10.0.0.5"]],
    ["loopback", ["127.0.0.1"]],
    ["the metadata address", ["169.254.169.254"]],
    ["IPv6 loopback", ["::1"]],
    ["an IPv4-mapped private address", ["::ffff:192.168.1.1"]],
    ["one public and one private record", [PUBLIC_V4, "10.0.0.5"]],
    ["a private record hidden behind public ones", [PUBLIC_V4, PUBLIC_V6, "fe80::1"]],
    ["something that is not an address", ["example.org"]],
  ])("refuses a name that resolves to %s, and never connects", async (_label, addresses) => {
    const { fetchPage, resolved, requests } = setup({ dns: { "evil.example": addresses } });
    expect(await fetchPage("http://evil.example/")).toEqual({ ok: false, reason: "blocked_address", retryable: false });
    expect(resolved).toEqual(["evil.example"]);
    expect(requests).toEqual([]);
  });

  it("refuses a malformed resolver answer", async () => {
    const { fetchPage, requests } = setup({
      dns: async () => [null, { address: undefined }] as unknown as ResolvedAddress[],
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: false, reason: "blocked_address" });
    expect(requests).toEqual([]);
  });

  it("hands the transport exactly the address that was checked, IPv4 first", async () => {
    const { fetchPage, requests } = setup({ dns: { "example.com": [PUBLIC_V6, PUBLIC_V4, OTHER_V4] } });
    await fetchPage("http://example.com/");
    expect(requests[0]).toMatchObject({ address: PUBLIC_V4, family: 4 });

    const v6 = setup({ dns: { "example.com": [PUBLIC_V6] } });
    await v6.fetchPage("http://example.com/");
    expect(v6.requests[0]).toMatchObject({ address: PUBLIC_V6, family: 6 });
  });

  it("resolves the name without its trailing dot or upper case", async () => {
    const { fetchPage, resolved } = setup({});
    await fetchPage("http://EXAMPLE.com./");
    expect(resolved).toEqual(["example.com"]);
  });

  it("is not open to DNS rebinding: one lookup per hop, and the first answer is the one used", async () => {
    // A hostile DNS server: public for the check, loopback for anything after.
    const { fetchPage, resolved, requests } = setup({
      dns: async (_host, call) => [{ address: call === 1 ? PUBLIC_V4 : "127.0.0.1", family: 4 }],
    });
    expect(await fetchPage("http://rebind.example/")).toMatchObject({ ok: true });
    expect(resolved).toEqual(["rebind.example"]);
    expect(requests).toHaveLength(1);
    expect(requests[0].address).toBe(PUBLIC_V4);
  });

  it("refuses the second hop when the name has been rebound by then", async () => {
    const { fetchPage, resolved, requests } = setup({
      dns: async (_host, call) => [{ address: call === 1 ? PUBLIC_V4 : "127.0.0.1", family: 4 }],
      request: () => redirectTo("/again"),
    });
    expect(await fetchPage("http://rebind.example/")).toMatchObject({ ok: false, reason: "blocked_address" });
    expect(resolved).toHaveLength(2);
    expect(requests).toHaveLength(1);
  });

  it("reports a resolver failure or an empty answer as dns_failed, retryable", async () => {
    const failing = setup({ dns: {} });
    expect(await failing.fetchPage("http://missing.example/")).toEqual({ ok: false, reason: "dns_failed", retryable: true });
    expect(failing.requests).toEqual([]);
    const empty = setup({ dns: { "example.com": [] } });
    expect(await empty.fetchPage("http://example.com/")).toEqual({ ok: false, reason: "dns_failed", retryable: true });
  });
});

describe("fetchPage, redirects", () => {
  const dns = { "example.com": [PUBLIC_V4], "other.example": [OTHER_V4], "inside.example": ["10.1.2.3"] };

  it.each([
    ["an internal IP literal", "http://127.0.0.1/admin", "blocked_address"],
    ["the metadata address", "http://169.254.169.254/latest/meta-data/", "blocked_address"],
    ["an IPv6 loopback literal", "http://[::1]/", "blocked_address"],
    ["a name that resolves to an internal address", "http://inside.example/", "blocked_address"],
    ["localhost", "http://localhost/", "blocked_address"],
    ["a file: address", "file:///etc/passwd", "scheme_not_allowed"],
    ["a javascript: address", "javascript:alert(1)", "scheme_not_allowed"],
    ["another port", "http://other.example:8080/", "port_not_allowed"],
    ["an address with credentials", "http://a:b@other.example/", "credentials_not_allowed"],
    ["an unparseable address", "http://[", "bad_redirect"],
    ["an over-long address", `http://other.example/${"a".repeat(3000)}`, "bad_redirect"],
  ])("refuses a redirect to %s", async (_label, location, reason) => {
    const { fetchPage, requests, responses } = setup({ dns, request: () => redirectTo(location) });
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason, retryable: false });
    expect(requests).toHaveLength(1);
    expect(responses[0].closed).toBe(true);
  });

  it.each([301, 302, 303, 307, 308])("follows a %i and checks the new host again", async (status) => {
    const { fetchPage, resolved, requests, responses } = setup({
      dns,
      request: (_request, call) =>
        call === 1 ? redirectTo("https://other.example/b", status) : respond({ body: "<title>There</title>" }),
    });
    expect(await fetchPage("http://example.com/a")).toMatchObject({
      ok: true,
      finalUrl: "https://other.example/b",
      title: "There",
      redirects: 1,
    });
    expect(resolved).toEqual(["example.com", "other.example"]);
    expect(requests.map((request) => request.address)).toEqual([PUBLIC_V4, OTHER_V4]);
    // The redirect response was closed without its body being read.
    expect(responses[0]).toMatchObject({ closed: true, pulled: 0 });
  });

  it("follows a redirect from https to http, by decision, and checks it like any other hop", async () => {
    const { fetchPage, resolved } = setup({
      dns,
      request: (_request, call) => (call === 1 ? redirectTo("http://other.example/plain") : respond()),
    });
    expect(await fetchPage("https://example.com/")).toMatchObject({
      ok: true,
      finalUrl: "http://other.example/plain",
      redirects: 1,
    });
    expect(resolved).toEqual(["example.com", "other.example"]);
  });

  it("resolves a relative Location against the current address", async () => {
    const { fetchPage, requests } = setup({
      dns,
      request: (_request, call) => (call === 1 ? redirectTo("../c?d=1") : respond()),
    });
    expect(await fetchPage("https://example.com/a/b")).toMatchObject({ ok: true, finalUrl: "https://example.com/c?d=1" });
    expect(requests[1].url.href).toBe("https://example.com/c?d=1");
  });

  it("follows five redirects and resolves the name on every hop", async () => {
    const { fetchPage, resolved, requests } = setup({
      dns,
      request: (_request, call) => (call <= 5 ? redirectTo(`/hop${call}`) : respond({ body: "<p>End</p>" })),
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: true, redirects: 5, text: "End" });
    expect(resolved).toHaveLength(6);
    expect(requests).toHaveLength(6);
  });

  it("refuses a sixth redirect", async () => {
    const { fetchPage, requests } = setup({
      dns,
      request: (_request, call) => (call <= 6 ? redirectTo(`/hop${call}`) : respond()),
    });
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason: "too_many_redirects", retryable: false });
    expect(requests).toHaveLength(6);
  });

  it("ends a redirect loop", async () => {
    const { fetchPage, requests, responses } = setup({ dns, request: () => redirectTo("http://example.com/") });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: false, reason: "too_many_redirects" });
    expect(requests).toHaveLength(6);
    expect(responses.every((response) => response.closed)).toBe(true);
  });

  it("reports a redirect with no Location as bad_redirect", async () => {
    const { fetchPage } = setup({ dns, request: () => redirectTo(undefined) });
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason: "bad_redirect", retryable: false });
  });

  // USE-57 stores the final address with the item, so it must be the last
  // hop the fetcher was allowed to reach and nothing else.
  it.each([
    ["no redirect", [], "https://example.com/start#part"],
    ["one redirect", ["https://other.example/b"], "https://other.example/b"],
    ["a relative one", ["../c?d=1#x"], "https://example.com/c?d=1#x"],
    ["five, across hosts", ["/1", "https://other.example/2", "http://example.com/3", "//other.example/4", "/5"], "http://other.example/5"],
    ["a name outside ASCII", ["https://bücher.example/k"], "https://xn--bcher-kva.example/k"],
  ])("on success, after %s, ends at the last address it asked for, which passes the address check", async (_label, hops, expected) => {
    const { fetchPage, requests } = setup({
      dns: { ...dns, "xn--bcher-kva.example": [OTHER_V4] },
      request: (_request, call) => (call <= hops.length ? redirectTo(hops[call - 1]) : respond()),
    });
    const page = await fetchPage("https://example.com/start#part");
    if (!page.ok) throw new Error(`expected a page, got ${page.reason}`);
    expect(page.finalUrl).toBe(expected);
    expect(page.finalUrl).toBe(requests.at(-1)?.url.href);
    expect(checkUrl(page.finalUrl).ok).toBe(true);
  });
});

describe("fetchPage, caps and content types", () => {
  it("cuts a body over the cap, says so, and stops reading", async () => {
    const { fetchPage, responses } = setup({
      limits: { maxBodyBytes: 10_000, maxWireBytes: 10_000 },
      request: () => respond({ body: `<p>${"word ".repeat(20_000)}</p>` }),
    });
    const result = await fetchPage("http://example.com/");
    expect(result).toMatchObject({ ok: true, truncated: true });
    if (result.ok) expect(result.text.length).toBeLessThanOrEqual(10_000);
    expect(responses[0].pulled).toBeLessThanOrEqual(11_024);
    expect(responses[0].closed).toBe(true);
  });

  it("cuts a body that never ends", async () => {
    const { fetchPage, responses } = setup({
      request: () =>
        respond({
          body: async function* () {
            for (;;) yield Buffer.alloc(64 * 1024, "a ");
          },
        }),
    });
    const result = await fetchPage("http://example.com/");
    expect(result).toMatchObject({ ok: true, truncated: true });
    // The cut can land on a space, which is then trimmed.
    if (result.ok) expect(result.text.length).toBeGreaterThanOrEqual(FETCH_LIMITS.maxTextChars - 1);
    if (result.ok) expect(result.text.length).toBeLessThanOrEqual(FETCH_LIMITS.maxTextChars);
    expect(responses[0].pulled).toBeLessThanOrEqual(FETCH_LIMITS.maxWireBytes + 64 * 1024);
  });

  it("cuts a gzip body that expands past the cap, without reading it all", async () => {
    const member = gzipSync(Buffer.alloc(64 * 1024 * 1024, "a"));
    const bomb = Buffer.concat(Array.from({ length: 16 }, () => member));
    const { fetchPage, responses } = setup({
      request: () => respond({ headers: { "content-encoding": "gzip" }, body: bomb, chunkSize: 512 }),
      // What is tested is the cap on what is read. The parse's own budget of
      // two seconds ran out at a load of about 57, and the page came back
      // empty (USE-200); the slow-parse tests below test that budget.
      limits: { maxParseMs: 60_000 },
    });
    const result = await fetchPage("http://example.com/");
    expect(result).toMatchObject({ ok: true, truncated: true });
    if (result.ok) expect(result.text.length).toBe(FETCH_LIMITS.maxTextChars);
    expect(responses[0].pulled).toBeLessThan(bomb.length / 4);
    expect(responses[0].closed).toBe(true);
  }, 60_000);

  it("ignores a false Content-Length", async () => {
    const { fetchPage } = setup({
      request: () => respond({ headers: { "content-length": "99999999999999" }, body: "<p>small</p>" }),
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: true, text: "small", truncated: false });
  });

  it.each([["image/png"], ["application/pdf"], ["application/json"], ["text/css"], ["text/htmlx"], [undefined]])(
    "refuses content type %s without reading the body",
    async (contentType) => {
      const { fetchPage, responses } = setup({
        request: () => respond({ headers: { "content-type": contentType }, body: "<title>Looks like HTML</title>" }),
      });
      expect(await fetchPage("http://example.com/")).toEqual({
        ok: false,
        reason: "unsupported_content_type",
        retryable: false,
      });
      expect(responses[0]).toMatchObject({ closed: true, pulled: 0 });
    },
  );

  it.each(["zstd", "compress", "gzip, br"])("refuses Content-Encoding %s without reading the body", async (encoding) => {
    const { fetchPage, responses } = setup({
      request: () => respond({ headers: { "content-encoding": encoding }, body: "anything" }),
    });
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason: "unsupported_encoding", retryable: false });
    expect(responses[0]).toMatchObject({ closed: true, pulled: 0 });
  });

  it("refuses a body that is not in the encoding it claims", async () => {
    const { fetchPage } = setup({
      request: () => respond({ headers: { "content-encoding": "gzip" }, body: "<p>not gzip</p>" }),
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: false, reason: "unsupported_encoding" });
  });

  // USE-207, decision 185: each status the fetcher neither reads nor follows
  // is sorted into one of four fixed reasons, with today's retryable flag.
  it.each([
    // The site said no.
    [401, "http_refused", false],
    [403, "http_refused", false],
    [407, "http_refused", false],
    [451, "http_refused", false],
    // Nothing is there.
    [404, "http_not_found", false],
    [410, "http_not_found", false],
    // Busy, or failed itself: the queue tries again later.
    [408, "http_unavailable", true],
    [425, "http_unavailable", true],
    [429, "http_unavailable", true],
    [500, "http_unavailable", true],
    [503, "http_unavailable", true],
    [599, "http_unavailable", true],
    // Any other answer. Most are a site turning readers away; none says to come back.
    [400, "http_other", false],
    [402, "http_other", false],
    [405, "http_other", false],
    [406, "http_other", false],
    [418, "http_other", false],
    [421, "http_other", false],
    [300, "http_other", false],
    [304, "http_other", false],
    // Not real statuses. Some sites answer robots with them; a retry will not help.
    [101, "http_other", false],
    [0, "http_other", false],
    [600, "http_other", false],
    [999, "http_other", false],
  ] as const)("reports status %i as %s with retryable %s and does not read the body", async (status, reason, retryable) => {
    const { fetchPage, responses } = setup({ request: () => respond({ status, body: "<p>error page</p>" }) });
    expect(await fetchPage("http://example.com/")).toEqual({
      ok: false,
      reason,
      retryable,
      httpStatus: status,
    });
    expect(responses[0]).toMatchObject({ closed: true, pulled: 0 });
  });

  it("never puts the status number in the reason", async () => {
    for (const status of [401, 403, 404, 410, 429, 503, 418, 999]) {
      const { fetchPage } = setup({ request: () => respond({ status }) });
      const result = await fetchPage("http://example.com/");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).not.toMatch(/\d/);
    }
  });

  it.each(["gzip", "deflate", "br"])("reads an empty body that claims to be %s as an empty page", async (encoding) => {
    const { fetchPage } = setup({ request: () => respond({ headers: { "content-encoding": encoding }, body: "" }) });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: true, title: null, text: "", truncated: false });
  });

  it("marks the page truncated when parsing stops at the node cap", async () => {
    const { fetchPage } = setup({
      limits: { maxParseNodes: 500 },
      request: () => respond({ body: `<title>T</title>${"<p>x</p>".repeat(5000)}` }),
    });
    expect(await fetchPage("http://example.com/")).toMatchObject({ ok: true, title: "T", truncated: true });
  });

  it("reports a transport error as connection_failed, retryable", async () => {
    const { fetchPage } = setup({
      request: () => {
        throw Object.assign(new Error("connect ECONNREFUSED 93.184.216.34:80"), { code: "ECONNREFUSED" });
      },
    });
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason: "connection_failed", retryable: true });
  });

  it("reports a TLS fault as tls_failed, not retryable", async () => {
    const { fetchPage } = setup({
      request: () => {
        throw new TransportError("tls");
      },
    });
    expect(await fetchPage("https://example.com/")).toEqual({ ok: false, reason: "tls_failed", retryable: false });
  });

  it("reports a connection that breaks mid-body as connection_failed", async () => {
    const { fetchPage, responses } = setup({
      request: () =>
        respond({
          body: async function* () {
            yield Buffer.from("<p>start");
            throw new Error("socket hang up");
          },
        }),
    });
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason: "connection_failed", retryable: true });
    expect(responses[0].closed).toBe(true);
  });

  it("puts nothing from the request or the page into a failure", async () => {
    const { fetchPage } = setup({
      dns: { "secret-host.example": [PUBLIC_V4] },
      request: () => respond({ status: 500, headers: { "x-secret": "header-value" }, body: "page-content" }),
    });
    const result = await fetchPage("http://secret-host.example/secret-path?token=secret-token");
    expect(Object.keys(result).sort()).toEqual(["httpStatus", "ok", "reason", "retryable"]);
    expect(JSON.stringify(result)).not.toMatch(/secret|header-value|page-content/);
  });

  it("writes nothing to the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const ok = setup({});
    await ok.fetchPage("http://example.com/");
    const bad = setup({ dns: {} });
    await bad.fetchPage("http://example.com/");
    await bad.fetchPage("http://127.0.0.1/");
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("never throws, whatever it is given", async () => {
    const { fetchPage } = setup({});
    const inputs: unknown[] = [undefined, null, 42, {}, [], "\u0000", "http://", "http://[", "%", "a".repeat(10_000), "http://\uD800.example/"];
    for (const input of inputs) {
      const result = await fetchPage(input as string);
      expect(result.ok).toBe(false);
    }
  });
});

describe("fetchPage, the deadline", () => {
  // The fetcher's own deadline, named apart from the worker's `timeout` (USE-207).
  const timedOut = { ok: false, reason: "page_timeout", retryable: true };

  it("gives up on a resolver that never answers", async () => {
    vi.useFakeTimers();
    const { fetchPage, requests } = setup({ dns: () => never });
    const pending = fetchPage("http://example.com/");
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs - 1);
    await expect(Promise.race([pending, Promise.resolve("still waiting")])).resolves.toBe("still waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual(timedOut);
    expect(requests).toEqual([]);
  });

  it("gives up on a transport that never answers, and tells it to stop", async () => {
    vi.useFakeTimers();
    const { fetchPage, requests } = setup({ request: () => never });
    const pending = fetchPage("http://example.com/");
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs);
    expect(await pending).toEqual(timedOut);
    expect(requests[0].signal.aborted).toBe(true);
  });

  it("gives up on a body that stalls, and returns nothing partial", async () => {
    vi.useFakeTimers();
    const { fetchPage, responses } = setup({
      request: () =>
        respond({
          body: async function* () {
            yield Buffer.from("<title>Partial</title><p>some text");
            await never;
          },
        }),
    });
    const pending = fetchPage("http://example.com/");
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs);
    expect(await pending).toEqual(timedOut);
    expect(responses[0].closed).toBe(true);
  });

  it("gives up on a stalled compressed body", async () => {
    vi.useFakeTimers();
    const compressed = gzipSync(Buffer.from("<p>text</p>".repeat(1000)));
    const { fetchPage, responses } = setup({
      request: () =>
        respond({
          headers: { "content-encoding": "gzip" },
          body: async function* () {
            yield compressed.subarray(0, 20);
            await never;
          },
        }),
    });
    const pending = fetchPage("http://example.com/");
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs);
    expect(await pending).toEqual(timedOut);
    expect(responses[0].closed).toBe(true);
  });

  it("uses one deadline for the whole chain, not one per hop", async () => {
    vi.useFakeTimers();
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const { fetchPage, requests } = setup({
      request: async (_request, call) => {
        await wait(3000);
        return redirectTo(`/hop${call}`);
      },
    });
    const pending = fetchPage("http://example.com/");
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs);
    expect(await pending).toEqual(timedOut);
    // Three hops of 3 s fit in 10 s; the fourth is cut short.
    expect(requests).toHaveLength(4);
  });

  it("closes a connection that opens after the deadline", async () => {
    vi.useFakeTimers();
    const late = respond();
    const { fetchPage } = setup({
      request: () => new Promise((resolve) => setTimeout(() => resolve(late), FETCH_LIMITS.totalTimeoutMs + 1000)),
    });
    const pending = fetchPage("http://example.com/");
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs);
    expect(await pending).toEqual(timedOut);
    expect(late.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(late.closed).toBe(true);
  });

  it("leaves no timer behind after a normal fetch", async () => {
    vi.useFakeTimers();
    const { fetchPage } = setup({});
    await fetchPage("http://example.com/");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("fetchPage, a page that is slow to parse", () => {
  // About 2 MiB that the parser needs many seconds for if nothing stops it:
  // every link searches a list of 45 000 open formatting elements.
  const slowPage =
    Array.from({ length: 45_000 }, (_, i) => `<b a=${i}>`).join("") + "<a></a>".repeat(220_000);
  const slow = () => respond({ body: `<title>Slow</title><p>early text</p>${slowPage}`, chunkSize: 64 * 1024 });

  it("returns within the parse budget, with what it had and truncated set", async () => {
    const { fetchPage } = setup({ request: slow });
    const started = performance.now();
    const result = await fetchPage("http://example.com/");
    expect(performance.now() - started).toBeLessThan(FETCH_LIMITS.maxParseMs + 3000);
    expect(result).toMatchObject({ ok: true, title: "Slow", truncated: true });
  }, 30_000);

  it("still honours the deadline while parsing, and returns soon after it", async () => {
    const { fetchPage } = setup({ request: slow, limits: { totalTimeoutMs: 300, maxParseMs: 60_000 } });
    const started = performance.now();
    expect(await fetchPage("http://example.com/")).toEqual({ ok: false, reason: "page_timeout", retryable: true });
    // 300 ms deadline; the rest is allowance for a slow CI machine.
    expect(performance.now() - started).toBeLessThan(2500);
  }, 30_000);

  it("still honours the caller's abort while parsing", async () => {
    const controller = new AbortController();
    const { fetchPage } = setup({ request: slow, limits: { maxParseMs: 60_000 } });
    setTimeout(() => controller.abort(), 200);
    const started = performance.now();
    expect(await fetchPage("http://example.com/", { signal: controller.signal })).toEqual({
      ok: false,
      reason: "aborted",
      retryable: true,
    });
    expect(performance.now() - started).toBeLessThan(2500);
  }, 30_000);
});

describe("fetchPage, the caller's signal", () => {
  const aborted = { ok: false, reason: "aborted", retryable: true };

  /** Resolves once `count` calls have been made, so a test can abort at an exact stage. */
  function gate() {
    let open: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { reached, open };
  }

  it("returns aborted for an already-aborted signal, with no resolver or transport call", async () => {
    const { fetchPage, resolved, requests } = setup({});
    expect(await fetchPage("http://example.com/", { signal: AbortSignal.abort() })).toEqual(aborted);
    expect(resolved).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("stops during DNS and ignores the late answer", async () => {
    const controller = new AbortController();
    const dnsStarted = gate();
    let answer: (addresses: ResolvedAddress[]) => void = () => {};
    const { fetchPage, requests } = setup({
      dns: () => {
        dnsStarted.open();
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    });
    const pending = fetchPage("http://example.com/", { signal: controller.signal });
    await dnsStarted.reached;
    controller.abort();
    expect(await pending).toEqual(aborted);
    answer([{ address: PUBLIC_V4, family: 4 }]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requests).toEqual([]);
  });

  it("stops during connect, and the transport sees its connection closed", async () => {
    const controller = new AbortController();
    const connecting = gate();
    let transportSignal: AbortSignal | undefined;
    let closedByAbort = false;
    const request: Request = ({ signal }) => {
      transportSignal = signal;
      signal.addEventListener("abort", () => {
        closedByAbort = true;
      });
      connecting.open();
      return never;
    };
    const { fetchPage } = setup({ request });
    const pending = fetchPage("http://example.com/", { signal: controller.signal });
    await connecting.reached;
    controller.abort();
    expect(await pending).toEqual(aborted);
    expect(transportSignal?.aborted).toBe(true);
    expect(closedByAbort).toBe(true);
  });

  it("closes a connection that opens after the abort", async () => {
    const controller = new AbortController();
    const connecting = gate();
    const late = respond();
    let open: (response: TransportResponse) => void = () => {};
    const { fetchPage } = setup({
      request: () => {
        connecting.open();
        return new Promise((resolve) => {
          open = resolve;
        });
      },
    });
    const pending = fetchPage("http://example.com/", { signal: controller.signal });
    await connecting.reached;
    controller.abort();
    expect(await pending).toEqual(aborted);
    open(late);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(late.closed).toBe(true);
  });

  it("stops between two redirects, before the next lookup", async () => {
    const controller = new AbortController();
    const { fetchPage, resolved, requests, responses } = setup({
      request: () => {
        const redirect = redirectTo("/next");
        const close = redirect.destroy;
        // The abort lands after the first hop is finished with and before
        // the second one starts.
        redirect.destroy = () => {
          close();
          controller.abort();
        };
        return redirect;
      },
    });
    expect(await fetchPage("http://example.com/", { signal: controller.signal })).toEqual(aborted);
    expect(resolved).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(responses[0].closed).toBe(true);
  });

  it("stops mid-body, closes the connection and returns nothing partial", async () => {
    const controller = new AbortController();
    const reading = gate();
    const { fetchPage, responses } = setup({
      request: () =>
        respond({
          body: async function* () {
            yield Buffer.from("<title>Partial</title><p>some text");
            reading.open();
            await never;
          },
        }),
    });
    const pending = fetchPage("http://example.com/", { signal: controller.signal });
    await reading.reached;
    controller.abort();
    expect(await pending).toEqual(aborted);
    expect(responses[0].closed).toBe(true);
  });

  it("returns aborted, not the page, when the abort lands as the body ends", async () => {
    const controller = new AbortController();
    const { fetchPage } = setup({
      request: () =>
        respond({
          body: async function* () {
            yield Buffer.from("<title>Whole page</title>");
            controller.abort();
          },
        }),
    });
    expect(await fetchPage("http://example.com/", { signal: controller.signal })).toEqual(aborted);
  });

  it("still reports the fetcher's own deadline as page_timeout", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { fetchPage } = setup({ request: () => never });
    const pending = fetchPage("http://example.com/", { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs);
    expect(await pending).toEqual({ ok: false, reason: "page_timeout", retryable: true });
    // An abort after the fact changes nothing.
    controller.abort();
  });

  it("reports aborted when the caller stops before the deadline", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { fetchPage } = setup({ request: () => never });
    const pending = fetchPage("http://example.com/", { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(FETCH_LIMITS.totalTimeoutMs - 1);
    controller.abort();
    expect(await pending).toEqual(aborted);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not disturb a fetch that finishes before the signal fires", async () => {
    const controller = new AbortController();
    const { fetchPage } = setup({});
    expect(await fetchPage("http://example.com/", { signal: controller.signal })).toMatchObject({ ok: true });
    controller.abort();
  });
});
