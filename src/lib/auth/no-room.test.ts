import { describe, expect, it } from "vitest";

import { refusedForRoom } from "./no-room";

// The code step's no-room check (USE-106) counts only `full` and `closed`.
// USE-104's email-share answers come after both in sign_up_state(), so a
// first sign-in sign_up_claim refused still reads as one of those two, and
// the share alone never turns a sign-in away.

const SERVER_ERROR = { status: 500 };

describe("refusedForRoom", () => {
  it.each([
    ["full", true],
    ["closed", true],
    ["full_hour", false],
    ["full_day", false],
    ["full_month", false],
    ["open", false],
    [null, false],
  ])("after a 500, counts %j as %s", async (state, expected) => {
    expect(await refusedForRoom(SERVER_ERROR, async () => state)).toBe(expected);
  });

  it("asks nothing for an answer that is about the code, or not a 500", async () => {
    const asked: string[] = [];
    const ask = async () => {
      asked.push("state");
      return "full";
    };
    expect(await refusedForRoom({ status: 500, code: "otp_expired" }, ask)).toBe(false);
    expect(await refusedForRoom({ status: 400 }, ask)).toBe(false);
    expect(asked).toEqual([]);
  });

  it("is not no room when the state cannot be asked", async () => {
    expect(
      await refusedForRoom(SERVER_ERROR, async () => {
        throw new Error("network");
      }),
    ).toBe(false);
  });
});
