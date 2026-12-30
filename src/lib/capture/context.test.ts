import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { newWrappedCandidate, openAccountKey, sealFile } from "@/lib/crypto";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { BACKEND_TIMEOUT_MS, CaptureBackendError, sessionContext, STORE_TIMEOUT_MS, type NewItem } from "./context";
import { handleCapture, handleUpload, type CaptureDeps } from "./handlers";
import { createCaptureLogger } from "./log";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const ROW: NewItem = { id: ID, kind: "note", own_words: [], words_version: TOKENIZER_VERSION };
const HOST = "tuckaway.example";
const ORIGIN = `https://${HOST}`;
// Short, so the tests do not wait the real five seconds.
const TEST_TIMEOUT_MS = 40;

const never = () => new Promise<never>(() => {});

/** `size` bytes that start as a PNG does: the upload route checks only the signature before sealing. */
function pngBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

/** A sealed file, as the capture core hands storage one (USE-140), with a made-up key. */
const sealed = (size: number) => sealFile(openAccountKey(USER, newWrappedCandidate(USER)), ID, pngBytes(size));

type Storage = { upload(path: string, bytes: Uint8Array, options: unknown): Promise<unknown>; info(path: string): Promise<unknown> };

/**
 * A client whose storage is replaced. The database is never reached in these
 * tests: an insert is recorded, and answers the way the database would with no
 * "Don't analyze new items" setting.
 */
function clientWith(storage: Storage): { client: SupabaseClient; inserts: unknown[]; selected: string[]; counted: unknown[] } {
  const inserts: unknown[] = [];
  const selected: string[] = [];
  /** The arguments of each request count, in order. */
  const counted: unknown[] = [];
  const client = {
    storage: { from: () => storage },
    // The request count (USE-116) lets every request in, and the account's
    // first key (USE-134) is stored as offered. Nothing else is asked this way here.
    rpc: (name: string, args: { p_kek_id?: string; p_wrapped?: string }) => ({
      abortSignal: async () => {
        if (name === "take_request") counted.push(args);
        if (name === "take_request") return { data: { allowed: true, retry_after_seconds: 0 }, error: null };
        if (name === "create_account_key") return { data: [{ kek_id: args.p_kek_id, wrapped: args.p_wrapped }], error: null };
        return { data: null, error: { message: "no" } };
      },
    }),
    from: (table: string) => ({
      // The caller's own tombstones (USE-45) and content key (USE-134): none here.
      select: () => ({
        eq: () => ({
          abortSignal: () => ({
            maybeSingle: async () => (table === "item_deletions" || table === "account_keys" ? { data: null, error: null } : { data: null, error: { message: "no" } }),
          }),
        }),
      }),
      insert: (row: { skip_ai?: boolean }) => ({
        select: (columns: string) => ({
          abortSignal: () => ({
            single: async () => {
              inserts.push(row);
              selected.push(columns);
              return { data: { skip_ai: row.skip_ai ?? false }, error: null };
            },
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
  return { client, inserts, selected, counted };
}

const silent: Storage = { upload: never, info: never };

function depsFor(client: SupabaseClient, lines: string[]): CaptureDeps {
  return {
    authenticate: async () => sessionContext(USER, client, TEST_TIMEOUT_MS, TEST_TIMEOUT_MS),
    log: createCaptureLogger((line) => lines.push(line)),
    now: Date.now,
  };
}

function post(path: string, body: unknown): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** An image's bytes to the upload route, as the app's pages send them (USE-101). */
function uploadRequest(id: string, bytes: Uint8Array): Request {
  return new Request(`${ORIGIN}/api/capture/upload?id=${id}`, {
    method: "POST",
    headers: { host: HOST, origin: ORIGIN, "content-type": "image/png" },
    body: new Uint8Array(bytes),
  });
}

describe("storage that never answers", () => {
  it("is given five seconds, the same as the database", () => {
    expect(BACKEND_TIMEOUT_MS).toBe(5000);
  });

  it("makes the context give up on storing and on the file lookup", async () => {
    const ctx = sessionContext(USER, clientWith(silent).client, TEST_TIMEOUT_MS, TEST_TIMEOUT_MS);
    const started = Date.now();
    await expect(ctx.storeFile(`${USER}/${ID}.png`, sealed(10))).rejects.toBeInstanceOf(CaptureBackendError);
    await expect(ctx.fileInfo(`${USER}/${ID}.png`)).rejects.toBeInstanceOf(CaptureBackendError);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("gives storing an image longer than a small write by default", () => {
    expect(STORE_TIMEOUT_MS).toBeGreaterThan(BACKEND_TIMEOUT_MS);
  });

  it("gets the upload step a fixed 500 and a log line, not a hung request", async () => {
    const lines: string[] = [];
    const started = Date.now();
    const response = await handleUpload(uploadRequest(ID, pngBytes(10)), depsFor(clientWith(silent).client, lines));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "server_error", message: expect.any(String) });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "capture", event: "upload_store", outcome: "server_error", ms: expect.any(Number) }]);
  });

  it("gets the confirm step a fixed 500 and a log line, and saves nothing", async () => {
    const lines: string[] = [];
    const { client, inserts } = clientWith(silent);
    const started = Date.now();
    const response = await handleCapture(post("/api/capture", { kind: "image", id: ID, contentType: "image/png" }), depsFor(client, lines));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "server_error", message: expect.any(String) });
    expect(inserts).toEqual([]);
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "capture", event: "capture", outcome: "server_error", ms: expect.any(Number) }]);
  });
});

describe("storage that answers", () => {
  // Without these, the tests above would pass if the context always failed.
  // A file exists once it is uploaded, as in storage.
  const working = (): Storage => {
    const stored = new Map<string, { size: number; contentType: string }>();
    return {
      upload: async (path, bytes, options) =>
        stored.has(path)
          ? { data: null, error: { statusCode: "409" } }
          : (stored.set(path, { size: bytes.byteLength, contentType: (options as { contentType: string }).contentType }), { data: { path }, error: null }),
      info: async (path) => (stored.has(path) ? { data: stored.get(path), error: null } : { data: null, error: { statusCode: "404" } }),
    };
  };

  it("is used within the time limit", async () => {
    const lines: string[] = [];
    const { client, inserts, selected } = clientWith(working());
    const uploaded = await handleUpload(uploadRequest(ID, pngBytes(70)), depsFor(client, lines));
    expect(uploaded.status).toBe(201);
    expect(await uploaded.json()).toEqual({ id: ID, status: "uploaded" });
    const saved = await handleCapture(post("/api/capture", { kind: "image", id: ID, contentType: "image/png" }), depsFor(client, lines));
    expect(saved.status).toBe(201);
    expect(await saved.json()).toEqual({ id: ID, status: "saved", skipAi: false });
    // No skip_ai sent, so the database follows the owner's setting; only that flag comes back, no content.
    expect(inserts).toEqual([{ ...ROW, kind: "image", file_path: `${USER}/${ID}.png` }]);
    expect(selected).toEqual(["skip_ai"]);
  });

  it("is still slower than the limit allows when it answers late", async () => {
    const fine = working();
    const late: Storage = {
      upload: (path, bytes, options) => new Promise((resolve) => setTimeout(() => resolve(fine.upload(path, bytes, options)), TEST_TIMEOUT_MS * 5)),
      info: never,
    };
    const ctx = sessionContext(USER, clientWith(late).client, TEST_TIMEOUT_MS, TEST_TIMEOUT_MS);
    await expect(ctx.storeFile(`${USER}/${ID}.png`, sealed(10))).rejects.toBeInstanceOf(CaptureBackendError);
  });

  it("passes on storage's own answers: no file, and a file already there", async () => {
    const ctx = sessionContext(
      USER,
      clientWith({
        upload: async () => ({ data: null, error: { statusCode: "409", message: "The resource already exists" } }),
        info: async () => ({ data: null, error: { statusCode: "404", message: "Object not found" } }),
      }).client,
      TEST_TIMEOUT_MS,
      TEST_TIMEOUT_MS,
    );
    expect(await ctx.storeFile(`${USER}/${ID}.png`, sealed(10))).toBe("exists");
    expect(await ctx.fileInfo(`${USER}/${ID}.png`)).toBeNull();
  });

  it("never overwrites: it asks storage for a new file, labelled as every sealed file is (USE-140)", async () => {
    const calls: unknown[] = [];
    const ctx = sessionContext(
      USER,
      clientWith({ upload: async (path, bytes, options) => (calls.push({ path, size: bytes.byteLength, options }), { data: { path }, error: null }), info: never }).client,
    );
    expect(await ctx.storeFile(`${USER}/${ID}.png`, sealed(12))).toBe("stored");
    expect(calls).toEqual([{ path: `${USER}/${ID}.png`, size: 12 + 29, options: { contentType: "application/octet-stream", upsert: false } }]);
  });
});

describe("the confirm deadline (USE-28)", () => {
  // A client whose insert is refused with `code`, and whose row carries text
  // that must never come back.
  function refusing(code: string, details = "Failing row contains (receipt SENTINEL)"): SupabaseClient {
    return {
      from: () => ({
        insert: () => ({
          select: () => ({ abortSignal: () => ({ single: async () => ({ data: null, error: { code, message: "upload too old", details } }) }) }),
        }),
      }),
    } as unknown as SupabaseClient;
  }

  it.each([
    ["TI003", "daily_limit", "50", 50],
    ["TI004", "item_limit", "500", 500],
    ["TI005", "import_cap", "40", 40],
  ] as const)("answers the trigger's %s as %s, with the number from DETAIL (USE-102, USE-189)", async (code, outcome, details, limit) => {
    const ctx = sessionContext(USER, refusing(code, details), TEST_TIMEOUT_MS);
    expect(await ctx.insertItem(ROW)).toEqual({ outcome, limit });
  });

  it.each(["Failing row contains (receipt SENTINEL)", "", "-1", "40 "])("answers an imported image at the cap with no number from a DETAIL that is not one: %j (USE-189)", async (details) => {
    const ctx = sessionContext(USER, refusing("TI005", details), TEST_TIMEOUT_MS);
    const inserted = await ctx.insertItem({ ...ROW, kind: "image", file_path: `${USER}/${ID}.png`, import_id: ID });
    expect(inserted).toEqual({ outcome: "import_cap", limit: null });
    expect(JSON.stringify(inserted)).not.toContain("SENTINEL");
  });

  it.each(["Failing row contains (receipt SENTINEL)", "", "-1", "1e3", "50 ", "12345678901"])("takes no number from a DETAIL that is not a plain whole number: %j", async (details) => {
    const ctx = sessionContext(USER, refusing("TI003", details), TEST_TIMEOUT_MS);
    const inserted = await ctx.insertItem(ROW);
    expect(inserted).toEqual({ outcome: "daily_limit", limit: null });
    expect(JSON.stringify(inserted)).not.toContain("SENTINEL");
  });

  it("refuses an image at a limit the same way as a note", async () => {
    const ctx = sessionContext(USER, refusing("TI004", "500"), TEST_TIMEOUT_MS);
    expect(await ctx.insertItem({ ...ROW, kind: "image", file_path: `${USER}/${ID}.png` })).toEqual({ outcome: "item_limit", limit: 500 });
  });

  it("answers the trigger's TI002 for an image as upload_expired, with nothing from the error", async () => {
    const ctx = sessionContext(USER, refusing("TI002"), TEST_TIMEOUT_MS);
    const inserted = await ctx.insertItem({ ...ROW, kind: "image", file_path: `${USER}/${ID}.png` });
    expect(inserted).toEqual({ outcome: "upload_expired" });
  });

  it("treats TI002 without a file as a fault, not as an expired upload", async () => {
    const ctx = sessionContext(USER, refusing("TI002"), TEST_TIMEOUT_MS);
    await expect(ctx.insertItem(ROW)).rejects.toBeInstanceOf(CaptureBackendError);
  });

  it("answers the trigger's TI007 as slow_down, for every kind, with nothing from the error (USE-398)", async () => {
    const ctx = sessionContext(USER, refusing("TI007"), TEST_TIMEOUT_MS);
    expect(await ctx.insertItem(ROW)).toEqual({ outcome: "slow_down" });
    expect(await ctx.insertItem({ ...ROW, kind: "image", file_path: `${USER}/${ID}.png`, import_id: ID })).toEqual({ outcome: "slow_down" });
  });
});

// USE-398: storage's own error doesn't say why it refused a file.
describe("whether the account's writes are over their pace", () => {
  const answering = (reply: () => Promise<{ data: unknown; error: unknown }>, asked: unknown[] = []) =>
    ({ rpc: (...call: unknown[]) => (asked.push(call), { abortSignal: reply }) }) as unknown as SupabaseClient;

  it("is asked with the session's own client, with no argument, and is yes while there is a wait", async () => {
    const asked: unknown[] = [];
    expect(await sessionContext(USER, answering(async () => ({ data: 41, error: null }), asked), TEST_TIMEOUT_MS).overWritePace!()).toBe(true);
    expect(await sessionContext(USER, answering(async () => ({ data: 0, error: null }), asked), TEST_TIMEOUT_MS).overWritePace!()).toBe(false);
    expect(asked).toEqual([["write_pace_wait"], ["write_pace_wait"]]);
  });

  it.each([
    ["an error, as from a database without the function", async () => ({ data: null, error: { code: "PGRST202" } })],
    ["something that is not a number", async () => ({ data: "60", error: null })],
    [
      "nothing at all",
      async () => {
        throw new Error("aborted");
      },
    ],
  ])("is no when the answer is %s", async (_name, reply) => {
    expect(await sessionContext(USER, answering(reply), TEST_TIMEOUT_MS).overWritePace!()).toBe(false);
  });
});

// USE-166: the session's own allowance, for the share page's line.
describe("the session's image allowance", () => {
  it("is read with the session's own client, with no argument, and is null when the database refuses", async () => {
    const asked: { name: string; args: unknown }[] = [];
    let answer: { data: unknown; error: unknown } = {
      data: [{ used_bytes: 302_000_000, budget_bytes: 300_000_000, resets_at: "2027-01-24T00:00:00+00:00", reached: true }],
      error: null,
    };
    const client = {
      rpc: (name: string, args: unknown) => (asked.push({ name, args }), { abortSignal: async () => answer }),
    } as unknown as SupabaseClient;
    const ctx = sessionContext(USER, client, TEST_TIMEOUT_MS, TEST_TIMEOUT_MS);
    expect(await ctx.dataBudget?.()).toEqual({ usedBytes: 302_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: true });
    expect(asked).toEqual([{ name: "data_budget_for_me", args: undefined }]);
    answer = { data: null, error: { message: "no" } };
    expect(await ctx.dataBudget?.()).toBeNull();
  });
});

// USE-194, decision 203: the numbers a session's capture request is counted
// with. A request marked as the import's gets four fifths of the deployment's
// minute and the same day; every other request the whole of both.
describe("the numbers a session's capture is counted with (USE-194)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const whole = (perMinute: number, perDay: number) => ({ p_kind: "capture", p_per_minute: perMinute, p_per_day: perDay });
  const MARK = { "x-tuckaway-import": "1" };
  const marked = (request: Request) => {
    for (const [name, value] of Object.entries(MARK)) request.headers.set(name, value);
    return request;
  };
  // Storage with nothing in it, which takes any file.
  const storage = (): Storage => ({ upload: async (path: string) => ({ data: { path }, error: null }), info: async () => ({ data: null, error: { statusCode: "404" } }) });

  it("are 48 a minute and 300 a day for an import's request at the default setting, and 60 and 300 for any other", async () => {
    const { client, counted } = clientWith(silent);
    const ctx = sessionContext(USER, client, TEST_TIMEOUT_MS, TEST_TIMEOUT_MS);
    expect(await ctx.takeRequest("import")).toEqual({ outcome: "allowed" });
    expect(await ctx.takeRequest()).toEqual({ outcome: "allowed" });
    expect(counted).toEqual([whole(48, 300), whole(60, 300)]);
  });

  it("follow REQUEST_LIMIT_CAPTURE: 8 and 100 for an import's request at 10/100", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "10/100");
    const { client, counted } = clientWith(silent);
    const ctx = sessionContext(USER, client, TEST_TIMEOUT_MS, TEST_TIMEOUT_MS);
    await ctx.takeRequest("import");
    await ctx.takeRequest();
    expect(counted).toEqual([whole(8, 100), whole(10, 100)]);
  });

  it("reach the count from the endpoints: a marked upload and save with the import's, unmarked with the whole minute", async () => {
    const lines: string[] = [];
    const { client, counted } = clientWith(storage());
    const deps = depsFor(client, lines);
    expect((await handleUpload(marked(uploadRequest(ID, pngBytes(70))), deps)).status).toBe(201);
    expect((await handleCapture(marked(post("/api/capture", { kind: "note", note: "marked", id: ID })), deps)).status).toBe(201);
    expect((await handleCapture(post("/api/capture", { kind: "note", note: "unmarked", id: ID }), deps)).status).toBe(201);
    expect(counted).toEqual([whole(48, 300), whole(48, 300), whole(60, 300)]);
  });

  it("fail both, with 500 and nothing counted, when REQUEST_LIMIT_CAPTURE is wrong", async () => {
    vi.stubEnv("REQUEST_LIMIT_CAPTURE", "lots");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const lines: string[] = [];
    const { client, counted, inserts } = clientWith(storage());
    const deps = depsFor(client, lines);
    expect((await handleCapture(marked(post("/api/capture", { kind: "note", note: "x", id: ID })), deps)).status).toBe(500);
    expect((await handleCapture(post("/api/capture", { kind: "note", note: "x", id: ID }), deps)).status).toBe(500);
    expect((await handleUpload(marked(uploadRequest(ID, pngBytes(70))), deps)).status).toBe(500);
    expect(counted).toEqual([]);
    expect(inserts).toEqual([]);
  });
});
