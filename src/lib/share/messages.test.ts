import { describe, expect, it } from "vitest";

import { readNews, readRequest, SHARE_STATES } from "./messages";

const ACCOUNT = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const SHARE = "2d7f1a0c-4b6e-4e7f-8c8d-9b0c1d2e3f40";
// An account's id can be of another version than the ids the worker makes.
const NO_SHARE = "2d7f1a0c-4b6e-1e7f-8c8d-9b0c1d2e3f40";

describe("a page's request to the share worker", () => {
  it.each([[{ type: "account", account: ACCOUNT }], [{ type: "empty", account: ACCOUNT, over: true }], [{ type: "empty", account: null, over: false }], [{ type: "forget" }], [{ type: "dismiss", id: SHARE }]])("is one of exactly these: %j", (request) => {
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
    { type: "account" },
    { type: "account", account: null },
    { type: "Empty", account: ACCOUNT, over: true },
    { type: "clear", account: ACCOUNT, over: true },
    { type: "clear", account: ACCOUNT },
    { account: ACCOUNT },
    { type: "account", account: ACCOUNT.toUpperCase() },
    { type: "account", account: `${ACCOUNT} ` },
    { type: "account", account: "../account" },
    { type: "account", account: [ACCOUNT] },
    { type: "account", account: ACCOUNT, over: true },
    { type: "empty", account: "", over: true },
    { type: "empty", account: undefined, over: true },
    { type: "empty", over: true, more: 1 },
    { type: "empty", account: ACCOUNT },
    { type: "empty", account: null },
    { type: "empty", account: ACCOUNT, more: 1 },
    { type: "empty", account: ACCOUNT, over: true, more: 1 },
    { type: "empty", account: null, over: undefined },
    { type: "empty", account: null, over: null },
    { type: "empty", account: null, over: 1 },
    { type: "empty", account: null, over: "true" },
    { type: "forget", account: null },
    { type: ["empty"], account: ACCOUNT, over: true },
    { type: ["account"], account: ACCOUNT },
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
