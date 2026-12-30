import { describe, expect, it } from "vitest";

import { readRequest } from "./messages";

const ACCOUNT = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

describe("a page's request to the share worker", () => {
  it.each([[{ type: "account", account: ACCOUNT }], [{ type: "empty", account: ACCOUNT, over: true }], [{ type: "empty", account: null, over: false }], [{ type: "forget" }]])("is one of exactly these: %j", (request) => {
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
  ])("is nothing else: %j", (data) => {
    expect(readRequest(data)).toBeNull();
  });
});
