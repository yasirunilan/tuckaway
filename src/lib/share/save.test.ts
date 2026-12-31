import { readFileSync } from "node:fs";
import path from "node:path";
import { crc32 } from "node:zlib";

import { describe, expect, it, vi } from "vitest";

import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { NOT_FOUND_BODY, UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { CaptureContext } from "@/lib/capture/context";
import { handleCapture } from "@/lib/capture/handlers";
import { newWrappedCandidate, openAccountKey } from "@/lib/crypto";
import type { Fetcher } from "@/lib/save/client";
import { prepareImage, type PreparedImage } from "@/lib/save/prepare";
import type { ShrunkImage } from "@/lib/save/shrink";

import { saveShare, type Saveable } from "./save";

const ROOT = process.cwd();
const ID = "0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a";
const OWNER = "11111111-1111-4111-8111-111111111111";
const SHRUNK: ShrunkImage = { blob: new Blob(["pixels"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null };

type Call = { url: string; body: unknown };

function fakeFetch(replies: Response[]): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const reply = replies.shift();
    if (!reply) throw new Error("no reply left");
    return reply;
  };
  return { fetcher, calls };
}

const saved = (body: unknown = { id: ID, status: "saved" }) => Response.json(body, { status: 201 });
// The app stored the image's bytes (USE-101).
const uploaded = () => Response.json({ id: ID, status: "uploaded" }, { status: 201 });
const ready: () => Promise<PreparedImage> = async () => ({ ok: true, image: SHRUNK });

describe("a share's save at one of the account's limits (USE-102)", () => {
  it.each<[string, Saveable, Response[]]>([
    ["a note", { kind: "note", note: "n" }, [Response.json({ error: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" }, { status: 429 })]],
    [
      "an image",
      { kind: "image" },
      [
        uploaded(),
        Response.json({ error: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" }, { status: 429 }),
      ],
    ],
  ])("brings back the limit for %s, with its number, so the page can say it and not offer Try again", async (_what, what, replies) => {
    const { fetcher } = fakeFetch(replies);
    expect(await saveShare({ what, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" });
  });
});

describe("a share's save", () => {
  // The owner's setting decides (USE-25): a share never says whether to analyze.
  it.each<[string, Saveable, Response[]]>([
    ["a link", { kind: "link", url: "https://example.com/", sharedTitle: null }, [saved()]],
    ["a note", { kind: "note", note: "n" }, [saved()]],
    [
      "an image",
      { kind: "image" },
      [uploaded(), saved()],
    ],
  ])("of %s sends no skipAi, uses the share's id, and names the page's account", async (_what, what, replies) => {
    const { fetcher, calls } = fakeFetch(replies);
    expect(await saveShare({ what, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "saved", skipAi: null });
    for (const call of calls) {
      if (call.body instanceof Blob) continue;
      expect(call.body).not.toHaveProperty("skipAi");
      expect(call.body).toHaveProperty("id", ID);
    }
    expect(calls.at(-1)?.url).toBe("/api/capture");
  });

  // USE-172: a share's page is often left at once; the save goes on.
  it.each<[string, Saveable]>([
    ["a link", { kind: "link", url: "https://example.com/", sharedTitle: null }],
    ["a link with its shared title", { kind: "link", url: "https://example.com/", sharedTitle: "A made-up title" }],
    ["a note", { kind: "note", note: "n" }],
  ])("of %s goes with keepalive, so it can finish if the page closes", async (_what, what) => {
    const sent: RequestInit[] = [];
    const fetcher: Fetcher = async (_url, init) => (sent.push(init), saved());
    expect(await saveShare({ what, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "saved", skipAi: null });
    expect(sent.map((init) => init.keepalive)).toEqual([true]);
  });

  // USE-404: the worker outlives the page anyway.
  it("goes without keepalive for the share worker", async () => {
    const sent: RequestInit[] = [];
    const fetcher: Fetcher = async (_url, init) => (sent.push(init), saved());
    for (const what of [{ kind: "link", url: "https://example.com/", sharedTitle: null }, { kind: "note", note: "n" }] satisfies Saveable[]) {
      await saveShare({ what, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready, keepalive: false });
    }
    expect(sent.map((init) => "keepalive" in init)).toEqual([false, false]);
  });

  it("of an image goes without keepalive, for its upload and its confirm", async () => {
    const sent: RequestInit[] = [];
    const replies = [uploaded(), saved()];
    const fetcher: Fetcher = async (_url, init) => (sent.push(init), replies.shift()!);
    expect(await saveShare({ what: { kind: "image" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "saved", skipAi: null });
    expect(sent.map((init) => init.keepalive ?? false)).toEqual([false, false]);
  });

  // Moved here from misc.test.ts with the reading itself, which is now the save client's.
  it.each([
    [{ id: ID, status: "saved", skipAi: true }, true],
    [{ id: ID, status: "saved", skipAi: false }, false],
    [{ id: ID, status: "saved" }, null],
    [{ id: ID, status: "saved", skipAi: "yes" }, null],
  ])("reads whether the item will be analyzed from the server's reply %j only when it says true or false", async (reply, stored) => {
    const { fetcher } = fakeFetch([saved(reply)]);
    expect(await saveShare({ what: { kind: "note", note: "n" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "saved", skipAi: stored });
  });

  it("reads it from the confirm step of an image", async () => {
    const { fetcher } = fakeFetch([uploaded(), saved({ id: ID, status: "saved", skipAi: true })]);
    expect(await saveShare({ what: { kind: "image" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "saved", skipAi: true });
  });

  it("passes on a refusal and never reports it as saved", async () => {
    const { fetcher } = fakeFetch([Response.json({ error: "account_changed" }, { status: 409 })]);
    expect(await saveShare({ what: { kind: "link", url: "https://example.com/", sharedTitle: null }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "account_changed" });
  });

  it("sends a link's shared title only when the share was saved without asking (USE-209)", async () => {
    const link: Saveable = { kind: "link", url: "https://example.com/", sharedTitle: "A page" };
    const asked = fakeFetch([saved()]);
    await saveShare({ what: link, id: ID, owner: OWNER, withTitle: true, fetcher: asked.fetcher, image: ready });
    expect(asked.calls[0].body).toEqual({ kind: "link", id: ID, url: "https://example.com/", sharedTitle: "A page" });

    const unasked = fakeFetch([saved()]);
    await saveShare({ what: link, id: ID, owner: OWNER, withTitle: false, fetcher: unasked.fetcher, image: ready });
    expect(unasked.calls[0].body).toEqual({ kind: "link", id: ID, url: "https://example.com/" });

    const none = fakeFetch([saved()]);
    await saveShare({ what: { ...link, sharedTitle: null }, id: ID, owner: OWNER, withTitle: true, fetcher: none.fetcher, image: ready });
    expect(none.calls[0].body).toEqual({ kind: "link", id: ID, url: "https://example.com/" });
  });

  it("sends no title with a note or an image (USE-209)", async () => {
    const { fetcher, calls } = fakeFetch([saved(), uploaded(), saved()]);
    await saveShare({ what: { kind: "note", note: "n" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready });
    await saveShare({ what: { kind: "image" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready });
    for (const call of calls) {
      if (call.body instanceof Blob) continue;
      expect(call.body).not.toHaveProperty("sharedTitle");
    }
  });

  it("uploads nothing for a picture that cannot be made ready", async () => {
    const { fetcher, calls } = fakeFetch([]);
    const result = await saveShare({ what: { kind: "image" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: async () => ({ ok: false, cause: "too_large" }) });
    expect(result).toEqual({ outcome: "unusable_image", cause: "too_large" });
    expect(calls).toEqual([]);
  });
});

// USE-404: the hosting and a network's filter can answer in Tuckaway's place.
describe("a share's save, and who answered it", () => {
  const page = (status: number) => new Response("<!doctype html><title>Made up</title>", { status, headers: { "content-type": "text/html" } });
  const TEXTS: [string, Saveable][] = [
    ["a link", { kind: "link", url: "https://example.com/", sharedTitle: null }],
    ["a note", { kind: "note", note: "n" }],
  ];

  it.each<[string, () => Response]>([
    ["a 403 with a web page", () => page(403)],
    ["a 403 whose error is no text", () => Response.json({ error: { code: "403" } }, { status: 403 })],
    ["an empty 400", () => new Response(null, { status: 400 })],
    ["a 401 without an error", () => Response.json({}, { status: 401 })],
    ["a 409 without one", () => Response.json({ message: "made up" }, { status: 409 })],
    ["a 429 with a web page", () => page(429)],
    ["a 200 with a web page", () => page(200)],
    ["a 200 that doesn't say saved", () => Response.json({}, { status: 200 })],
    ["a 201 that says something else", () => Response.json({ id: ID, status: "uploaded" }, { status: 201 })],
    ["a 201 with nothing in it", () => Response.json(null, { status: 201 })],
    ["a 201 that was cut off", () => new Response(`{"id":"${ID}","status":"sav`, { status: 201 })],
  ])("isn't Tuckaway's own with %s: it counts as no answer, and nothing is sent again at once", async (_what, answer) => {
    for (const [name, what] of TEXTS) {
      for (const keepalive of [true, false]) {
        const { fetcher, calls } = fakeFetch([answer(), saved()]);
        expect(await saveShare({ what, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready, keepalive }), name).toEqual({ outcome: "failed" });
        expect(calls, name).toHaveLength(1);
      }
    }
  });

  describe("is Tuckaway's own", () => {
    const ORIGIN = "https://tuckaway.example";
    const NOW = Date.parse("2026-12-30T10:00:00Z");
    const allowed: CaptureContext = {
      auth: "session",
      userId: OWNER,
      takeRequest: async () => ({ outcome: "allowed" }),
      accountKey: async () => openAccountKey(OWNER, newWrappedCandidate(OWNER)),
      insertItem: async () => ({ outcome: "created", skipAi: false }),
      storeFile: async () => "stored",
      idDeleted: async () => false,
      fileInfo: async () => null,
      fileSpace: async () => null,
    };
    /** The save's own address answers, for a session with these differences. Null: nobody is signed in. */
    const address = (session: Partial<CaptureContext> | null, headers: Record<string, string> = {}): Fetcher => (path, init) =>
      handleCapture(new Request(`${ORIGIN}${path}`, { method: init.method, body: init.body, headers: { host: "tuckaway.example", origin: ORIGIN, ...(init.headers as Record<string, string>), ...headers } }), { authenticate: async () => session && { ...allowed, ...session }, log: () => {}, now: () => NOW });
    const inserts = (answer: Awaited<ReturnType<CaptureContext["insertItem"]>>): Partial<CaptureContext> => ({ insertItem: async () => answer });
    const TOMORROW = "2026-12-31T00:00:00.000Z";

    // Each answer is made by the app's own code, so one that changes its form shows up here.
    it.each<[string, Fetcher, object]>([
      ["a new item", address({}), { outcome: "saved", skipAi: false }],
      ["one that was saved before", address(inserts({ outcome: "duplicate", skipAi: true })), { outcome: "saved", skipAi: true }],
      ["nobody signed in", address(null), { outcome: "signed_out" }],
      ["a session that has ended", address({ takeRequest: async () => ({ outcome: "signed_out" }) }), { outcome: "signed_out" }],
      ["the proxy's own 401", async () => Response.json(UNAUTHORIZED_BODY, { status: 401 }), { outcome: "signed_out" }],
      ["the proxy's own 404", async () => Response.json(NOT_FOUND_BODY, { status: 404 }), { outcome: "rejected" }],
      ["another account's session", address({}, { [PAGE_ACCOUNT_HEADER]: "22222222-2222-4222-8222-222222222222" }), { outcome: "account_changed" }],
      ["an id that is taken", address(inserts({ outcome: "conflict" })), { outcome: "rejected" }],
      ["a request from elsewhere", address({}, { origin: "https://evil.example" }), { outcome: "rejected" }],
      ["a request in another format", address({}, { "content-type": "text/plain" }), { outcome: "rejected" }],
      ["today's limit", address(inserts({ outcome: "daily_limit", limit: 50 })), { outcome: "daily_limit", limit: 50, resetsAt: TOMORROW }],
      ["a full library", address(inserts({ outcome: "item_limit", limit: 500 })), { outcome: "item_limit", limit: 500 }],
      ["too many requests", address({ takeRequest: async () => ({ outcome: "slow_down", retryAfter: 30 }) }), { outcome: "slow_down", slowDown: expect.objectContaining({ retryAfter: 30, forTheDay: false }) }],
      ["Tuckaway being busy", async () => sessionBusyResponse(), { outcome: "session_busy", retryAfter: 60 }],
      ["an error of the server", address({ takeRequest: async () => Promise.reject(new Error("made up")) }), { outcome: "server" }],
    ])("with %s, and is read as before", async (_what, fetcher, result) => {
      for (const [name, what] of TEXTS) expect(await saveShare({ what, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready }), name).toEqual(result);
    });

    it("with a share it can't take, and is read as a refusal", async () => {
      expect(await saveShare({ what: { kind: "note", note: " " }, id: ID, owner: OWNER, withTitle: true, fetcher: address({}), image: ready })).toEqual({ outcome: "rejected" });
    });
  });

  // It ends no share, whoever sent it.
  it("is read as an error of the server with any other 5xx", async () => {
    const { fetcher } = fakeFetch([page(502)]);
    expect(await saveShare({ what: { kind: "note", note: "n" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: ready })).toEqual({ outcome: "server" });
  });
});

describe("making a shared picture ready", () => {
  const png = readFileSync(path.join(ROOT, "public", "icons", "icon-192.png"));

  /** The same PNG declaring another size, with its header's checksum made right again. */
  function declaring(width: number, height: number): Blob {
    const copy = Buffer.from(png);
    copy.writeUInt32BE(width, 16);
    copy.writeUInt32BE(height, 20);
    copy.writeUInt32BE(crc32(copy.subarray(12, 29)), 29);
    return new Blob([copy], { type: "image/png" });
  }

  it("redraws a real picture", async () => {
    const shrink = vi.fn(async () => SHRUNK);
    expect(await prepareImage(new Blob([png], { type: "image/png" }), shrink)).toEqual({ ok: true, image: SHRUNK });
    expect(shrink).toHaveBeenCalledTimes(1);
  });

  it("calls a picture too large to decode 'too large', without trying to decode it", async () => {
    const shrink = vi.fn(async () => SHRUNK);
    expect(await prepareImage(declaring(30_000, 30_000), shrink)).toEqual({ ok: false, cause: "too_large" });
    expect(shrink).not.toHaveBeenCalled();
  });

  it("calls a picture the phone could not redraw 'too large'", async () => {
    expect(await prepareImage(new Blob([png], { type: "image/png" }), async () => null)).toEqual({ ok: false, cause: "too_large" });
  });

  it("calls a file that is not really a JPEG, PNG or WebP the wrong type", async () => {
    const shrink = vi.fn(async () => SHRUNK);
    expect(await prepareImage(new Blob(["GIF89a not a png"], { type: "image/png" }), shrink)).toEqual({ ok: false, cause: "unsupported_type" });
    expect(shrink).not.toHaveBeenCalled();
  });
});

describe("the share page", () => {
  const source = readFileSync(path.join(ROOT, "src/app/(app)/share/share-screen.tsx"), "utf8");

  it("saves only through saveShare, so what it sends is the above", () => {
    expect(source).toContain("await saveShare(");
    expect(source).not.toMatch(/\bsave(Text|Image)\b/);
    expect(source).not.toMatch(/skipAi\s*:\s*(true|false)/);
  });
});

describe("a share's small copy (USE-115)", () => {
  const SMALL = { blob: new Blob(["small"], { type: "image/webp" }), contentType: "image/webp" as const };
  const withSmall: () => Promise<PreparedImage> = async () => ({ ok: true, image: { ...SHRUNK, small: SMALL } });

  it("is sent once the picture is saved, before the share answers Saved, and its answer changes nothing", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), saved(), Response.json({ error: "storage_full" }, { status: 429 })]);
    const result = await saveShare({ what: { kind: "image" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: withSmall });
    expect(result.outcome).toBe("saved");
    expect(calls.map((call) => call.url)).toEqual([`/api/capture/upload?id=${ID}`, "/api/capture", `/api/items/${ID}/small-image`]);
    expect(calls[2].body).toBe(SMALL.blob);
  });

  it("is not sent when the save was refused", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), Response.json({ error: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" }, { status: 429 })]);
    await saveShare({ what: { kind: "image" }, id: ID, owner: OWNER, withTitle: true, fetcher, image: withSmall });
    expect(calls).toHaveLength(2);
  });
});
