import { describe, expect, it } from "vitest";

import { readNews, readRequest, SHARE_STATES } from "./messages";

const ACCOUNT = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const SHARE = "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40";
// An account's id can be of another version than the ids the worker makes.
const NO_SHARE = "2d7f1a0c-4b6e-1e7f-8c8d-9b0c1d2e3f40";

const FACTS = { type: "facts", id: SHARE, navigation: { type: "navigate", redirectCount: 1, name: `https://app.example/share?id=${SHARE}` }, standalone: true, userAgent: "a made-up phone", maxTouchPoints: 5 };

describe("a page's request to the share worker", () => {
  it.each([
    [{ type: "signed_in", account: ACCOUNT }],
    [{ type: "empty", account: ACCOUNT, why: "signed_out" }],
    [{ type: "empty", account: ACCOUNT, why: "stopped" }],
    [{ type: "empty", account: null, why: "ended" }],
    [{ type: "empty", account: null, why: "deleted" }],
    [{ type: "forget" }],
    [{ type: "send" }],
    [{ type: "dismiss", id: SHARE }],
    [{ type: "keep", id: SHARE }],
    [FACTS],
  ])("is one of exactly these: %j", (request) => {
    expect(readRequest(request)).toEqual(request);
  });

  it.each([
    undefined,
    null,
    "empty",
    1,
    [],
    ["empty", null],
    {},
    { type: "empty" },
    // The name `signed_in` had until USE-404.
    { type: "account", account: ACCOUNT },
    { type: "signed_in" },
    { type: "signed_in", account: null },
    { type: "Empty", account: ACCOUNT, why: "ended" },
    { type: "clear", account: ACCOUNT, why: "ended" },
    { type: "clear", account: ACCOUNT },
    { account: ACCOUNT },
    { type: "signed_in", account: ACCOUNT.toUpperCase() },
    { type: "signed_in", account: `${ACCOUNT} ` },
    { type: "signed_in", account: "../account" },
    { type: "signed_in", account: [ACCOUNT] },
    { type: "signed_in", account: ACCOUNT, why: "ended" },
    { type: "empty", account: "", why: "ended" },
    { type: "empty", account: undefined, why: "ended" },
    { type: "empty", why: "ended", more: 1 },
    { type: "empty", account: ACCOUNT },
    { type: "empty", account: null },
    { type: "empty", account: ACCOUNT, more: 1 },
    { type: "empty", account: ACCOUNT, why: "ended", more: 1 },
    { type: "empty", account: null, why: undefined },
    { type: "empty", account: null, why: null },
    { type: "empty", account: null, why: 1 },
    { type: "empty", account: null, why: "Ended" },
    { type: "forget", account: null },
    { type: ["empty"], account: ACCOUNT, why: "ended" },
    { type: ["signed_in"], account: ACCOUNT },
    { type: "dismiss" },
    { type: "dismiss", id: null },
    { type: "dismiss", id: "" },
    { type: "dismiss", id: "../account" },
    { type: "dismiss", id: [SHARE] },
    { type: "dismiss", id: SHARE.toUpperCase() },
    { type: "dismiss", id: NO_SHARE },
    { type: "dismiss", id: SHARE, more: 1 },
    { type: "dismiss", account: ACCOUNT },
    { type: "forget", id: SHARE },
    // The page of a version before USE-404.
    { type: "empty", account: ACCOUNT, over: true },
    { type: "empty", account: ACCOUNT, why: ["ended"] },
    { type: "send", id: SHARE },
    { type: "keep" },
    { type: "keep", id: "../account" },
    { type: "keep", id: SHARE, account: ACCOUNT },
    { type: "facts", id: SHARE },
    { ...FACTS, more: 1 },
    { ...FACTS, id: NO_SHARE },
    { ...FACTS, standalone: "true" },
    { ...FACTS, userAgent: "a".repeat(513) },
    { ...FACTS, userAgent: null },
    { ...FACTS, maxTouchPoints: -1 },
    { ...FACTS, maxTouchPoints: 1.5 },
    { ...FACTS, maxTouchPoints: 33 },
    { ...FACTS, navigation: null },
    { ...FACTS, navigation: [FACTS.navigation] },
    { ...FACTS, navigation: { ...FACTS.navigation, more: 1 } },
    { ...FACTS, navigation: { type: "navigate", redirectCount: 1 } },
    { ...FACTS, navigation: { ...FACTS.navigation, type: "made-up" } },
    { ...FACTS, navigation: { ...FACTS.navigation, type: ["navigate"] } },
    { ...FACTS, navigation: { ...FACTS.navigation, redirectCount: "1" } },
    { ...FACTS, navigation: { ...FACTS.navigation, redirectCount: 21 } },
    { ...FACTS, navigation: { ...FACTS.navigation, name: "a".repeat(2049) } },
  ])("is nothing else: %j", (data) => {
    expect(readRequest(data)).toBeNull();
  });
});

describe("the worker's news of a share", () => {
  it.each([...SHARE_STATES])("names the share and its state: %s", (state) => {
    expect(readNews({ type: "tuckaway-share", id: SHARE, state })).toEqual({ type: "tuckaway-share", id: SHARE, state });
  });

  it("is read without what a newer worker says besides", () => {
    expect(readNews({ type: "tuckaway-share", id: SHARE, state: "ended", cause: "expired", more: { made: "up" } })).toEqual({ type: "tuckaway-share", id: SHARE, state: "ended" });
  });

  it("says whether Tuckaway is busy, and passes on the refusal that ended it as it came", () => {
    expect(readNews({ type: "tuckaway-share", id: SHARE, state: "waiting", busy: true })).toEqual({ type: "tuckaway-share", id: SHARE, state: "waiting", busy: true });
    expect(readNews({ type: "tuckaway-share", id: SHARE, state: "waiting", busy: "true" })).toEqual({ type: "tuckaway-share", id: SHARE, state: "waiting" });
    const refusal = { error: "daily_limit", limit: 200, resetsAt: "2026-12-31T00:00:00.000Z" };
    expect(readNews({ type: "tuckaway-share", id: SHARE, state: "ended", refusal })).toEqual({ type: "tuckaway-share", id: SHARE, state: "ended", refusal });
  });

  it.each([
    undefined,
    null,
    true,
    "saved",
    {},
    { id: SHARE, state: "saved" },
    { type: "share", id: SHARE, state: "saved" },
    { type: ["tuckaway-share"], id: SHARE, state: "saved" },
    { type: "tuckaway-share", state: "saved" },
    { type: "tuckaway-share", id: "../account", state: "saved" },
    { type: "tuckaway-share", id: SHARE },
    { type: "tuckaway-share", id: SHARE, state: "Saved" },
    { type: "tuckaway-share", id: SHARE, state: ["saved"] },
    { type: "tuckaway-share", id: SHARE, state: null },
  ])("is nothing else: %j", (data) => {
    expect(readNews(data)).toBeNull();
  });
});
