import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { cookieHeader, signIn, type SessionUser } from "../db/app-session";
import { createUserWithData, deleteUser, parkQueuedJobs } from "../db/helpers";

// The warm-up (USE-172, decision 209, threat 94): a GET to either of the
// save's paths, which the add sheet and the share worker send with no cookie
// so that the function that takes the save has started by the time it
// comes. It answers 204 with nothing in it and reads nothing: no session
// work, no request count, no database call of its own, nothing written and
// nothing logged. And it is never prerendered: a reply made at build time
// would be served without starting the function at all.
// Needs `pnpm build` and the local Supabase stack.

const BASE = inject("builtApp");
const LOG = inject("builtAppLog");
const local = inject("supabase");
const sql = postgres(local.dbUrl, { max: 1, onnotice: () => {} });

const PATHS = ["/api/capture", "/api/capture/upload"] as const;

let owner: SessionUser;

beforeAll(async () => {
  const user = await createUserWithData("built-warm-up");
  await parkQueuedJobs(user);
  owner = await signIn(user, { secure: true });
}, 60_000);

afterAll(async () => {
  await deleteUser(owner);
  await sql.end();
});

/** The account's request counts, as rows. */
async function counts() {
  return (await sql`select kind, minute_start, minute_count, day, day_count from private.request_counts where user_id = ${owner.id} order by kind`).map((row) => ({ ...row }));
}

function warmUp(pathname: string, method: "GET" | "HEAD", cookie?: string): Promise<Response> {
  return fetch(new URL(pathname, BASE), { method, redirect: "manual", headers: cookie ? { cookie } : {} });
}

describe("a warm-up of the save's paths", () => {
  it.each(PATHS.flatMap((pathname) => (["GET", "HEAD"] as const).flatMap((method) => (["signed out", "with a session cookie"] as const).map((who) => [pathname, method, who] as const))))(
    "%s, %s, %s: 204, no body, no cookie set, and never kept",
    async (pathname, method, who) => {
      const reply = await warmUp(pathname, method, who === "signed out" ? undefined : cookieHeader(owner.jar));
      expect(reply.status).toBe(204);
      expect(await reply.text()).toBe("");
      expect(reply.headers.getSetCookie()).toEqual([]);
      expect(reply.headers.get("cache-control")).toBe("private, no-store");
      expect(reply.headers.get("location")).toBeNull();
    },
  );

  it("logs nothing", async () => {
    const start = statSync(LOG).size;
    for (const pathname of PATHS) await warmUp(pathname, "GET");
    // A moment for anything the server writes after its reply.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readFileSync(LOG, "utf8").slice(start)).toBe("");
  });

  it("counts nothing against the account's request limits, while a save to the same path does (the control)", async () => {
    const before = await counts();
    for (const pathname of PATHS) {
      for (let round = 0; round < 3; round += 1) expect((await warmUp(pathname, "GET", cookieHeader(owner.jar))).status).toBe(204);
    }
    expect(await counts()).toEqual(before);

    // The same session's save is counted, so the rows above are where a count would show.
    const saved = await fetch(new URL("/api/capture", BASE), {
      method: "POST",
      redirect: "manual",
      headers: { cookie: cookieHeader(owner.jar), origin: BASE, "sec-fetch-site": "same-origin", "x-tuckaway-account": owner.id, "content-type": "application/json" },
      body: JSON.stringify({ kind: "note", id: randomUUID(), note: "a made-up note", skipAi: true }),
    });
    expect(saved.status).toBe(201);
    const after = await counts();
    expect(after.find((row) => row.kind === "capture")?.day_count).toBe((before.find((row) => row.kind === "capture")?.day_count ?? 0) + 1);
  });

  it("reads nothing it is sent: a query and headers change nothing", async () => {
    for (const pathname of PATHS) {
      const reply = await fetch(new URL(`${pathname}?id=${randomUUID()}&kind=note`, BASE), {
        method: "GET",
        redirect: "manual",
        headers: { "x-tuckaway-account": owner.id, authorization: "Bearer made-up", "content-type": "application/json" },
      });
      expect(reply.status).toBe(204);
      expect(await reply.text()).toBe("");
    }
  });

  it("is not prerendered: the build keeps no reply for either path, as it does for its icons", () => {
    const manifest = JSON.parse(readFileSync(path.join(process.cwd(), ".next", "prerender-manifest.json"), "utf8")) as { routes: Record<string, unknown> };
    const routes = Object.keys(manifest.routes);
    expect(routes).toContain("/favicon.ico");
    for (const pathname of PATHS) expect(routes).not.toContain(pathname);
  });
});
