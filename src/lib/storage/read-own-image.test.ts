import { describe, expect, it, vi } from "vitest";

import { A, B, FILE, REFUSED_PATHS, REFUSED_SMALL_PATHS, SMALL } from "../../../tests/storage-path-cases";
import { SMALL_IMAGE_STORED_MAX_BYTES } from "@/lib/images/small-size";

import { checkedEtag, MAX_READ_BYTES, readOwnImage, type ReadOwnImageInput } from "./read-own-image";

const STORAGE = "http://127.0.0.1:54321";
// A made-up service key, as a marker: it must reach storage's headers and nothing else.
const KEY = "sb_secret_SENTINEL-service-key";
const ENV = { NEXT_PUBLIC_SUPABASE_URL: STORAGE, SUPABASE_SECRET_KEY: KEY };
const PATH = `${A}/${FILE}`;
const ETAG = '"a71e249086ead21c0daca1cbd69a4ec0"';
const CONTENT = new Uint8Array([1, 2, 3, 4]);

type Seen = { url: string; init: RequestInit };

/** A read of the counted 4 bytes of PATH. */
function input(fetcher: typeof fetch, change: Partial<ReadOwnImageInput> = {}): ReadOwnImageInput {
  return { storageUrl: STORAGE, userId: A, path: PATH, bytes: CONTENT.byteLength, fetcher, env: ENV, ...change };
}

function answering(response: () => Response): { fetcher: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetcher = (async (url: URL | string, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return response();
  }) as typeof fetch;
  return { fetcher, seen };
}

/** A body that counts what is taken from it, and says whether it was let go. Nothing is taken until asked for. */
function tracked(bytes: Uint8Array = CONTENT) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulled++;
        if (state.pulled === 1) controller.enqueue(bytes);
        else controller.close();
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

/** Storage's answer to the range: `range` as Content-Range, with `bytes` as the body. */
const partial = (range: string | null, bytes: Uint8Array<ArrayBuffer> = CONTENT, headers: Record<string, string> = { "content-length": String(bytes.byteLength), etag: ETAG }) =>
  new Response(bytes, { status: 206, headers: { ...headers, ...(range === null ? {} : { "content-range": range }) } });

/** Storage's answer when it ignores the range: the whole file. */
const whole = (headers: Record<string, string> = { "content-length": "4", etag: ETAG }, bytes: Uint8Array<ArrayBuffer> = CONTENT) => new Response(bytes, { status: 200, headers });

describe("readOwnImage (USE-130, USE-133, USE-183)", () => {
  it("asks storage for the one object with the service key and a range of the counted bytes, follows no redirect, keeps no cache and sends no condition", async () => {
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    const read = await readOwnImage(input(fetcher));
    expect(read).toMatchObject({ etag: ETAG, length: 4, rangeIgnored: false });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(`${STORAGE}/storage/v1/object/authenticated/items/${PATH}`);
    const headers = new Headers(seen[0].init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("apikey")).toBe(KEY);
    expect(headers.get("range")).toBe("bytes=0-3");
    // Those headers and no others: no cookie, no session token, no If-None-Match, no If-Match.
    expect([...headers.keys()].sort()).toEqual(["apikey", "authorization", "range"]);
    expect(seen[0].init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
  });

  it("asks for the counted bytes and no more, up to the bucket's largest file", async () => {
    for (const bytes of [1, 262_145, MAX_READ_BYTES]) {
      const { fetcher, seen } = answering(() => partial(`bytes 0-${bytes - 1}/${bytes}`, new Uint8Array(0), {}));
      await readOwnImage(input(fetcher, { bytes }));
      expect(new Headers(seen[0].init.headers).get("range"), String(bytes)).toBe(`bytes=0-${bytes - 1}`);
    }
    expect(MAX_READ_BYTES).toBe(10 * 1024 * 1024);
  });

  it.each([
    ["no bytes", 0],
    ["a negative size", -1],
    ["a part of a byte", 1.5],
    ["not a number", Number.NaN],
    ["more than the bucket's largest file", MAX_READ_BYTES + 1],
    ["more than a whole number can hold", Number.MAX_SAFE_INTEGER + 1],
  ])("answers failed for %s counted, reading no key and asking storage nothing", async (_what, bytes) => {
    const read: string[] = [];
    const env = new Proxy(ENV, {
      get: (target, name: string) => (read.push(name), target[name as keyof typeof ENV]),
    });
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { bytes, env }))).toBe("failed");
    expect(read).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("takes the whole file when it is the size counted, or smaller", async () => {
    const same = await readOwnImage(input(answering(() => partial("bytes 0-3/4")).fetcher));
    expect(same).toMatchObject({ etag: ETAG, length: 4, rangeIgnored: false });
    // The file was replaced by a smaller one after its count: all of it is read.
    const smaller = await readOwnImage(input(answering(() => partial("bytes 0-1/2", CONTENT.subarray(0, 2))).fetcher));
    expect(smaller).toMatchObject({ etag: ETAG, length: 2, rangeIgnored: false });
    // With no Content-Length, the range says the length.
    const unsaid = await readOwnImage(input(answering(() => partial("bytes 0-3/4", CONTENT, { etag: ETAG })).fetcher));
    expect(unsaid).toMatchObject({ length: 4 });
    if (typeof same === "string") throw new Error("expected a file");
    expect(new Uint8Array(await new Response(same.body).arrayBuffer())).toEqual(CONTENT);
  });

  // Threat 258: the file grew after its count. Storage sends the counted bytes
  // of it, which are let go unread.
  it("answers changed, and lets the body go unread, when storage holds a larger file than was counted", async () => {
    const body = tracked();
    const answer = await readOwnImage(input(answering(() => new Response(body.stream, { status: 206, headers: { "content-range": "bytes 0-3/9", "content-length": "4" } })).fetcher));
    expect(answer).toBe("changed");
    expect(body.state.cancelled).toBe(true);
    expect(body.state.pulled).toBe(0);
  });

  it.each([
    ["no Content-Range", null],
    ["a range that does not start at the first byte", "bytes 1-3/4"],
    ["a part that is neither the whole file nor the counted bytes", "bytes 0-2/4"],
    ["more than was asked for", "bytes 0-4/5"],
    ["an unsatisfied range", "bytes */4"],
    ["another unit", "items 0-3/4"],
    ["an unknown size", "bytes 0-3/*"],
    ["two ranges", "bytes 0-1/4, bytes 2-3/4"],
  ])("answers failed, and lets the body go unread, for a partial answer with %s", async (_what, range) => {
    const body = tracked();
    const headers: Record<string, string> = range === null ? {} : { "content-range": range };
    expect(await readOwnImage(input(answering(() => new Response(body.stream, { status: 206, headers })).fetcher))).toBe("failed");
    expect(body.state.cancelled).toBe(true);
    expect(body.state.pulled).toBe(0);
  });

  it("answers failed for a whole file whose Content-Length disagrees with its range", async () => {
    for (const length of ["3", "5", "lots"]) {
      const body = tracked();
      const response = () => new Response(body.stream, { status: 206, headers: { "content-range": "bytes 0-3/4", "content-length": length } });
      expect(await readOwnImage(input(answering(response).fetcher)), length).toBe("failed");
      expect(body.state.cancelled, length).toBe(true);
    }
  });

  // Hosted storage is expected to honour the range (threat 258, residual);
  // if it does not, a file of at most the counted bytes is still taken, and
  // the route logs that the range was ignored.
  it("takes a whole file sent with the range ignored when it is no larger than counted, and says so", async () => {
    expect(await readOwnImage(input(answering(() => whole()).fetcher))).toMatchObject({ etag: ETAG, length: 4, rangeIgnored: true });
    expect(await readOwnImage(input(answering(() => whole({ "content-length": "2" }, CONTENT.subarray(0, 2))).fetcher))).toMatchObject({ length: 2, rangeIgnored: true });
  });

  it("answers changed, and lets the body go unread, for a whole file larger than counted sent with the range ignored", async () => {
    const body = tracked(new Uint8Array(9));
    expect(await readOwnImage(input(answering(() => new Response(body.stream, { status: 200, headers: { "content-length": "9" } })).fetcher))).toBe("changed");
    expect(body.state.cancelled).toBe(true);
    expect(body.state.pulled).toBe(0);
  });

  it("answers changed when storage says nothing of the file is there to send", async () => {
    const answer = () => new Response(JSON.stringify({ statusCode: "416", error: "InvalidRange" }), { status: 416, headers: { "content-range": "bytes */0" } });
    expect(await readOwnImage(input(answering(answer).fetcher))).toBe("changed");
  });

  it("reads the key only once the path has passed", async () => {
    const read: string[] = [];
    const env = new Proxy(ENV, {
      get: (target, name: string) => (read.push(name), target[name as keyof typeof ENV]),
    });
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { env, path: `${B}/${FILE}` }))).toBe("refused");
    expect(read).toEqual([]);
    expect(seen).toEqual([]);
    await readOwnImage(input(fetcher, { env }));
    expect(read).toContain("SUPABASE_SECRET_KEY");
  });

  it.each([
    ["no service key, as on a preview deployment", { NEXT_PUBLIC_SUPABASE_URL: STORAGE }],
    ["an empty service key", { NEXT_PUBLIC_SUPABASE_URL: STORAGE, SUPABASE_SECRET_KEY: "" }],
    ["no Supabase address", { SUPABASE_SECRET_KEY: KEY }],
  ])("answers failed with %s, asking storage nothing and never falling back to a session", async (_what, env) => {
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { env }))).toBe("failed");
    expect(seen).toEqual([]);
  });

  it("uses only the origin of the setting, so a path or query in it cannot move the read", async () => {
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    await readOwnImage(input(fetcher, { storageUrl: `${STORAGE}/elsewhere/?x=1#y` }));
    expect(seen[0].url).toBe(`${STORAGE}/storage/v1/object/authenticated/items/${PATH}`);
  });

  it("passes on only an ETag of the one shape", () => {
    expect(checkedEtag(ETAG)).toBe(ETAG);
    expect(checkedEtag(`W/${ETAG}`)).toBe(`W/${ETAG}`);
    for (const value of [null, undefined, "", "abc", '"a"b"', '"a"\n', `${ETAG}, ${ETAG}`, "*", `"${"a".repeat(201)}"`]) expect(checkedEtag(value)).toBeNull();
  });

  it("drops an ETag of another shape from storage's answer", async () => {
    const { fetcher } = answering(() => partial("bytes 0-3/4", CONTENT, { "content-length": "4", etag: "not quoted" }));
    expect(await readOwnImage(input(fetcher))).toMatchObject({ length: 4, etag: null });
  });

  it.each(REFUSED_PATHS)("asks storage nothing when the path is %s", async (_name, path) => {
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { path }))).toBe("refused");
    expect(seen).toEqual([]);
  });

  // USE-115: a small copy's own name is read too, still only in the caller's own folder.
  it("reads an app-made small copy in the caller's own folder, as it reads a picture, for the bytes counted", async () => {
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { path: `${A}/${SMALL}` }))).toMatchObject({ etag: ETAG, length: 4, rangeIgnored: false });
    expect(seen[0].url).toBe(`${STORAGE}/storage/v1/object/authenticated/items/${A}/${SMALL}`);
    const headers = new Headers(seen[0].init.headers);
    expect(headers.get("range")).toBe("bytes=0-3");
    expect([...headers.keys()].sort()).toEqual(["apikey", "authorization", "range"]);
  });

  // The largest small copy stored is 61,469 bytes (attach_small_image,
  // take_small_image_file): a count of more for one is never read.
  it("asks for up to 61,469 bytes of a small copy, and for more answers failed, reading no key and asking storage nothing", async () => {
    const most = SMALL_IMAGE_STORED_MAX_BYTES;
    expect(most).toBe(61_469);
    const asked = answering(() => partial(`bytes 0-${most - 1}/${most}`, new Uint8Array(0), {}));
    await readOwnImage(input(asked.fetcher, { path: `${A}/${SMALL}`, bytes: most }));
    expect(new Headers(asked.seen[0].init.headers).get("range")).toBe(`bytes=0-${most - 1}`);
    for (const bytes of [most + 1, 262_144, MAX_READ_BYTES]) {
      const read: string[] = [];
      const env = new Proxy(ENV, {
        get: (target, name: string) => (read.push(name), target[name as keyof typeof ENV]),
      });
      const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
      expect(await readOwnImage(input(fetcher, { path: `${A}/${SMALL}`, bytes, env })), String(bytes)).toBe("failed");
      expect(read, String(bytes)).toEqual([]);
      expect(seen, String(bytes)).toEqual([]);
    }
    // An original of that size is still read.
    const original = answering(() => partial(`bytes 0-${most}/${most + 1}`, new Uint8Array(0), {}));
    await readOwnImage(input(original.fetcher, { bytes: most + 1 }));
    expect(new Headers(original.seen[0].init.headers).get("range")).toBe(`bytes=0-${most}`);
  });

  it.each(REFUSED_SMALL_PATHS.filter(([name]) => name !== "the original's name"))("asks storage nothing, nor reads the key, when a small copy's path is %s", async (_name, path) => {
    const read: string[] = [];
    const env = new Proxy(ENV, {
      get: (target, name: string) => (read.push(name), target[name as keyof typeof ENV]),
    });
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { path, env }))).toBe("refused");
    expect(seen).toEqual([]);
    expect(read).toEqual([]);
  });

  it("asks storage nothing for another user's file, or a name the app does not give", async () => {
    for (const [userId, path] of [
      [B, PATH],
      [A, `${A}/photo.png`],
      [A, `${A}/sub/${FILE}`],
      [A, `${A}/${FILE}.html`],
    ]) {
      const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
      expect(await readOwnImage(input(fetcher, { userId, path }))).toBe("refused");
      expect(seen).toEqual([]);
    }
  });

  it("reads storage's not-found, a 400 whose body names 404 or a 404, as missing", async () => {
    const notFound = () => Response.json({ statusCode: "404", error: "not_found", message: `Object not found ${PATH}` }, { status: 400 });
    expect(await readOwnImage(input(answering(notFound).fetcher))).toBe("missing");
    expect(await readOwnImage(input(answering(() => new Response(null, { status: 404 })).fetcher))).toBe("missing");
  });

  it.each([
    ["another 400", () => Response.json({ statusCode: "400", error: "invalid" }, { status: 400 })],
    ["a 403", () => new Response("no", { status: 403 })],
    ["a 500", () => new Response("down", { status: 500 })],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } })],
    // No condition is sent, so a 304 is not an answer to this request.
    ["a 304", () => new Response(null, { status: 304, headers: { etag: ETAG } })],
    ["a whole file with no length", () => new Response(new Uint8Array([1]), { status: 200 })],
    ["a whole file with a length that is not a number", () => whole({ "content-length": "lots" })],
    ["a partial answer with no body", () => new Response(null, { status: 206, headers: { "content-range": "bytes 0-3/4" } })],
  ])("answers failed on %s", async (_what, response) => {
    expect(await readOwnImage(input(answering(response).fetcher))).toBe("failed");
  });

  it("lets go of the body of every answer it does not pass on", async () => {
    const bodies = [403, 500, 304, 416].map((status) => ({ status, body: tracked(new TextEncoder().encode("{}")) }));
    for (const { status, body } of bodies) {
      await readOwnImage(input(answering(() => new Response(status === 304 ? null : body.stream, { status })).fetcher));
      if (status !== 304) expect(body.state.cancelled, String(status)).toBe(true);
    }
  });

  it("answers failed when storage cannot be reached, and gives up on one that does not answer", async () => {
    const throwing = (async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    expect(await readOwnImage(input(throwing))).toBe("failed");
    vi.useFakeTimers();
    try {
      const hanging = ((_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
      const pending = readOwnImage(input(hanging, { timeoutMs: 100 }));
      await vi.advanceTimersByTimeAsync(150);
      expect(await pending).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers failed for a setting that is not an address, and asks nothing", async () => {
    const { fetcher, seen } = answering(() => partial("bytes 0-3/4"));
    expect(await readOwnImage(input(fetcher, { storageUrl: "not an address" }))).toBe("failed");
    expect(await readOwnImage(input(fetcher, { storageUrl: "javascript:alert(1)" }))).toBe("failed");
    expect(seen).toEqual([]);
  });

  it("logs nothing, the key included", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    await readOwnImage(input(answering(() => new Response("down", { status: 500 })).fetcher));
    await readOwnImage(input(answering(() => partial("bytes 0-3/9")).fetcher));
    await readOwnImage(input(answering(() => partial("bytes 0-3/4")).fetcher, { env: {} }));
    expect(logged).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalled();
    logged.mockRestore();
    errors.mockRestore();
    warned.mockRestore();
  });

  it("never gives the key back, in an answer or through a fetch that throws it", async () => {
    const echoing = (async (_url: unknown, init?: RequestInit) => {
      throw new Error(`refused ${JSON.stringify(init?.headers)}`);
    }) as typeof fetch;
    const answers = [
      await readOwnImage(input(echoing)),
      await readOwnImage(input(answering(() => new Response(KEY, { status: 500 })).fetcher)),
      await readOwnImage(input(answering(() => Response.json({ statusCode: "404", message: KEY }, { status: 400 })).fetcher)),
    ];
    expect(answers).toEqual(["failed", "failed", "missing"]);
  });
});
