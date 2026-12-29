import { afterEach, describe, expect, it } from "vitest";

import { forgetRefusals, heldRefusal, noteRefusal, refusalSince } from "./refusal";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const AT = Date.parse("2026-12-09T12:00:00.000Z");
const minute = (retryAfter: number) => ({ retryAfter, forTheDay: false, resetsAt: new Date(AT + retryAfter * 1000).toISOString(), at: AT });
const day = { retryAfter: 43_200, forTheDay: true, resetsAt: "2026-12-10T00:00:00.000Z", at: AT };

afterEach(() => forgetRefusals());

describe("the refusal kept for the page (USE-116)", () => {
  it("holds a minute's refusal for its owner until its Retry-After", () => {
    noteRefusal(ALICE, minute(30));
    expect(heldRefusal(ALICE, AT + 29_999)).toEqual(minute(30));
    expect(heldRefusal(ALICE, AT + 30_000)).toBeNull();
    expect(heldRefusal(BOB, AT)).toBeNull();
  });

  it("holds a day's refusal until the page is loaded again", () => {
    noteRefusal(ALICE, day);
    expect(heldRefusal(ALICE, AT + 48 * 3_600_000)).toEqual(day);
  });

  it("hands back one that came since a time, ended or not, to its owner only (USE-326)", () => {
    expect(refusalSince(ALICE, 0)).toBeNull();
    noteRefusal(ALICE, minute(30));
    expect(refusalSince(ALICE, AT)).toEqual(minute(30));
    expect(refusalSince(ALICE, AT + 1)).toBeNull();
    expect(refusalSince(BOB, AT)).toBeNull();
  });

  it("keeps the one that ends later, and the latest account's", () => {
    noteRefusal(ALICE, minute(50));
    noteRefusal(ALICE, minute(20));
    expect(heldRefusal(ALICE, AT)?.retryAfter).toBe(50);
    noteRefusal(BOB, minute(10));
    expect(heldRefusal(ALICE, AT)).toBeNull();
    expect(heldRefusal(BOB, AT)?.retryAfter).toBe(10);
  });
});
