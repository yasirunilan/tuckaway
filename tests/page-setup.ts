import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// For the `page` project: components mounted in happy-dom (USE-35). The rules
// for writing these tests are in CONTRIBUTING.md, "Page tests".

// React warns about updates outside `act` unless it is told it runs in tests.
const globals = globalThis as Record<string, unknown>;
globals.IS_REACT_ACT_ENVIRONMENT = true;

// Testing Library waits with `setTimeout(0)`, and can only move a clock it
// knows by the name `jest`. Without this, a press under `vi.useFakeTimers()`
// waits for a timer that never fires, until the test times out. Tests with
// fake timers also pass `advanceTimers: vi.advanceTimersByTime` to
// `userEvent.setup`.
globals.jest = { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) };

// No page test reaches the network. happy-dom's own `fetch` makes real
// requests, so it is replaced by a stub that refuses; each test passes its own
// with `vi.stubGlobal("fetch", …)`. The app's request code catches what fetch
// throws, so a refusal is also recorded and fails the test after it ends.
const reached: string[] = [];

function refuse(what: string): never {
  reached.push(what);
  throw new Error(`A page test reached the network (${what}). Stub it with vi.stubGlobal.`);
}

const noFetch = (input: unknown) => refuse(`fetch ${String(input)}`);
class NoXMLHttpRequest {
  constructor() {
    refuse("XMLHttpRequest");
  }
}
class NoWebSocket {
  constructor(url: unknown) {
    refuse(`WebSocket ${String(url)}`);
  }
}

function refuseNetwork() {
  for (const target of new Set([globalThis, window])) {
    Object.assign(target, { fetch: noFetch, XMLHttpRequest: NoXMLHttpRequest, WebSocket: NoWebSocket });
  }
}

refuseNetwork();

// One hook, in this order, so that a test that reached the network still
// leaves an empty page behind for the next one.
afterEach(() => {
  // Testing Library cleans up by itself only when vitest's globals are on,
  // and they are off here.
  cleanup();
  vi.unstubAllGlobals();
  // Back to the refusing stubs, whatever a test put in their place: also a
  // fetch assigned directly, which `unstubAllGlobals` does not know about.
  refuseNetwork();
  if (reached.length === 0) return;
  const what = reached.splice(0).join(", ");
  throw new Error(`A page test reached the network: ${what}. Stub it with vi.stubGlobal.`);
});
