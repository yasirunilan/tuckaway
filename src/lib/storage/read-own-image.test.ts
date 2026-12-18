import { describe, expect, it, vi } from "vitest";

import { A, B, FILE, REFUSED_PATHS, REFUSED_SMALL_PATHS, SMALL } from "../../../tests/storage-path-cases";
import { checkedEtag, readOwnImage, type ReadOwnImageInput } from "./read-own-image";

const STORAGE = "http://127.0.0.1:54321";
// A made-up service key, as a marker: it must reach storage's headers and nothing else.
const KEY = "sb_secret_SENTINEL-service-key";
const ENV = { NEXT_PUBLIC_SUPABASE_URL: STORAGE, SUPABASE_SECRET_KEY: KEY };
const PATH = `${A}/${FILE}`;
const ETAG = '"a71e249086ead21c0daca1cbd69a4ec0"';

type Seen = { url: string; init: RequestInit };

function input(fetcher: typeof fetch, change: Partial<ReadOwnImageInput> = {}): ReadOwnImageInput {
  return { storageUrl: STORAGE, userId: A, path: PATH, ifNoneMatch: null, fetcher, env: ENV, ...change };
}

function answering(response: () => Response): { fetcher: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetcher = (async (url: URL | string, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return response();
  }) as typeof fetch;
  return { fetcher, seen };
}

const file = (headers: Record<string, string> = { "content-length": "4", etag: ETAG }) => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers });

describe("readOwnImage (USE-130, USE-133)", () => {
  it("asks storage for the one object with the service key, as supabase-js sends it, follows no redirect and keeps no cache", async () => {
    const { fetcher, seen } = answering(() => file());
    const read = await readOwnImage(input(fetcher));
    expect(read).toMatchObject({ status: 200, etag: ETAG, length: 4 });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(`${STORAGE}/storage/v1/object/authenticated/items/${PATH}`);
    const headers = new Headers(seen[0].init.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("apikey")).toBe(KEY);
    expect(headers.get("if-none-match")).toBeNull();
    // Those headers and no others: no cookie, no session token.
    expect([...headers.keys()].sort()).toEqual(["apikey", "authorization"]);
    expect(seen[0].init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
  });

  it("reads the key only once the path has passed", async () => {
    const read: string[] = [];
    const env = new Proxy(ENV, {
      get: (target, name: string) => (read.push(name), target[name as keyof typeof ENV]),
    });
    const { fetcher, seen } = answering(() => file());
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
    const { fetcher, seen } = answering(() => file());
    expect(await readOwnImage(input(fetcher, { env }))).toBe("failed");
    expect(seen).toEqual([]);
  });

  it("uses only the origin of the setting, so a path or query in it cannot move the read", async () => {
    const { fetcher, seen } = answering(() => file());
    await readOwnImage(input(fetcher, { storageUrl: `${STORAGE}/elsewhere/?x=1#y` }));
    expect(seen[0].url).toBe(`${STORAGE}/storage/v1/object/authenticated/items/${PATH}`);
  });

  it("sends the browser's ETag on, and answers 304 with no body", async () => {
    const { fetcher, seen } = answering(() => new Response(null, { status: 304, headers: { etag: ETAG } }));
    expect(await readOwnImage(input(fetcher, { ifNoneMatch: ETAG }))).toEqual({ status: 304, etag: ETAG });
    expect(new Headers(seen[0].init.headers).get("if-none-match")).toBe(ETAG);
  });

  it.each([
    ["a list of tags", `${ETAG}, "other"`],
    ["a wildcard", "*"],
    ["a header split over lines", `"a"\r\nx-evil: 1`],
    ["an unquoted tag", "abc"],
    ["a tag too long", `"${"a".repeat(201)}"`],
  ])("sends no If-None-Match for %s", async (_what, value) => {
    const { fetcher, seen } = answering(() => file());
    await readOwnImage(input(fetcher, { ifNoneMatch: value }));
    expect(new Headers(seen[0].init.headers).get("if-none-match")).toBeNull();
  });

  it("passes on only an ETag of the one shape", () => {
    expect(checkedEtag(ETAG)).toBe(ETAG);
    expect(checkedEtag(`W/${ETAG}`)).toBe(`W/${ETAG}`);
    for (const value of [null, undefined, "", "abc", '"a"b"', '"a"\n', `${ETAG}, ${ETAG}`]) expect(checkedEtag(value)).toBeNull();
  });

  it("drops an ETag of another shape from storage's answer", async () => {
    const { fetcher } = answering(() => file({ "content-length": "4", etag: "not quoted" }));
    expect(await readOwnImage(input(fetcher))).toMatchObject({ status: 200, etag: null });
  });

  it.each(REFUSED_PATHS)("asks storage nothing when the path is %s", async (_name, path) => {
    const { fetcher, seen } = answering(() => file());
    expect(await readOwnImage(input(fetcher, { path }))).toBe("refused");
    expect(seen).toEqual([]);
  });

  // USE-115: a small copy's own name is read too, still only in the caller's own folder.
  it("reads an app-made small copy in the caller's own folder, as it reads a picture", async () => {
    const { fetcher, seen } = answering(() => file());
    expect(await readOwnImage(input(fetcher, { path: `${A}/${SMALL}` }))).toMatchObject({ status: 200, length: 4 });
    expect(seen[0].url).toBe(`${STORAGE}/storage/v1/object/authenticated/items/${A}/${SMALL}`);
  });

  it.each(REFUSED_SMALL_PATHS.filter(([name]) => name !== "the original's name"))("asks storage nothing, nor reads the key, when a small copy's path is %s", async (_name, path) => {
    const read: string[] = [];
    const env = new Proxy(ENV, {
      get: (target, name: string) => (read.push(name), target[name as keyof typeof ENV]),
    });
    const { fetcher, seen } = answering(() => file());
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
      const { fetcher, seen } = answering(() => file());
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
    ["a file with no length", () => new Response(new Uint8Array([1]), { status: 200 })],
    ["a file with a length that is not a number", () => file({ "content-length": "lots" })],
  ])("answers failed on %s", async (_what, response) => {
    expect(await readOwnImage(input(answering(response).fetcher))).toBe("failed");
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
    const { fetcher, seen } = answering(() => file());
    expect(await readOwnImage(input(fetcher, { storageUrl: "not an address" }))).toBe("failed");
    expect(await readOwnImage(input(fetcher, { storageUrl: "javascript:alert(1)" }))).toBe("failed");
    expect(seen).toEqual([]);
  });

  it("logs nothing, the key included", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    await readOwnImage(input(answering(() => new Response("down", { status: 500 })).fetcher));
    await readOwnImage(input(answering(() => file()).fetcher, { env: {} }));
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
