import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PreviewKeeper } from "@/lib/save/previews";
import { INITIAL_SAVE_STATE } from "@/lib/save/state";

import { SaveProvider, useSave } from "./save-provider";

// The provider's part in letting image previews go (USE-43): it hands the
// keeper the browser's own revoke and tells it the owner of the shared state.
// The keeper's rules are tested in src/lib/save/previews.test.ts; this fails
// if the provider stops telling it. React is mocked so that an effect runs as
// the provider renders, and the keeper the first render makes is kept for the
// next, as one mounted provider keeps it across renders.

const kept = vi.hoisted(() => ({ keeper: null as PreviewKeeper | null }));

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useEffect: (effect: () => void) => void effect() }));
vi.mock("@/lib/save/previews", async (original) => {
  const actual = await original<typeof import("@/lib/save/previews")>();
  return { ...actual, previewKeeper: (revoke: (url: string) => void) => (kept.keeper ??= actual.previewKeeper(revoke)) };
});

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

/** Renders the provider for `owner`, with a child that makes a preview when given one. */
function renderFor(owner: string | null, preview?: string) {
  function Child() {
    const { previews } = useSave();
    if (preview) previews.track(preview);
    return null;
  }
  renderToStaticMarkup(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner } }, createElement(Child)));
}

let revoke: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  kept.keeper = null;
  revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the save provider", () => {
  it("lets go of a preview made for one account when the shared state passes to another", () => {
    renderFor(ALICE, "blob:alice-preview");
    expect(revoke).not.toHaveBeenCalled();
    renderFor(BOB);
    expect(revoke.mock.calls).toEqual([["blob:alice-preview"]]);
  });

  it("keeps it while the account stays the same", () => {
    renderFor(ALICE, "blob:alice-preview");
    renderFor(ALICE);
    expect(revoke).not.toHaveBeenCalled();
  });

  it("keeps what was chosen before the visit's first list arrived", () => {
    renderFor(null, "blob:early-preview");
    renderFor(ALICE);
    expect(revoke).not.toHaveBeenCalled();
  });
});
