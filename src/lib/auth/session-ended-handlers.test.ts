import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { CaptureBackendError, type CaptureContext } from "@/lib/capture/context";
import { handleCaptureRequest, handleUpload, type CaptureDeps } from "@/lib/capture/handlers";
import { createCaptureLogger } from "@/lib/capture/log";
import { handleCheckImport, handleCreateImport, type ImportDeps } from "@/lib/import/handlers";
import { handleCorrect } from "@/lib/items/correct";
import { handleDelete } from "@/lib/items/delete";
import { handleImageLink, handleItemDetail, handleItemText, type ItemDetailDeps } from "@/lib/items/detail-handlers";
import { handleList, type ItemsDeps } from "@/lib/items/handlers";
import { handleRetry } from "@/lib/items/retry";
import { handleSearch, type SearchDeps } from "@/lib/search/handlers";

import { UNAUTHORIZED_BODY } from "./routes";

// Every endpoint that reads with the session client, given a session that
// ended after the proxy let the request in (the database refuses it with
// `session_ended`): each answers the signed-out reply, never a server error.
// The same endpoints answer 500 as before when the session is live, so the
// mapping is about the ended session and nothing else.

const USER = "11111111-1111-4111-8111-111111111111";
const ITEM = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const ORIGIN = "https://tuckaway.example";
const ENDED = { code: "session_ended", message: "This session has ended. Sign in again.", details: null, hint: null };

/**
 * A session client the database refuses: every query, function call and
 * storage call answers with the pre-request's error, whatever is chained.
 */
function refusedClient(): SupabaseClient {
  const answer = { data: null, error: ENDED, count: null, status: 401, statusText: "Unauthorized" };
  const chain: unknown = new Proxy(function () {}, {
    get(_target, name) {
      if (name === "then") return (resolve: (value: unknown) => void) => resolve(answer);
      return chain;
    },
    apply() {
      return chain;
    },
  });
  return chain as SupabaseClient;
}

const pageHeaders = (extra: Record<string, string> = {}) => ({ host: "tuckaway.example", origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json", ...extra });
const get = (path: string) => new Request(`${ORIGIN}${path}`, { headers: pageHeaders() });
const post = (path: string, body: unknown, method = "POST") => new Request(`${ORIGIN}${path}`, { method, headers: pageHeaders(), body: JSON.stringify(body) });

async function expectSignedOut(response: Response) {
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual(UNAUTHORIZED_BODY);
}

function itemDeps(ended: boolean) {
  const asked = vi.fn(async () => ended);
  // The list also reads the AI ceiling (USE-38); it is never reached here, because the list read fails first.
  const deps: ItemDetailDeps & ItemsDeps = {
    authenticate: async () => ({ userId: USER, supabase: refusedClient() }),
    storageBase: () => "http://127.0.0.1:54321",
    log: () => {},
    now: () => 0,
    sessionEnded: asked,
    budget: async () => null,
  };
  return { deps, asked };
}

const ITEM_CALLS: [string, (deps: ItemDetailDeps & ItemsDeps) => Promise<Response>][] = [
  ["GET /api/items", (deps) => handleList(get("/api/items"), deps)],
  ["GET /api/items/[id]", (deps) => handleItemDetail(get(`/api/items/${ITEM}`), ITEM, deps)],
  ["GET /api/items/[id]/text", (deps) => handleItemText(get(`/api/items/${ITEM}/text`), ITEM, deps)],
  ["POST /api/items/[id]/image-link", (deps) => handleImageLink(post(`/api/items/${ITEM}/image-link`, {}), ITEM, deps)],
  ["POST /api/items/[id]/retry", (deps) => handleRetry(post(`/api/items/${ITEM}/retry`, {}), ITEM, deps)],
  ["DELETE /api/items/[id]", (deps) => handleDelete(post(`/api/items/${ITEM}`, {}, "DELETE"), ITEM, deps)],
  ["PATCH /api/items/[id]", (deps) => handleCorrect(post(`/api/items/${ITEM}`, { title: "A title" }, "PATCH"), ITEM, deps)],
];

describe("the item endpoints", () => {
  it.each(ITEM_CALLS)("%s answers signed out for an ended session", async (_name, call) => {
    const { deps, asked } = itemDeps(true);
    await expectSignedOut(await call(deps));
    expect(asked).toHaveBeenCalledOnce();
  });

  it.each(ITEM_CALLS)("%s still answers 500 when the session is live", async (_name, call) => {
    const { deps } = itemDeps(false);
    expect((await call(deps)).status).toBe(500);
  });
});

describe("search", () => {
  it.each([true, false])("answers signed out only for an ended session (ended: %s)", async (ended) => {
    const deps: SearchDeps = {
      authenticate: async () => ({ userId: USER, supabase: refusedClient() }),
      meaning: () => ({ state: "off" }),
      storageBase: () => "http://127.0.0.1:54321",
      log: () => {},
      now: () => 0,
      defer: () => {},
      sessionEnded: async () => ended,
    };
    const response = await handleSearch(post("/api/search", { q: "anything" }), deps);
    if (ended) await expectSignedOut(response);
    else expect(response.status).toBe(500);
  });
});

describe("the import endpoints", () => {
  const deps = (ended: boolean): ImportDeps => ({
    authenticate: async () => ({ userId: USER, supabase: refusedClient() }),
    log: () => {},
    now: () => 0,
    sessionEnded: async () => ended,
    budget: () => FAR_CEILINGS,
  });

  it("starting an import answers signed out for an ended session, and 500 for a live one", async () => {
    await expectSignedOut(await handleCreateImport(post("/api/imports", { id: ITEM, skipAi: false }), deps(true)));
    expect((await handleCreateImport(post("/api/imports", { id: ITEM, skipAi: false }), deps(false))).status).toBe(500);
  });

  it("checking an import answers signed out for an ended session, and starts no worker run", async () => {
    const reply = await handleCheckImport(post(`/api/imports/${ITEM}/check`, {}), ITEM, deps(true));
    await expectSignedOut(reply.response);
    expect(reply.startsRun).toBe(false);
    expect((await handleCheckImport(post(`/api/imports/${ITEM}/check`, {}), ITEM, deps(false))).response.status).toBe(500);
  });
});

describe("the capture endpoints", () => {
  function context(auth: CaptureContext["auth"]): CaptureContext {
    return {
      auth,
      userId: USER,
      insertItem: async () => {
        throw new CaptureBackendError("insert");
      },
      createUploadUrl: async () => {
        throw new CaptureBackendError("sign");
      },
      idDeleted: async () => false,
      fileInfo: async () => null,
    };
  }
  function deps(auth: CaptureContext["auth"], ended: boolean) {
    const asked = vi.fn(async () => ended);
    const captureDeps: CaptureDeps = { authenticate: async () => context(auth), log: createCaptureLogger(() => {}), now: () => 0, sessionEnded: asked };
    return { captureDeps, asked };
  }
  const save = () => post("/api/capture", { id: ITEM, kind: "note", note: "a note" });
  const reserve = () => post("/api/capture/upload", { id: ITEM, contentType: "image/png", size: 100 });

  it("a session's save and upload answer signed out for an ended session", async () => {
    await expectSignedOut((await handleCaptureRequest(save(), deps("session", true).captureDeps)).response);
    await expectSignedOut(await handleUpload(reserve(), deps("session", true).captureDeps));
  });

  it("a session's save still answers 500 when the session is live", async () => {
    expect((await handleCaptureRequest(save(), deps("session", false).captureDeps)).response.status).toBe(500);
  });

  it("a token's request is never asked about a session: its server error stays one", async () => {
    const { captureDeps, asked } = deps("token", true);
    expect((await handleCaptureRequest(save(), captureDeps)).response.status).toBe(500);
    expect((await handleUpload(reserve(), captureDeps)).status).toBe(500);
    expect(asked).not.toHaveBeenCalled();
  });
});
