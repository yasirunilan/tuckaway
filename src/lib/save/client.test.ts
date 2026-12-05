import { describe, expect, it } from "vitest";

import { saveImage, saveText, type Fetcher, type ImageSave } from "./client";
import { fitWithin } from "./shrink";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const STORAGE = "http://127.0.0.1:54321";
const UPLOAD_URL = `${STORAGE}/storage/v1/object/upload/sign/items/u/${ID}.webp?token=t`;

type Call = { url: string; method?: string; type: string | null; body: unknown };

/** A stand-in for fetch that answers from a list and records what was asked. */
function fakeFetch(replies: (Response | Error)[]): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: Fetcher = async (url, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ url, method: init.method, type: new Headers(init.headers).get("content-type"), body });
    const reply = replies.shift();
    if (!reply) throw new Error("no reply left");
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fetcher, calls };
}

const json = (status: number, body: unknown) => Response.json(body, { status });
const image: ImageSave = { id: ID, blob: new Blob(["pixels"], { type: "image/webp" }), contentType: "image/webp", note: "", skipAi: false };
const reserved = () => json(200, { id: ID, upload: { url: UPLOAD_URL, method: "PUT", contentType: "image/webp" } });

describe("saveText", () => {
  it("posts a link as JSON with the id chosen here", async () => {
    const { fetcher, calls } = fakeFetch([json(201, { id: ID, status: "saved" })]);
    expect(await saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/", skipAi: false })).toBe("saved");
    expect(calls).toEqual([{ url: "/api/capture", method: "POST", type: "application/json", body: { kind: "link", id: ID, url: "https://example.com/", skipAi: false } }]);
  });

  it("posts a note with the switch", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {})]);
    expect(await saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: true })).toBe("saved");
    expect(calls[0].body).toEqual({ kind: "note", id: ID, note: "n", skipAi: true });
  });

  it("counts a repeat of a saved request as saved", async () => {
    const { fetcher } = fakeFetch([json(200, { id: ID, status: "saved" })]);
    expect(await saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false })).toBe("saved");
  });

  // Each outcome gets its own words on screen: only `failed` blames the connection.
  it.each([
    [401, "signed_out"],
    [400, "refused"],
    [403, "refused"],
    [409, "refused"],
    [413, "refused"],
    [429, "refused"],
    [500, "failed"],
    [502, "failed"],
    [302, "failed"],
  ] as const)("reports a %i as %s", async (status, outcome) => {
    const { fetcher } = fakeFetch([json(status, { error: "x" })]);
    expect(await saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false })).toBe(outcome);
  });

  it("reports a request that never arrived as failed", async () => {
    const { fetcher } = fakeFetch([new TypeError("Failed to fetch")]);
    expect(await saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false })).toBe("failed");
  });
});

describe("saveImage", () => {
  it("reserves, uploads straight to storage, then confirms", async () => {
    const { fetcher, calls } = fakeFetch([reserved(), new Response(null, { status: 200 }), json(201, { id: ID, status: "saved" })]);
    expect(await saveImage(fetcher, { ...image, note: "caption", skipAi: true }, STORAGE)).toBe("saved");
    expect(calls).toEqual([
      { url: "/api/capture/upload", method: "POST", type: "application/json", body: { id: ID, contentType: "image/webp", size: 6 } },
      { url: UPLOAD_URL, method: "PUT", type: "image/webp", body: image.blob },
      { url: "/api/capture", method: "POST", type: "application/json", body: { kind: "image", id: ID, contentType: "image/webp", skipAi: true, note: "caption" } },
    ]);
  });

  it("sends no note when the field was left blank", async () => {
    const { fetcher, calls } = fakeFetch([reserved(), new Response(null, { status: 200 }), json(201, {})]);
    await saveImage(fetcher, { ...image, note: "  \n" }, STORAGE);
    expect(calls[2].body).not.toHaveProperty("note");
  });

  it("goes straight to confirming when an earlier try already uploaded the file", async () => {
    const { fetcher, calls } = fakeFetch([json(409, { error: "upload_exists" }), json(201, {})]);
    expect(await saveImage(fetcher, image, STORAGE)).toBe("saved");
    expect(calls.map((call) => call.url)).toEqual(["/api/capture/upload", "/api/capture"]);
  });

  it.each([
    ["another host", "https://evil.example/upload"],
    ["a host that only starts the same", `${STORAGE}.evil.example/upload`],
    ["a script address", "javascript:alert(1)"],
    ["no address", undefined],
  ])("never sends the image to %s", async (_what, url) => {
    const { fetcher, calls } = fakeFetch([json(200, { id: ID, upload: { url, method: "PUT" } })]);
    expect(await saveImage(fetcher, image, STORAGE)).toBe("failed");
    expect(calls).toHaveLength(1);
  });

  it("does not confirm when the upload was refused", async () => {
    const { fetcher, calls } = fakeFetch([reserved(), new Response(null, { status: 413 })]);
    expect(await saveImage(fetcher, image, STORAGE)).toBe("refused");
    expect(calls).toHaveLength(2);
  });

  it("does not take storage's own 401 for the end of the app's session", async () => {
    const { fetcher, calls } = fakeFetch([reserved(), new Response(null, { status: 401 })]);
    expect(await saveImage(fetcher, image, STORAGE)).toBe("refused");
    expect(calls).toHaveLength(2);
    expect(await saveImage(fakeFetch([reserved(), new Response(null, { status: 503 })]).fetcher, image, STORAGE)).toBe("failed");
  });

  it("stops at a refused reservation", async () => {
    for (const [reply, outcome] of [
      [json(400, { error: "unsupported_file_type" }), "refused"],
      [json(409, { error: "id_conflict" }), "refused"],
      [json(401, { error: "unauthorized" }), "signed_out"],
      [json(500, { error: "server_error" }), "failed"],
    ] as const) {
      const { fetcher, calls } = fakeFetch([reply]);
      expect(await saveImage(fetcher, image, STORAGE)).toBe(outcome);
      expect(calls).toHaveLength(1);
    }
  });

  it("reports a refused confirm, a session that ended mid-save, a dropped connection and a reply that is not JSON", async () => {
    expect(await saveImage(fakeFetch([reserved(), new Response(null, { status: 200 }), json(400, { error: "upload_invalid" })]).fetcher, image, STORAGE)).toBe("refused");
    expect(await saveImage(fakeFetch([reserved(), new Response(null, { status: 200 }), json(401, { error: "unauthorized" })]).fetcher, image, STORAGE)).toBe("signed_out");
    expect(await saveImage(fakeFetch([reserved(), new TypeError("Failed to fetch")]).fetcher, image, STORAGE)).toBe("failed");
    expect(await saveImage(fakeFetch([new Response("<html>", { status: 200 })]).fetcher, image, STORAGE)).toBe("failed");
  });
});

describe("fitWithin", () => {
  it("scales the longest side down to the limit and keeps the shape", () => {
    expect(fitWithin(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
    expect(fitWithin(3000, 4000, 2000)).toEqual({ width: 1500, height: 2000 });
    expect(fitWithin(1170, 2532, 2000)).toEqual({ width: 924, height: 2000 });
  });

  it("never enlarges", () => {
    expect(fitWithin(800, 600, 2000)).toEqual({ width: 800, height: 600 });
  });

  it("keeps at least one pixel on a very thin image", () => {
    expect(fitWithin(20000, 2, 2000)).toEqual({ width: 2000, height: 1 });
  });

  it("refuses a size that is not a real one", () => {
    expect(fitWithin(0, 100)).toBeNull();
    expect(fitWithin(Number.NaN, 100)).toBeNull();
    expect(fitWithin(100, Number.POSITIVE_INFINITY)).toBeNull();
  });
});
