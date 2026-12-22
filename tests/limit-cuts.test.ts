import http from "node:http";
import type { AddressInfo } from "node:net";

import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { watchingLimit } from "./limit-cuts";

// The watcher that the export-page test uses to tell a read that the app's own
// limit cut short from any other failure (USE-244). A stand-in for the Data
// API on this machine's loopback address answers at once, stalls before its
// headers, sends its headers and then stalls its body, or breaks off. The
// calls go through supabase-js, the app's own client, as the app makes them.

const LIMIT_MS = 200;

describe("the calls a time limit cut short", () => {
  let server: http.Server;
  let base: string;
  let prefix: URL;

  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const at = new URL(request.url ?? "/", "http://stand-in").pathname;
      if (at === "/rest/v1/answers") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end("[]");
      } else if (at === "/rest/v1/stalls-body") {
        // The headers and the start of the rows, and then nothing more.
        response.writeHead(200, { "Content-Type": "application/json" });
        response.write("[");
      } else if (at === "/rest/v1/breaks") {
        request.socket.destroy();
      }
      // Anything else never answers.
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    prefix = new URL("/rest/v1/", base);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  function rows(table: string, signal: AbortSignal) {
    return createClient(base, "made-up-key", { auth: { persistSession: false, autoRefreshToken: false } })
      .from(table)
      .select("*")
      .abortSignal(signal);
  }

  it("names a call whose limit ran out while its reply's body was still coming", async () => {
    const { value, cut } = await watchingLimit(prefix, async () => rows("stalls-body", AbortSignal.timeout(LIMIT_MS)));
    // fetch() had resolved: it was the read of the rows that the limit ended.
    expect(value.error?.message).toMatch(/^TimeoutError/);
    expect(cut).toEqual(["GET /rest/v1/stalls-body"]);
  });

  it("names a call whose limit ran out before any reply came", async () => {
    const { value, cut } = await watchingLimit(prefix, async () => rows("stalls-headers", AbortSignal.timeout(LIMIT_MS)));
    expect(value.error?.message).toMatch(/^TimeoutError/);
    expect(cut).toEqual(["GET /rest/v1/stalls-headers"]);
  });

  it("names neither a call that answered before its limit ran out, nor one that failed for another reason", async () => {
    // The limit runs out only once the call has answered, as a 5-second
    // limit does after every call that answers in time.
    const limit = new AbortController();
    const { value, cut } = await watchingLimit(prefix, async () => {
      const answered = await rows("answers", limit.signal);
      limit.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      const broke = await rows("breaks", AbortSignal.timeout(5_000)).retry(false);
      return { answered, broke };
    });
    expect(value.answered.error).toBeNull();
    expect(value.answered.data).toEqual([]);
    expect(value.broke.error?.message).toMatch(/^TypeError/);
    expect(cut).toEqual([]);
  });

  it("names no call outside the prefix it watches", async () => {
    const { value, cut } = await watchingLimit(prefix, async () =>
      fetch(new URL("/storage/v1/stalls", base), { signal: AbortSignal.timeout(LIMIT_MS) }).catch((error: unknown) => error),
    );
    expect((value as Error).name).toBe("TimeoutError");
    expect(cut).toEqual([]);
  });

  it("puts fetch back afterwards, even when the work throws", async () => {
    const before = globalThis.fetch;
    await expect(
      watchingLimit(prefix, async () => {
        throw new Error("the work failed");
      }),
    ).rejects.toThrow("the work failed");
    expect(globalThis.fetch).toBe(before);
  });
});
