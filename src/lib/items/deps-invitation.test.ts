import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ListItem } from "./summary";

// Home's first page and the invitation to the Play test (USE-174): when the
// loader reads the closed record, and that a read that fails, as it does
// before the migration is pushed, hides the invitation and changes nothing
// else. The settings are read by the real readers, from a made-up database
// that refuses every query naming the column while `db.fault` is set.

const USER = "11111111-1111-4111-8111-111111111111";
const OPT_IN = "https://play.google.com/apps/testing/com.example.tuckaway";
const GROUP = "https://groups.google.com/g/tuckaway-testers";
const ANDROID_PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const SKIP_AI = { skip_ai_by_default: true, updated_at: "2026-12-18T09:00:00+00:00" };

const db = vi.hoisted(() => ({
  /** Every query's table and columns, in order. */
  selects: [] as string[],
  /** The account's settings row, or null for none. */
  row: { closed: false } as { closed: unknown } | null,
  /** The database's answer to any query naming the column: an error, or a thrown failure. */
  fault: null as { code: string; message: string } | Error | null,
  /** The first page's rows, or null when the list can't be read. */
  items: [] as unknown[] | null,
  userAgent: null as string | null,
  /** USE-110: whether the review sign-in is on, and the database's answer to my_review_account. */
  reviewOn: false,
  review: { data: false, error: null } as { data: unknown; error: { code: string } | null },
  rpcs: [] as string[],
}));

const asked = vi.hoisted(() => ({ headers: 0, signIn: vi.fn(async () => {}) }));

const client = {
  rpc: async (name: string) => {
    db.rpcs.push(name);
    return db.review;
  },
  from(table: string) {
    let columns = "";
    const builder = {
      select: (named: string) => ((columns = named), db.selects.push(`${table}: ${named}`), builder),
      eq: () => builder,
      maybeSingle: async () => {
        if (columns.includes("play_test_notice_closed") && db.fault) {
          if (db.fault instanceof Error) throw db.fault;
          return { data: null, error: db.fault };
        }
        if (db.row === null) return { data: null, error: null };
        return { data: { ...SKIP_AI, play_test_notice_closed: db.row.closed }, error: null };
      },
    };
    return builder;
  },
};

vi.mock("next/headers", () => ({
  headers: async () => {
    asked.headers += 1;
    return new Headers(db.userAgent === null ? {} : { "user-agent": db.userAgent });
  },
}));
vi.mock("@/lib/auth/session", () => ({ requireUser: async () => ({ id: "11111111-1111-4111-8111-111111111111" }) }));
vi.mock("@/lib/auth/session-live", () => ({ signInIfEnded: asked.signIn, cookieSessionEnded: async () => false }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("@/lib/auth/review-code", () => ({ reviewSignInOn: () => db.reviewOn }));
vi.mock("@/lib/import/backlog", () => ({ readImportBacklog: async () => null }));
vi.mock("@/lib/budget/status", () => ({ readOwnBudgetStatus: async () => null }));
vi.mock("@/lib/limits/data-budget", () => ({ readDataBudget: async () => null }));
vi.mock("./list", async (original) => {
  const list = await original<typeof import("./list")>();
  return {
    ...list,
    listItems: async () => {
      if (db.items === null) throw new list.ItemsBackendError();
      return { items: db.items, nextCursor: null };
    },
  };
});

const { loadFirstPage } = await import("./deps");

const ITEM = { id: "00000000-0000-4000-8000-000000000001", title: "Item 1" } as unknown as ListItem;
const log = vi.spyOn(console, "log").mockImplementation(() => {});
const error = vi.spyOn(console, "error").mockImplementation(() => {});

/** The invitation's settings, on, with the Android app's. */
function turnOn() {
  vi.stubEnv("ANDROID_APP_PACKAGE", "com.example.tuckaway");
  vi.stubEnv("ANDROID_APP_SHA256", Array(32).fill("AB").join(":"));
  vi.stubEnv("PLAY_TEST_OPT_IN_URL", OPT_IN);
  vi.stubEnv("PLAY_TEST_GROUP_URL", GROUP);
}

const namedTheColumn = () => db.selects.filter((query) => query.includes("play_test_notice_closed"));

beforeEach(() => {
  Object.assign(db, { selects: [], row: { closed: false }, fault: null, items: [ITEM], userAgent: ANDROID_PHONE, reviewOn: false, review: { data: false, error: null }, rpcs: [] });
  asked.headers = 0;
  asked.signIn.mockClear();
  log.mockClear();
  error.mockClear();
  // Blank unless a test turns it on, whatever the machine's own settings.
  vi.stubEnv("PLAY_TEST_OPT_IN_URL", "");
  vi.stubEnv("PLAY_TEST_GROUP_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("home's first page and the invitation to the Play test", () => {
  it("is drawn on Android while it is on and the account has not closed it", async () => {
    turnOn();
    expect(await loadFirstPage()).toMatchObject({ playTest: { optIn: OPT_IN, group: GROUP }, skipAi: { skipAiByDefault: true } });
    expect(namedTheColumn()).toEqual(["user_settings: play_test_notice_closed"]);
    // No settings row: never closed.
    db.row = null;
    expect(await loadFirstPage()).toMatchObject({ playTest: { optIn: OPT_IN, group: GROUP }, skipAi: { skipAiByDefault: false } });
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("is not drawn once the account has closed it", async () => {
    turnOn();
    db.row = { closed: true };
    expect(await loadFirstPage()).toMatchObject({ playTest: null });
  });

  it("names no column of it while PLAY_TEST_OPT_IN_URL is blank, and does not read the request's headers", async () => {
    vi.stubEnv("PLAY_TEST_GROUP_URL", GROUP);
    for (const optIn of ["", "  "]) {
      vi.stubEnv("PLAY_TEST_OPT_IN_URL", optIn);
      expect(await loadFirstPage()).toMatchObject({ playTest: null, skipAi: { skipAiByDefault: true }, page: { items: [ITEM] } });
    }
    expect(namedTheColumn()).toEqual([]);
    expect(asked.headers).toBe(0);
    expect(error).not.toHaveBeenCalled();
  });

  it("names no column of it while either setting is unusable", async () => {
    turnOn();
    vi.stubEnv("PLAY_TEST_GROUP_URL", "https://example.org/g/tuckaway-testers");
    expect(await loadFirstPage()).toMatchObject({ playTest: null });
    expect(namedTheColumn()).toEqual([]);
  });

  it.each([
    ["a computer", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"],
    ["an iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"],
    ["an iPad", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"],
    ["no user agent", null],
  ])("names no column of it for %s", async (_what, userAgent) => {
    turnOn();
    db.userAgent = userAgent;
    expect(await loadFirstPage()).toMatchObject({ playTest: null, skipAi: { skipAiByDefault: true } });
    expect(namedTheColumn()).toEqual([]);
  });

  it("is not drawn over the empty-library guide, or when the list could not be read", async () => {
    turnOn();
    db.items = [];
    expect(await loadFirstPage()).toMatchObject({ playTest: null, page: { items: [] } });
    db.items = null;
    expect(await loadFirstPage()).toMatchObject({ playTest: null, page: null });
  });

  it.each([
    ["no such column (42703), as before the migration is pushed", { code: "42703", message: 'column user_settings.play_test_notice_closed does not exist' }, "42703"],
    ["PostgREST's schema cache (PGRST204)", { code: "PGRST204", message: "Could not find the 'play_test_notice_closed' column" }, "PGRST204"],
    ["a network failure", new TypeError("fetch failed"), "unknown"],
  ])("hides it when the read fails with %s, logging the code only and changing nothing else", async (_what, fault, code) => {
    turnOn();
    db.fault = fault;
    const first = await loadFirstPage();
    expect(first).toMatchObject({
      owner: USER,
      playTest: null,
      page: { items: [ITEM], nextCursor: null },
      // "Don't analyze new items" is read in its own query, and still read.
      skipAi: { skipAiByDefault: true, updatedAt: SKIP_AI.updated_at },
      importBacklog: null,
      budget: null,
      dataBudget: null,
    });
    expect(log.mock.calls).toEqual([[`{"source":"settings","event":"play_test_notice","outcome":"unread","code":"${code}"}`]]);
    expect(error).not.toHaveBeenCalled();
    // Not sent to sign-in: only the list and the setting can do that.
    expect(asked.signIn).not.toHaveBeenCalled();
  });
});

// USE-110: the invitation asks people to join a Google Group, which would
// show the owner the reviewer's name and address, so the shared review
// account never gets it (the designer's decision, and the architect's
// addendum, D).
describe("home's first page with the review sign-in on", () => {
  beforeEach(() => {
    turnOn();
    db.reviewOn = true;
  });

  it("never draws the invitation on the shared review account, and draws its notice", async () => {
    db.review = { data: true, error: null };
    expect(await loadFirstPage()).toMatchObject({ playTest: null, reviewAccount: true, page: { items: [ITEM] } });
    expect(db.rpcs).toEqual(["my_review_account"]);
  });

  it("draws it as before for any other account", async () => {
    expect(await loadFirstPage()).toMatchObject({ playTest: { optIn: OPT_IN, group: GROUP }, reviewAccount: false });
    expect(db.rpcs).toEqual(["my_review_account"]);
  });

  it("doesn't draw it, or the notice, when whether this is the review account couldn't be read", async () => {
    db.review = { data: null, error: { code: "PGRST301" } };
    expect(await loadFirstPage()).toMatchObject({ playTest: null, reviewAccount: false, page: { items: [ITEM] } });
    expect(log.mock.calls).toEqual([['{"source":"auth","event":"review_account","outcome":"unread","code":"PGRST301"}']]);
  });

  it("asks nothing while the review sign-in is off, and draws it as before", async () => {
    db.reviewOn = false;
    db.review = { data: true, error: null };
    expect(await loadFirstPage()).toMatchObject({ playTest: { optIn: OPT_IN, group: GROUP }, reviewAccount: false });
    expect(db.rpcs).toEqual([]);
  });
});
