import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { RequestCountError, type RequestVerdict, type TakeRequest } from "@/lib/limits/requests";
import { recordRequests } from "@/lib/limits/requests-testing";

import { playTestLinks, type PlayTestLinks } from "./play-test";
import { handleClosePlayTestNotice, type PlayTestNoticeDeps } from "./play-test-notice";

// `POST /api/play-test-notice/close` (USE-174, threat 255): the checks in
// their order, the one write it may make, and what it logs. The database's
// side, the column's grants and another account's row, is in
// tests/db/play-test-notice.test.ts.

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const LINKS: PlayTestLinks = { optIn: "https://play.google.com/apps/testing/com.example.tuckaway", group: "https://groups.google.com/g/tuckaway-testers" };
const ADDRESS = "https://tuckaway.example/api/play-test-notice/close";
// What the app's own page sends.
const PAGE: Record<string, string> = { host: "tuckaway.example", origin: "https://tuckaway.example", "sec-fetch-site": "same-origin", "x-tuckaway-account": USER };
const without = (name: string) => Object.fromEntries(Object.entries(PAGE).filter(([key]) => key !== name));
const noOrigin = without("origin");
const noAccount = without("x-tuckaway-account");
const CLOSED = { data: { user_id: USER, play_test_notice_closed: true }, error: null };

type Write = { table: string; values?: unknown; options?: unknown; columns?: string; client: unknown };

/**
 * The handler's world, recording every call in order: who signed in, the
 * links, the count, and each write with the client it was made with.
 */
function world({
  signedIn = true,
  links = LINKS as PlayTestLinks | null,
  verdict = { outcome: "allowed" } as RequestVerdict,
  take,
  answer = CLOSED as { data: unknown; error: unknown } | Error,
  ended = false,
}: { signedIn?: boolean; links?: PlayTestLinks | null; verdict?: RequestVerdict; take?: TakeRequest; answer?: { data: unknown; error: unknown } | Error; ended?: boolean } = {}) {
  const events: string[] = [];
  const writes: Write[] = [];
  const lines: string[] = [];
  const supabase = {
    from(table: string) {
      const write: Write = { table, client: supabase };
      writes.push(write);
      events.push(`from ${table}`);
      const builder = {
        upsert: (values: unknown, options: unknown) => ((write.values = values), (write.options = options), builder),
        select: (columns: string) => ((write.columns = columns), builder),
        abortSignal: () => builder,
        single: async () => {
          events.push("answer");
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  const count = recordRequests(verdict, events);
  const deps: PlayTestNoticeDeps = {
    authenticate: async () => (events.push("authenticate"), signedIn ? { userId: USER, supabase } : null),
    takeRequest: take ?? count.take,
    links: () => (events.push("links"), links),
    log: (line) => lines.push(line),
    sessionEnded: async () => (events.push("session_ended"), ended),
  };
  return { deps, events, writes, lines, kinds: count.kinds, supabase };
}

const post = (headers: Record<string, string> = PAGE, { query = "", body }: { query?: string; body?: string } = {}) => new Request(`${ADDRESS}${query}`, { method: "POST", headers, body });

async function expectReply(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual(body);
}

const FORBIDDEN = { error: "forbidden_origin", message: "This request did not come from the app." };
const UNAUTHORIZED = { error: "unauthorized", message: "Sign in first." };
const SERVER_ERROR = { error: "server_error", message: "Closing the invitation could not be saved. Try again." };
const ONE_WRITE = [{ table: "user_settings", values: { play_test_notice_closed: true }, options: { onConflict: "user_id" }, columns: "user_id, play_test_notice_closed" }];

describe("POST /api/play-test-notice/close", () => {
  it("answers 401 with no session, and counts and writes nothing", async () => {
    const { deps, events, writes, lines } = world({ signedIn: false });
    await expectReply(await handleClosePlayTestNotice(post(), deps), 401, UNAUTHORIZED);
    expect(events).toEqual(["authenticate"]);
    expect(writes).toEqual([]);
    expect(lines).toEqual([]);
  });

  it.each([
    ["a capture token", { ...PAGE, authorization: "Bearer tuck_0000000000000000000000000000000000000000000" }],
    ["the Bearer scheme alone", { ...PAGE, authorization: "bearer" }],
    ["another site's Origin", { ...PAGE, origin: "https://elsewhere.example" }],
    ["no Origin", noOrigin],
    ["Sec-Fetch-Site: cross-site", { ...PAGE, "sec-fetch-site": "cross-site" }],
    ["Sec-Fetch-Site: same-site", { ...PAGE, "sec-fetch-site": "same-site" }],
  ])("answers 403 to %s, and counts and writes nothing", async (_what, headers) => {
    const { deps, events, writes } = world();
    await expectReply(await handleClosePlayTestNotice(post(headers), deps), 403, FORBIDDEN);
    expect(events).toEqual(["authenticate"]);
    expect(writes).toEqual([]);
  });

  it("answers 409 when the page was drawn for another account, and counts and writes nothing", async () => {
    const { deps, events, writes } = world();
    await expectReply(await handleClosePlayTestNotice(post({ ...PAGE, "x-tuckaway-account": OTHER }), deps), 409, {
      error: "account_changed",
      message: "This page was loaded for a different account. Load it again.",
    });
    expect(events).toEqual(["authenticate"]);
    expect(writes).toEqual([]);
  });

  it("answers 404 while the invitation is off, before any database call", async () => {
    const { deps, events, writes, kinds } = world({ links: null });
    await expectReply(await handleClosePlayTestNotice(post(), deps), 404, { error: "not_found", message: "There is nothing at this address." });
    expect(events).toEqual(["authenticate", "links"]);
    expect(kinds).toEqual([]);
    expect(writes).toEqual([]);
  });

  it.each([
    ["blank", {}],
    ["an opt-in link for another app", { PLAY_TEST_OPT_IN_URL: "https://play.google.com/apps/testing/com.example.other", PLAY_TEST_GROUP_URL: LINKS.group }],
    ["a group that is not a Google Group", { PLAY_TEST_OPT_IN_URL: LINKS.optIn, PLAY_TEST_GROUP_URL: "https://example.org/g/tuckaway-testers" }],
  ])("answers 404 with the deployment's settings %s, before any database call", async (_what, settings) => {
    const env = { ANDROID_APP_PACKAGE: "com.example.tuckaway", ANDROID_APP_SHA256: Array(32).fill("AB").join(":"), ...settings };
    const { deps, writes, kinds } = world();
    deps.links = () => playTestLinks(env, () => {});
    expect((await handleClosePlayTestNotice(post(), deps)).status).toBe(404);
    expect(kinds).toEqual([]);
    expect(writes).toEqual([]);
    // The same settings with both links right do write.
    deps.links = () => playTestLinks({ ...env, PLAY_TEST_OPT_IN_URL: LINKS.optIn, PLAY_TEST_GROUP_URL: LINKS.group }, () => {});
    expect((await handleClosePlayTestNotice(post(), deps)).status).toBe(200);
    expect(writes).toHaveLength(1);
  });

  it.each([
    ["the minute", 42],
    ["the day", 61_200],
  ])("answers 429 over %s's limit, with Retry-After, and writes nothing", async (_what, retryAfter) => {
    const { deps, events, writes, lines, kinds } = world({ verdict: { outcome: "slow_down", retryAfter } });
    const response = await handleClosePlayTestNotice(post(), deps);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe(String(retryAfter));
    expect(kinds).toEqual(["item"]);
    expect(events).toEqual(["authenticate", "links", "take_request"]);
    expect(writes).toEqual([]);
    expect(lines).toEqual(['{"source":"play_test","event":"close","outcome":"slow_down"}']);
  });

  it("answers as signed out when the count finds the session refused, and writes nothing", async () => {
    const { deps, writes } = world({ verdict: { outcome: "signed_out" } });
    await expectReply(await handleClosePlayTestNotice(post(), deps), 401, UNAUTHORIZED);
    expect(writes).toEqual([]);
  });

  it("answers 500 when the count can't be taken, or signed out when the session has ended, and writes nothing", async () => {
    const failing: TakeRequest = async () => {
      throw new RequestCountError();
    };
    const live = world({ take: failing });
    await expectReply(await handleClosePlayTestNotice(post(), live.deps), 500, SERVER_ERROR);
    expect(live.writes).toEqual([]);
    expect(live.lines).toEqual(['{"source":"play_test","event":"close","outcome":"server_error","code":"unknown"}']);

    const ended = world({ take: failing, ended: true });
    await expectReply(await handleClosePlayTestNotice(post(), ended.deps), 401, UNAUTHORIZED);
    expect(ended.writes).toEqual([]);
  });

  it("closes it with one write of the one column, with the session's own client, after the count, and logs nothing", async () => {
    const { deps, events, writes, lines, kinds, supabase } = world();
    await expectReply(await handleClosePlayTestNotice(post(), deps), 200, { closed: true });
    expect(writes).toEqual(ONE_WRITE.map((write) => ({ ...write, client: supabase })));
    expect(kinds).toEqual(["item"]);
    expect(events).toEqual(["authenticate", "links", "take_request", "from user_settings", "answer"]);
    expect(lines).toEqual([]);
  });

  it("is the same single write whatever else the request carries", async () => {
    const asked = [
      post({ ...PAGE, "content-type": "application/json" }, { body: JSON.stringify({ user_id: OTHER, play_test_notice_closed: false, link: "play" }) }),
      post(PAGE, { query: `?user_id=${OTHER}&play_test_notice_closed=false&link=group` }),
      post({ ...PAGE, "x-user-id": OTHER, "x-tuckaway-link": "group" }),
      post({ ...PAGE, "content-type": "text/plain" }, { body: "false" }),
      // A caller that names no page's account is served as before (see page-account.ts).
      post(noAccount),
    ];
    for (const request of asked) {
      const { deps, writes, supabase } = world();
      await expectReply(await handleClosePlayTestNotice(request, deps), 200, { closed: true });
      expect(writes).toEqual(ONE_WRITE.map((write) => ({ ...write, client: supabase })));
    }
  });

  it.each([
    ["a missing column, before the migration is pushed", { code: "42703", message: 'column "play_test_notice_closed" does not exist' }, "42703"],
    ["PostgREST's missing column", { code: "PGRST204", message: "Could not find the 'play_test_notice_closed' column of 'user_settings'" }, "PGRST204"],
    ["a refused grant", { code: "42501", message: "permission denied for table user_settings" }, "42501"],
    ["a code that is not one", { code: "a code; with a value", message: "x" }, "unknown"],
  ])("answers 500 to %s, and logs the code only", async (_what, error, code) => {
    const { deps, lines } = world({ answer: { data: null, error } });
    await expectReply(await handleClosePlayTestNotice(post(), deps), 500, SERVER_ERROR);
    expect(lines).toEqual([`{"source":"play_test","event":"close","outcome":"server_error","code":"${code}"}`]);
  });

  it("answers 500 to a write with no answer, and to a row that is not the caller's closed one", async () => {
    for (const answer of [new TypeError("fetch failed"), { data: { user_id: OTHER, play_test_notice_closed: true }, error: null }, { data: { user_id: USER, play_test_notice_closed: false }, error: null }, { data: null, error: null }]) {
      const { deps, lines } = world({ answer });
      await expectReply(await handleClosePlayTestNotice(post(), deps), 500, SERVER_ERROR);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\{"source":"play_test","event":"close","outcome":"server_error","code":"(unknown|unexpected_row)"\}$/);
    }
  });

  it("answers as signed out, logging nothing, when the database refuses the session at the write", async () => {
    for (const code of ["session_ended", "second_factor_required", "account_stopped"]) {
      const { deps, lines } = world({ answer: { data: null, error: { code, message: "x" } } });
      await expectReply(await handleClosePlayTestNotice(post(), deps), 401, UNAUTHORIZED);
      expect(lines).toEqual([]);
    }
    // Any other failure of a session that has ended since.
    const { deps } = world({ answer: { data: null, error: { code: "08006" } }, ended: true });
    await expectReply(await handleClosePlayTestNotice(post(), deps), 401, UNAUTHORIZED);
  });
});
