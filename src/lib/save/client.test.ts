import { describe, expect, it, vi } from "vitest";

import { failureOf, KEEPALIVE_BODY_LIMIT, saveImage, saveText, sendSmallCopy, type Fetcher, type ImageSave, type SaveResult } from "./client";
import { fitWithin } from "./shrink";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

type Call = { url: string; method?: string; type: string | null; body: unknown; account?: string | null; imported?: string };

const OWNER = "11111111-1111-4111-8111-111111111111";

/** A stand-in for fetch that answers from a list and records what was asked. */
function fakeFetch(replies: (Response | Error)[]): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: Fetcher = async (url, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const call: Call = { url, method: init.method, type: new Headers(init.headers).get("content-type"), body };
    // Recorded only when sent, so the older expectations below also show that nothing is sent without an owner.
    const account = new Headers(init.headers).get("x-tuckaway-account");
    if (account !== null) call.account = account;
    // The import's mark (USE-194), recorded the same way.
    const imported = new Headers(init.headers).get("x-tuckaway-import");
    if (imported !== null) call.imported = imported;
    calls.push(call);
    const reply = replies.shift();
    if (!reply) throw new Error("no reply left");
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fetcher, calls };
}

const json = (status: number, body: unknown) => Response.json(body, { status });
const image: ImageSave = { id: ID, blob: new Blob(["pixels"], { type: "image/webp" }), contentType: "image/webp", note: "", skipAi: false };
const uploaded = () => json(201, { id: ID, status: "uploaded" });
const outcome = async (result: Promise<SaveResult>) => (await result).outcome;

/**
 * An answer whose status is there and whose body has only begun: it then
 * `ends`, or `breaks` off. `readToEnd`: someone read all of it.
 */
function inParts(status: number) {
  const text = new TextEncoder();
  const part = { readToEnd: false, ends: () => {}, breaks: () => {} };
  const rest = new Promise<void>((resolve, reject) => Object.assign(part, { ends: resolve, breaks: () => reject(new TypeError("network error")) }));
  rest.catch(() => {}); // It may break off before anyone reads that far.
  const steps = [
    async (body: ReadableStreamDefaultController<Uint8Array>) => body.enqueue(text.encode('{"result"')),
    async (body: ReadableStreamDefaultController<Uint8Array>) => rest.then(() => body.enqueue(text.encode(':"attached"}'))),
    async (body: ReadableStreamDefaultController<Uint8Array>) => {
      part.readToEnd = true;
      body.close();
    },
  ];
  // It gives a part only when a reader asks for one.
  const stream = new ReadableStream<Uint8Array>({ pull: (body) => steps.shift()?.(body) }, { highWaterMark: 0 });
  return Object.assign(part, { response: new Response(stream, { status, headers: { "content-type": "application/json" } }) });
}

describe("a save refused by one of the account's limits (USE-102)", () => {
  it("brings back today's limit with its number and time, never as 'refused'", async () => {
    const { fetcher } = fakeFetch([json(429, { error: "daily_limit", message: "m", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" })]);
    expect(await saveText(fetcher, { kind: "note", id: ID, note: "n" })).toEqual({ outcome: "daily_limit", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" });
  });

  it("brings back the item limit with its number", async () => {
    const { fetcher } = fakeFetch([json(429, { error: "item_limit", message: "m", limit: 500 })]);
    expect(await saveText(fetcher, { kind: "note", id: ID, note: "n" })).toEqual({ outcome: "item_limit", limit: 500 });
  });

  it("takes no number that is not one, and the next UTC midnight for a time that is missing", async () => {
    const { fetcher } = fakeFetch([json(429, { error: "daily_limit", limit: "50", resetsAt: "<b>soon</b>" })]);
    const result = await saveText(fetcher, { kind: "note", id: ID, note: "n" });
    expect(result).toMatchObject({ outcome: "daily_limit", limit: null });
    const at = Date.parse((result as { resetsAt: string }).resetsAt);
    expect(new Date(at).getUTCHours()).toBe(0);
    expect(at).toBeGreaterThan(Date.now());
  });

  it("keeps any other 429 as 'refused for now'", async () => {
    const { fetcher } = fakeFetch([json(429, { error: "too_many" }), new Response("too many", { status: 429 })]);
    expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n" }))).toBe("refused");
    expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n" }))).toBe("refused");
  });

  it("brings back a limit met at an image's confirm, after the upload", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(429, { error: "item_limit", limit: 500 })]);
    expect(await saveImage(fetcher, image)).toEqual({ outcome: "item_limit", limit: 500 });
    expect(calls).toHaveLength(2);
  });

  it("brings back an imported image's refusal at the cap with its number and time, never as 'refused' (USE-189)", async () => {
    const { fetcher } = fakeFetch([uploaded(), json(429, { error: "import_cap", message: "m", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" })]);
    const result = await saveImage(fetcher, image);
    expect(result).toEqual({ outcome: "import_cap", limit: 40, resetsAt: "2026-12-10T00:00:00.000Z" });
    if (result.outcome === "saved") throw new Error("saved at the cap");
    expect(failureOf(result)).toEqual(result);
  });
});

describe("saveImage, as an import's upload gate relies on it (USE-149)", () => {
  it("sends its upload as it is called, so nothing comes between the gate's check and the request", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, { id: ID, status: "saved" })]);
    const saving = saveImage(fetcher, image, OWNER);
    // Not waited for: the request is already on its way.
    expect(calls.map((call) => call.url)).toEqual([`/api/capture/upload?id=${ID}`]);
    await saving;
  });
});

describe("saveText", () => {
  it("posts a link as JSON with the id chosen here", async () => {
    const { fetcher, calls } = fakeFetch([json(201, { id: ID, status: "saved" })]);
    expect(await outcome(saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/", skipAi: false }))).toBe("saved");
    expect(calls).toEqual([{ url: "/api/capture", method: "POST", type: "application/json", body: { kind: "link", id: ID, url: "https://example.com/", skipAi: false } }]);
  });

  it("posts a link's shared title only when it is given (USE-209)", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {}), json(201, {})]);
    await saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/", sharedTitle: "A page" });
    await saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/" });
    expect(calls[0].body).toEqual({ kind: "link", id: ID, url: "https://example.com/", sharedTitle: "A page" });
    expect(calls[1].body).toEqual({ kind: "link", id: ID, url: "https://example.com/" });
  });

  it("posts a note with the switch", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {})]);
    expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: true }))).toBe("saved");
    expect(calls[0].body).toEqual({ kind: "note", id: ID, note: "n", skipAi: true });
  });

  it("leaves skipAi out of the body when it is not given, so the server follows the owner's setting", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {}), json(201, {})]);
    await saveText(fetcher, { kind: "note", id: ID, note: "n" });
    await saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/" });
    expect(calls.map((call) => call.body)).toEqual([
      { kind: "note", id: ID, note: "n" },
      { kind: "link", id: ID, url: "https://example.com/" },
    ]);
  });

  it.each([
    [{ id: ID, status: "saved", skipAi: true }, true],
    [{ id: ID, status: "saved", skipAi: false }, false],
    [{ id: ID, status: "saved" }, null],
    [{ id: ID, status: "saved", skipAi: "yes" }, null],
  ])("reads what the server stored from %j", async (reply, stored) => {
    expect(await saveText(fakeFetch([json(201, reply)]).fetcher, { kind: "note", id: ID, note: "n" })).toEqual({ outcome: "saved", skipAi: stored });
  });

  it("counts a repeat of a saved request as saved, a reply that is not JSON included", async () => {
    expect(await outcome(saveText(fakeFetch([json(200, { id: ID, status: "saved" })]).fetcher, { kind: "note", id: ID, note: "n", skipAi: false }))).toBe("saved");
    expect(await saveText(fakeFetch([new Response("ok", { status: 200 })]).fetcher, { kind: "note", id: ID, note: "n" })).toEqual({ outcome: "saved", skipAi: null });
  });

  // Each outcome gets its own words on screen: only `failed` blames the connection.
  it.each([
    [401, "signed_out"],
    // The same request would be refused again: "try again" would be wrong.
    [400, "rejected"],
    [403, "rejected"],
    [413, "rejected"],
    [415, "rejected"],
    // Another try can get past these.
    [409, "refused"],
    [429, "refused"],
    [500, "server"],
    [502, "server"],
    [302, "failed"],
  ] as const)("reports a %i as %s", async (status, expected) => {
    const { fetcher } = fakeFetch([json(status, { error: "x" })]);
    expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false }))).toBe(expected);
  });

  it("reports a request that never arrived as failed", async () => {
    const { fetcher } = fakeFetch([new TypeError("Failed to fetch")]);
    expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false }))).toBe("failed");
  });

  it("names the account the page was drawn for, when it knows it", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {}), json(201, {})]);
    await saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false }, OWNER);
    await saveText(fetcher, { kind: "note", id: ID, note: "n", skipAi: false }, null);
    expect(calls[0].account).toBe(OWNER);
    expect(calls[1]).not.toHaveProperty("account");
  });

  it("tells the 409s apart: another account, a taken id, and any other", async () => {
    expect(await outcome(saveText(fakeFetch([json(409, { error: "account_changed" })]).fetcher, { kind: "note", id: ID, note: "n", skipAi: false }, OWNER))).toBe("account_changed");
    // The id is taken: an unchanged retry sends the same id and is refused again.
    expect(await outcome(saveText(fakeFetch([json(409, { error: "id_conflict" })]).fetcher, { kind: "note", id: ID, note: "n", skipAi: false }, OWNER))).toBe("rejected");
    expect(await outcome(saveText(fakeFetch([new Response("<html>", { status: 409 })]).fetcher, { kind: "note", id: ID, note: "n", skipAi: false }, OWNER))).toBe("refused");
  });

  // USE-172: a text save sent from a page can finish after the page closes.
  describe("with keepalive", () => {
    /** Records whether each request asked for keepalive, and its body's size. */
    function keptFetch(replies: (Response | Error)[]) {
      const sent: { keepalive: boolean; bytes: number; signal: AbortSignal | null | undefined }[] = [];
      const fetcher: Fetcher = async (_url, init) => {
        sent.push({ keepalive: init.keepalive === true, bytes: new TextEncoder().encode(init.body as string).length, signal: init.signal });
        const reply = replies.shift();
        if (!reply) throw new Error("no reply left");
        if (reply instanceof Error) throw reply;
        return reply;
      };
      return { fetcher, sent };
    }

    it("asks for it only when told to, so the share worker's saves go as they did", async () => {
      const { fetcher, sent } = keptFetch([json(201, {}), json(201, {})]);
      expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n" }, OWNER, { keepalive: true }))).toBe("saved");
      expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n" }, OWNER))).toBe("saved");
      expect(sent.map((request) => request.keepalive)).toEqual([true, false]);
    });

    it("leaves it off a body too large for the browser to keep: a long note", async () => {
      const { fetcher, sent } = keptFetch([json(201, {}), json(201, {})]);
      // Each of these takes six bytes as JSON: the body passes the limit.
      await saveText(fetcher, { kind: "note", id: ID, note: "\u0001".repeat(10_240) }, OWNER, { keepalive: true });
      await saveText(fetcher, { kind: "note", id: ID, note: "a".repeat(1_000) }, OWNER, { keepalive: true });
      expect(sent[0]).toMatchObject({ keepalive: false });
      expect(sent[0].bytes).toBeGreaterThanOrEqual(KEEPALIVE_BODY_LIMIT);
      expect(sent[1]).toMatchObject({ keepalive: true });
    });

    it("sends the same save again at once without it when the browser refuses it", async () => {
      const { fetcher, sent } = keptFetch([new TypeError("Failed to fetch"), json(200, { skipAi: false })]);
      expect(await saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/a" }, OWNER, { keepalive: true })).toEqual({ outcome: "saved", skipAi: false });
      expect(sent.map((request) => request.keepalive)).toEqual([true, false]);
      // Each request has its own 15 seconds.
      expect(sent[0].signal).not.toBe(sent[1].signal);
    });

    it("is failed when the second try finds no connection either", async () => {
      const { fetcher, sent } = keptFetch([new TypeError("Failed to fetch"), new TypeError("Failed to fetch")]);
      expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n" }, OWNER, { keepalive: true }))).toBe("failed");
      expect(sent).toHaveLength(2);
    });

    it("does not send again after a timeout, which may have arrived", async () => {
      const { fetcher, sent } = keptFetch([new DOMException("The operation timed out.", "TimeoutError")]);
      expect(await outcome(saveText(fetcher, { kind: "note", id: ID, note: "n" }, OWNER, { keepalive: true }))).toBe("failed");
      expect(sent).toHaveLength(1);
    });
  });
});

describe("saveImage", () => {
  it("sends the bytes to the app, then confirms; nothing goes anywhere else (USE-101)", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, { id: ID, status: "saved", skipAi: true })]);
    expect(await saveImage(fetcher, { ...image, note: "caption", skipAi: true })).toEqual({ outcome: "saved", skipAi: true });
    expect(calls).toEqual([
      { url: `/api/capture/upload?id=${ID}`, method: "POST", type: "image/webp", body: image.blob },
      { url: "/api/capture", method: "POST", type: "application/json", body: { kind: "image", id: ID, contentType: "image/webp", skipAi: true, note: "caption" } },
    ]);
  });

  it("sends no note when the field was left blank", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, {})]);
    await saveImage(fetcher, { ...image, note: "  \n" });
    expect(calls[1].body).not.toHaveProperty("note");
  });

  it("leaves skipAi out of the confirm when it is not given, and reads what the server stored", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, { id: ID, status: "saved", skipAi: true })]);
    const unset: ImageSave = { id: ID, blob: image.blob, contentType: "image/webp", note: "" };
    expect(await saveImage(fetcher, unset)).toEqual({ outcome: "saved", skipAi: true });
    expect(calls[1].body).toEqual({ kind: "image", id: ID, contentType: "image/webp" });
  });

  it("names the import in the confirm only, and never sends skipAi with it (USE-24)", async () => {
    const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, {})]);
    await saveImage(fetcher, { ...image, skipAi: true, importId: IMPORT });
    expect(calls[0].url).toBe(`/api/capture/upload?id=${ID}`);
    expect(calls[1].body).toEqual({ kind: "image", id: ID, contentType: "image/webp", importId: IMPORT });
  });

  it("goes straight to confirming when an earlier try already stored the file", async () => {
    const { fetcher, calls } = fakeFetch([json(409, { error: "upload_exists" }), json(201, {})]);
    expect(await outcome(saveImage(fetcher, image))).toBe("saved");
    expect(calls.map((call) => call.url)).toEqual([`/api/capture/upload?id=${ID}`, "/api/capture"]);
  });

  it("does not confirm when the upload was refused", async () => {
    const { fetcher, calls } = fakeFetch([json(413, { error: "file_too_large" })]);
    expect(await outcome(saveImage(fetcher, image))).toBe("rejected");
    expect(calls).toHaveLength(1);
  });

  describe("the account's space for images (USE-101)", () => {
    const full = () => json(429, { error: "storage_full", message: "m", limitBytes: 26214400 });

    it("is told storage_full with the space, and confirms nothing", async () => {
      const { fetcher, calls } = fakeFetch([full()]);
      expect(await saveImage(fetcher, image)).toEqual({ outcome: "storage_full", limitBytes: 26214400 });
      expect(calls).toHaveLength(1);
    });

    it("never sends the image again by itself", async () => {
      const { fetcher, calls } = fakeFetch([full()]);
      await saveImage(fetcher, image);
      expect(calls.filter((call) => call.url.startsWith("/api/capture/upload"))).toHaveLength(1);
    });

    it("is a limit, not a failure to try again", () => {
      expect(failureOf({ outcome: "storage_full", limitBytes: null })).toEqual({ outcome: "storage_full", limitBytes: null });
    });
  });

  it("names the account the page was drawn for in both requests", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, {})]);
    expect(await outcome(saveImage(fetcher, image, OWNER))).toBe("saved");
    expect(calls.map((call) => call.account)).toEqual([OWNER, OWNER]);
  });

  it("stores nothing more when the upload is refused for another account", async () => {
    const { fetcher, calls } = fakeFetch([json(409, { error: "account_changed" })]);
    expect(await outcome(saveImage(fetcher, image, OWNER))).toBe("account_changed");
    expect(calls).toHaveLength(1);
    // And when the account changes between the upload and the confirm.
    expect(await outcome(saveImage(fakeFetch([uploaded(), json(409, { error: "account_changed" })]).fetcher, image, OWNER))).toBe("account_changed");
  });

  it("stops at a refused upload", async () => {
    for (const [reply, expected] of [
      [json(415, { error: "unsupported_file_type" }), "rejected"],
      [json(409, { error: "id_conflict" }), "rejected"],
      [json(409, { error: "x" }), "refused"],
      [json(429, { error: "too_many" }), "refused"],
      [json(401, { error: "unauthorized" }), "signed_out"],
      [json(500, { error: "server_error" }), "server"],
    ] as const) {
      const { fetcher, calls } = fakeFetch([reply]);
      expect(await outcome(saveImage(fetcher, image))).toBe(expected);
      expect(calls).toHaveLength(1);
    }
  });

  it("reports a refused confirm, a session that ended mid-save and a dropped connection", async () => {
    expect(await outcome(saveImage(fakeFetch([uploaded(), json(400, { error: "upload_invalid" })]).fetcher, image))).toBe("rejected");
    expect(await outcome(saveImage(fakeFetch([uploaded(), json(401, { error: "unauthorized" })]).fetcher, image))).toBe("signed_out");
    expect(await outcome(saveImage(fakeFetch([new TypeError("Failed to fetch")]).fetcher, image))).toBe("failed");
    expect(await outcome(saveImage(fakeFetch([uploaded(), new TypeError("Failed to fetch")]).fetcher, image))).toBe("failed");
  });

  it("treats a confirm past the upload's deadline as one to try again (USE-28)", async () => {
    // The file already uploaded is too old to save; once the sweep has
    // removed it, the same id uploads and saves.
    const expired = json(409, { error: "upload_expired", message: "This upload is too old to save. Start again with a new id." });
    expect(await outcome(saveImage(fakeFetch([json(409, { error: "upload_exists" }), expired]).fetcher, image))).toBe("refused");
  });
});

// The browser counts a request as open until its answer has been read (USE-426).
describe("the upload's answer, which says nothing the save needs", () => {
  const saved = () => json(201, { id: ID, status: "saved", skipAi: false });

  it.each([201, 200])("is read to the end, a %i, and the save doesn't wait for it", async (status) => {
    const answer = inParts(status);
    const { fetcher, calls } = fakeFetch([answer.response, saved()]);
    expect(await saveImage(fetcher, image)).toEqual({ outcome: "saved", skipAi: false });
    expect(calls).toHaveLength(2);
    expect(answer.readToEnd).toBe(false);
    answer.ends();
    await vi.waitFor(() => expect(answer.readToEnd).toBe(true));
  });

  it("may break off part-way: the picture is saved all the same, and nothing is thrown", async () => {
    const answer = inParts(201);
    const { fetcher } = fakeFetch([answer.response, saved()]);
    const saving = saveImage(fetcher, image);
    answer.breaks();
    expect(await saving).toEqual({ outcome: "saved", skipAi: false });
    // An error nobody handles would fail the run here.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answer.readToEnd).toBe(false);
  });
});

describe("the small copy after a save (USE-115)", () => {
  const SMALL = { blob: new Blob(["small pixels"], { type: "image/webp" }), contentType: "image/webp" as const };
  const withSmall: ImageSave = { ...image, small: SMALL };
  const confirmed = (status: 201 | 200) => json(status, { id: ID, status: "saved", skipAi: false });

  it.each([201, 200] as const)("is sent after a %i confirm, to the item's own endpoint, with its exact type and the page's account", async (status) => {
    const { fetcher, calls } = fakeFetch([uploaded(), confirmed(status), json(201, { result: "attached" })]);
    expect(await saveImage(fetcher, withSmall, OWNER)).toEqual({ outcome: "saved", skipAi: false });
    expect(calls.map(({ url, method }) => `${method} ${url}`)).toEqual([`POST /api/capture/upload?id=${ID}`, "POST /api/capture", `POST /api/items/${ID}/small-image`]);
    expect(calls[2]).toEqual({ url: `/api/items/${ID}/small-image`, method: "POST", type: "image/webp", body: SMALL.blob, account: OWNER });
  });

  it("is sent as JPEG when it is one", async () => {
    const jpeg = { blob: new Blob(["j"], { type: "image/jpeg" }), contentType: "image/jpeg" as const };
    const { fetcher, calls } = fakeFetch([uploaded(), confirmed(201), json(201, {})]);
    await saveImage(fetcher, { ...image, small: jpeg }, OWNER);
    expect(calls[2].type).toBe("image/jpeg");
  });

  it("is waited for before the save answers, so a screen that closes on Saved does not cut it off", async () => {
    let answerSmall: (response: Response) => void = () => {};
    const replies = [uploaded(), confirmed(201)];
    const fetcher: Fetcher = (url) => (url.endsWith("/small-image") ? new Promise((resolve) => (answerSmall = resolve)) : Promise.resolve(replies.shift()!));
    let done = false;
    const saving = saveImage(fetcher, withSmall, OWNER).then((result) => ((done = true), result));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(false);
    answerSmall(json(201, {}));
    expect(await saving).toEqual({ outcome: "saved", skipAi: false });
  });

  it("is given at most 15 seconds, and the save answers when they are up", async () => {
    const ends = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(ends.signal);
    try {
      const replies = [uploaded(), confirmed(201)];
      const fetcher: Fetcher = async (url, init) => {
        if (!url.endsWith("/small-image")) return replies.shift()!;
        // Ends only when its signal does, as fetch would.
        return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
      };
      const saving = saveImage(fetcher, withSmall, OWNER);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(timeout).toHaveBeenLastCalledWith(15_000);
      ends.abort(new DOMException("The operation timed out.", "TimeoutError"));
      expect(await saving).toEqual({ outcome: "saved", skipAi: false });
    } finally {
      timeout.mockRestore();
    }
  });

  // The browser counts a request as open until its answer has been read (USE-426).
  it.each([201, 401, 409, 422, 429, 500])("has its answer read to the end, though nothing in it is used: a %i", async (status) => {
    const answer = inParts(status);
    let done = false;
    const sending = sendSmallCopy(async () => answer.response, ID, SMALL, OWNER).then(() => void (done = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([done, answer.readToEnd]).toEqual([false, false]);
    answer.ends();
    await sending;
    expect(answer.readToEnd).toBe(true);
  });

  it("may have its answer break off part-way: nothing is thrown, and the save stays saved", async () => {
    const answer = inParts(201);
    const { fetcher } = fakeFetch([uploaded(), confirmed(201), answer.response]);
    const saving = saveImage(fetcher, withSmall, OWNER);
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer.breaks();
    expect(await saving).toEqual({ outcome: "saved", skipAi: false });
  });

  it("has the same 15 seconds for all of its answer, so one that never ends doesn't hold a save up for longer", async () => {
    const ends = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(ends.signal);
    try {
      const answer = inParts(201);
      // The body fails as its request's signal ends, as fetch's does.
      ends.signal.addEventListener("abort", answer.breaks);
      const { fetcher } = fakeFetch([uploaded(), confirmed(201), answer.response]);
      const saving = saveImage(fetcher, withSmall, OWNER);
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The upload's, the save's and the small copy's: none begins with its answer.
      expect(timeout.mock.calls).toEqual([[90_000], [15_000], [15_000]]);
      ends.abort(new DOMException("The operation timed out.", "TimeoutError"));
      expect(await saving).toEqual({ outcome: "saved", skipAi: false });
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([
    ["refused", () => json(422, { error: "not_a_small_image" })],
    ["over the storage limit", () => json(429, { error: "storage_full", message: "m" })],
    ["turned away for a minute", () => json(429, { error: "slow_down", message: "m", retryAfter: 30 })],
    ["signed out", () => json(401, { error: "unauthorized" })],
    ["failed", () => new Response("down", { status: 500 })],
    ["lost", () => new TypeError("Failed to fetch")],
  ])("never changes the result when it is %s", async (_what, reply) => {
    const { fetcher } = fakeFetch([uploaded(), confirmed(201), reply()]);
    expect(await saveImage(fetcher, withSmall, OWNER)).toEqual({ outcome: "saved", skipAi: false });
  });

  it.each([
    ["a refused upload", [json(422, { error: "unsupported_type" })]],
    ["a refused confirm", [uploaded(), json(422, { error: "bad" })]],
    ["the daily limit at the confirm", [uploaded(), json(429, { error: "daily_limit", message: "m", limit: 50, resetsAt: "2026-12-10T00:00:00.000Z" })]],
    ["a confirm for another account", [uploaded(), json(409, { error: "account_changed" })]],
    ["a lost confirm", [uploaded(), new TypeError("Failed to fetch")]],
  ])("is never sent after %s", async (_what, replies) => {
    const { fetcher, calls } = fakeFetch(replies);
    expect((await saveImage(fetcher, withSmall, OWNER)).outcome).not.toBe("saved");
    expect(calls.some((call) => call.url.endsWith("/small-image"))).toBe(false);
  });

  it("is not sent when there is none", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), confirmed(201)]);
    expect((await saveImage(fetcher, { ...image, small: null }, OWNER)).outcome).toBe("saved");
    expect(calls).toHaveLength(2);
  });

  it("names no account when the page does not know it, and puts the id in the path only as itself", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {})]);
    await sendSmallCopy(fetcher, "a/b?c", SMALL, null);
    expect(calls).toEqual([{ url: "/api/items/a%2Fb%3Fc/small-image", method: "POST", type: "image/webp", body: SMALL.blob }]);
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

describe("a save turned away for the account's request limits (USE-116)", () => {
  const slowDown = (wait: number) => Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } });

  it("brings back the wait from the capture, for a minute and for the day", async () => {
    for (const [wait, forTheDay] of [
      [42, false],
      [60, false],
      [61, true],
      [3600, true],
    ] as const) {
      const result = await saveText(fakeFetch([slowDown(wait)]).fetcher, { kind: "note", id: ID, note: "n" });
      expect(result).toMatchObject({ outcome: "slow_down", slowDown: { retryAfter: wait, forTheDay } });
      // A failure the sheet keeps whole, with its wait.
      if (result.outcome === "slow_down") expect(failureOf(result)).toBe(result);
    }
  });

  it("brings back the wait from the upload, and does not confirm", async () => {
    const { fetcher, calls } = fakeFetch([slowDown(30)]);
    expect(await saveImage(fetcher, image)).toMatchObject({ outcome: "slow_down", slowDown: { retryAfter: 30, forTheDay: false } });
    expect(calls).toHaveLength(1);
  });

  it("brings back the wait from the confirm after the upload", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), slowDown(30)]);
    expect(await outcome(saveImage(fetcher, image))).toBe("slow_down");
    expect(calls).toHaveLength(2);
  });
});

// USE-162: the proxy's answer when the session could not be refreshed. It is
// told apart from a plain 503 (the server failed) and from slow_down.
describe("a save while Tuckaway is busy", () => {
  const busy = (wait = 60) => Response.json({ error: "session_busy", message: "m" }, { status: 503, headers: { "retry-after": String(wait), "cache-control": "private, no-store" } });

  it("is busy, with its wait, and a failure the screens keep whole", async () => {
    const result = await saveText(fakeFetch([busy(45)]).fetcher, { kind: "note", id: ID, note: "n" });
    expect(result).toEqual({ outcome: "session_busy", retryAfter: 45 });
    if (result.outcome === "session_busy") expect(failureOf(result)).toBe(result);
  });

  it("is never the server's failure, never signed out and never slow_down", async () => {
    expect(await outcome(saveText(fakeFetch([new Response("Service Unavailable", { status: 503 })]).fetcher, { kind: "note", id: ID, note: "n" }))).toBe("server");
    expect(await outcome(saveText(fakeFetch([json(503, { error: "server_error" })]).fetcher, { kind: "note", id: ID, note: "n" }))).toBe("server");
    expect(await outcome(saveText(fakeFetch([busy()]).fetcher, { kind: "note", id: ID, note: "n" }))).toBe("session_busy");
    expect(await outcome(saveText(fakeFetch([Response.json({ error: "slow_down", message: "m", retryAfter: 60 }, { status: 429 })]).fetcher, { kind: "note", id: ID, note: "n" }))).toBe("slow_down");
  });

  it("is busy at the upload, which is not confirmed", async () => {
    const { fetcher, calls } = fakeFetch([busy(30)]);
    expect(await saveImage(fetcher, image)).toEqual({ outcome: "session_busy", retryAfter: 30 });
    expect(calls).toHaveLength(1);
  });

  it("is busy at the confirm after the upload", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), busy()]);
    expect(await saveImage(fetcher, image)).toEqual({ outcome: "session_busy", retryAfter: 60 });
    expect(calls).toHaveLength(2);
  });
});

// USE-194: an import's two requests per image carry its mark, so the server
// counts them against the import's part of the minute. Nothing else does.
describe("the import's mark", () => {
  const IMPORT = "5b4e3c76-1d3a-4e9c-8f4b-8c7d6e5f4a3b";
  const slowDown = (wait: number) => Response.json({ error: "slow_down", message: "m", retryAfter: wait }, { status: 429, headers: { "retry-after": String(wait) } });

  it("is on both requests of an imported image, with the page's account", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, { id: ID, status: "saved", skipAi: true })]);
    expect(await outcome(saveImage(fetcher, { ...image, importId: IMPORT }, OWNER))).toBe("saved");
    expect(calls.map((call) => [call.url, call.imported, call.account])).toEqual([
      [`/api/capture/upload?id=${ID}`, "1", OWNER],
      ["/api/capture", "1", OWNER],
    ]);
  });

  it("is on the next try after a minute's refusal, and on an upload already stored", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), slowDown(30), json(409, { error: "upload_exists" }), json(201, {})]);
    expect(await outcome(saveImage(fetcher, { ...image, importId: IMPORT }))).toBe("slow_down");
    expect(await outcome(saveImage(fetcher, { ...image, importId: IMPORT }))).toBe("saved");
    expect(calls.map((call) => call.imported)).toEqual(["1", "1", "1", "1"]);
  });

  it("is on no request of an image saved from the add sheet or the share page", async () => {
    const { fetcher, calls } = fakeFetch([uploaded(), json(201, {}), uploaded(), json(201, {})]);
    await saveImage(fetcher, image, OWNER);
    await saveImage(fetcher, { ...image, skipAi: undefined }, null);
    expect(calls).toHaveLength(4);
    for (const call of calls) expect(call).not.toHaveProperty("imported");
  });

  it("is never on a link or a note", async () => {
    const { fetcher, calls } = fakeFetch([json(201, {}), json(201, {})]);
    await saveText(fetcher, { kind: "link", id: ID, url: "https://example.com/" }, OWNER);
    await saveText(fetcher, { kind: "note", id: ID, note: "n" });
    for (const call of calls) expect(call).not.toHaveProperty("imported");
  });
});

// USE-166: an image saved to be read while the image allowance is reached.
describe("the time an image waits until", () => {
  it("is read from a confirm's reply as an ISO time", async () => {
    const { fetcher } = fakeFetch([uploaded(), json(201, { id: ID, status: "saved", skipAi: false, imageWaitsUntil: "2027-01-24T00:00:00+00:00" })]);
    expect(await saveImage(fetcher, image)).toEqual({ outcome: "saved", skipAi: false, imageWaitsUntil: "2027-01-24T00:00:00.000Z" });
  });

  it.each([undefined, null, "soon", 1_790_000_000_000, "<b>x</b>"])("is left out when the reply's is %j", async (waits) => {
    const { fetcher } = fakeFetch([uploaded(), json(201, { id: ID, status: "saved", skipAi: false, imageWaitsUntil: waits })]);
    expect(await saveImage(fetcher, image)).toEqual({ outcome: "saved", skipAi: false });
  });
});
