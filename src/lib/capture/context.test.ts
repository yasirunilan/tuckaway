import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { BACKEND_TIMEOUT_MS, CaptureBackendError, sessionContext } from "./context";
import { handleCapture, handleUpload, type CaptureDeps } from "./handlers";
import { createCaptureLogger } from "./log";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";
const HOST = "tuckaway.example";
const ORIGIN = `https://${HOST}`;
// Short, so the tests do not wait the real five seconds.
const TEST_TIMEOUT_MS = 40;

const never = () => new Promise<never>(() => {});

type Storage = { createSignedUploadUrl(path: string): Promise<unknown>; info(path: string): Promise<unknown> };

/**
 * A client whose storage is replaced. The database is never reached in these
 * tests: an insert is recorded, and answers the way the database would with no
 * "Don't analyze new items" setting.
 */
function clientWith(storage: Storage): { client: SupabaseClient; inserts: unknown[]; selected: string[] } {
  const inserts: unknown[] = [];
  const selected: string[] = [];
  const client = {
    storage: { from: () => storage },
    from: (table: string) => ({
      // The caller's own tombstones (USE-45): none here.
      select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: async () => (table === "item_deletions" ? { data: null, error: null } : { data: null, error: { message: "no" } }) }) }) }),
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
  return { client, inserts, selected };
}

const silent: Storage = { createSignedUploadUrl: never, info: never };

function depsFor(client: SupabaseClient, lines: string[]): CaptureDeps {
  return {
    authenticate: async () => sessionContext(USER, client, TEST_TIMEOUT_MS),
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

describe("storage that never answers", () => {
  it("is given five seconds, the same as the database", () => {
    expect(BACKEND_TIMEOUT_MS).toBe(5000);
  });

  it("makes the context give up on signing and on the file lookup", async () => {
    const ctx = sessionContext(USER, clientWith(silent).client, TEST_TIMEOUT_MS);
    const started = Date.now();
    await expect(ctx.createUploadUrl(`${USER}/${ID}.png`)).rejects.toBeInstanceOf(CaptureBackendError);
    await expect(ctx.fileInfo(`${USER}/${ID}.png`)).rejects.toBeInstanceOf(CaptureBackendError);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("gets the reserve step a fixed 500 and a log line, not a hung request", async () => {
    const lines: string[] = [];
    const started = Date.now();
    const response = await handleUpload(post("/api/capture/upload", { contentType: "image/png", size: 10, id: ID }), depsFor(clientWith(silent).client, lines));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "server_error", message: expect.any(String) });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "capture", event: "upload_reserve", outcome: "server_error", ms: expect.any(Number) }]);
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
  const working: Storage = {
    createSignedUploadUrl: async (path) => ({ data: { signedUrl: `https://storage.invalid/${path}?token=t`, path, token: "t" }, error: null }),
    info: async () => ({ data: { size: 70, contentType: "image/png" }, error: null }),
  };

  it("is used within the time limit", async () => {
    const lines: string[] = [];
    const { client, inserts, selected } = clientWith(working);
    const reserved = await handleUpload(post("/api/capture/upload", { contentType: "image/png", size: 70, id: ID }), depsFor(client, lines));
    expect(reserved.status).toBe(200);
    const saved = await handleCapture(post("/api/capture", { kind: "image", id: ID, contentType: "image/png" }), depsFor(client, lines));
    expect(saved.status).toBe(201);
    expect(await saved.json()).toEqual({ id: ID, status: "saved", skipAi: false });
    // No skip_ai sent, so the database follows the owner's setting; only that flag comes back, no content.
    expect(inserts).toEqual([{ id: ID, kind: "image", file_path: `${USER}/${ID}.png` }]);
    expect(selected).toEqual(["skip_ai"]);
  });

  it("is still slower than the limit allows when it answers late", async () => {
    const late: Storage = {
      createSignedUploadUrl: (path) => new Promise((resolve) => setTimeout(() => resolve(working.createSignedUploadUrl(path)), TEST_TIMEOUT_MS * 5)),
      info: never,
    };
    const ctx = sessionContext(USER, clientWith(late).client, TEST_TIMEOUT_MS);
    await expect(ctx.createUploadUrl(`${USER}/${ID}.png`)).rejects.toBeInstanceOf(CaptureBackendError);
  });

  it("passes on storage's own answers: no file, and a file already there", async () => {
    const ctx = sessionContext(
      USER,
      clientWith({
        createSignedUploadUrl: async () => ({ data: null, error: { statusCode: "409", message: "The resource already exists" } }),
        info: async () => ({ data: null, error: { statusCode: "404", message: "Object not found" } }),
      }).client,
      TEST_TIMEOUT_MS,
    );
    expect(await ctx.createUploadUrl(`${USER}/${ID}.png`)).toBe("exists");
    expect(await ctx.fileInfo(`${USER}/${ID}.png`)).toBeNull();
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
  ] as const)("answers the trigger's %s as %s, with the number from DETAIL (USE-102)", async (code, outcome, details, limit) => {
    const ctx = sessionContext(USER, refusing(code, details), TEST_TIMEOUT_MS);
    expect(await ctx.insertItem({ id: ID, kind: "note", user_note: "x" })).toEqual({ outcome, limit });
  });

  it.each(["Failing row contains (receipt SENTINEL)", "", "-1", "1e3", "50 ", "12345678901"])("takes no number from a DETAIL that is not a plain whole number: %j", async (details) => {
    const ctx = sessionContext(USER, refusing("TI003", details), TEST_TIMEOUT_MS);
    const inserted = await ctx.insertItem({ id: ID, kind: "note", user_note: "receipt SENTINEL" });
    expect(inserted).toEqual({ outcome: "daily_limit", limit: null });
    expect(JSON.stringify(inserted)).not.toContain("SENTINEL");
  });

  it("refuses an image at a limit the same way as a note", async () => {
    const ctx = sessionContext(USER, refusing("TI004", "500"), TEST_TIMEOUT_MS);
    expect(await ctx.insertItem({ id: ID, kind: "image", file_path: `${USER}/${ID}.png` })).toEqual({ outcome: "item_limit", limit: 500 });
  });

  it("answers the trigger's TI002 for an image as upload_expired, with nothing from the error", async () => {
    const ctx = sessionContext(USER, refusing("TI002"), TEST_TIMEOUT_MS);
    const inserted = await ctx.insertItem({ id: ID, kind: "image", file_path: `${USER}/${ID}.png`, user_note: "receipt SENTINEL" });
    expect(inserted).toEqual({ outcome: "upload_expired" });
  });

  it("treats TI002 without a file as a fault, not as an expired upload", async () => {
    const ctx = sessionContext(USER, refusing("TI002"), TEST_TIMEOUT_MS);
    await expect(ctx.insertItem({ id: ID, kind: "note", user_note: "x" })).rejects.toBeInstanceOf(CaptureBackendError);
  });
});
