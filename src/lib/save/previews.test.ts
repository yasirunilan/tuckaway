import { describe, expect, it, vi } from "vitest";

import { previewKeeper } from "./previews";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

describe("previewKeeper", () => {
  it("lets go of every preview when another account's list arrives", () => {
    const revoke = vi.fn();
    const keeper = previewKeeper(revoke);
    keeper.ownerIs(ALICE);
    keeper.track("blob:a");
    keeper.track("blob:b");
    keeper.ownerIs(BOB);
    expect(revoke.mock.calls.map(([url]) => url).sort()).toEqual(["blob:a", "blob:b"]);
    // Nothing is let go twice.
    keeper.ownerIs(ALICE);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("keeps previews while the account stays the same", () => {
    const revoke = vi.fn();
    const keeper = previewKeeper(revoke);
    keeper.ownerIs(ALICE);
    keeper.track("blob:a");
    keeper.ownerIs(ALICE);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("keeps what was chosen before the first list of the visit arrived", () => {
    const revoke = vi.fn();
    const keeper = previewKeeper(revoke);
    keeper.ownerIs(null);
    keeper.track("blob:a");
    keeper.ownerIs(ALICE);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("lets go of one removed preview, once, and of no URL it did not make", () => {
    const revoke = vi.fn();
    const keeper = previewKeeper(revoke);
    keeper.ownerIs(ALICE);
    keeper.track("blob:a");
    keeper.release("blob:a");
    keeper.release("blob:a");
    keeper.release("blob:other");
    expect(revoke.mock.calls).toEqual([["blob:a"]]);
    keeper.ownerIs(BOB);
    expect(revoke).toHaveBeenCalledOnce();
  });
});
