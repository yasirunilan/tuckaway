import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { KeptGuard } from "./kept-guard";

// What a page drawn for an account tells this phone (USE-389). What then goes
// is tested in kept-guard-store.page.test.ts, and in src/lib/share/.

const { steps, state } = vi.hoisted(() => ({ steps: [] as string[], state: { marker: false, over: false, held: [] as (() => void)[] | null } }));
/** Takes its time when the test holds it. */
const step = vi.hoisted(() => async (name: string) => {
  steps.push(name);
  if (state.held) await new Promise<void>((resolve) => state.held!.push(resolve));
});
vi.mock("@/lib/auth/marker-cookies", () => ({ markerIsHere: () => state.marker, overIsHere: () => state.over, removeMarkers: () => void steps.push("markers") }));
vi.mock("@/lib/import/writer", () => ({ markSignedOut: (now: number) => void steps.push(`signed out, ${typeof now}`) }));
vi.mock("@/lib/import/device-store", () => ({ clearAllImportRecords: () => step("import records") }));
vi.mock("@/lib/share/sign-out", () => ({ emptyKept: (account: string | null, over: boolean) => step(`empty for ${account}${over ? ", for certain" : ""}`), keepOnlyFor: (account: string) => step(account) }));

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";
const guard = (account: Promise<string | null>) => createElement(KeptGuard, { account });

beforeEach(() => {
  steps.length = 0;
  state.marker = false;
  state.over = false;
  state.held = null;
});

describe("a page that loads for an account", () => {
  it("has everything kept for another account go, once, empties nothing with no marker there, and draws nothing", async () => {
    const { container } = render(guard(Promise.resolve(FIRST)));
    await act(async () => {});
    expect(steps).toEqual([FIRST]);
    expect(container.innerHTML).toBe("");
  });

  it("waits for the server's answer", async () => {
    let answer: (account: string | null) => void = () => {};
    render(guard(new Promise((resolve) => (answer = resolve))));
    await act(async () => {});
    expect(steps).toEqual([]);
    await act(async () => answer(FIRST));
    expect(steps).toEqual([FIRST]);
  });

  // React's own promise for a value from the server: its `then` gives nothing back.
  it("takes the server's promise as React hands it over", async () => {
    const fromServer = { then: (resolve: (account: string) => void) => void resolve(FIRST) } as unknown as Promise<string | null>;
    render(guard(fromServer));
    await act(async () => {});
    expect(steps).toEqual([FIRST]);
  });

  it("does nothing when no one is signed in, and leaves a marker to the sign-in page", async () => {
    state.marker = true;
    render(guard(Promise.resolve(null)));
    await act(async () => {});
    expect(steps).toEqual([]);
  });

  // As after "Try again", or an action that signs out: its reply sets a marker.
  it("says nothing more when the layout is drawn again for the same account, or for none", async () => {
    const view = render(guard(Promise.resolve(FIRST)));
    await act(async () => {});
    for (const answer of [FIRST, null, FIRST]) {
      view.rerender(guard(Promise.resolve(answer)));
      await act(async () => {});
    }
    expect(steps).toEqual([FIRST]);
  });

  it("says it again for another account, and for the first answer that names one", async () => {
    const view = render(guard(Promise.resolve(null)));
    await act(async () => {});
    for (const answer of [FIRST, SECOND]) {
      view.rerender(guard(Promise.resolve(answer)));
      await act(async () => {});
    }
    expect(steps).toEqual([FIRST, SECOND]);
  });

  it("leaves out an answer that comes after the layout was drawn again", async () => {
    let answer: (account: string | null) => void = () => {};
    const view = render(guard(new Promise((resolve) => (answer = resolve))));
    view.rerender(guard(Promise.resolve(SECOND)));
    await act(async () => answer(FIRST));
    expect(steps).toEqual([SECOND]);
  });
});

// A session that has just ended elsewhere can still have a page drawn for it.
describe("a page that loads for an account while a sign-out marker is there", () => {
  const ASKED = ["signed out, number", "import records", "empty for null", FIRST];

  it("does what the marker asks, for the account the phone remembers, then lets go of every other's, and deletes the marker last", async () => {
    state.marker = true;
    render(guard(Promise.resolve(FIRST)));
    await act(async () => {});
    expect(steps).toEqual([...ASKED, "markers"]);
  });

  it("passes on whether the marker is certain", async () => {
    state.marker = true;
    state.over = true;
    render(guard(Promise.resolve(FIRST)));
    await act(async () => {});
    expect(steps).toEqual(["signed out, number", "import records", "empty for null, for certain", FIRST, "markers"]);
  });

  it("keeps the marker until all of it is done, so a page closed meanwhile leaves it for the sign-in page", async () => {
    state.marker = true;
    state.held = [];
    render(guard(Promise.resolve(FIRST)));
    await act(async () => {});
    expect(steps).toEqual(ASKED);
    const [imports, emptied, kept] = state.held;
    for (const done of [imports, kept]) {
      await act(async () => done());
      expect(steps).toEqual(ASKED);
    }
    await act(async () => emptied());
    expect(steps).toEqual([...ASKED, "markers"]);
  });
});
