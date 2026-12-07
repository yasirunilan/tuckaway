import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INITIAL_SAVE_STATE } from "@/lib/save/state";

import { SaveProvider, useSave } from "./save-provider";

// The provider's part in letting image previews go (USE-43): it hands the
// keeper the browser's own revoke and tells it the owner of the shared state.
// The keeper's rules are tested in src/lib/save/previews.test.ts; this fails
// if the provider stops telling it. React is mocked as one mounted provider
// behaves across renders: state keeps its first value, and an effect runs only
// when one of its dependencies changed, so a provider that drops `state.owner`
// from the effect's dependencies, or makes a new keeper on every render, fails.

const hooks = vi.hoisted(() => ({ states: [] as unknown[], deps: [] as (readonly unknown[] | undefined)[], s: 0, e: 0 }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    const at = hooks.s++;
    if (!(at in hooks.states)) hooks.states[at] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return [hooks.states[at], () => {}];
  },
  useEffect: (effect: () => void, deps?: readonly unknown[]) => {
    const at = hooks.e++;
    const before = hooks.deps[at];
    if (deps && before && deps.length === before.length && deps.every((dep, k) => Object.is(dep, before[k]))) return;
    hooks.deps[at] = deps;
    effect();
  },
}));

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

/** Renders the provider for `owner`, with a child that makes a preview when given one. */
function renderFor(owner: string | null, preview?: string) {
  function Child() {
    const { previews } = useSave();
    if (preview) previews.track(preview);
    return null;
  }
  hooks.s = 0;
  hooks.e = 0;
  renderToStaticMarkup(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, owner } }, createElement(Child)));
}

let revoke: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  hooks.states = [];
  hooks.deps = [];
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
