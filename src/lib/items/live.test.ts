import { afterEach, describe, expect, it } from "vitest";

import { SESSION_BUSY, sessionBusyResponse } from "@/lib/auth/session-busy";
import type { BudgetStatus } from "@/lib/budget/status";

import { askedRows, askStatus, finishedLine, floor, LIVE_PACE, nextAsk, resetLiveHalt, startPace, WaitingItemWatch, WaitingRowsWatch, type ItemLiveHandlers, type LiveHandlers, type PacedRow, type PaceState, type WaitingRow } from "./live";
import { toItem } from "./client";
import type { SeenRow } from "./opened";
import { MAX_TITLE_LENGTH, UNREADABLE_TITLE } from "./summary";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Midnight UTC, the start of a day. */
const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString().replace("Z", "000Z");
/** The made-up server's save time for each row the tests draw, which its status answers give. */
const serverSaves = new Map<string, number>();
/** A row from one of the list's pages: home draws it with the server's save time. */
const row = (n: number, savedAt: number, kind: WaitingRow["kind"] = "note"): WaitingRow => {
  serverSaves.set(id(n), savedAt);
  return { id: id(n), kind, createdAt: iso(savedAt) };
};
/**
 * A row saved in this visit: home draws it with the device's time of the
 * save, `deviceAt`, as the visit's `order`th save, and the server stored it
 * at `serverAt`.
 */
const savedHere = (n: number, deviceAt: number, serverAt: number, order = n): WaitingRow => {
  serverSaves.set(id(n), serverAt);
  return { id: id(n), kind: "note", createdAt: iso(deviceAt), savedHere: order };
};
/** A row as the pace sees it once a status answer has given its save time. */
const paced = (n: number, savedAt: number, createdAt = savedAt): PacedRow => ({ id: id(n), kind: "note", createdAt: iso(createdAt), savedAt });

afterEach(() => {
  resetLiveHalt();
  serverSaves.clear();
});

describe("the pace (USE-336)", () => {
  const at = (change: Partial<PaceState> = {}): PaceState => ({ ...startPace(T0), ...change });

  it("asks nothing with nothing waiting", () => {
    expect(nextAsk(at(), [])).toBeNull();
  });

  it("asks 10 s after the last answer before the server's clock is known", () => {
    expect(nextAsk(at(), [row(1, T0 - 3_600_000)])).toBe(T0 + 10_000);
  });

  it("asks 10 s after an answer while the newest row is under 10:12 old by the server's clock, then every 14 minutes", () => {
    // The server's clock runs 5 minutes behind the device's.
    const offset = -300_000;
    const server = T0 + offset;
    const answered = at({ statusAt: T0, offset });
    expect(nextAsk(answered, [paced(1, server - (10 * 60_000 + 11_999)), paced(2, server - 3_600_000)])).toBe(T0 + 10_000);
    expect(nextAsk(answered, [paced(1, server - (10 * 60_000 + 12_000))])).toBe(T0 + 14 * 60_000);
    expect(LIVE_PACE).toMatchObject({ fastMs: 10_000, youngMs: 612_000, slowMs: 840_000, mostIds: 25 });
  });

  it("ages a row by the save time a status answer gave it, never by the time home drew it with, which may be the device's", () => {
    const answered = at({ statusAt: T0, offset: 0 });
    // Drawn an hour ago by a device whose clock is behind, saved 5 s ago.
    expect(nextAsk(answered, [paced(1, T0 - 5_000, T0 - 3_600_000)])).toBe(T0 + 10_000);
    // Drawn just now by a device whose clock is ahead, saved an hour ago.
    expect(nextAsk(answered, [paced(1, T0 - 3_600_000, T0 + 900_000)])).toBe(T0 + 14 * 60_000);
  });

  it("counts a row no status answer has named yet as young, whenever home drew it as saved", () => {
    const answered = at({ statusAt: T0, offset: 0 });
    expect(nextAsk(answered, [row(1, T0 - 3_600_000), paced(2, T0 - 3_600_000)])).toBe(T0 + 10_000);
  });

  it("beside 25 old rows already named, an old row no answer has named yet is named in the next ask, which is fast, and the pace is slow once it is dated", () => {
    const answered = at({ statusAt: T0, offset: 0 });
    const named = Array.from({ length: 25 }, (_, n) => paced(n + 2, T0 - 3_600_000, T0 - 3_600_000 + n));
    const unnamed = [row(1, T0 - 7_200_000), ...named];
    expect(nextAsk(answered, unnamed)).toBe(T0 + 10_000);
    expect(askedRows(unnamed).map((one) => one.id)).toContain(id(1));
    expect(nextAsk(answered, [paced(1, T0 - 7_200_000), ...named])).toBe(T0 + 14 * 60_000);
  });

  it("asks 16, 32, 60 s, then 14 minutes after asks that failed one after another, while the pace is fast", () => {
    const rows = [row(1, T0)];
    expect([1, 2, 3, 4, 9].map((failures) => nextAsk(at({ failures }), rows)! - T0)).toEqual([16_000, 32_000, 60_000, 840_000, 840_000]);
  });

  it("after a failed ask, waits the longer of its back-off step and the pace a usable answer would set", () => {
    const old = [paced(1, T0 - 3_600_000)];
    // The slow pace: 14 minutes, whatever the step.
    expect(nextAsk(at({ statusAt: T0, offset: 0, failures: 1 }), old)! - T0).toBe(840_000);
    // Paused: the paused rules, here the pause's known end 13:30 after the answer.
    const ends = new Date(T0 + 13.5 * 60_000).toISOString();
    expect(nextAsk(at({ statusAt: T0, offset: 0, failures: 1, pause: { resumesAt: ends } }), [paced(1, T0)])! - T0).toBe(13.5 * 60_000);
    // Young and not paused: the step.
    expect(nextAsk(at({ statusAt: T0, offset: 0, failures: 2 }), [paced(1, T0)])! - T0).toBe(32_000);
  });

  it("asks at the slow pace while reading is paused, young rows or not, and once at the pause's known end or 13 minutes after the last answer, whichever is later", () => {
    const rows = [row(1, T0)];
    const ends = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
    expect(nextAsk(at({ offset: 0, pause: { resumesAt: null } }), rows)).toBe(T0 + 14 * 60_000);
    // An end 13:30 after the answer: asked at it.
    expect(nextAsk(at({ offset: 0, pause: { resumesAt: ends(13.5) } }), rows)).toBe(T0 + 13.5 * 60_000);
    // An end 5 minutes after it: at 13 minutes.
    expect(nextAsk(at({ offset: 0, pause: { resumesAt: ends(5) } }), rows)).toBe(T0 + 13 * 60_000);
    // On the device's clock: the server's runs a minute ahead.
    expect(nextAsk(at({ offset: 60_000, pause: { resumesAt: ends(14.5) } }), rows)).toBe(T0 + 13.5 * 60_000);
    // Once: after that ask, the slow pace again.
    expect(nextAsk(at({ offset: 0, pause: { resumesAt: ends(13.5) }, resumeAsked: ends(13.5) }), rows)).toBe(T0 + 14 * 60_000);
    // A pause that ends after the slow pace's ask keeps that one.
    expect(nextAsk(at({ offset: 0, pause: { resumesAt: ends(20) } }), rows)).toBe(T0 + 14 * 60_000);
    expect(LIVE_PACE.pausedGapMs).toBe(13 * 60_000);
  });

  it("keeps the fast pace for 10:12 after a press sent an old item back to be read, by the device's clock, and not while paused (USE-172's PR (b))", () => {
    const old = [paced(1, T0 - 86_400_000)];
    // The server's clock runs 15 minutes behind: the press's span is the device's alone.
    const answered = (pressedAt: number | null, change: Partial<PaceState> = {}) => at({ statusAt: T0, offset: -900_000, pressedAt, ...change });
    expect(nextAsk(answered(null), old)).toBe(T0 + 840_000);
    expect(nextAsk(answered(T0 - 611_999), old)).toBe(T0 + 10_000);
    expect(nextAsk(answered(T0 - 612_000), old)).toBe(T0 + 840_000);
    expect(nextAsk(answered(T0 - 1000, { pause: { resumesAt: null } }), old)).toBe(T0 + 840_000);
    expect(startPace(T0).pressedAt).toBeNull();
  });

  it("never asks sooner than 10 s after the last status answer, nor before a refusal's wait", () => {
    // A page answered 5 s before the last status answer: the pace's 10 s from the page would be sooner.
    expect(nextAsk(at({ offset: 0, answeredAt: T0 - 5000, statusAt: T0 }), [row(1, T0)])).toBe(T0 + 10_000);
    expect(nextAsk(at({ statusAt: T0, notBefore: T0 + 45_000 }), [row(1, T0)])).toBe(T0 + 45_000);
    expect(floor(at({ statusAt: T0 }))).toBe(T0 + 10_000);
    expect(floor(at())).toBe(-Infinity);
  });

  it("before any answer has named them, names the newest 25 rows by the time home drew them with, then id", () => {
    const rows = Array.from({ length: 30 }, (_, n) => row(n + 1, T0 + Math.floor(n / 2) * 1000));
    const asked = askedRows(rows);
    expect(asked).toHaveLength(25);
    expect(asked.slice(0, 3).map((one) => one.id)).toEqual([id(30), id(29), id(28)]);
    expect(asked.map((one) => one.id)).not.toContain(id(1));
    expect(asked.map((one) => one.id)).not.toContain(id(5));
  });

  it("names the newest 25 by the save times the answers gave, never by the times home drew them with, which may be the device's", () => {
    // Drawn in the opposite order to the server's: row 30 drawn newest, saved first.
    const rows = Array.from({ length: 30 }, (_, n) => paced(n + 1, T0 - n * 1000, T0 + n * 1000));
    const asked = askedRows(rows);
    expect(asked.map((one) => one.id)).toEqual(Array.from({ length: 25 }, (_, n) => id(n + 1)));
  });

  it("names first a row no answer has named yet, such as one just saved on a device whose clock is behind", () => {
    const named = Array.from({ length: 30 }, (_, n) => paced(n + 1, T0 - n * 1000));
    // Saved after every one of them, drawn 15 minutes before them by the device's clock.
    const asked = askedRows([...named, savedHere(31, T0 - 900_000, T0 + 1000)]);
    expect(asked).toHaveLength(25);
    expect(asked[0].id).toBe(id(31));
    expect(asked.slice(1).map((one) => one.id)).toEqual(Array.from({ length: 24 }, (_, n) => id(n + 1)));
  });

  // Before home's first answer every row is unnamed: those the page drew
  // carry the server's time, and a row saved here only the device's.
  const fromPage = (count: number, newest: number) => Array.from({ length: count }, (_, n) => row(n + 1, newest - n * 1000));
  const ids = (rows: readonly WaitingRow[]) => rows.map((one) => one.id);

  it.each([
    ["15 minutes slow", -900_000],
    ["in step", 0],
    ["15 minutes fast", 900_000],
  ])("before any answer, with the device %s, names first the row saved here, then the 24 newest the page drew by the server's time", (_, shift) => {
    // The page's rows were saved a minute to 90 s before this save, by the server's clock.
    const page = fromPage(30, T0 - 60_000);
    const asked = askedRows([...page, savedHere(99, T0 + shift, T0)]);
    expect(asked[0].id).toBe(id(99));
    expect(ids(asked.slice(1))).toEqual(ids(page.slice(0, 24)));
  });

  it("names a save made before any answer in the first ask, and a save made after the first answer in the next", () => {
    const page = fromPage(30, T0 - 60_000);
    // Made on a device 15 minutes slow, before any answer.
    const first = savedHere(98, T0 - 900_000, T0, 1);
    const asked = askedRows([...page, first]);
    expect(ids(asked)).toContain(id(98));
    // The answer named those 25 and gave their save times; then another save, as slow.
    const named = new Set(ids(asked));
    const afterAnswer = [...page, first].map((one) => (named.has(one.id) ? { ...one, savedAt: serverSaves.get(one.id)! } : one));
    const second = savedHere(99, T0 - 900_000 + 30_000, T0 + 30_000, 2);
    expect(askedRows([...afterAnswer, second])[0].id).toBe(id(99));
  });

  it("orders the rows saved here by the order this visit saved them, newest first, even when the device's clock went back between them", () => {
    // The second save is dated an hour before the first: the clock was put
    // back. Its id is the lower, so neither the time nor the id gives this order.
    const asked = askedRows([savedHere(2, T0, T0, 1), savedHere(1, T0 - 3_600_000, T0 + 5_000, 2)]);
    expect(ids(asked)).toEqual([id(1), id(2)]);
  });

  it("names three rows saved here newest save first, before every row from a page", () => {
    const page = fromPage(5, T0 + 3_600_000);
    // Neither their ids nor the device's times are in the order of the saves.
    const here = [savedHere(12, T0 + 1000, T0, 1), savedHere(13, T0 + 2000, T0 + 1, 2), savedHere(11, T0, T0 + 2, 3)];
    expect(ids(askedRows([...page, ...here])).slice(0, 4)).toEqual([id(11), id(13), id(12), id(1)]);
  });

  it("after Show more, names the row saved here first, then the older rows no answer has named, then the named ones", () => {
    const named = Array.from({ length: 30 }, (_, n) => paced(n + 1, T0 - n * 1000));
    // A page further down: older rows, unnamed, dated by the server.
    const more = Array.from({ length: 30 }, (_, n) => row(n + 31, T0 - 3_600_000 - n * 1000));
    const asked = askedRows([...named, ...more, savedHere(99, T0 - 900_000, T0 + 1000)]);
    expect(asked[0].id).toBe(id(99));
    expect(ids(asked.slice(1))).toEqual(ids(more.slice(0, 24)));
  });
});

describe("what a screen reader hears (USE-336, des207's spec, section 8)", () => {
  it.each([
    [[{ kind: "link", status: "ready" }], "A page you saved is ready."],
    [[{ kind: "image", status: "ready" }], "An image you saved is ready."],
    [[{ kind: "note", status: "ready" }], "A note you saved is ready."],
    [[{ kind: "link", status: "failed" }], "A page you saved couldn't be read."],
    [[{ kind: "image", status: "failed" }], "An image you saved couldn't be read."],
    [[{ kind: "note", status: "failed" }], "A note you saved couldn't be read."],
    [[{ kind: "link", status: "ready" }, { kind: "note", status: "ready" }, { kind: "image", status: "ready" }], "3 items you saved are ready."],
    [[{ kind: "link", status: "failed" }, { kind: "link", status: "failed" }], "2 items you saved couldn't be read."],
    [[{ kind: "link", status: "ready" }, { kind: "note", status: "ready" }, { kind: "image", status: "failed" }], "2 items you saved are ready, and 1 couldn't be read."],
    [[{ kind: "link", status: "ready" }, { kind: "note", status: "failed" }, { kind: "image", status: "failed" }], "1 item you saved is ready, and 2 couldn't be read."],
  ] as const)("says %j as %s", (rows, line) => {
    expect(finishedLine(rows)).toBe(line);
  });

  it("says nothing for nothing", () => {
    expect(finishedLine([])).toBeNull();
  });
});

const PAUSED: BudgetStatus = { spentUsd: 0.3, ceilingUsd: 0.3, paused: "user", resumesAt: "2026-12-26T00:00:00.000Z" };
const READY: SeenRow = { status: "ready", title: "A made-up title", titleFrom: "title", site: null, notAnalyzed: false, unreadable: false, heading: "A made-up title" };
const SAVED = "2026-12-25T00:00:01.000000Z";

describe("askStatus (USE-336)", () => {
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => async () => Response.json(body, { status, headers });
  const ok = (body: Record<string, unknown>) => reply(200, { items: [], now: "2026-12-25T00:00:10.000Z", owner: OWNER, ...body });

  it("asks for the ids, naming the page's account, and reads the states, the server's time and the ceiling", async () => {
    const asked: { input: string; init: RequestInit }[] = [];
    const items = [
      { id: id(1), status: "ready", savedAt: SAVED, row: READY },
      { id: id(2), status: "pending", savedAt: SAVED },
    ];
    const answer = await askStatus(async (input, init) => (asked.push({ input, init }), Response.json({ items, now: "2026-12-25T00:00:10.000Z", budget: PAUSED, owner: OWNER })), [id(1), id(2)], OWNER);
    expect(asked[0].input).toBe(`/api/items/status?id=${id(1)}&id=${id(2)}`);
    expect(asked[0].init.headers).toEqual({ accept: "application/json", "x-tuckaway-account": OWNER });
    expect(asked[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(answer).toEqual({ items, now: Date.parse("2026-12-25T00:00:10.000Z"), budget: PAUSED });
  });

  it("leaves the ceiling out when the answer has none, and keeps one that couldn't be read as null", async () => {
    expect(await askStatus(ok({}), [id(1)], OWNER)).toEqual({ items: [], now: Date.parse("2026-12-25T00:00:10.000Z") });
    expect(await askStatus(ok({ budget: null }), [id(1)], OWNER)).toMatchObject({ budget: null });
    expect(await askStatus(ok({ budget: { paused: "nonsense" } }), [id(1)], OWNER)).toMatchObject({ budget: null });
  });

  it.each([
    ["401", reply(401, { error: "unauthorized" }), "signed_out"],
    ["403", reply(403, { error: "forbidden_origin" }), "forbidden"],
    ["409 account_changed", reply(409, { error: "account_changed" }), "account_changed"],
    ["another 409", reply(409, { error: "conflict" }), "failed"],
    ["503 not_ready", reply(503, { error: "not_ready" }), "not_ready"],
    ["another 503", reply(503, {}), "failed"],
    ["500", reply(500, { error: "server_error" }), "failed"],
    ["an answer for another account", ok({ owner: OTHER, items: [{ id: id(1), status: "ready", savedAt: SAVED, row: READY }] }), "account_changed"],
    ["a row that wasn't asked about", ok({ items: [{ id: id(9), status: "ready", savedAt: SAVED, row: READY }] }), "failed"],
    ["a row twice", ok({ items: [1, 2].map(() => ({ id: id(1), status: "ready", savedAt: SAVED, row: READY })) }), "failed"],
    ["a state it doesn't know", ok({ items: [{ id: id(1), status: "uploading", savedAt: SAVED }] }), "failed"],
    ["a save time that isn't one", ok({ items: [{ id: id(1), status: "pending", savedAt: "today" }] }), "failed"],
    ["a finished row without its row", ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED }] }), "failed"],
    ["a waiting row with a row", ok({ items: [{ id: id(1), status: "pending", savedAt: SAVED, row: { ...READY, status: "pending" } }] }), "failed"],
    ["a row whose state isn't its entry's", ok({ items: [{ id: id(1), status: "failed", savedAt: SAVED, row: READY }] }), "failed"],
    ["an entry with more than its fields", ok({ items: [{ id: id(1), status: "pending", savedAt: SAVED, note: "made-up" }] }), "failed"],
    ["a row with more than a row's fields", ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, thumbUrl: "/api/items/x/image" } }] }), "failed"],
    ["a row whose title isn't text", ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, title: { html: "<b>" } } }] }), "failed"],
    ["a row without its heading", ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, heading: undefined } }] }), "failed"],
    ["a row whose heading is past a title's length", ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, heading: "x".repeat(MAX_TITLE_LENGTH + 1) } }] }), "failed"],
    ["a row whose heading is only spaces", ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, heading: "   " } }] }), "failed"],
    ["no server time", ok({ now: undefined }), "failed"],
    ["no list", ok({ items: "none" }), "failed"],
    ["a body that isn't JSON", async () => new Response("<html>", { status: 200 }), "failed"],
    [
      "no connection",
      async () => {
        throw new TypeError("Failed to fetch");
      },
      "failed",
    ],
  ])("reads %s", async (_what, fetcher, expected) => {
    expect(await askStatus(fetcher, [id(1)], OWNER)).toEqual(expected);
  });

  it("keeps a heading of none, and keeps nothing of a row that can't be shown but the fixed words (USE-313's heading)", async () => {
    const none = await askStatus(ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, heading: null } }] }), [id(1)], OWNER);
    expect(none).toMatchObject({ items: [{ row: { heading: null } }] });
    const unreadable = { ...READY, title: "made-up words it must not keep", site: "example.com", unreadable: true, heading: "made-up words it must not keep" };
    const answer = await askStatus(ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: unreadable }] }), [id(1)], OWNER);
    expect(answer).toMatchObject({ items: [{ row: { title: "", site: null, unreadable: true, heading: UNREADABLE_TITLE } }] });
  });

  it("keeps a finished link's site whatever its length, as the list's own rows do, with a title or without", async () => {
    // Seven 60-character labels and example.com: 438 characters, which an address may have.
    const site = `${Array.from({ length: 7 }, (_, n) => String(n).repeat(60)).join(".")}.example.com`;
    expect(site).toHaveLength(438);
    const titled = { ...READY, site };
    const untitled = { ...READY, title: `${site.slice(0, MAX_TITLE_LENGTH)}…`, titleFrom: "link", site, heading: null };
    for (const row of [titled, untitled]) {
      const answer = await askStatus(ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row }] }), [id(1)], OWNER);
      expect(answer).toMatchObject({ items: [{ row: { site } }] });
      expect(toItem({ ...row, id: id(1), kind: "link", createdAt: SAVED })).toMatchObject({ site });
    }
    expect(await askStatus(ok({ items: [{ id: id(1), status: "ready", savedAt: SAVED, row: { ...READY, site: 438 } }] }), [id(1)], OWNER)).toBe("failed");
  });

  it("reads a refusal over the limit with its wait, for the minute or the day", async () => {
    expect(await askStatus(reply(429, { error: "slow_down", retryAfter: 9 }, { "retry-after": "9" }), [id(1)], OWNER, () => T0)).toMatchObject({ slowDown: { retryAfter: 9, forTheDay: false } });
    expect(await askStatus(reply(429, { error: "slow_down", retryAfter: 7200 }, { "retry-after": "7200" }), [id(1)], OWNER, () => T0)).toMatchObject({ slowDown: { forTheDay: true } });
  });

  it("reads the proxy's busy answer with its wait, a minute when it gives none, and no other 503 as busy (USE-347)", async () => {
    expect(await askStatus(async () => sessionBusyResponse(), [id(1)], OWNER)).toEqual({ busy: { retryAfter: 60 } });
    expect(await askStatus(reply(503, { error: SESSION_BUSY }, { "retry-after": "45" }), [id(1)], OWNER)).toEqual({ busy: { retryAfter: 45 } });
    expect(await askStatus(reply(503, { error: SESSION_BUSY }), [id(1)], OWNER)).toEqual({ busy: { retryAfter: 60 } });
    expect(await askStatus(reply(503, { error: "server_error" }, { "retry-after": "60" }), [id(1)], OWNER)).toBe("failed");
    expect(await askStatus(async () => new Response("<html>", { status: 503, headers: { "retry-after": "60" } }), [id(1)], OWNER)).toBe("failed");
  });
});

// --- The loop, on a made-up clock --------------------------------------------

/** The server's answer, or "offline": no answer reaches the page. */
type Answer = (ids: string[], at: number) => { status: number; body: unknown; headers?: Record<string, string> } | "offline";

/** An answer where each of `finished` is ready, and every other row still waits, each with the server's save time for it. */
const answering =
  (finished: (one: string) => boolean = () => false, extra: Record<string, unknown> = {}): Answer =>
  (ids, at) => ({
    status: 200,
    body: { items: ids.map((one) => ({ id: one, savedAt: iso(serverSaves.get(one) ?? T0), ...(finished(one) ? { status: "ready", row: READY } : { status: "pending" }) })), now: new Date(at).toISOString(), owner: OWNER, ...extra },
  });

/**
 * A made-up world for one watch: a clock and timers of its own, a network
 * that takes `up` to reach the server and `down` to come back, and a server
 * that answers status asks with `answer`. Any other request is recorded, and
 * there should be none.
 */
function world(options: { answer?: Answer; up?: () => number; down?: () => number; offset?: number } = {}) {
  let now = T0;
  let visible = true;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  /** When each status ask reached the server, and what it named. */
  const arrivals: { at: number; ids: string[] }[] = [];
  const others: string[] = [];
  const later = (ms: number) => new Promise<void>((resolve) => void timers.set(next++, { at: now + ms, run: resolve }));
  const offset = options.offset ?? 0;
  const answer: Answer = options.answer ?? ((ids, at) => answering()(ids, at + offset));
  const fetcher = async (input: string) => {
    await later(options.up?.() ?? 0);
    const at = now;
    const url = new URL(input, "https://tuckaway.example");
    if (url.pathname !== "/api/items/status") {
      others.push(url.pathname);
      return Response.json({}, { status: 500 });
    }
    const ids = url.searchParams.getAll("id");
    arrivals.push({ at, ids });
    const reply = answer(ids, at);
    await later(options.down?.() ?? 0);
    if (reply === "offline") throw new TypeError("Failed to fetch");
    return Response.json(reply.body, { status: reply.status, headers: reply.headers });
  };
  const heard = { finished: [] as string[][], budgets: [] as BudgetStatus[], changed: 0, signedOut: 0, settled: 0 };
  const handlers: LiveHandlers = {
    onFinished: (rows) => heard.finished.push(rows.map((one) => `${one.id.slice(-2)}:${one.kind}:${one.status}`)),
    onBudget: (budget) => heard.budgets.push(budget),
    onAccountChanged: () => (heard.changed += 1),
    onSignedOut: () => (heard.signedOut += 1),
  };
  const deps = {
    fetcher,
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const timer = next++;
      timers.set(timer, { at: now + ms, run });
      return timer;
    },
    clearTimer: (timer: unknown) => void timers.delete(timer as number),
    visible: () => visible,
  };
  const make = () => {
    const watch = new WaitingRowsWatch(OWNER, deps);
    watch.handle(handlers);
    return watch;
  };
  const itemHandlers: ItemLiveHandlers = {
    onSettled: () => (heard.settled += 1),
    onBudget: handlers.onBudget,
    onAccountChanged: handlers.onAccountChanged,
    onSignedOut: handlers.onSignedOut,
  };
  /** The item page's watch for row `n`, saved at `savedAt` by the server's clock, on a page the server read at `serverNow` (USE-172's PR (b)). */
  const makeItem = (n: number, savedAt: number, serverNow: number | null = now + offset) => {
    serverSaves.set(id(n), savedAt);
    const watch = new WaitingItemWatch(OWNER, { id: id(n), kind: "note", createdAt: iso(savedAt) }, serverNow, deps);
    watch.handle(itemHandlers);
    return watch;
  };
  /** Lets every answer on its way take its next steps. */
  const settle = async () => {
    for (let n = 0; n < 6; n++) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Runs the clock to `until`, timer by timer. */
  const run = async (until: number) => {
    await settle();
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].run();
      await settle();
    }
    now = until;
  };
  return {
    make,
    makeItem,
    run,
    arrivals,
    others,
    heard,
    get now() {
      return now;
    },
    setVisible(value: boolean) {
      visible = value;
    },
  };
}

/** A made-up random number source that gives the same numbers for the same seed. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The most arrivals any `span` ms holds. */
function busiest(times: readonly number[], span = 60_000): number {
  let most = 0;
  for (let start = 0; start < times.length; start++) {
    let end = start;
    while (end < times.length && times[end] < times[start] + span) end++;
    most = Math.max(most, end - start);
  }
  return most;
}

describe("the loop (USE-336)", () => {
  it("asks nothing while nothing waits, then 10 s after a save's answer", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([]);
    await w.run(T0 + 600_000);
    expect(w.arrivals).toEqual([]);
    watch.setRows([row(1, T0 + 600_000)]);
    await w.run(T0 + 609_999);
    expect(w.arrivals).toEqual([]);
    await w.run(T0 + 610_000);
    expect(w.arrivals).toEqual([{ at: T0 + 610_000, ids: [id(1)] }]);
  });

  it("hands home every row an answer finished, with its kind and its row, and makes no other request", async () => {
    const finished = new Set([1, 2, 3, 4].map(id));
    const w = world({ answer: answering((one) => finished.has(one)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0 - 1, "link"), row(2, T0 - 2, "image"), row(3, T0 - 3), row(4, T0 - 4), row(5, T0 - 5)]);
    await w.run(T0 + 10_000);
    expect(w.heard.finished).toEqual([["01:link:ready", "02:image:ready", "03:note:ready", "04:note:ready"]]);
    expect(w.others).toEqual([]);
    // Home draws them finished: only the one still waiting is asked about.
    watch.setRows([row(5, T0 - 5)]);
    await w.run(T0 + 20_000);
    expect(w.arrivals.map((one) => one.ids)).toEqual([[1, 2, 3, 4, 5].map(id), [id(5)]]);
    expect(w.heard.finished).toHaveLength(1);
  });

  it("asks nothing while the tab is hidden; shown again, at once once 10 s have passed since the last answer, or at that moment", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 10_000);
    expect(w.arrivals).toHaveLength(1);
    w.setVisible(false);
    watch.visibilityChanged();
    await w.run(T0 + 3_600_000);
    expect(w.arrivals).toHaveLength(1);
    w.setVisible(true);
    watch.visibilityChanged();
    await w.run(T0 + 3_600_000);
    expect(w.arrivals.map((one) => one.at)).toEqual([T0 + 10_000, T0 + 3_600_000]);
    // Hidden and shown 3 s after that answer: at its 10 s.
    w.setVisible(false);
    watch.visibilityChanged();
    await w.run(T0 + 3_603_000);
    w.setVisible(true);
    watch.visibilityChanged();
    await w.run(T0 + 3_620_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 3_600_000, 3_610_000]);
  });

  it("shown again in a tab while reading is paused, asks once at once, then keeps the slow pace", async () => {
    const w = world({ answer: answering(() => false, { budget: PAUSED }) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 10_000);
    await w.run(T0 + 70_000);
    w.setVisible(false);
    watch.visibilityChanged();
    w.setVisible(true);
    watch.visibilityChanged();
    await w.run(T0 + 70_000 + 840_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 70_000, 70_000 + 840_000]);
  });

  it("shown again in a tab soon after a save's answer, asks 10 s after it, as the pace would", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 2_000);
    w.setVisible(false);
    watch.visibilityChanged();
    await w.run(T0 + 4_000);
    w.setVisible(true);
    watch.visibilityChanged();
    await w.run(T0 + 10_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000]);
  });

  it("asks nothing while the router hides home, waits for home's own first-page read when it is shown again, then asks at once about only the rows it didn't cover", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0), row(2, T0 - 1000), row(3, T0 - 2000)]);
    await w.run(T0 + 10_000);
    watch.hide();
    await w.run(T0 + 3_600_000);
    expect(w.arrivals).toHaveLength(1);
    // Shown again: the first-page read starts first, then home is shown.
    watch.readStarted();
    watch.show();
    await w.run(T0 + 3_700_000);
    expect(w.arrivals).toHaveLength(1);
    watch.pageRead(new Set([id(1), id(2)]));
    await w.run(T0 + 3_700_000);
    expect(w.arrivals.at(-1)).toEqual({ at: T0 + 3_700_000, ids: [id(3)] });
    // Then the pace names them all again: an hour old, at the slow one.
    await w.run(T0 + 3_700_000 + 839_999);
    expect(w.arrivals).toHaveLength(2);
    await w.run(T0 + 3_700_000 + 840_000);
    expect(w.arrivals.at(-1)).toEqual({ at: T0 + 3_700_000 + 840_000, ids: [id(1), id(2), id(3)] });
  });

  it("after a first-page read that didn't cover a row saved just before it ended, asks 10 s after that save's answer", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 10_000);
    watch.hide();
    await w.run(T0 + 60_000);
    watch.readStarted();
    watch.show();
    await w.run(T0 + 61_000);
    watch.setRows([row(2, T0 + 61_000), row(1, T0)]);
    await w.run(T0 + 62_000);
    watch.pageRead(new Set([id(1)]));
    await w.run(T0 + 70_999);
    expect(w.arrivals).toHaveLength(1);
    await w.run(T0 + 71_000);
    expect(w.arrivals.at(-1)).toEqual({ at: T0 + 71_000, ids: [id(2)] });
  });

  it("after a first-page read that failed, asks about every waiting row at once", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0), row(2, T0 - 1000)]);
    await w.run(T0 + 10_000);
    watch.hide();
    await w.run(T0 + 60_000);
    watch.readStarted();
    watch.show();
    watch.pageRead(null);
    await w.run(T0 + 60_000);
    expect(w.arrivals.at(-1)).toEqual({ at: T0 + 60_000, ids: [id(1), id(2)] });
  });

  it("starts the pace again from a first-page read that covered every waiting row, and from a \"Show more\" page", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 10_000);
    watch.hide();
    await w.run(T0 + 60_000);
    watch.readStarted();
    watch.show();
    await w.run(T0 + 61_000);
    watch.pageRead(new Set([id(1)]));
    await w.run(T0 + 70_999);
    expect(w.arrivals).toHaveLength(1);
    await w.run(T0 + 71_000);
    expect(w.arrivals).toHaveLength(2);
    await w.run(T0 + 75_000);
    watch.answered();
    await w.run(T0 + 84_999);
    expect(w.arrivals).toHaveLength(2);
    await w.run(T0 + 85_000);
    expect(w.arrivals).toHaveLength(3);
  });

  it("stops asking about an id the answer left out: deleted, or not this account's", async () => {
    const w = world({ answer: (ids, at) => answering()(ids.filter((one) => one !== id(2)), at) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0), row(2, T0 - 1)]);
    await w.run(T0 + 20_000);
    expect(w.arrivals.map((one) => one.ids)).toEqual([[id(1), id(2)], [id(1)]]);
    // Still drawn waiting, it is still not asked about.
    watch.setRows([row(1, T0), row(2, T0 - 1)]);
    await w.run(T0 + 30_000);
    expect(w.arrivals.at(-1)!.ids).toEqual([id(1)]);
  });

  it("on 401, stops and has the session checked at once", async () => {
    const w = world({ answer: () => ({ status: 401, body: { error: "unauthorized" } }) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 3_600_000);
    expect(w.arrivals).toHaveLength(1);
    expect(w.heard.signedOut).toBe(1);
  });

  it.each([
    ["409 account_changed", () => ({ status: 409, body: { error: "account_changed" } })],
    ["an answer for another account", (ids: string[], at: number) => ({ status: 200, body: { items: ids.map((one) => ({ id: one, status: "ready", savedAt: iso(T0), row: READY })), now: new Date(at).toISOString(), owner: OTHER } })],
  ])("on %s, takes the page down, draws nothing and asks no more", async (_what, answer) => {
    const w = world({ answer });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 3_600_000);
    expect(w.arrivals).toHaveLength(1);
    expect(w.heard).toMatchObject({ changed: 1, finished: [] });
  });

  it.each([
    ["403", () => ({ status: 403, body: { error: "forbidden_origin" } })],
    ["503 not_ready", () => ({ status: 503, body: { error: "not_ready" } })],
  ])("on %s, stops for the rest of the visit, a home made again included", async (_what, answer) => {
    const w = world({ answer });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 86_400_000);
    expect(w.arrivals).toHaveLength(1);
    const again = w.make();
    again.show();
    again.setRows([row(1, T0)]);
    again.visibilityChanged();
    await w.run(T0 + 2 * 86_400_000);
    expect(w.arrivals).toHaveLength(1);
  });

  it.each([
    ["the minute", 45],
    ["the day", 7200],
  ])("on 429 for %s, waits for Retry-After, then keeps the pace, a tab shown again included", async (_what, wait) => {
    let refused = true;
    const w = world({
      answer: (ids, at) => {
        if (!refused) return answering()(ids, at);
        refused = false;
        return { status: 429, body: { error: "slow_down", retryAfter: wait }, headers: { "retry-after": String(wait) } };
      },
    });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 20_000);
    w.setVisible(false);
    watch.visibilityChanged();
    w.setVisible(true);
    watch.visibilityChanged();
    // After the minute's wait the row is still young; after the day's, the slow pace.
    const after = 10_000 + wait * 1000 + (wait < 600 ? 10_000 : 840_000);
    await w.run(T0 + after);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 10_000 + wait * 1000, after]);
  });

  it("after asks that fail, waits 16, then 32, then 60 s, and keeps the pace after the next answer", async () => {
    let failures = 3;
    const w = world({ answer: (ids, at) => (failures-- > 0 ? { status: 500, body: { error: "server_error" } } : answering()(ids, at)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 130_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 26_000, 58_000, 118_000, 128_000]);
  });

  it("after an ask that failed, asks at once when the connection comes back, keeping 10 s from the last answer", async () => {
    let failing = true;
    const w = world({ answer: (ids, at) => (failing ? { status: 500, body: {} } : answering()(ids, at)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 10_000);
    failing = false;
    await w.run(T0 + 13_000);
    watch.online();
    await w.run(T0 + 20_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 20_000]);
    // With nothing failed, the connection coming back changes nothing.
    watch.online();
    await w.run(T0 + 29_999);
    expect(w.arrivals).toHaveLength(2);
  });

  it("brings only one ask forward for the connection's return in a run of failures", async () => {
    const w = world({ answer: () => "offline" });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 12_000);
    watch.online();
    await w.run(T0 + 25_000);
    watch.online();
    await w.run(T0 + 60_000);
    // 10 s; at its floor, 10 s after the failure; then the second failure's 32 s, not the second return.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 20_000, 52_000]);
  });

  it("gives a second run of failures its own ask for the connection's return, after a usable answer ended the first", async () => {
    let n = 0;
    // A failure, the ask the return brings, usable; then a failure again.
    const w = world({ answer: (ids, at) => (n++ === 1 ? answering()(ids, at) : "offline") });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 12_000);
    watch.online();
    await w.run(T0 + 32_000);
    watch.online();
    await w.run(T0 + 45_000);
    // 0:10 failed; 0:20 at its floor, usable; 0:30 failed; 0:40 at its floor, not the step's 0:46.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 20_000, 30_000, 40_000]);
  });

  it("gives a second run of failures its own ask for the connection's return, after a Show more answer ended the first", async () => {
    const w = world({ answer: () => "offline" });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 12_000);
    watch.online();
    await w.run(T0 + 25_000);
    // "Show more" brought the rows' states: the run of failures is over.
    watch.answered();
    await w.run(T0 + 37_000);
    watch.online();
    await w.run(T0 + 50_000);
    // 0:10 and 0:20 failed; 0:35, 10 s after Show more, failed; 0:45 at its floor, not the step's 0:51.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 20_000, 35_000, 45_000]);
  });

  it("brings no ask forward for the connection's return while the pace is slow", async () => {
    let failing = false;
    const w = world({ answer: (ids, at) => (failing ? { status: 500, body: {} } : answering()(ids, at)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0 - 3_600_000)]);
    await w.run(T0 + 10_000);
    failing = true;
    await w.run(T0 + 860_000);
    watch.online();
    await w.run(T0 + 2_000_000);
    // A usable answer at 0:10, a failure at 14:10, and the next 14 minutes after it.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 850_000, 1_690_000]);
  });

  it("after a refusal for the day, asks at the next UTC day, though its back-off step has long passed", async () => {
    let n = 0;
    // A failure, then a refusal until midnight, then usable answers.
    const w = world({ answer: (ids, at) => (n++ === 0 ? { status: 500, body: {} } : n === 2 ? refusal((T0 + DAY - at) / 1000) : answering()(ids, at)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + DAY + 1000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 26_000, DAY]);
  });

  it("after a refusal for the minute, waits at least its Retry-After, past its back-off step", async () => {
    let n = 0;
    const w = world({ answer: () => (n++ === 0 ? "offline" : refusal(45)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 75_000);
    // Refused at 0:26 for 45 s: 1:11, past the second step's 0:58.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 26_000, 71_000]);
  });

  it("after a refusal, the connection's return brings no second ask forward in the same run", async () => {
    let n = 0;
    const w = world({ answer: () => (n++ === 0 ? "offline" : refusal(1)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 12_000);
    watch.online();
    await w.run(T0 + 25_000);
    watch.online();
    await w.run(T0 + 60_000);
    // Brought forward to 0:20 and refused; then the second step's 32 s, not the second return.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 20_000, 52_000]);
  });

  it("keeps a run of failures going through refusals over the limit, so they can't keep the back-off short", async () => {
    let n = 0;
    const w = world({ answer: () => (n++ % 2 === 0 ? { status: 500, body: {} } : { status: 429, body: { error: "slow_down", retryAfter: 1 }, headers: { "retry-after": "1" } }) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 2_000_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 26_000, 58_000, 118_000, 958_000, 1_798_000]);
  });

  it.each([
    ["the proxy's minute", 60],
    ["another wait", 45],
  ])("after a busy answer, waits as long as it asks, %s, and after a plain 503 that follows, its back-off step (USE-347)", async (_what, wait) => {
    let n = 0;
    const w = world({ answer: (ids, at) => [busy(wait), PLAIN_503][n++] ?? answering()(ids, at) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    const after = 10_000 + wait * 1000;
    await w.run(T0 + after + 42_000);
    // Past the first step's 16 s; then the second step's 32 s, for the second failure in the run; then the pace.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, after, after + 32_000, after + 42_000]);
    expect(w.heard).toEqual({ finished: [], budgets: [], changed: 0, signedOut: 0, settled: 0 });
  });

  it("keeps the back-off's steps for a plain 503, whatever wait it names (USE-347)", async () => {
    const w = world({ answer: () => ({ ...PLAIN_503, headers: { "retry-after": "60" } }) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 118_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 26_000, 58_000, 118_000]);
  });

  it("while busy, asks no sooner for the tab shown again, home shown again or the connection's return than the answer asked (USE-347)", async () => {
    let n = 0;
    const w = world({ answer: (ids, at) => (n++ === 0 ? busy(60) : answering()(ids, at)) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 25_000);
    w.setVisible(false);
    watch.visibilityChanged();
    w.setVisible(true);
    watch.visibilityChanged();
    await w.run(T0 + 35_000);
    watch.hide();
    watch.show();
    await w.run(T0 + 45_000);
    watch.online();
    await w.run(T0 + 70_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 70_000]);
  });

  // Line 4: the last busy answer can come just before the spell ends, and the
  // next ask is at most 14 minutes after it.
  it.each([1, 5, 9, 30, 31, 61, 180])("turns a row that finished in a busy spell of %i minutes within 15 minutes of its end, and at once for the tab shown again after it (USE-347)", async (minutes) => {
    const back = T0 + minutes * 60_000;
    const answer: Answer = (ids, at) => (at < back ? busy(60) : answering(() => true)(ids, at));
    const left = world({ answer });
    const watch = left.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await left.run(back - 1);
    expect(left.heard.finished).toEqual([]);
    await left.run(back + 15 * 60_000);
    expect(left.heard.finished).toEqual([["01:note:ready"]]);
    resetLiveHalt();

    const shown = world({ answer });
    const again = shown.make();
    again.show();
    again.setRows([row(1, T0)]);
    await shown.run(back - 1);
    shown.setVisible(false);
    again.visibilityChanged();
    // Past the last busy answer's minute.
    await shown.run(back + 60_000);
    expect(shown.heard.finished).toEqual([]);
    shown.setVisible(true);
    again.visibilityChanged();
    await shown.run(back + 60_000);
    expect(shown.heard.finished).toEqual([["01:note:ready"]]);
  });

  it("hands home the ceiling an answer carries, and asks at the slow pace while it pauses reading", async () => {
    const w = world({ answer: answering(() => false, { budget: PAUSED }) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 30 * 60_000);
    // A young row, and still the slow pace.
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 10_000 + 840_000, 10_000 + 2 * 840_000]);
    expect(w.heard.budgets[0]).toEqual(PAUSED);
  });

  it("takes the pause from home's own ceiling too, and leaves it when home's ceiling no longer pauses", async () => {
    const w = world();
    const watch = w.make();
    watch.setBudget(PAUSED);
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 60_000);
    expect(w.arrivals).toEqual([]);
    watch.setBudget({ ...PAUSED, paused: null, resumesAt: null });
    await w.run(T0 + 60_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([60_000]);
    // An import's pause doesn't hold home's rows.
    watch.setBudget({ ...PAUSED, paused: "imports" });
    await w.run(T0 + 70_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([60_000, 70_000]);
  });

  it("draws nothing for an answer that lands once home is hidden, and asks again once it is shown", async () => {
    const w = world({ down: () => 2000, answer: answering(() => true) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 11_000);
    expect(w.arrivals).toHaveLength(1);
    watch.hide();
    await w.run(T0 + 13_000);
    expect(w.heard.finished).toEqual([]);
    watch.show();
    await w.run(T0 + 30_000);
    expect(w.heard.finished).toEqual([["01:note:ready"]]);
    expect(w.arrivals).toHaveLength(2);
  });

  it("does not put off an ask already due sooner when another row starts to wait", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 9_000);
    watch.setRows([row(2, T0 + 9_000), row(1, T0)]);
    await w.run(T0 + 10_000);
    expect(w.arrivals).toEqual([{ at: T0 + 10_000, ids: [id(2), id(1)] }]);
  });

  it("asks sooner for a new row than the slow pace would", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0 - 3_600_000)]);
    await w.run(T0 + 10_000);
    await w.run(T0 + 100_000);
    watch.setRows([row(2, T0 + 100_000), row(1, T0 - 3_600_000)]);
    await w.run(T0 + 110_000);
    expect(w.arrivals.map((one) => one.at - T0)).toEqual([10_000, 110_000]);
  });
});

/** A refusal over the limit, for `seconds`. */
const refusal = (seconds: number) => ({ status: 429, body: { error: "slow_down", retryAfter: seconds }, headers: { "retry-after": String(seconds) } });
/** The proxy's answer while Tuckaway is busy, asking for `seconds` (USE-162). */
const busy = (seconds: number) => ({ status: 503, body: { error: SESSION_BUSY }, headers: { "retry-after": String(seconds) } });
const PLAIN_503 = { status: 503, body: { error: "server_error" } };

/**
 * Each answer drawn at random from every kind the page may get: usable (with
 * `usable`'s chance, and `extra` in it), one the page can't read, a server
 * error, no network, a refusal over the minute's limit, or a busy answer.
 */
function anyAnswer(random: () => number, usable: number, extra: (at: number) => Record<string, unknown> = () => ({})): Answer {
  return (ids, at) => {
    const pick = random();
    if (pick < usable) return answering(() => false, extra(at))(ids, at);
    const rest = (pick - usable) / (1 - usable);
    if (rest < 0.2) return { status: 200, body: { items: "not a list", now: new Date(at).toISOString(), owner: OWNER } };
    if (rest < 0.4) return { status: 500, body: { error: "server_error" } };
    if (rest < 0.6) return "offline";
    if (rest < 0.8) return busy(60);
    return refusal(1 + Math.floor(random() * 60));
  };
}

const DAY = 86_400_000;

/** The connection comes back now and then, from every second to every two minutes, all day: `online` each time. */
async function connectionComesBack(w: ReturnType<typeof world>, watch: WaitingRowsWatch, random: () => number, until = T0 + DAY - 1) {
  for (let at = T0 + 1000; at < until; at += 1000 + Math.floor(random() * 120_000)) {
    await w.run(at);
    watch.online();
  }
  await w.run(until);
}

describe("the pace's limits, on a made-up clock (USE-336, lines 4 and 5)", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("with random answer times (seed %i), never more than 6 asks reach the server in a minute, and one row that never finishes makes at most 200 in a UTC day", async (seed) => {
    const random = seeded(seed);
    // Up to 6 s to reach the server and 6 s to come back, now and then 20 s.
    const leg = () => (random() < 0.05 ? 20_000 : Math.floor(random() * 6000));
    const w = world({ up: leg, down: leg, offset: Math.floor(random() * 120_000) - 60_000 });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    // Now and then the tab is hidden and shown again, and a page answers.
    for (let hour = 0; hour < 24; hour++) {
      await w.run(T0 + hour * 3_600_000 + Math.floor(random() * 3_000_000));
      if (random() < 0.3) watch.answered();
      if (random() < 0.3) {
        w.setVisible(false);
        watch.visibilityChanged();
        await w.run(w.now + Math.floor(random() * 30_000));
        w.setVisible(true);
        watch.visibilityChanged();
      }
    }
    await w.run(T0 + 86_400_000 - 1);
    const times = w.arrivals.map((one) => one.at);
    expect(busiest(times)).toBeLessThanOrEqual(6);
    expect(times.length).toBeLessThanOrEqual(200);
    for (let n = 1; n < times.length; n++) expect(times[n] - times[n - 1]).toBeGreaterThanOrEqual(10_000);
  }, 30_000);

  // Test 9's property, for a tab left on screen all day with one row that
  // never finishes and nothing done in it: whatever the answers, their
  // delays and the connection's returns.
  it.each([
    [1, 0.5],
    [2, 0.5],
    [3, 0.2],
    [4, 0.2],
    [5, 0],
    [6, 0],
  ])("with any mix of answers (seed %i, %s of them usable), any delays and the connection coming back now and then, never more than 6 asks in a minute nor 200 in a UTC day", async (seed, usable) => {
    const random = seeded(seed);
    const leg = () => (random() < 0.05 ? 20_000 : Math.floor(random() * 6000));
    const w = world({ up: leg, down: leg, offset: Math.floor(random() * 120_000) - 60_000, answer: anyAnswer(random, usable) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await connectionComesBack(w, watch, random);
    const times = w.arrivals.map((one) => one.at);
    expect(busiest(times)).toBeLessThanOrEqual(6);
    expect(times.length).toBeLessThanOrEqual(200);
    for (let n = 1; n < times.length; n++) expect(times[n] - times[n - 1]).toBeGreaterThanOrEqual(10_000);
  }, 60_000);

  it.each([
    ["usable and failed answers, one after the other", () => {
      let n = 0;
      return ((ids, at) => (n++ % 2 === 0 ? answering()(ids, at) : { status: 500, body: {} })) as Answer;
    }],
    ["no answer ever usable", () => (() => "offline") as Answer],
    ["no answer ever usable, failures and refusals one after the other", () => {
      let n = 0;
      return (() => (n++ % 2 === 0 ? { status: 503, body: {} } : refusal(1))) as Answer;
    }],
    ["usable and busy answers, one after the other", () => {
      let n = 0;
      return ((ids, at) => (n++ % 2 === 0 ? answering()(ids, at) : busy(1))) as Answer;
    }],
    ["no answer ever usable, failures and busy answers one after the other", () => {
      let n = 0;
      return (() => (n++ % 2 === 0 ? PLAIN_503 : busy(1))) as Answer;
    }],
    ["every answer busy", () => (() => busy(60)) as Answer],
  ])("with %s, and the connection back every 5 s, at most 200 asks in a UTC day", async (_what, answers) => {
    const w = world({ answer: answers() });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    for (let at = T0 + 5000; at < T0 + DAY; at += 5000) {
      await w.run(at);
      watch.online();
    }
    expect(w.arrivals.length).toBeLessThanOrEqual(200);
  }, 60_000);

  it.each([1, 2, 3, 4])("while reading is paused, with any mix of answers and the connection coming back now and then, at most 5 asks in any hour (seed %i)", async (seed) => {
    const random = seeded(seed);
    const fixed = T0 + Math.floor(random() * 3_600_000);
    const moving = random() < 0.5;
    const pausing = (at: number) => ({ budget: { ...PAUSED, resumesAt: new Date(moving ? at + Math.floor(random() * 20 * 60_000) : fixed).toISOString() } });
    const w = world({ up: () => Math.floor(random() * 3000), down: () => Math.floor(random() * 3000), answer: anyAnswer(random, 0.5, pausing) });
    const watch = w.make();
    // Home's own page showed the pause.
    watch.setBudget(PAUSED);
    watch.show();
    watch.setRows([row(1, T0)]);
    await connectionComesBack(w, watch, random, T0 + 4 * 3_600_000);
    expect(busiest(w.arrivals.map((one) => one.at), 3_600_000)).toBeLessThanOrEqual(5);
  }, 30_000);

  // Every 10 s from 0:10 to 10:20 (62 asks, the last the first past 10:12),
  // then every 14 minutes to the day's end (102 more).
  it("left on screen with one row that never finishes, asks 61 times in its first 10:12 and 164 in the day", async () => {
    const w = world();
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 86_400_000 - 1);
    const times = w.arrivals.map((one) => one.at);
    expect(times.filter((at) => at < T0 + 612_000).length).toBe(61);
    expect(times.length).toBe(164);
  }, 30_000);

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("while reading is paused, a tab left on screen asks at most 5 times in any hour, for any pause end and every reply still paused (seed %i)", async (seed) => {
    const random = seeded(seed);
    // Each reply still pauses, until a time that is sometimes fixed and sometimes moves on with each reply.
    const fixed = T0 + Math.floor(random() * 3_600_000);
    const moving = random() < 0.5;
    const w = world({
      up: () => Math.floor(random() * 3000),
      down: () => Math.floor(random() * 3000),
      answer: (ids, at) => answering(() => false, { budget: { ...PAUSED, resumesAt: new Date(moving ? at + Math.floor(random() * 20 * 60_000) : fixed).toISOString() } })(ids, at),
    });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(T0 + 4 * 3_600_000);
    const times = w.arrivals.map((one) => one.at);
    expect(busiest(times, 3_600_000)).toBeLessThanOrEqual(5);
  }, 30_000);

  // Asks at 0:10, then every 14 minutes: 14:10, 28:10, then the end at
  // 41:30, 13:20 after the one before.
  it("while reading is paused, asks once at the pause's known end", async () => {
    const end = T0 + 10_000 + 2 * 840_000 + 800_000;
    const w = world({ answer: (ids, at) => answering(() => false, { budget: at < end ? { ...PAUSED, resumesAt: new Date(end).toISOString() } : { ...PAUSED, paused: null, resumesAt: null } })(ids, at) });
    const watch = w.make();
    watch.show();
    watch.setRows([row(1, T0)]);
    await w.run(end + 1);
    expect(w.arrivals.filter((one) => one.at === end)).toHaveLength(1);
    // The pause is over and the row is old: the slow pace, not another ask at once.
    await w.run(end + 13 * 60_000);
    expect(w.arrivals.at(-1)!.at).toBe(end);
  }, 30_000);
});

describe("on a device whose clock is off (USE-336, lines 1 and 5)", () => {
  // `offset` is the server's clock less the device's. A row saved in this
  // visit is drawn with the device's time of its save; a row from a page,
  // with the server's.
  const cases = [
    ["15 minutes slow", 900_000],
    ["15 minutes fast", -900_000],
  ] as const;
  const drawn = (kind: "saved here" | "from a page", offset: number) => (kind === "saved here" ? savedHere(1, T0, T0 + offset) : row(1, T0 + offset));

  describe.each(cases)("%s", (_, offset) => {
    it.each(["saved here", "from a page"] as const)("a row %s that the worker finishes 30 s after its save turns within 12 s of it", async (kind) => {
      const w = world({ offset, answer: (ids, at) => answering(() => at >= T0 + 30_000)(ids, at + offset) });
      const watch = w.make();
      watch.show();
      watch.setRows([drawn(kind, offset)]);
      await w.run(T0 + 60_000);
      expect(w.heard.finished).toEqual([["01:note:ready"]]);
      expect(w.arrivals.at(-1)!.at).toBeLessThanOrEqual(T0 + 42_000);
    });

    it.each(["saved here", "from a page"] as const)("a row %s that never finishes, left on screen, asks 61 times in its first 10:12 and 164 in the day", async (kind) => {
      const w = world({ offset });
      const watch = w.make();
      watch.show();
      watch.setRows([drawn(kind, offset)]);
      await w.run(T0 + 86_400_000 - 1);
      const times = w.arrivals.map((one) => one.at);
      expect(times.filter((at) => at < T0 + 612_000).length).toBe(61);
      expect(times.length).toBe(164);
    }, 30_000);
  });

  it("with 30 rows waiting that were saved elsewhere in the last 15 minutes, a row saved in this visit on a device 15 minutes slow is named in the next ask and turns within 12 s once finished", async () => {
    const offset = 900_000;
    const savedAt = T0 + 60_000;
    const w = world({ offset, answer: (ids, at) => answering((one) => one === id(31) && at >= savedAt + 30_000)(ids, at + offset) });
    const watch = w.make();
    watch.show();
    // Saved by another device 1 to 5 minutes before this save, by the server's clock: drawn after it by this device's.
    const elsewhere = Array.from({ length: 30 }, (_, n) => row(n + 1, savedAt + offset - 60_000 - n * 8_000));
    watch.setRows(elsewhere);
    await w.run(savedAt);
    const here = savedHere(31, savedAt, savedAt + offset);
    watch.setRows([...elsewhere, here]);
    const before = w.arrivals.length;
    await w.run(savedAt + 60_000);
    expect(w.arrivals[before].ids).toContain(id(31));
    expect(w.heard.finished).toEqual([["31:note:ready"]]);
    const found = w.arrivals.find((one) => one.at >= savedAt + 30_000)!;
    expect(found.at).toBeLessThanOrEqual(savedAt + 42_000);
    // Each ask names 25, and no minute holds more than 6.
    for (const one of w.arrivals) expect(one.ids).toHaveLength(25);
    expect(busiest(w.arrivals.map((one) => one.at))).toBeLessThanOrEqual(6);
  });

  it.each([
    ["15 minutes slow", 900_000],
    ["in step", 0],
    ["15 minutes fast", -900_000],
  ])("with 31 rows from the page waiting and the device %s, a save before home's first answer is named in the first ask and turns at it, and a save after that answer in the very next", async (_, offset) => {
    const w = world({ offset, answer: (ids, at) => answering((one) => one === id(98) || one === id(99))(ids, at + offset) });
    const watch = w.make();
    watch.show();
    // Saved by the server a minute to 91 s before this visit's first save.
    const page = Array.from({ length: 31 }, (_, n) => row(n + 1, T0 + offset - 60_000 - n * 1000));
    watch.setRows(page);
    await w.run(T0 + 5_000);
    const first = savedHere(98, T0 + 5_000, T0 + 5_000 + offset, 1);
    watch.setRows([first, ...page]);
    const before = w.arrivals.length;
    expect(before).toBe(0);
    await w.run(T0 + 17_000);
    expect(w.arrivals[0].ids).toContain(id(98));
    expect(w.arrivals[0].at).toBeLessThanOrEqual(T0 + 5_000 + 12_000);
    expect(w.heard.finished).toEqual([["98:note:ready"]]);
    const saved = w.now + 3_000;
    await w.run(saved);
    // Home draws the first as ready now: it no longer waits.
    watch.setRows([savedHere(99, saved, saved + offset, 2), ...page]);
    const count = w.arrivals.length;
    await w.run(saved + 12_000);
    expect(w.arrivals[count].ids).toContain(id(99));
    expect(w.arrivals[count].at).toBeLessThanOrEqual(saved + 12_000);
    expect(w.heard.finished.at(-1)).toEqual(["99:note:ready"]);
  });

  it("a second row saved in this visit, after the first answer, still has the fast pace on a device 15 minutes slow", async () => {
    const offset = 900_000;
    const w = world({ offset, answer: (ids, at) => answering((one) => one === id(2) && at >= T0 + 3_600_000 + 30_000)(ids, at + offset) });
    const watch = w.make();
    watch.show();
    watch.setRows([savedHere(1, T0 - 3_600_000, T0 - 3_600_000 + offset)]);
    await w.run(T0 + 3_600_000);
    watch.setRows([savedHere(2, T0 + 3_600_000, T0 + 3_600_000 + offset), savedHere(1, T0 - 3_600_000, T0 - 3_600_000 + offset)]);
    await w.run(T0 + 3_600_000 + 60_000);
    expect(w.heard.finished).toEqual([["02:note:ready"]]);
    expect(w.arrivals.at(-1)!.at).toBeLessThanOrEqual(T0 + 3_600_000 + 42_000);
  });
});

const times = (w: ReturnType<typeof world>) => w.arrivals.map((one) => one.at - T0);
const every = (from: number, to: number, step = 10_000) => Array.from({ length: (to - from) / step + 1 }, (_, n) => from + n * step);

describe("the item page's loop (USE-172's PR (b), the architect's refresh 2bc35931)", () => {
  it("asks about its item 10 s after the page's read while it is under 10:12 old by the server's clock, then every 14 minutes", async () => {
    const w = world();
    const watch = w.makeItem(1, T0 - 60_000);
    watch.show();
    await w.run(T0 + 1_400_000);
    // The last fast answer is at 9:20 after the save; the one at 9:20 + 10 s is past 10:12.
    expect(times(w)).toEqual([...every(10_000, 560_000), 1_400_000]);
    expect(w.arrivals.every((one) => one.ids.length === 1 && one.ids[0] === id(1))).toBe(true);
    expect(w.others).toEqual([]);
  });

  it("dates an item saved long ago by the page's read, so it starts at the slow pace; with no time for the read, at the fast one until an answer dates it", async () => {
    // The server's clock runs 5 minutes ahead of the device's.
    const w = world({ offset: 300_000 });
    w.makeItem(1, T0 - 3_600_000).show();
    await w.run(T0 + 840_000);
    expect(times(w)).toEqual([840_000]);

    resetLiveHalt();
    const unknown = world({ offset: 300_000 });
    unknown.makeItem(1, T0 - 3_600_000, null).show();
    await unknown.run(T0 + 850_000);
    expect(times(unknown)).toEqual([10_000, 850_000]);
  });

  it("after a press sent an old item back to be read, asks at the fast pace for 10:12 by the device's clock, then every 14 minutes", async () => {
    const w = world({ offset: -900_000 });
    const watch = w.makeItem(1, T0 - 900_000 - 86_400_000);
    watch.show();
    await w.run(T0 + 100_000);
    expect(times(w)).toEqual([]);
    watch.pressed();
    await w.run(T0 + 1_560_000);
    expect(times(w)).toEqual([...every(110_000, 720_000), 1_560_000]);
  });

  it("starts at the slow pace while the page's own ceiling pauses reading, asks at most 5 times in any hour, and once at the pause's known end", async () => {
    const paused: BudgetStatus = { ...PAUSED, paused: "credit", resumesAt: null };
    const w = world({ answer: answering(() => false, { budget: paused }) });
    const watch = w.makeItem(1, T0 - 1000);
    watch.setBudget(paused);
    watch.show();
    await w.run(T0 + DAY - 1);
    expect(times(w)[0]).toBe(840_000);
    expect(busiest(w.arrivals.map((one) => one.at), 3_600_000)).toBeLessThanOrEqual(5);
    expect(w.heard.budgets.length).toBe(w.arrivals.length);

    resetLiveHalt();
    const end = T0 + 810_000;
    const ending = world({ answer: (ids, at) => answering(() => false, { budget: at < end ? { ...PAUSED, resumesAt: new Date(end).toISOString() } : { ...PAUSED, paused: null, resumesAt: null } })(ids, at) });
    const again = ending.makeItem(1, T0 - 1000);
    again.setBudget({ ...PAUSED, resumesAt: new Date(end).toISOString() });
    again.show();
    await ending.run(T0 + 1_650_000);
    // At the pause's end, and then the pace of an item over 10:12 old.
    expect(times(ending)).toEqual([810_000, 1_650_000]);
  });

  it("after asks that fail, waits 16, 32 and 60 s, and after a refusal or a busy answer its Retry-After, then keeps the pace", async () => {
    let failures = 3;
    const w = world({ answer: (ids, at) => (failures-- > 0 ? { status: 500, body: { error: "server_error" } } : answering()(ids, at)) });
    w.makeItem(1, T0).show();
    await w.run(T0 + 130_000);
    expect(times(w)).toEqual([10_000, 26_000, 58_000, 118_000, 128_000]);

    resetLiveHalt();
    for (const turnedAway of [refusal(45), busy(45)]) {
      let first = true;
      const slowed = world({ answer: (ids, at) => (first ? ((first = false), turnedAway) : answering()(ids, at)) });
      slowed.makeItem(1, T0).show();
      await slowed.run(T0 + 65_000);
      expect(times(slowed)).toEqual([10_000, 55_000, 65_000]);
      resetLiveHalt();
    }
  });

  it.each([
    ["the proxy's minute", 60],
    ["another wait", 45],
  ])("after a busy answer, waits as long as it asks, %s, and after a plain 503 that follows, its back-off step, as home's does (USE-347)", async (_what, wait) => {
    let n = 0;
    const w = world({ answer: (ids, at) => [busy(wait), PLAIN_503][n++] ?? answering()(ids, at) });
    w.makeItem(1, T0).show();
    const after = 10_000 + wait * 1000;
    await w.run(T0 + after + 42_000);
    expect(times(w)).toEqual([10_000, after, after + 32_000, after + 42_000]);
    expect(w.heard).toEqual({ finished: [], budgets: [], changed: 0, signedOut: 0, settled: 0 });
  });

  it("starts the pace again from the page's own read that brought the item, \"Check now\" or the tab shown again, and waits for a read on its way", async () => {
    const w = world();
    const watch = w.makeItem(1, T0);
    watch.show();
    await w.run(T0 + 5_000);
    watch.readStarted();
    await w.run(T0 + 8_000);
    watch.readEnded(true);
    await w.run(T0 + 20_000);
    watch.readStarted();
    await w.run(T0 + 40_000);
    // Nothing is asked while the read is on its way, and a read that brought nothing isn't an answer.
    expect(times(w)).toEqual([18_000]);
    watch.readEnded(false);
    await w.run(T0 + 40_000);
    expect(times(w)).toEqual([18_000, 40_000]);
  });

  it("asks nothing while the router hides the page or the tab is hidden, and asks at once when it is shown again after the pace's time", async () => {
    const w = world();
    const watch = w.makeItem(1, T0);
    watch.show();
    await w.run(T0 + 10_000);
    watch.hide();
    await w.run(T0 + 3_600_000);
    expect(times(w)).toEqual([10_000]);
    watch.show();
    await w.run(T0 + 3_600_000);
    expect(times(w)).toEqual([10_000, 3_600_000]);
    w.setVisible(false);
    watch.visibilityChanged();
    await w.run(T0 + 7_200_000);
    expect(times(w)).toHaveLength(2);
    w.setVisible(true);
    watch.visibilityChanged();
    await w.run(T0 + 7_200_000);
    expect(times(w)).toEqual([10_000, 3_600_000, 7_200_000]);
  });

  it("shown again by the router, at the slow pace, asks at once at the floor, 10 s after the last answer at the soonest, not at the 14-minute time; while paused too", async () => {
    // Saved an hour ago: the slow pace. Answers at 14:00.
    const w = world();
    const watch = w.makeItem(1, T0 - 3_600_000);
    watch.show();
    await w.run(T0 + 840_000);
    expect(times(w)).toEqual([840_000]);
    // Back 2 minutes later, Forward 1 minute after that: asked at once.
    await w.run(T0 + 960_000);
    watch.hide();
    await w.run(T0 + 1_020_000);
    watch.show();
    await w.run(T0 + 1_020_000);
    expect(times(w)).toEqual([840_000, 1_020_000]);
    // Then the slow pace again, from that answer.
    await w.run(T0 + 1_860_000);
    expect(times(w)).toEqual([840_000, 1_020_000, 1_860_000]);
    // Back and Forward within 4 s of an answer: at 10 s after it, not sooner.
    watch.hide();
    await w.run(T0 + 1_862_000);
    watch.show();
    await w.run(T0 + 1_864_000);
    expect(times(w)).toHaveLength(3);
    await w.run(T0 + 1_870_000);
    expect(times(w)).toEqual([840_000, 1_020_000, 1_860_000, 1_870_000]);
    // The page's own read counts as the answer it is: no ask after it for being shown again.
    watch.hide();
    watch.show();
    watch.readStarted();
    await w.run(T0 + 1_900_000);
    watch.readEnded(true);
    await w.run(T0 + 1_900_000 + 839_999);
    expect(times(w)).toHaveLength(4);

    // While reading is paused, the same: shown again asks at the floor.
    resetLiveHalt();
    const paused = world();
    const held = paused.makeItem(1, T0 - 60_000);
    held.setBudget({ spentUsd: 3, ceilingUsd: 3, paused: "credit", resumesAt: null });
    held.show();
    await paused.run(T0 + 840_000);
    expect(times(paused)).toEqual([840_000]);
    held.hide();
    await paused.run(T0 + 900_000);
    held.show();
    await paused.run(T0 + 900_000);
    expect(times(paused)).toEqual([840_000, 900_000]);
  });

  it("asks no sooner for being shown the first time: the page's own read is its answer", async () => {
    const w = world();
    const watch = w.makeItem(1, T0 - 3_600_000);
    // Drawn hidden, as a page the router keeps behind another, then shown.
    await w.run(T0 + 30_000);
    watch.show();
    await w.run(T0 + 839_999);
    expect(times(w)).toEqual([]);
    await w.run(T0 + 840_000);
    expect(times(w)).toEqual([840_000]);
  });

  it("gives the page the server's clock less the device's: from the page's read, then from each answer", async () => {
    const w = world({ offset: -300_000 });
    const watch = w.makeItem(1, T0 - 60_000, T0 - 280_000);
    expect(watch.serverOffset()).toBe(-280_000);
    watch.show();
    await w.run(T0 + 10_000);
    expect(times(w)).toEqual([10_000]);
    expect(watch.serverOffset()).toBe(-300_000);
    expect(w.makeItem(2, T0, null).serverOffset()).toBe(0);
  });

  it("hands the page each answer that finds the item finished, and asks no more once an answer left it out", async () => {
    let finished = false;
    const w = world({ answer: (ids, at) => answering(() => finished)(ids, at) });
    const watch = w.makeItem(1, T0);
    watch.show();
    await w.run(T0 + 20_000);
    expect(w.heard.settled).toBe(0);
    finished = true;
    await w.run(T0 + 30_000);
    expect(w.heard.settled).toBe(1);

    resetLiveHalt();
    const left = world({ answer: (_ids, at) => answering()([], at) });
    const gone = left.makeItem(1, T0);
    gone.show();
    await left.run(T0 + 3_600_000);
    gone.hide();
    gone.show();
    await left.run(T0 + 7_200_000);
    expect(times(left)).toEqual([10_000]);
    expect(left.heard.settled).toBe(1);
  });

  it("shows nothing for an answer that lands once the page is hidden, and asks again once it is shown", async () => {
    const w = world({ answer: answering(() => true), down: () => 2_000 });
    const watch = w.makeItem(1, T0);
    watch.show();
    await w.run(T0 + 11_000);
    watch.hide();
    await w.run(T0 + 60_000);
    expect(w.heard.settled).toBe(0);
    watch.show();
    await w.run(T0 + 62_000);
    expect(w.heard.settled).toBe(1);
  });

  it("on 401, has the session checked at once; on 409 or an answer for another account, takes the page down; and asks no more", async () => {
    const signedOut = world({ answer: () => ({ status: 401, body: { error: "unauthorized" } }) });
    signedOut.makeItem(1, T0).show();
    await signedOut.run(T0 + 3_600_000);
    expect(signedOut.arrivals).toHaveLength(1);
    expect(signedOut.heard).toMatchObject({ signedOut: 1, settled: 0 });

    for (const answer of [
      () => ({ status: 409, body: { error: "account_changed" } }),
      (ids: string[], at: number) => ({ status: 200, body: { items: ids.map((one) => ({ id: one, status: "ready", savedAt: iso(T0), row: READY })), now: new Date(at).toISOString(), owner: OTHER } }),
    ]) {
      resetLiveHalt();
      const changed = world({ answer });
      changed.makeItem(1, T0).show();
      await changed.run(T0 + 3_600_000);
      expect(changed.arrivals).toHaveLength(1);
      expect(changed.heard).toMatchObject({ changed: 1, settled: 0 });
    }
  });
});

describe("one floor for the document: home's loop and the item page's (USE-172's PR (b))", () => {
  it("opening an item, Back, then Forward and Back again in one tab: each ask comes 10 s after the other loop's answer, not at its own page's time", async () => {
    const w = world();
    const home = w.make();
    home.show();
    home.setRows([row(1, T0)]);
    // The item is opened at 5 s, its page read then; Back at 8 s.
    await w.run(T0 + 5_000);
    home.hide();
    const page = w.makeItem(2, T0);
    page.show();
    await w.run(T0 + 8_000);
    page.hide();
    home.readStarted();
    home.show();
    home.pageRead(null);
    // Home asks at 10 s. Forward at 12 s: the item page's own time is 15 s, but home's answer was at 10 s.
    await w.run(T0 + 12_000);
    home.hide();
    page.show();
    // Back at 22 s: home's own time, 20 s, has passed, but the item page's answer was at 20 s.
    await w.run(T0 + 22_000);
    page.hide();
    home.readStarted();
    home.show();
    home.pageRead(null);
    await w.run(T0 + 30_000);
    expect(w.arrivals.map((one) => [one.at - T0, one.ids])).toEqual([
      [10_000, [id(1)]],
      [20_000, [id(2)]],
      [30_000, [id(1)]],
    ]);
  });

  it("waits for an ask still on its way from the other loop, then 10 s after its answer", async () => {
    const w = world({ up: () => 3_000, down: () => 3_000 });
    const home = w.make();
    home.show();
    home.setRows([row(1, T0)]);
    await w.run(T0 + 11_000);
    // Home's ask left at 10 s and is answered at 16 s; the item page's own time has passed.
    const page = w.makeItem(2, T0, null);
    page.pressed();
    home.hide();
    page.show();
    await w.run(T0 + 30_000);
    expect(times(w)).toEqual([13_000, 29_000]);
  });

  it.each([
    ["a refusal", refusal(60)],
    ["a busy answer", busy(60)],
  ])("%s one loop gets holds the other until its Retry-After", async (_what, turnedAway) => {
    let first = true;
    const w = world({ answer: (ids, at) => (first ? ((first = false), turnedAway) : answering()(ids, at)) });
    const home = w.make();
    home.show();
    home.setRows([row(1, T0)]);
    await w.run(T0 + 15_000);
    home.hide();
    w.makeItem(2, T0).show();
    await w.run(T0 + 70_000);
    expect(w.arrivals.map((one) => [one.at - T0, one.ids])).toEqual([
      [10_000, [id(1)]],
      [70_000, [id(2)]],
    ]);
  });

  // QA's case on #294 (qa113): the same hold, the other way round.
  it.each([
    ["a refusal", refusal(60)],
    ["a busy answer", busy(60)],
  ])("%s the item page's loop gets holds home's until its Retry-After", async (_what, turnedAway) => {
    let first = true;
    const w = world({ answer: (ids, at) => (first ? ((first = false), turnedAway) : answering()(ids, at)) });
    const page = w.makeItem(2, T0);
    page.show();
    await w.run(T0 + 15_000);
    page.hide();
    const home = w.make();
    home.show();
    home.setRows([row(1, T0)]);
    await w.run(T0 + 75_000);
    expect(w.arrivals.map((one) => [one.at - T0, one.ids])).toEqual([
      [10_000, [id(2)]],
      [70_000, [id(1)]],
    ]);
  });

  it.each([
    ["403", () => ({ status: 403, body: { error: "forbidden_origin" } })],
    ["503 not_ready", () => ({ status: 503, body: { error: "not_ready" } })],
  ])("on %s to either loop, both stop for the rest of the visit", async (_what, answer) => {
    const first = world({ answer });
    const home = first.make();
    home.show();
    home.setRows([row(1, T0)]);
    await first.run(T0 + 15_000);
    home.hide();
    first.makeItem(2, T0).show();
    await first.run(T0 + DAY);
    expect(first.arrivals).toHaveLength(1);
    resetLiveHalt();

    const second = world({ answer });
    second.makeItem(2, T0).show();
    await second.run(T0 + 15_000);
    const again = second.make();
    again.show();
    again.setRows([row(1, T0)]);
    await second.run(T0 + DAY);
    expect(second.arrivals).toHaveLength(1);
  });

  it.each([1, 2, 3, 4, 5, 6])("through open, Back, Forward, tab changes, presses and the page's own reads, with random answer times (seed %i), no two asks reach the server less than 10 s apart", async (seed) => {
    const random = seeded(seed);
    const leg = () => (random() < 0.05 ? 20_000 : Math.floor(random() * 6000));
    const w = world({ up: leg, down: leg, offset: Math.floor(random() * 120_000) - 60_000, answer: anyAnswer(random, 0.8) });
    const home = w.make();
    const page = w.makeItem(2, T0);
    home.show();
    home.setRows([row(1, T0)]);
    let on: "home" | "item" = "home";
    for (let at = T0; at < T0 + 2 * 3_600_000; at += 500 + Math.floor(random() * 30_000)) {
      await w.run(at);
      const pick = random();
      if (pick < 0.3) {
        // Open the item, or go Back or Forward: the router hides one page and shows the other.
        if (on === "home") {
          home.hide();
          page.show();
          on = "item";
        } else {
          page.hide();
          home.readStarted();
          home.show();
          home.pageRead(random() < 0.5 ? null : new Set([id(1)]));
          on = "home";
        }
      } else if (pick < 0.4) {
        w.setVisible(random() < 0.5);
        home.visibilityChanged();
        page.visibilityChanged();
      } else if (pick < 0.5 && on === "item") page.pressed();
      else if (pick < 0.6 && on === "item") {
        page.readStarted();
        page.readEnded(random() < 0.5);
      }
    }
    const arrivals = w.arrivals.map((one) => one.at);
    for (let n = 1; n < arrivals.length; n++) expect(arrivals[n] - arrivals[n - 1]).toBeGreaterThanOrEqual(10_000);
    expect(busiest(arrivals)).toBeLessThanOrEqual(6);
    expect(new Set(w.arrivals.map((one) => one.ids.join()))).toEqual(new Set([id(1), id(2)]));
  }, 30_000);
});
