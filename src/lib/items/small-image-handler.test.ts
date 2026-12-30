import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { newWrappedCandidate, openAccountKey, openSmallFile, sealFile, type SealedSmallFile } from "@/lib/crypto";
import { SMALL_IMAGE_MAX_BYTES } from "@/lib/images/small-size";
import { recordRequests } from "@/lib/limits/requests-testing";
import { cameraJpeg, cameraWebp, JPEG_SAMPLE, makeExtendedWebp, PNG_SAMPLE, WEBP_SAMPLE, webpChunk, webpExtendedHeader, webpFile } from "@/lib/worker/enrichers/image-samples";

import { fakeSupabase, ID, OTHER, storedRow, USER } from "./detail-testing";
import { attachSmallWithSession, handleSmallImage, storeSmallWithSession, type AttachAnswer, type SmallImageDeps, type StoreAnswer } from "./small-image-handler";
import type { KeyAnswer } from "./sealed-read";

const ORIGIN = "https://tuckaway.example";
const PATH = `${USER}/${ID}.webp`;
const KEY = openAccountKey(USER, newWrappedCandidate(USER));
const MARKER = "MADE-UP-SMALL-COPY-MARKER";

const imageRow = (change: Record<string, unknown> = {}) => storedRow({ kind: "image", source_url: null, file_path: PATH, small_file_path: null, ...change });

/** A JPEG whose frame says it is `width` by `height`: the sample's own bytes with its size written in. */
function jpegOfSize(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(JPEG_SAMPLE);
  for (let at = 2; at < bytes.length - 9; at++) {
    if (bytes[at] === 0xff && bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2) {
      bytes[at + 5] = height >> 8;
      bytes[at + 6] = height & 0xff;
      bytes[at + 7] = width >> 8;
      bytes[at + 8] = width & 0xff;
      return bytes;
    }
  }
  throw new Error("no frame header");
}

type Setup = {
  rows?: unknown[] | Error;
  signedIn?: boolean;
  verdict?: Parameters<typeof recordRequests>[0];
  key?: KeyAnswer | (() => never);
  store?: StoreAnswer | (() => never);
  attach?: AttachAnswer | (() => never);
};

function setup(options: Setup = {}) {
  const { supabase, calls } = fakeSupabase({ rows: options.rows ?? [imageRow()] });
  const events: string[] = [];
  const lines: string[] = [];
  const counted = recordRequests(options.verdict, events);
  const stored: { path: string; sealed: SealedSmallFile }[] = [];
  const attached: { itemId: string; extension: string }[] = [];
  const answer = <T>(value: T | (() => never)): T => (typeof value === "function" ? (value as () => never)() : value);
  let clock = 1000;
  const deps: SmallImageDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: USER, supabase }),
    takeRequest: counted.take,
    accountKey: async (who) => {
      events.push("account_key");
      expect(who.userId).toBe(USER);
      return answer(options.key ?? KEY);
    },
    storeSmall: async (who, path, sealed) => {
      events.push("store");
      expect(who.userId).toBe(USER);
      stored.push({ path, sealed });
      return answer(options.store ?? "stored");
    },
    attachSmall: async (who, itemId, extension) => {
      events.push("attach");
      expect(who.userId).toBe(USER);
      attached.push({ itemId, extension });
      return answer(options.attach ?? "attached");
    },
    log: (line) => lines.push(line),
    now: () => (clock += 5),
  };
  return { deps, calls, events, lines, kinds: counted.kinds, stored, attached };
}

function post(deps: SmallImageDeps, body: Uint8Array | null, options: { id?: unknown; type?: string | null; query?: string; headers?: Record<string, string | null> } = {}): Promise<Response> {
  const headers: Record<string, string> = { origin: ORIGIN, host: "tuckaway.example", "sec-fetch-site": "same-origin" };
  if (options.type !== null) headers["content-type"] = options.type ?? "image/webp";
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) delete headers[name];
    else headers[name] = value;
  }
  const request = new Request(`${ORIGIN}/api/items/${ID}/small-image${options.query ?? ""}`, { method: "POST", headers, body: body === null ? undefined : new Uint8Array(body) });
  return handleSmallImage(request, "id" in options ? options.id : ID, deps);
}

const outcomes = (lines: string[]) => lines.map((line) => JSON.parse(line).outcome);

describe("POST /api/items/[id]/small-image (USE-115)", () => {
  it("counts one item request, reads the item, then checks, cleans, seals and stores the copy with the session, attaches it and answers 201", async () => {
    const { deps, events, kinds, stored, attached, lines, calls } = setup();
    const response = await post(deps, WEBP_SAMPLE);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ result: "attached" });
    expect(events).toEqual(["take_request", "account_key", "store", "attach"]);
    expect(kinds).toEqual(["item"]);
    expect(calls.filters).toEqual([`id=${ID}`, `user_id=${USER}`]);
    expect(stored.map(({ path }) => path)).toEqual([`${USER}/${ID}.small.webp`]);
    expect(attached).toEqual([{ itemId: ID, extension: "webp" }]);
    // Sealed for its own field and this item: it opens as the small copy, and nothing else.
    expect(Buffer.from(openSmallFile(KEY, ID, stored[0].sealed)).equals(Buffer.from(WEBP_SAMPLE))).toBe(true);
    expect(stored[0].sealed.byteLength).toBe(WEBP_SAMPLE.byteLength + 29);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "items", event: "small_image", itemId: ID, kind: "image", outcome: "attached", ms: expect.any(Number) }]);
  });

  it("stores a JPEG at the item's .small.jpg name", async () => {
    const { deps, stored, attached } = setup();
    expect((await post(deps, JPEG_SAMPLE, { type: "image/jpeg" })).status).toBe(201);
    expect(stored.map(({ path }) => path)).toEqual([`${USER}/${ID}.small.jpg`]);
    expect(attached).toEqual([{ itemId: ID, extension: "jpg" }]);
  });

  // Threat 252: a canvas writes no metadata, and the endpoint keeps none a modified browser adds.
  it.each([
    ["a JPEG", "image/jpeg", () => cameraJpeg({ marker: MARKER, trailing: false })],
    ["a WebP", "image/webp", () => cameraWebp({ marker: MARKER, trailing: false })],
  ])("stores %s with its location, time, XMP and comments taken out", async (_what, type, make) => {
    const sent = make();
    expect(Buffer.from(sent).includes(Buffer.from(MARKER))).toBe(true);
    const { deps, stored } = setup();
    expect((await post(deps, sent, { type })).status).toBe(201);
    const kept = openSmallFile(KEY, ID, stored[0].sealed);
    expect(kept.includes(Buffer.from(MARKER))).toBe(false);
    expect(kept.includes(Buffer.from("51,30.43N"))).toBe(false);
    expect(kept.byteLength).toBeLessThan(sent.byteLength);
  });

  it("goes on to the attach when a file is there already, as after an earlier try whose attach was lost", async () => {
    const { deps, events, lines } = setup({ store: "exists" });
    expect((await post(deps, WEBP_SAMPLE)).status).toBe(201);
    expect(events).toEqual(["take_request", "account_key", "store", "attach"]);
    expect(outcomes(lines)).toEqual(["attached_existing"]);
  });

  it.each([
    ["exists", 409, "exists"],
    ["expired", 409, "expired"],
    ["invalid", 422, "not_a_small_image"],
    ["not_found", 404, "not_found"],
    ["not_image", 404, "not_found"],
    ["missing", 500, "server_error"],
  ] as const)("answers the attach's %s with %i %s", async (answer, status, code) => {
    const { deps, lines } = setup({ attach: answer });
    const response = await post(deps, WEBP_SAMPLE);
    expect(response.status).toBe(status);
    expect((await response.json()).error).toBe(code);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "small_image", itemId: ID, kind: "image", outcome: answer === "exists" || answer === "expired" ? answer : answer === "invalid" ? "invalid" : answer });
  });

  it("answers 429 storage_full when the account's space is used up, and attaches nothing", async () => {
    const { deps, events, lines } = setup({ store: "full" });
    const response = await post(deps, WEBP_SAMPLE);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
    expect((await response.json()).error).toBe("storage_full");
    expect(events).not.toContain("attach");
    expect(outcomes(lines)).toEqual(["storage_full"]);
  });

  describe("the order of the checks", () => {
    it("refuses a capture token's Bearer header before the session is looked at", async () => {
      const { deps, events, calls } = setup();
      let looked = false;
      const authenticate = deps.authenticate;
      deps.authenticate = async () => ((looked = true), authenticate());
      const response = await post(deps, WEBP_SAMPLE, { headers: { authorization: "Bearer tka_0000000000000000000000000000000000000000000" } });
      expect(response.status).toBe(401);
      expect(looked).toBe(false);
      expect(events).toEqual([]);
      expect(calls.reads).toBe(0);
    });

    it("answers 401 with no session, and counts and reads nothing", async () => {
      const { deps, events, calls } = setup({ signedIn: false });
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
      expect(events).toEqual([]);
      expect(calls.reads).toBe(0);
    });

    it.each([
      ["another site", { "sec-fetch-site": "cross-site" }],
      ["the same site, another origin", { "sec-fetch-site": "same-site" }],
      ["no origin", { origin: null }],
      ["another origin", { origin: "https://evil.example" }],
    ])("refuses a request from %s with 403, before counting", async (_what, headers) => {
      const { deps, events } = setup();
      const response = await post(deps, WEBP_SAMPLE, { headers });
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("forbidden_origin");
      expect(events).toEqual([]);
    });

    it("refuses a page drawn for another account with 409, before counting", async () => {
      const { deps, events } = setup();
      const response = await post(deps, WEBP_SAMPLE, { headers: { "x-tuckaway-account": OTHER } });
      expect(response.status).toBe(409);
      expect(events).toEqual([]);
    });

    it.each(["?x=1", "?size=small", `?path=${OTHER}/${ID}.small.webp`, "?"])("refuses a parameter (%s) with 400, before counting", async (query) => {
      const { deps, events } = setup();
      const response = await post(deps, WEBP_SAMPLE, { query });
      expect(response.status).toBe(query === "?" ? 201 : 400);
      if (query !== "?") expect(events).toEqual([]);
    });

    it.each([null, "image/png", "image/gif", "image/svg+xml", "text/html", "application/octet-stream", "image/webp; charset=utf-8", "IMAGE/WEBP", "image/jpg"])(
      "refuses the type %s with 415, before counting",
      async (type) => {
        const { deps, events } = setup();
        const response = await post(deps, WEBP_SAMPLE, { type });
        expect(response.status).toBe(415);
        expect((await response.json()).error).toBe("unsupported_media_type");
        expect(events).toEqual([]);
      },
    );

    it("answers 429 over the item limit, and reads nothing", async () => {
      const { deps, events, calls } = setup({ verdict: { outcome: "slow_down", retryAfter: 30 } });
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("30");
      expect(events).toEqual(["take_request"]);
      expect(calls.reads).toBe(0);
    });

    it("counts before it reads the item, and reads the item before the body", async () => {
      const order: string[] = [];
      const { deps, calls } = setup();
      const take = deps.takeRequest;
      deps.takeRequest = async (supabase, kind) => (order.push(`count, reads ${calls.reads}`), take(supabase, kind));
      // No chunk is asked for before the handler reads.
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            order.push(`body, reads ${calls.reads}`);
            controller.enqueue(WEBP_SAMPLE);
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const request = new Request(`${ORIGIN}/api/items/${ID}/small-image`, {
        method: "POST",
        headers: { origin: ORIGIN, host: "tuckaway.example", "sec-fetch-site": "same-origin", "content-type": "image/webp" },
        body,
        duplex: "half",
      } as RequestInit);
      expect((await handleSmallImage(request, ID, deps)).status).toBe(201);
      expect(order[0]).toBe("count, reads 0");
      expect(order.filter((step) => step.startsWith("body")).every((step) => step === "body, reads 1")).toBe(true);
    });
  });

  describe("the item", () => {
    it("gives one 404 for an id that is not one, another account's item, a note and a link, and stores nothing", async () => {
      const reference = await post(setup({ rows: [] }).deps, WEBP_SAMPLE);
      expect(reference.status).toBe(404);
      const body = await reference.json();
      expect(body).toEqual({ error: "not_found", message: "There is nothing at this address." });
      for (const rows of [[storedRow({ kind: "note" })], [storedRow({ kind: "link" })], [imageRow({ file_path: null })]]) {
        const { deps, events } = setup({ rows });
        const response = await post(deps, WEBP_SAMPLE);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual(body);
        expect(events).toEqual(["take_request"]);
      }
      for (const id of [OTHER, "NOT-AN-ID", ID.toUpperCase(), undefined]) {
        const { deps, events } = setup({ rows: [] });
        expect((await post(deps, WEBP_SAMPLE, { id })).status).toBe(404);
        expect(events).toEqual(["take_request"]);
      }
    });

    it("answers 409 exists for an item that has a small copy, and reads no body", async () => {
      const { deps, events, lines } = setup({ rows: [imageRow({ small_file_path: `${USER}/${ID}.small.jpg` })] });
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toBe("exists");
      expect(events).toEqual(["take_request"]);
      expect(outcomes(lines)).toEqual(["exists"]);
    });

    it("answers 500 when the item can't be read, logging nothing of the error", async () => {
      const { deps, lines } = setup({ rows: new Error("row holds secret-note-text") });
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(500);
      expect(lines.join()).not.toContain("secret");
    });
  });

  describe("the body", () => {
    it("takes a copy of exactly 61,440 bytes", async () => {
      // A whole WebP padded to the limit with a chunk the clean copy drops.
      const base = makeExtendedWebp({ width: 16, height: 8 });
      const filler = webpChunk("UNKN", new Uint8Array(SMALL_IMAGE_MAX_BYTES - base.byteLength - 8));
      const largest = webpFile(webpExtendedHeader(0, 16, 8), WEBP_SAMPLE.subarray(12), filler);
      expect(largest.byteLength).toBe(SMALL_IMAGE_MAX_BYTES);
      const { deps } = setup();
      expect((await post(deps, largest)).status).toBe(201);
    });

    it("stops reading at 61,440 bytes and answers 413, storing nothing", async () => {
      let pulled = 0;
      const chunk = new Uint8Array(16_384);
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          if (pulled > 100) controller.close();
          else controller.enqueue(pulled === 1 ? new Uint8Array([...WEBP_SAMPLE, ...chunk.subarray(WEBP_SAMPLE.byteLength)]) : chunk);
        },
      });
      const { deps, events } = setup();
      const request = new Request(`${ORIGIN}/api/items/${ID}/small-image`, {
        method: "POST",
        headers: { origin: ORIGIN, host: "tuckaway.example", "sec-fetch-site": "same-origin", "content-type": "image/webp" },
        body,
        duplex: "half",
      } as RequestInit);
      const response = await handleSmallImage(request, ID, deps);
      expect(response.status).toBe(413);
      expect((await response.json()).error).toBe("body_too_large");
      // 61,440 bytes is under four chunks of 16 KiB: the fifth is never asked for, or barely.
      expect(pulled).toBeLessThanOrEqual(6);
      expect(events).toEqual(["take_request"]);
    });

    it("answers 413 for 61,441 bytes, and for a Content-Length that says more, before reading", async () => {
      const { deps, events } = setup();
      expect((await post(deps, new Uint8Array(SMALL_IMAGE_MAX_BYTES + 1))).status).toBe(413);
      expect(events).toEqual(["take_request"]);
      const claimed = setup();
      const response = await post(claimed.deps, WEBP_SAMPLE, { headers: { "content-length": String(SMALL_IMAGE_MAX_BYTES + 1) } });
      expect(response.status).toBe(413);
    });

    it("answers 400 for an empty body", async () => {
      const { deps } = setup();
      const response = await post(deps, new Uint8Array(0));
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("empty_request");
    });

    it.each([
      ["a PNG sent as WebP", PNG_SAMPLE, "image/webp"],
      ["a JPEG sent as WebP", JPEG_SAMPLE, "image/webp"],
      ["a WebP sent as JPEG", WEBP_SAMPLE, "image/jpeg"],
      ["a page sent as WebP", new TextEncoder().encode("<!doctype html><script>alert(1)</script>"), "image/webp"],
    ])("refuses %s with 415, before the key is read", async (_what, bytes, type) => {
      const { deps, events, lines } = setup();
      const response = await post(deps, bytes, { type });
      expect(response.status).toBe(415);
      expect(events).toEqual(["take_request"]);
      expect(outcomes(lines)).toEqual(["type_mismatch"]);
    });

    it.each([
      ["a WebP 401 pixels wide", makeExtendedWebp({ width: 401, height: 8 }), "image/webp"],
      ["a WebP 401 pixels tall", makeExtendedWebp({ width: 16, height: 401 }), "image/webp"],
      ["a JPEG 401 pixels wide", jpegOfSize(401, 8), "image/jpeg"],
      ["a 2,000-pixel JPEG", jpegOfSize(900, 2000), "image/jpeg"],
    ])("refuses %s with 422, storing nothing", async (_what, bytes, type) => {
      const { deps, events, lines } = setup();
      const response = await post(deps, bytes, { type });
      expect(response.status).toBe(422);
      expect((await response.json()).error).toBe("not_a_small_image");
      expect(events).toEqual(["take_request"]);
      expect(outcomes(lines)).toEqual(["too_many_pixels"]);
    });

    it("takes a picture of exactly 400 pixels on its longest side", async () => {
      const { deps } = setup();
      expect((await post(deps, makeExtendedWebp({ width: 400, height: 8 }))).status).toBe(201);
      expect((await post(setup().deps, jpegOfSize(300, 400), { type: "image/jpeg" })).status).toBe(201);
    });

    it("refuses a picture that is cut short with 422", async () => {
      const { deps, events } = setup();
      const response = await post(deps, WEBP_SAMPLE.subarray(0, 40));
      expect(response.status).toBe(422);
      expect(events).toEqual(["take_request"]);
    });
  });

  describe("the key", () => {
    it.each(["account_key", "content_key"] as const)("stores nothing when the key answers %s: 500", async (code) => {
      const { deps, events, lines } = setup({ key: code });
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(500);
      expect(events).toEqual(["take_request", "account_key"]);
      expect(outcomes(lines)).toEqual([code]);
    });

    it("answers 500 when the key can't be read, and stores nothing", async () => {
      const { deps, events } = setup({
        key: () => {
          throw new Error("key store said: secret");
        },
      });
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(500);
      expect(events).toEqual(["take_request", "account_key"]);
    });
  });

  it("answers 500 when the store or the attach fails, and logs nothing of either error", async () => {
    for (const failing of [{ store: () => { throw new Error(`storage failed for ${PATH}`); } }, { attach: () => { throw new Error("attach said secret"); } }]) {
      const { deps, lines } = setup(failing as Setup);
      const response = await post(deps, WEBP_SAMPLE);
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text).error).toBe("server_error");
      expect(text + lines.join()).not.toMatch(/secret|storage failed|\.webp/);
    }
  });

  it("logs fixed codes, and the item's id only once it was read: never the path, the request's id or the user", async () => {
    const lines: string[] = [];
    for (const options of [{}, { rows: [] }, { attach: "invalid" as const }, { verdict: { outcome: "slow_down" as const, retryAfter: 3 } }]) {
      const made = setup(options);
      await post(made.deps, WEBP_SAMPLE, { id: "REQUEST-TEXT-SECRET" });
      await post(made.deps, WEBP_SAMPLE);
      await post(made.deps, PNG_SAMPLE, { type: "image/png" });
      lines.push(...made.lines);
    }
    for (const line of lines) expect(Object.keys(JSON.parse(line)).every((key) => ["source", "event", "itemId", "kind", "outcome", "ms"].includes(key))).toBe(true);
    const all = lines.join("\n");
    expect(all).not.toMatch(/SECRET|small\.webp|\.png/);
    expect(all).not.toContain(USER);
  });
});

describe("storeSmallWithSession (USE-115)", () => {
  const SEALED = Buffer.alloc(100, 1) as unknown as SealedSmallFile;
  function client(answer: { data: unknown; error: unknown } | "hangs", seen: unknown[] = []): SupabaseClient {
    return {
      storage: {
        from: (bucket: string) => ({
          upload: (path: string, body: unknown, options: unknown) => {
            seen.push({ bucket, path, size: (body as Buffer).byteLength, options });
            return answer === "hangs" ? new Promise(() => {}) : Promise.resolve(answer);
          },
        }),
      },
    } as unknown as SupabaseClient;
  }
  const noSpaceAsked = async () => {
    throw new Error("space was asked");
  };

  it("stores the sealed bytes with the sealed label, never over a file already there", async () => {
    const seen: unknown[] = [];
    expect(await storeSmallWithSession(client({ data: { path: "x" }, error: null }, seen), `${USER}/${ID}.small.webp`, SEALED, noSpaceAsked)).toBe("stored");
    expect(seen).toEqual([{ bucket: "items", path: `${USER}/${ID}.small.webp`, size: 100, options: { contentType: "application/octet-stream", upsert: false } }]);
  });

  it("answers exists for storage's 409", async () => {
    expect(await storeSmallWithSession(client({ data: null, error: { statusCode: "409", message: "The resource already exists" } }), "p", SEALED, noSpaceAsked)).toBe("exists");
  });

  it("answers full when the store failed and the space left is less than the copy", async () => {
    expect(await storeSmallWithSession(client({ data: null, error: { statusCode: "400", message: "x" } }), "p", SEALED, async () => 99)).toBe("full");
  });

  // Its own limit is part of the test: with the 20 ms ignored, the store would
  // still give up, after its usual 5 seconds (USE-234).
  it("throws on any other failure, the space being enough or unknown, and when storage does not answer", async () => {
    await expect(storeSmallWithSession(client({ data: null, error: { statusCode: "400" } }), "p", SEALED, async () => 100)).rejects.toThrow();
    await expect(storeSmallWithSession(client({ data: null, error: { statusCode: "500" } }), "p", SEALED, async () => null)).rejects.toThrow();
    await expect(storeSmallWithSession(client("hangs"), "p", SEALED, noSpaceAsked, 20)).rejects.toThrow();
  }, 3_000);
});

describe("attachSmallWithSession (USE-115)", () => {
  function client(answer: { data: unknown; error: unknown }, seen: unknown[] = []): SupabaseClient {
    return {
      rpc: (name: string, args: unknown) => (seen.push({ name, args }), { abortSignal: async () => answer }),
    } as unknown as SupabaseClient;
  }

  it("asks attach_small_image for the item and the extension, and names no user", async () => {
    const seen: unknown[] = [];
    expect(await attachSmallWithSession(client({ data: "attached", error: null }, seen), ID, "jpg")).toBe("attached");
    expect(seen).toEqual([{ name: "attach_small_image", args: { p_item_id: ID, p_extension: "jpg" } }]);
  });

  it.each(["not_found", "not_image", "exists", "missing", "invalid", "expired"])("passes the answer %s on", async (word) => {
    expect(await attachSmallWithSession(client({ data: word, error: null }), ID, "webp")).toBe(word);
  });

  it.each([
    ["an error", { data: null, error: { message: "secret" } }],
    ["another word", { data: "deleted", error: null }],
    ["no answer", { data: null, error: null }],
  ])("throws on %s", async (_what, answer) => {
    await expect(attachSmallWithSession(client(answer), ID, "webp")).rejects.toThrow();
  });
});

// The original's sealed bytes are never a small copy: the endpoint seals for its own field.
it("seals what it stores for storage.items.small, so it never opens as the original", async () => {
  const { deps, stored } = setup();
  await post(deps, WEBP_SAMPLE);
  const original = sealFile(KEY, ID, WEBP_SAMPLE);
  expect(() => openSmallFile(KEY, ID, original)).toThrow();
  expect(Buffer.from(stored[0].sealed).equals(original)).toBe(false);
});
