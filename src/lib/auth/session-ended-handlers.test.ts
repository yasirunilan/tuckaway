import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { FAR_CEILINGS } from "@/lib/ai/budget-testing";
import { CaptureBackendError, type CaptureContext } from "@/lib/capture/context";
import { handleCaptureRequest, handleUpload, type CaptureDeps } from "@/lib/capture/handlers";
import { createCaptureLogger } from "@/lib/capture/log";
import { newWrappedCandidate, openAccountKey } from "@/lib/crypto";
import { handleItems, handleLinks, handlePlan, type ExportDeps } from "@/lib/export/handlers";
import { handleCheckImport, handleCreateImport, type ImportDeps } from "@/lib/import/handlers";
import { handleAnalyze } from "@/lib/items/analyze";
import { handleCorrect } from "@/lib/items/correct";
import { handleDelete } from "@/lib/items/delete";
import { handleItemDetail, handleItemText, type ItemDetailDeps } from "@/lib/items/detail-handlers";
import { handleItemImage } from "@/lib/items/image-handler";
import { handleList, type ItemsDeps } from "@/lib/items/handlers";
import { handleRetry } from "@/lib/items/retry";
import { handleSearch, type SearchDeps } from "@/lib/search/handlers";
import { allowEveryImageRequest, allowEveryRequest } from "@/lib/limits/requests-testing";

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

// USE-49: a session that has given only the email code on an account with an authenticator app.
const SECOND_STEP = { code: "second_factor_required", message: "Give the code from your authenticator app first.", details: null, hint: null };
// USE-265: any session of a stopped account.
const STOPPED = { code: "account_stopped", message: "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.", details: null, hint: null };

/**
 * A session client the database refuses: every query, function call and
 * storage call answers with the pre-request's error, whatever is chained.
 */
function refusedClient(refusal: typeof ENDED | typeof SECOND_STEP | typeof STOPPED = ENDED): SupabaseClient {
  const answer = { data: null, error: refusal, count: null, status: 401, statusText: "Unauthorized" };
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
    takeRequest: allowEveryRequest,
    log: () => {},
    now: () => 0,
    sessionEnded: asked,
    budget: async () => null,
    dataBudget: async () => null,
    importBacklog: async () => null,
  };
  return { deps, asked };
}

const ITEM_CALLS: [string, (deps: ItemDetailDeps & ItemsDeps) => Promise<Response>][] = [
  ["GET /api/items", (deps) => handleList(get("/api/items"), deps)],
  ["GET /api/items/[id]", (deps) => handleItemDetail(get(`/api/items/${ITEM}`), ITEM, deps)],
  ["GET /api/items/[id]/text", (deps) => handleItemText(get(`/api/items/${ITEM}/text`), ITEM, deps)],
  ["POST /api/items/[id]/retry", (deps) => handleRetry(post(`/api/items/${ITEM}/retry`, {}), ITEM, deps)],
  ["POST /api/items/[id]/analyze", (deps) => handleAnalyze(post(`/api/items/${ITEM}/analyze`, {}), ITEM, deps)],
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

  it.each([true, false])("GET /api/items/[id]/image answers signed out only for an ended session (ended: %s)", async (ended) => {
    const asked = vi.fn(async () => ended);
    const readImage = vi.fn(async () => "failed" as const);
    const takeImageFile = vi.fn(async () => ({ outcome: "missing" as const }));
    const response = await handleItemImage(get(`/api/items/${ITEM}/image`), ITEM, {
      authenticate: async () => ({ userId: USER, supabase: refusedClient() }),
      takeImage: allowEveryImageRequest,
      takeImageFile,
      takeSmallImageFile: async () => ({ outcome: "missing" as const }),
      readImage,
      accountKey: async () => "account_key" as const,
      log: () => {},
      now: () => 0,
      sessionEnded: asked,
    });
    if (ended) await expectSignedOut(response);
    else expect(response.status).toBe(500);
    expect(asked).toHaveBeenCalledOnce();
    // The item read failed first: the file was neither counted nor asked for.
    expect(takeImageFile).not.toHaveBeenCalled();
    expect(readImage).not.toHaveBeenCalled();
  });
});

describe("search", () => {
  it.each([true, false])("answers signed out only for an ended session (ended: %s)", async (ended) => {
    const deps: SearchDeps = {
      authenticate: async () => ({ userId: USER, supabase: refusedClient() }),
      takeRequest: allowEveryRequest,
      meaning: () => ({ state: "off" }),
      log: () => {},
      writeLine: () => {},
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

// The export endpoints relied on the proxy alone before USE-49; they now map
// a refused session as the others do, whichever of the refusals it was.
describe("the export endpoints", () => {
  const exportDeps = (ended: boolean, refusal: typeof ENDED | typeof SECOND_STEP | typeof STOPPED): ExportDeps => ({
    authenticate: async () => ({ userId: USER, supabase: refusedClient(refusal) }),
    takeRequest: allowEveryRequest,
    weeklyImageCap: () => 100,
    log: () => {},
    now: () => Date.parse("2026-12-07T12:00:00Z"),
    sessionEnded: async () => ended,
  });
  const withAccount = (request: Request) => {
    request.headers.set("x-tuckaway-account", USER);
    return request;
  };
  const EXPORT_CALLS: [string, (deps: ExportDeps) => Promise<Response>][] = [
    ["GET /api/export", (deps) => handlePlan(withAccount(get("/api/export")), deps)],
    ["GET /api/export/items", (deps) => handleItems(withAccount(get("/api/export/items?asOf=2026-12-07T12:00:00.000000Z")), deps)],
    ["POST /api/export/links", (deps) => handleLinks(withAccount(post("/api/export/links", { ids: [ITEM] })), deps)],
  ];

  it.each(EXPORT_CALLS.flatMap(([name, call]) => [ENDED, SECOND_STEP, STOPPED].map((refusal) => [name, refusal.code, call, refusal] as const)))(
    "%s answers signed out for a session refused with %s",
    async (_name, _code, call, refusal) => {
      await expectSignedOut(await call(exportDeps(true, refusal)));
    },
  );

  it.each(EXPORT_CALLS)("%s still answers 500 when the session is live", async (_name, call) => {
    expect((await call(exportDeps(false, ENDED))).status).toBe(500);
  });
});

describe("the capture endpoints", () => {
  function context(auth: CaptureContext["auth"]): CaptureContext {
    return {
      auth,
      userId: USER,
      takeRequest: async () => ({ outcome: "allowed" }),
      accountKey: async () => openAccountKey(USER, newWrappedCandidate(USER)),
      insertItem: async () => {
        throw new CaptureBackendError("insert");
      },
      storeFile: async () => {
        throw new CaptureBackendError("store");
      },
      idDeleted: async () => false,
      fileInfo: async () => null,
      fileSpace: async () => null,
    };
  }
  function deps(auth: CaptureContext["auth"], ended: boolean) {
    const asked = vi.fn(async () => ended);
    const captureDeps: CaptureDeps = { authenticate: async () => context(auth), log: createCaptureLogger(() => {}), now: () => 0, sessionEnded: asked };
    return { captureDeps, asked };
  }
  const save = () => post("/api/capture", { id: ITEM, kind: "note", note: "a note" });
  // An image's bytes to the upload route (USE-101): 100 bytes that start as a PNG does, which the route checks (USE-140).
  const PNG_BODY = new Uint8Array(100);
  PNG_BODY.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const reserve = () =>
    new Request(`${ORIGIN}/api/capture/upload?id=${ITEM}`, { method: "POST", headers: { ...pageHeaders(), "content-type": "image/png" }, body: PNG_BODY });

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
