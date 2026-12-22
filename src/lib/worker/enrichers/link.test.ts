import { describe, expect, it } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import type { AiAdapter } from "@/lib/ai/adapter";
import { ITEM_TYPES } from "@/lib/ai/schema";
import type { FetchPage } from "@/lib/fetcher";
import { createFakeWeb, type FakePage } from "@/lib/fetcher/testing";

import { EnrichError } from "../errors";
import type { ClaimedJob, JobFailure, JobResult, Queue, WorkerItem } from "../queue";
import { runWorker } from "../run";
import { madeUpKey, storedItem } from "../testing";
import { createLinkEnricher } from "./link";
import { enrichNote } from "./note";
import type { Enricher } from "./types";

// The link enricher over the real fetcher and a pretend web. Nothing here
// opens a connection.

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const link = (sourceUrl: string | null, userNote: string | null = null): WorkerItem => ({
  id: uuid(1),
  userId: uuid(2),
  kind: "link",
  sourceUrl,
  filePath: null,
  userNote,
  skipAi: false,
});

const live = () => ({ signal: new AbortController().signal });

const ARTICLE = `<!doctype html><html><head><title>Sourdough for beginners</title>
<meta name="description" content="A first loaf, step by step."></head>
<body><nav>Home | Recipes</nav><article><h1>Sourdough</h1><p>Mix flour and water.</p><p>Wait a day.</p></article>
<script>track("visit")</script><style>p { color: red }</style></body></html>`;

/** What the enricher threw, which must always be an EnrichError. */
async function failure(run: Promise<unknown>): Promise<EnrichError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(EnrichError);
    return error as EnrichError;
  }
  throw new Error("expected the enricher to throw");
}

describe("the link enricher, a reachable page", () => {
  it("hands over the page's title, description and text, and keeps the text for search", async () => {
    const web = createFakeWeb({ "https://bread.test/sourdough": { body: ARTICLE } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://bread.test/sourdough?ref=mail", "for the weekend"), live());

    expect(enriched.input).toEqual({
      kind: "text",
      source: "page",
      url: "https://bread.test/sourdough?ref=mail",
      text: "Sourdough for beginners\n\nA first loaf, step by step.\n\nSourdough\n\nMix flour and water.\n\nWait a day.",
    });
    expect(enriched.extractedText).toBe("Sourdough\n\nMix flour and water.\n\nWait a day.");
    expect(enriched.fallback).toEqual({ title: "Sourdough for beginners", itemType: "other" });
    expect(ITEM_TYPES).toContain(enriched.fallback.itemType);
    // The user's own words are embedded with the page's.
    expect(enriched.embedText).toBe("for the weekend\nA first loaf, step by step.\nSourdough\n\nMix flour and water.\n\nWait a day.");
    expect(web.requested).toEqual(["https://bread.test/sourdough?ref=mail"]);
  });

  it("passes plain text only: no markup, script or style survives", async () => {
    const web = createFakeWeb({ "https://bread.test/sourdough": { body: ARTICLE } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://bread.test/sourdough"), live());
    const all = JSON.stringify(enriched);
    for (const gone of ["<", "track(", "color: red", "Home | Recipes"]) expect(all).not.toContain(gone);
  });

  it("gives the model the address the user saved, never the one the page redirected to", async () => {
    const web = createFakeWeb({
      "https://short.test/x": { status: 302, headers: { location: "https://bread.test/landing-SENTINEL?token=SENTINEL" } },
      "https://bread.test/landing-SENTINEL": { body: ARTICLE },
    });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://short.test/x"), live());

    expect(web.requested).toHaveLength(2);
    expect(enriched.input).toMatchObject({ kind: "text", source: "page", url: "https://short.test/x" });
    // Kept with the item (USE-57), and in nothing a model is sent or embeds.
    expect(enriched.finalUrl).toBe("https://bread.test/landing-SENTINEL?token=SENTINEL");
    expect(JSON.stringify({ ...enriched, finalUrl: undefined })).not.toContain("SENTINEL");
  });

  it("keeps no final address when the page was not redirected", async () => {
    const web = createFakeWeb({ "https://bread.test/sourdough": { body: ARTICLE } });
    expect((await createLinkEnricher(web.fetchPage)(link("https://bread.test/sourdough#method"), live())).finalUrl).toBeNull();
  });

  it("passes the job's signal to the fetcher", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const fetch: FetchPage = async (_url, options) => {
      seen.push(options?.signal);
      return { ok: true, finalUrl: "https://a.test/", kind: "text", title: null, description: null, text: "hello", truncated: false, redirects: 0 };
    };
    const context = live();
    await createLinkEnricher(fetch)(link("https://a.test/"), context);
    expect(seen).toEqual([context.signal]);
  });

  it("uses the first line of a plain-text page as the fallback title, cut to 80 characters", async () => {
    const web = createFakeWeb({ "https://notes.test/todo.txt": { contentType: "text/plain", body: `${"y".repeat(100)}\nsecond line` } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://notes.test/todo.txt"), live());
    expect(enriched.fallback.title).toBe("y".repeat(80));
    expect(enriched.extractedText).toBe(`${"y".repeat(100)}\nsecond line`);
  });
});

describe("the link enricher's check of the final address (USE-57)", () => {
  /** A fetcher that reads the page and says it ended at `finalUrl`, whatever that is. */
  const endingAt = (finalUrl: string): FetchPage => async () => ({ ok: true, finalUrl, kind: "text", title: "T", description: null, text: "page", truncated: false, redirects: 1 });
  const keptFor = async (finalUrl: string) => (await createLinkEnricher(endingAt(finalUrl))(link("https://short.test/x"), live())).finalUrl;

  it("keeps a public address the fetcher reached", async () => {
    expect(await keptFor("https://www.example.com/landing?x=1")).toBe("https://www.example.com/landing?x=1");
    expect(await keptFor(`https://example.com/${"a".repeat(2048 - "https://example.com/".length)}`)).toHaveLength(2048);
  });

  it.each([
    ["a loopback address", "http://127.0.0.1/admin"],
    ["the metadata address", "http://169.254.169.254/latest/meta-data/"],
    ["a private address", "http://10.0.0.7/"],
    ["an IPv6 loopback", "http://[::1]/"],
    ["localhost", "http://localhost/"],
    ["an internal name", "https://printer.local/"],
    ["a name with no dot", "https://intranet/"],
    ["a port", "https://example.com:8443/"],
    ["credentials", "https://user:secret@example.com/"],
    ["another scheme", "file:///etc/passwd"],
    ["javascript", "javascript:alert(1)"],
    ["a data address", "data:text/html,<script>alert(1)</script>"],
    ["more than 2,048 characters", `https://example.com/${"a".repeat(2048)}`],
    ["a letter outside ASCII", "https://example.com/café"],
    ["a space", "https://example.com/a b"],
    ["a control character", "https://example.com/a\u0001b"],
    ["a line break", "https://example.com/a\nb"],
    ["a right-to-left override", "https://example.com/‮gnp.exe"],
    ["an unparseable address", "https://"],
    ["nothing", ""],
  ])("keeps none for %s, and the item is still described", async (_what, finalUrl) => {
    const enriched = await createLinkEnricher(endingAt(finalUrl))(link("https://short.test/x"), live());
    expect(enriched.finalUrl).toBeNull();
    expect(enriched.extractedText).toBe("page");
  });

  it("keeps none when the page ended at the saved address, with or without its fragment", async () => {
    expect(await keptFor("https://short.test/x")).toBeNull();
    expect(await keptFor("https://short.test/x#top")).toBeNull();
    // A trailing slash, https and www. are other addresses.
    expect(await keptFor("https://short.test/x/")).toBe("https://short.test/x/");
  });
});

describe("fallback titles cut next to an emoji", () => {
  // 79 letters, then a character that takes two units: a plain cut at 80
  // would keep half of it, and the database refuses such text.
  const line = `${"a".repeat(79)}\u{1F600}\u{1F600} more words`;

  it("never ends a link's fallback title in half a character", async () => {
    const web = createFakeWeb({ "https://emoji.test/note.txt": { contentType: "text/plain; charset=utf-8", body: `${line}\nsecond line` } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://emoji.test/note.txt"), live());
    expect(enriched.fallback.title).toBe("a".repeat(79));
    expect(enriched.fallback.title.isWellFormed()).toBe(true);
  });

  it("never ends a note's fallback title in half a character", async () => {
    const note: WorkerItem = { ...link(null), kind: "note", userNote: `${line}\nsecond line` };
    const enriched = await enrichNote(note, live());
    expect(enriched.fallback.title).toBe("a".repeat(79));
    expect(enriched.fallback.title.isWellFormed()).toBe(true);
  });

  it("keeps a whole emoji that fits", async () => {
    const note: WorkerItem = { ...link(null), kind: "note", userNote: `${"a".repeat(78)}\u{1F600}b` };
    expect((await enrichNote(note, live())).fallback.title).toBe(`${"a".repeat(78)}\u{1F600}`);
  });
});

describe("the link enricher, pages that are cut or empty", () => {
  it("keeps a page that was cut at the size limit, as far as it was read", async () => {
    const body = `<html><head><title>Long read</title></head><body>${"<p>word word word word</p>".repeat(2000)}</body></html>`;
    const web = createFakeWeb({ "https://long.test/": { body } }, { limits: { maxBodyBytes: 4096 } });
    const whole = createFakeWeb({ "https://long.test/": { body } });

    const cut = await createLinkEnricher(web.fetchPage)(link("https://long.test/"), live());
    const full = await createLinkEnricher(whole.fetchPage)(link("https://long.test/"), live());

    expect(cut.fallback.title).toBe("Long read");
    expect(cut.extractedText!.length).toBeGreaterThan(1000);
    expect(cut.extractedText!.length).toBeLessThan(4096);
    expect(full.extractedText!.length).toBeGreaterThan(30_000);
    expect(full.extractedText!.startsWith(cut.extractedText!.slice(0, 1000))).toBe(true);
  });

  it("never returns more text than the stored column holds", async () => {
    const web = createFakeWeb({ "https://long.test/big.txt": { contentType: "text/plain", body: "word ".repeat(100_000) } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://long.test/big.txt"), live());
    expect(enriched.extractedText!.length).toBeLessThanOrEqual(200_000);
    expect(enriched.extractedText!.length).toBeGreaterThan(190_000);
  });

  it("stores no text for a page that has none, and falls back to the host as its title", async () => {
    const web = createFakeWeb({ "https://app.test/": { body: "<html><body><script>render()</script><div id='root'></div></body></html>" } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://app.test/"), live());
    // null, not undefined: the worker must not put the model's text here instead.
    expect(enriched.extractedText).toBeNull();
    expect(enriched.input).toEqual({ kind: "text", source: "page", text: "", url: "https://app.test/" });
    expect(enriched.fallback.title).toBe("app.test");
  });

  it("describes a page with a title and no text from its title", async () => {
    const web = createFakeWeb({ "https://app.test/": { body: "<html><head><title>Dashboard</title></head><body></body></html>" } });
    const enriched = await createLinkEnricher(web.fetchPage)(link("https://app.test/"), live());
    expect(enriched.input).toMatchObject({ text: "Dashboard" });
    expect(enriched.extractedText).toBeNull();
    expect(enriched.fallback.title).toBe("Dashboard");
  });
});

describe("the link enricher, a page that cannot be fetched", () => {
  const PAGES: Record<string, FakePage> = {
    "https://site.test/gone": { status: 404 },
    "https://site.test/forbidden": { status: 403 },
    "https://site.test/broken": { status: 500 },
    "https://site.test/busy": { status: 429 },
    "https://site.test/file.pdf": { contentType: "application/pdf", body: "%PDF-1.7" },
    "https://site.test/reset": { fail: "connection" },
    "https://site.test/badcert": { fail: "tls" },
    "https://site.test/inward": { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } },
    "https://rebind.test/": { body: ARTICLE },
  };
  const DNS = { "rebind.test": ["93.184.216.34", "10.0.0.5"] };

  // [saved address, code, worth another try]
  it.each([
    ["http://127.0.0.1/admin", "blocked_address", false],
    ["http://[::1]/", "blocked_address", false],
    ["http://169.254.169.254/latest/meta-data/", "blocked_address", false],
    ["http://192.168.1.1/", "blocked_address", false],
    ["https://rebind.test/", "blocked_address", false],
    ["https://site.test/inward", "blocked_address", false],
    ["https://site.test:8443/", "port_not_allowed", false],
    ["https://user:pass@site.test/", "credentials_not_allowed", false],
    ["ftp://site.test/file", "scheme_not_allowed", false],
    ["https://site.test/gone", "http_not_found", false],
    ["https://site.test/forbidden", "http_refused", false],
    ["https://site.test/file.pdf", "unsupported_content_type", false],
    ["https://site.test/badcert", "tls_failed", false],
    ["https://site.test/broken", "http_unavailable", true],
    ["https://site.test/busy", "http_unavailable", true],
    ["https://site.test/reset", "connection_failed", true],
    ["https://nowhere.test/", "dns_failed", true],
  ])("%s fails as %s (retry: %s)", async (url, code, retryable) => {
    const web = createFakeWeb(PAGES, { dns: DNS });
    const error = await failure(createLinkEnricher(web.fetchPage)(link(url), live()));
    expect({ code: error.code, retryable: error.retryable }).toEqual({ code, retryable });
    // The error is a bare code: nothing of the address travels with it.
    expect(error.message).toBe(code);
    expect(Object.keys(error)).toEqual(expect.not.arrayContaining(["cause", "url"]));
  });

  // The fetcher keeps the status for its own tests; the enricher passes on
  // only the fixed reason and the flag (USE-207, threat 30).
  it.each([
    ["https://site.test/gone", "404"],
    ["https://site.test/forbidden", "403"],
    ["https://site.test/broken", "500"],
    ["https://site.test/busy", "429"],
  ])("passes no status number on for %s", async (url, status) => {
    const web = createFakeWeb(PAGES, { dns: DNS });
    const error = await failure(createLinkEnricher(web.fetchPage)(link(url), live()));
    expect(Object.keys(error)).not.toContain("httpStatus");
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain(status);
  });

  it.each(["http://127.0.0.1/admin", "http://169.254.169.254/latest/meta-data/", "https://rebind.test/"])(
    "sends no request at all to the refused address %s",
    async (url) => {
      const web = createFakeWeb(PAGES, { dns: DNS });
      await failure(createLinkEnricher(web.fetchPage)(link(url), live()));
      expect(web.requested).toEqual([]);
    },
  );

  it("reports the fetcher's own deadline as page_timeout, worth another try, apart from the job's own timeout", async () => {
    const web = createFakeWeb({ "https://slow.test/": { hang: true } }, { limits: { totalTimeoutMs: 40 } });
    const started = Date.now();
    const error = await failure(createLinkEnricher(web.fetchPage)(link("https://slow.test/"), live()));
    expect({ code: error.code, retryable: error.retryable }).toEqual({ code: "page_timeout", retryable: true });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("stops when the job is aborted in the middle of the fetch", async () => {
    const web = createFakeWeb({ "https://slow.test/": { hang: true } });
    const controller = new AbortController();
    const running = failure(createLinkEnricher(web.fetchPage)(link("https://slow.test/"), { signal: controller.signal }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(web.requested).toHaveLength(1);
    const started = Date.now();
    controller.abort();
    const error = await running;
    expect({ code: error.code, retryable: error.retryable }).toEqual({ code: "aborted", retryable: true });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("fetches nothing for a job that is already aborted", async () => {
    const web = createFakeWeb({ "https://site.test/": { body: ARTICLE } });
    const controller = new AbortController();
    controller.abort();
    const error = await failure(createLinkEnricher(web.fetchPage)(link("https://site.test/"), { signal: controller.signal }));
    expect(error.code).toBe("aborted");
    expect(web.lookedUp).toEqual([]);
    expect(web.requested).toEqual([]);
  });

  it("refuses a link item with no address without fetching, and does not ask for a retry", async () => {
    const web = createFakeWeb({});
    const error = await failure(createLinkEnricher(web.fetchPage)(link(null), live()));
    expect({ code: error.code, retryable: error.retryable }).toEqual({ code: "missing_url", retryable: false });
    expect(web.lookedUp).toEqual([]);
  });
});

describe("a link job through the worker", () => {
  /** One link job in memory, and a record of how it ended. */
  function oneLinkJob(url: string) {
    const job: ClaimedJob = { jobId: uuid(10), userId: uuid(2), itemId: uuid(1), kind: "enrich", attempts: 1, maxAttempts: 5, lockToken: uuid(11), priority: 0 };
    const pending = [job];
    const completed: JobResult[] = [];
    const failures: JobFailure[] = [];
    const queue: Queue = {
      accountKey: madeUpKey,
      claimJobs: async () => pending.splice(0, 1),
      loadItem: async () => storedItem(link(url)),
      completeJob: async (_job, result) => {
        completed.push(result);
        return true;
      },
      failJob: async (_job, failed) => {
        failures.push(failed);
        return failed.retryable ? "retry" : "failed";
      },
      releaseJob: async () => {
        throw new Error("a link job is not released in these tests");
      },
      readFile: async () => {
        throw new Error("a link job must not read a file");
      },
      checkBudget: async () => "open",
      admitJob: async () => "open",
      checkApp: async () => "open",
      recordCredit: async () => {},
    };
    return { queue, completed, failures };
  }

  const modelSays = (extractedText: string): AiAdapter => ({
    describe: async () => ({
      status: "ok",
      model: "test/describe",
      inputTokens: 7,
      outputTokens: 2,
      description: { title: "T", summary: "S", itemType: "article", tags: [], extractedText },
    }),
    embed: async () => null,
  });

  const run = (queue: Queue, ai: AiAdapter, fetchPage: FetchPage, options = {}) =>
    runWorker({ queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: { link: createLinkEnricher(fetchPage) } }, options);

  // These hold for every enricher, so they use a stand-in that is not the
  // link enricher: the check lives in the worker's shared path.
  describe("while the enricher is at work", () => {
    function setup(change: (state: { skipAi: boolean; gone: boolean }) => void) {
      const state = { skipAi: false, gone: false };
      const { queue, completed, failures } = oneLinkJob("https://bread.test/");
      queue.loadItem = async () => (state.gone ? null : storedItem({ ...link("https://bread.test/"), skipAi: state.skipAi }));
      const calls = { describe: 0, embed: 0 };
      const ai: AiAdapter = {
        describe: async () => (calls.describe++, { status: "ok", model: "m", inputTokens: 5, outputTokens: 1, description: { title: "T", summary: "S", itemType: "article", tags: [], extractedText: "" } }),
        embed: async () => (calls.embed++, { embedding: [1, 0], dimensions: 2, model: "e", tokens: 3 }),
      };
      const slow: Enricher = async () => {
        change(state);
        return { input: { kind: "text", source: "note", text: "PRIVATE" }, embedText: "PRIVATE", fallback: { title: "t", itemType: "other" } };
      };
      const result = runWorker({ queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: { link: slow } });
      return { result, completed, failures, calls };
    }

    it("sends nothing to a model when \"don't analyze\" is switched on, and finishes the job with no description", async () => {
      const { result, completed, failures, calls } = setup((state) => (state.skipAi = true));
      expect(await result).toMatchObject({ claimed: 1, done: 1 });
      expect(calls).toEqual({ describe: 0, embed: 0 });
      expect(completed).toEqual([{ content: null, embedding: null, aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 }]);
      expect(failures).toEqual([]);
    });

    it("sends nothing to a model when the item is deleted, and does not retry", async () => {
      const { result, completed, failures, calls } = setup((state) => (state.gone = true));
      expect(await result).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
      expect(calls).toEqual({ describe: 0, embed: 0 });
      expect(completed).toEqual([]);
      expect(failures).toMatchObject([{ code: "item_missing", retryable: false }]);
    });

    it("calls the models when nothing changed (so the two tests above mean something)", async () => {
      const { result, calls } = setup(() => {});
      expect(await result).toMatchObject({ claimed: 1, done: 1 });
      expect(calls).toEqual({ describe: 1, embed: 1 });
    });
  });

  it("stores the page's text, not text the model returned", async () => {
    const web = createFakeWeb({ "https://bread.test/": { body: ARTICLE } });
    const { queue, completed } = oneLinkJob("https://bread.test/");
    await run(queue, modelSays("TEXT THE MODEL MADE UP"), web.fetchPage);
    expect(completed[0].content).toMatchObject({ extractedText: "Sourdough\n\nMix flour and water.\n\nWait a day.", title: "T" });
  });

  it("embeds the page's text and never text the model returned, for a link and for a note", async () => {
    const embedded: string[] = [];
    const ai: AiAdapter = { ...modelSays("TEXT THE MODEL MADE UP"), embed: async (text) => (embedded.push(text), null) };
    const web = createFakeWeb({ "https://app.test/": { body: "<html><body></body></html>" } });
    const page = oneLinkJob("https://app.test/");
    await run(page.queue, ai, web.fetchPage);
    expect(page.completed).toHaveLength(1);

    const note = oneLinkJob("https://unused.test/");
    note.queue.loadItem = async () => storedItem({ ...link(null), kind: "note", userNote: "my own words" });
    await runWorker({ queue: note.queue, createAi: () => ai, readBudget: () => FAR_CEILINGS, now: Date.now, log: () => {}, enrichers: { note: enrichNote } }, {});
    expect(note.completed).toHaveLength(1);

    expect(embedded.join("\n")).toContain("my own words");
    expect(embedded.join("\n")).not.toContain("MADE UP");
    // Nor is it stored: a note has no extracted text, and this page had none.
    expect(note.completed[0].content).toMatchObject({ title: "T", extractedText: null });
    expect(page.completed[0].content).toMatchObject({ title: "T", extractedText: null });
  });

  it("stores no text for an empty page even when the model returns some", async () => {
    const web = createFakeWeb({ "https://app.test/": { body: "<html><body></body></html>" } });
    const { queue, completed } = oneLinkJob("https://app.test/");
    await run(queue, modelSays("TEXT THE MODEL MADE UP"), web.fetchPage);
    expect(completed).toHaveLength(1);
    expect(completed[0].content).toMatchObject({ extractedText: null });
  });

  it("records a refused address as a failure that is not retried, and never calls the model", async () => {
    const web = createFakeWeb({});
    let described = 0;
    const ai: AiAdapter = { describe: async () => (described++, { status: "invalid", model: "m", inputTokens: 0, outputTokens: 0 }), embed: async () => null };
    const { queue, completed, failures } = oneLinkJob("http://10.0.0.1/");
    expect(await run(queue, ai, web.fetchPage)).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect(failures).toEqual([{ code: "blocked_address", retryable: false, aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 }]);
    expect(completed).toEqual([]);
    expect(described).toBe(0);
  });

  // USE-207: a site that said no fails at its first attempt; a busy one goes
  // back to the queue. Neither reaches the model, and neither carries a number.
  it.each([
    [403, "http_refused", { failed: 1, retried: 0 }, false],
    [503, "http_unavailable", { failed: 0, retried: 1 }, true],
  ] as const)("records status %i as %s at the first attempt", async (status, code, counts, retryable) => {
    const web = createFakeWeb({ "https://site.test/": { status } });
    let described = 0;
    const ai: AiAdapter = { describe: async () => (described++, { status: "invalid", model: "m", inputTokens: 0, outputTokens: 0 }), embed: async () => null };
    const { queue, completed, failures } = oneLinkJob("https://site.test/");
    expect(await run(queue, ai, web.fetchPage)).toMatchObject({ claimed: 1, ...counts });
    expect(failures).toEqual([{ code, retryable, aiInputTokens: 0, aiOutputTokens: 0, embeddingTokens: 0 }]);
    expect(JSON.stringify(failures)).not.toContain(String(status));
    expect(completed).toEqual([]);
    expect(described).toBe(0);
  });

  it("is cut off at the job timeout when the page hangs, well inside the fetcher's own deadline", async () => {
    const web = createFakeWeb({ "https://slow.test/": { hang: true } });
    const { queue, failures } = oneLinkJob("https://slow.test/");
    const started = Date.now();
    expect(await run(queue, modelSays(""), web.fetchPage, { jobTimeoutMs: 50 })).toMatchObject({ claimed: 1, retried: 1 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(failures).toMatchObject([{ code: "timeout", retryable: true }]);
  });
});
