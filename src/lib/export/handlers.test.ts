import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { allowEveryRequest, recordRequests } from "@/lib/limits/requests-testing";

import { handleItems, handleLinks, handlePlan, MAX_BODY_BYTES, type ExportDeps } from "./handlers";

// The checks every export endpoint makes before it reads anything, and the
// links endpoint's counting, against a stand-in for the caller's own client.
// The cross-account behaviour, with real sessions, is in tests/db/export.test.ts.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ITEM = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const HOST = "tuckaway.example";
const SITE = `https://${HOST}`;
const NOW = Date.parse("2026-12-06T12:00:00Z");

type Tables = { items?: unknown[]; usage?: unknown[] };
/** `storage`: every storage method called but `list`. The links endpoint calls none since USE-130. */
type Calls = { tables: string[]; rpc: { name: string; args: unknown }[]; storage: string[] };

/** Any chain of query methods, answered by table when awaited. */
function fakeClient(tables: Tables, calls: Calls): SupabaseClient {
  const chain = (answer: () => unknown): unknown =>
    new Proxy(() => {}, {
      get(_target, name) {
        if (name === "then") return (resolve: (value: unknown) => void) => resolve(answer());
        return () => chain(answer);
      },
    });
  return {
    from(table: string) {
      calls.tables.push(table);
      return chain(() => ({ data: tables[table as keyof Tables] ?? [], error: null }));
    },
    rpc(name: string, args: { p_count: number; p_cap: number }) {
      calls.rpc.push({ name, args });
      // As the database does it: counted only when the week stays within the cap.
      const used = ((tables.usage ?? []) as { export_images: number }[]).reduce((sum, row) => sum + row.export_images, 0);
      return chain(() => ({ data: used + args.p_count <= args.p_cap, error: null }));
    },
    storage: {
      from: () =>
        new Proxy({ list: async () => ({ data: [], error: null }) } as Record<string, unknown>, {
          get(target, name) {
            if (typeof name === "string" && name in target) return target[name];
            return async () => {
              calls.storage.push(String(name));
              throw new Error("storage was asked");
            };
          },
        }),
    },
  } as unknown as SupabaseClient;
}

function setup(options: { signedIn?: boolean; tables?: Tables; cap?: number | null } = {}) {
  const calls: Calls = { tables: [], rpc: [], storage: [] };
  const lines: string[] = [];
  const deps: ExportDeps = {
    authenticate: async () => (options.signedIn === false ? null : { userId: USER, supabase: fakeClient(options.tables ?? {}, calls) }),
    takeRequest: allowEveryRequest,
    weeklyImageCap: () => (options.cap === undefined ? 4000 : options.cap),
    log: (line) => lines.push(line),
    now: () => NOW,
  };
  return { deps, calls, lines };
}

type Ask = { method?: "GET" | "POST"; path?: string; headers?: Record<string, string>; body?: string };

function request({ method = "GET", path = "/api/export", headers = {}, body }: Ask): Request {
  const base: Record<string, string> = { host: HOST, "sec-fetch-site": "same-origin", "x-tuckaway-account": USER };
  if (method === "POST") Object.assign(base, { origin: SITE, "content-type": "application/json" });
  return new Request(`${SITE}${path}`, { method, headers: { ...base, ...headers }, body });
}

const ROUTES = [
  ["plan", (r: Request, d: ExportDeps) => handlePlan(r, d), {}],
  ["items", (r: Request, d: ExportDeps) => handleItems(r, d), { path: "/api/export/items?asOf=2026-12-06T12:00:00.000000Z" }],
  ["links", (r: Request, d: ExportDeps) => handleLinks(r, d), { method: "POST", path: "/api/export/links", body: JSON.stringify({ ids: [ITEM] }) }],
] as const;

describe.each(ROUTES)("the %s endpoint refuses before it reads anything", (_name, handler, ask) => {
  const send = async (change: Partial<Ask>, options: Parameters<typeof setup>[0] = {}) => {
    const { deps, calls } = setup(options);
    const response = await handler(request({ ...(ask as Ask), ...change, headers: { ...change.headers } }), deps);
    return { response, calls };
  };

  it("answers a capture token with 401, even beside a session", async () => {
    for (const authorization of ["Bearer tka_x", "bearer", "BEARER,x"]) {
      const { response, calls } = await send({ headers: { authorization } });
      expect(response.status).toBe(401);
      expect(calls.tables).toEqual([]);
    }
  });

  it("answers a signed-out caller with 401", async () => {
    const { response } = await send({}, { signedIn: false });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized", message: "Sign in first." });
  });

  it("refuses another site, and a request with no proof of where it came from", async () => {
    for (const headers of [{ "sec-fetch-site": "cross-site" } as Record<string, string>, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "", origin: "https://evil.example" }]) {
      const { response, calls } = await send({ headers });
      expect(response.status).toBe(403);
      expect(calls.tables).toEqual([]);
    }
    // Neither Sec-Fetch-Site nor Origin: a program, not one of the app's pages.
    const { deps, calls } = setup();
    const bare = new Request(`${SITE}${(ask as Ask).path ?? "/api/export"}`, { method: (ask as Ask).method ?? "GET", headers: { host: HOST, "x-tuckaway-account": USER, "content-type": "application/json" }, body: (ask as Ask).body });
    expect((await handler(bare, deps)).status).toBe(403);
    expect(calls.tables).toEqual([]);
  });

  it("requires the account header, and refuses another account's, with 409 and nothing read", async () => {
    for (const account of [OTHER, ""]) {
      const { response, calls } = await send({ headers: { "x-tuckaway-account": account } });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "account_changed", message: "This page was loaded for a different account. Load it again." });
      expect(calls.tables).toEqual([]);
    }
    const { deps, calls } = setup();
    const headers = new Headers(request(ask as Ask).headers);
    headers.delete("x-tuckaway-account");
    const without = new Request(request(ask as Ask).url, { method: (ask as Ask).method ?? "GET", headers, body: (ask as Ask).body });
    expect((await handler(without, deps)).status).toBe(409);
    expect(calls.tables).toEqual([]);
  });

  it("refuses a parameter that could name a user", async () => {
    const path = (ask as Ask).path ?? "/api/export";
    for (const name of ["user_id", "owner", "p_user_id"]) {
      const { response, calls } = await send({ path: `${path}${path.includes("?") ? "&" : "?"}${name}=${OTHER}` });
      expect(response.status).toBe(400);
      expect(calls.tables).toEqual([]);
    }
  });

  it("marks every reply as private and never to be stored", async () => {
    const { response } = await send({});
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("the items endpoint", () => {
  it("needs exactly one valid asOf and at most one valid cursor", async () => {
    for (const query of ["", "?asOf=yesterday", "?asOf=2026-12-06T12:00:00Z", "?asOf=2026-12-06T12:00:00.000000Z&asOf=2026-12-06T12:00:00.000000Z", "?asOf=2026-12-06T12:00:00.000000Z&cursor=x", `?asOf=2026-12-06T12:00:00.000000Z&cursor=2026-12-06T12:00:00.000000Z~${ITEM}&cursor=2026-12-06T12:00:00.000000Z~${ITEM}`]) {
      const { deps, calls } = setup();
      const response = await handleItems(request({ path: `/api/export/items${query}` }), deps);
      expect(response.status, query).toBe(400);
      expect(calls.tables).toEqual([]);
    }
  });

  it("names its owner in the reply", async () => {
    const { deps } = setup({ tables: { items: [] } });
    const response = await handleItems(request({ path: `/api/export/items?asOf=2026-12-06T12:00:00.000000Z&cursor=2026-12-06T12:00:00.000000Z~${ITEM}` }), deps);
    expect(await response.json()).toEqual({ items: [], nextCursor: null, owner: USER });
  });
});

describe("the links endpoint", () => {
  const post = (body: string, headers: Record<string, string> = {}) => request({ method: "POST", path: "/api/export/links", body, headers });
  const ids = (count: number) => Array.from({ length: count }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);

  it("takes 1 to 20 distinct lower-case ids and nothing else", async () => {
    for (const body of [
      "{}",
      JSON.stringify({ ids: [] }),
      JSON.stringify({ ids: ids(21) }),
      JSON.stringify({ ids: [ITEM, ITEM] }),
      JSON.stringify({ ids: [ITEM.toUpperCase()] }),
      JSON.stringify({ ids: [ITEM], user_id: OTHER }),
      JSON.stringify({ ids: [ITEM], owner: OTHER }),
      JSON.stringify([ITEM]),
      "not json",
    ]) {
      const { deps, calls } = setup();
      const response = await handleLinks(post(body), deps);
      expect(response.status, body).toBe(400);
      expect(calls.tables).toEqual([]);
    }
  });

  it("refuses a body over the limit, and one that is not JSON", async () => {
    const { deps } = setup();
    expect((await handleLinks(post(" ".repeat(MAX_BODY_BYTES + 1)), deps)).status).toBe(413);
    expect((await handleLinks(post("{}", { "content-type": "text/plain" }), deps)).status).toBe(415);
  });

  it("counts nothing and signs nothing when none of the ids is one of the caller's images", async () => {
    const { deps, calls } = setup({ tables: { items: [] } });
    const response = await handleLinks(post(JSON.stringify({ ids: [ITEM] })), deps);
    expect(await response.json()).toEqual({ links: [], owner: USER });
    expect(calls.rpc).toEqual([]);
    expect(calls.storage).toEqual([]);
  });

  it("counts the images found, then gives each its image route, asking storage for nothing (USE-130)", async () => {
    const path = `${USER}/${ITEM}.png`;
    const { deps, calls, lines } = setup({ tables: { items: [{ id: ITEM, file_path: path }], usage: [] } });
    const response = await handleLinks(post(JSON.stringify({ ids: [ITEM] })), deps);
    const body = await response.json();
    expect(body).toEqual({ links: [{ id: ITEM, link: `/api/items/${ITEM}/image` }], owner: USER });
    expect(calls.rpc).toEqual([{ name: "record_export_images", args: { p_count: 1, p_cap: 4000 } }]);
    expect(calls.storage).toEqual([]);
    // The log holds no id, no path and no link.
    expect(lines.join("\n")).not.toMatch(new RegExp(`${ITEM}|${USER}|token=`));
  });

  it("answers 429 with the caller's own week, and counts and signs nothing, when the batch would pass the cap", async () => {
    const path = `${USER}/${ITEM}.png`;
    const { deps, calls } = setup({ tables: { items: [{ id: ITEM, file_path: path }], usage: [{ day: "2026-12-06", export_images: 4000 }] } });
    const response = await handleLinks(post(JSON.stringify({ ids: [ITEM] })), deps);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "export_limit", allowance: { cap: 4000, today: "2026-12-06", week: [{ day: "2026-12-06", images: 4000 }] } });
    // The one call that checks and counts in a single step; it counted nothing.
    expect(calls.rpc).toEqual([{ name: "record_export_images", args: { p_count: 1, p_cap: 4000 } }]);
    expect(calls.storage).toEqual([]);
  });

  it("refuses a POST that carries no Origin, even with Sec-Fetch-Site: same-origin", async () => {
    const { deps, calls } = setup({ tables: { items: [{ id: ITEM, file_path: `${USER}/${ITEM}.png` }], usage: [] } });
    const headers = { host: HOST, "sec-fetch-site": "same-origin", "x-tuckaway-account": USER, "content-type": "application/json" };
    const response = await handleLinks(new Request(`${SITE}/api/export/links`, { method: "POST", headers, body: JSON.stringify({ ids: [ITEM] }) }), deps);
    expect(response.status).toBe(403);
    expect(calls.tables).toEqual([]);
    expect(calls.rpc).toEqual([]);
  });

  it("lets a same-origin GET through on Sec-Fetch-Site alone, since browsers send no Origin there", async () => {
    const { deps } = setup({ tables: { items: [], usage: [] } });
    const response = await handlePlan(new Request(`${SITE}/api/export`, { headers: { host: HOST, "sec-fetch-site": "same-origin", "x-tuckaway-account": USER } }), deps);
    expect(response.status).toBe(200);
  });

  it("exports no images when the cap is 0 or the setting is wrong", async () => {
    for (const cap of [0, null]) {
      const { deps, calls } = setup({ cap, tables: { items: [{ id: ITEM, file_path: `${USER}/${ITEM}.png` }], usage: [] } });
      expect((await handleLinks(post(JSON.stringify({ ids: [ITEM] })), deps)).status).toBe(429);
      expect(calls.storage).toEqual([]);
    }
  });

  it("gives no address for a recorded path outside the caller's folder, and counts nothing for it", async () => {
    const { deps, calls } = setup({ tables: { items: [{ id: ITEM, file_path: `${OTHER}/${ITEM}.png` }], usage: [] } });
    expect(await (await handleLinks(post(JSON.stringify({ ids: [ITEM] })), deps)).json()).toEqual({ links: [], owner: USER });
    expect(calls.rpc).toEqual([]);
    expect(calls.storage).toEqual([]);
  });
});

describe("the plan endpoint", () => {
  it("answers with counts, parts and the weekly allowance, for the caller", async () => {
    const { deps } = setup({ tables: { items: [], usage: [] } });
    const response = await handlePlan(request({}), deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      asOf: "2026-12-06T12:00:00.000000Z",
      items: 0,
      images: 0,
      bytes: 0,
      missingIds: [],
      parts: [{ number: 1, bytes: 0, images: [] }],
      imageAllowance: { left: 4000, fullExportFrom: "2026-12-06", cap: 4000, today: "2026-12-06", week: [] },
      dataBudget: null,
      owner: USER,
    });
  });

  it("carries the caller's image allowance (USE-166), read with the caller's own client", async () => {
    const { deps } = setup({ tables: { items: [], usage: [] } });
    const asked: unknown[] = [];
    const budget = { usedBytes: 120_000_000, budgetBytes: 300_000_000, resetsAt: "2027-01-24T00:00:00.000Z", reached: false };
    deps.dataBudget = async (supabase) => {
      asked.push(supabase);
      return budget;
    };
    const body = await (await handlePlan(request({}), deps)).json();
    expect(body.dataBudget).toEqual(budget);
    expect(asked).toHaveLength(1);
  });

  it("still answers the plan when the allowance can't be read, with none", async () => {
    const { deps } = setup({ tables: { items: [], usage: [] } });
    deps.dataBudget = async () => {
      throw new Error("down");
    };
    const response = await handlePlan(request({}), deps);
    expect(response.status).toBe(200);
    expect((await response.json()).dataBudget).toBeNull();
  });
});

describe.each(ROUTES)("the %s endpoint and the account's request limits (USE-116)", (_name, handler, ask) => {
  it("counts every request as an export, after the token, session, origin and account checks", async () => {
    const { deps } = setup();
    const requests = recordRequests();
    deps.takeRequest = requests.take;
    await handler(request({ ...(ask as Ask), headers: { authorization: "Bearer tka_x" } }), deps);
    await handler(request({ ...(ask as Ask), headers: { "sec-fetch-site": "cross-site" } }), deps);
    await handler(request({ ...(ask as Ask), headers: { "x-tuckaway-account": "22222222-2222-4222-8222-222222222222" } }), deps);
    expect(requests.kinds).toEqual([]);
    await handler(request(ask as Ask), deps);
    expect(requests.kinds).toEqual(["export"]);
  });

  it("answers 429 slow_down with Retry-After over a limit, and reads, counts and signs nothing", async () => {
    const { deps, calls, lines } = setup();
    deps.takeRequest = recordRequests({ outcome: "slow_down", retryAfter: 51 }).take;
    const response = await handler(request(ask as Ask), deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("51");
    expect((await response.json()).error).toBe("slow_down");
    expect(calls).toEqual({ tables: [], rpc: [], storage: [] });
    expect(JSON.parse(lines.at(-1)!).outcome).toBe("slow_down");
  });
});
