import { describe, expect, it } from "vitest";

import { readRequest } from "./messages";

const ACCOUNT = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

describe("a page's request to the share worker", () => {
  it.each([[{ type: "account", account: ACCOUNT }], [{ type: "empty", account: ACCOUNT }], [{ type: "empty", account: null }], [{ type: "forget" }]])("is one of exactly these: %j", (request) => {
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
    { type: "Empty", account: ACCOUNT },
    { type: "clear", account: ACCOUNT },
    { account: ACCOUNT },
    { type: "account", account: ACCOUNT.toUpperCase() },
    { type: "account", account: `${ACCOUNT} ` },
    { type: "account", account: "../account" },
    { type: "account", account: [ACCOUNT] },
    { type: "empty", account: "" },
    { type: "empty", account: undefined },
    { type: "empty", account: ACCOUNT, more: 1 },
    { type: "forget", account: null },
    { type: ["empty"], account: ACCOUNT },
  ])("is nothing else: %j", (data) => {
    expect(readRequest(data)).toBeNull();
  });
});
