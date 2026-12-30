import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type FakeCache, FakeCacheStorage } from "@/lib/share/fake-caches";
import { FIRST, keepRecord, keepShare, saveKept, SECOND, shareId } from "@/lib/share/fake-kept";
import { SHARE_CACHE } from "@/lib/share/store";

import { SaveProvider } from "../save-provider";
import { SettingsScreen } from "./settings-screen";

// Settings' line about the shares this phone keeps to be saved later
// (USE-402; docs/DESIGN.md, "Shares saved later"): signing out
// removes them. What is kept is made up, as a later version is planned to
// keep it.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {}, push() {}, replace() {}, prefetch() {} }) }));
vi.mock("@/lib/settings/manage", () => ({ getSkipAiByDefault: vi.fn(), setSkipAiByDefault: vi.fn() }));
vi.mock("@/lib/auth/actions", () => ({ signOutEverywhere: vi.fn(), signInAgain: vi.fn() }));
vi.mock("@/lib/tokens/manage", () => ({ createToken: vi.fn(), listTokens: vi.fn(), revokeToken: vi.fn() }));
vi.mock("@/lib/limits/actions", () => ({ getMyLimits: vi.fn() }));
vi.mock("@/lib/auth/second-step", () => ({ readSecondStep: vi.fn(), startSecondStep: vi.fn(), confirmSecondStep: vi.fn(), cancelSecondStepSetup: vi.fn(), turnOffSecondStep: vi.fn() }));

const NOW = Date.parse("2026-12-30T10:00:00Z");
const limits = { items: 3, itemsMax: 500, itemsToday: 1, itemsPerDay: 50, importCap: 40, filesBytes: null, filesBytesMax: null, resetsAt: "2026-12-31T00:00:00.000Z" };

let storage: FakeCacheStorage;
let cache: FakeCache;
let serviceWorker: EventTarget;

const settings = (owner: string) =>
  createElement(SaveProvider, null, createElement(SettingsScreen, { owner, email: "owner@example.com", initial: [], skipAiByDefault: false, searchSendsQueries: false, secondStep: { on: false, since: null }, signedInAt: null, serverNow: NOW, limits, importOnDevice: false }));
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
async function draw(owner = FIRST) {
  const view = render(settings(owner));
  await settle();
  return view;
}
const line = () => screen.queryByText(/kept on this phone/);

beforeEach(async () => {
  storage = new FakeCacheStorage();
  cache = await storage.open(SHARE_CACHE);
  vi.stubGlobal("caches", storage);
  serviceWorker = new EventTarget();
  Object.assign(serviceWorker, { getRegistration: async () => undefined });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("Settings, with shares kept on this phone", () => {
  it("says under the account how many wait and that signing out removes them, and never by itself", async () => {
    for (const n of [1, 2]) await keepShare(cache, n, FIRST, NOW);
    await keepShare(cache, 3, SECOND, NOW);
    await draw();
    expect(line()!.textContent).toBe("2 shares kept on this phone aren't saved yet. Signing out removes them.");
    expect(line()!.closest("[role=status], [role=alert], [aria-live]")).toBeNull();
    const signOut = screen.getByRole("button", { name: "Sign out" });
    const everywhere = screen.getByRole("button", { name: "Sign out everywhere" });
    expect(signOut.compareDocumentPosition(line()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line()!.compareDocumentPosition(everywhere) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("made-up");
  });

  it("says it for one share, and counts none that ended", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    await draw();
    expect(line()!.textContent).toBe("1 share kept on this phone isn't saved yet. Signing out removes it.");
  });

  it("is as today with none of this account's: the same page", async () => {
    await keepShare(cache, 1, SECOND, NOW);
    await keepRecord(cache, 2, FIRST, NOW);
    const view = await draw();
    expect(line()).toBeNull();
    const drawn = view.container.innerHTML;
    view.unmount();
    vi.stubGlobal("caches", undefined);
    Reflect.deleteProperty(navigator, "serviceWorker");
    expect((await draw()).container.innerHTML.replaceAll(/_r_\w+_/g, "")).toBe(drawn.replaceAll(/_r_\w+_/g, ""));
  });

  it("never shows one account's count to another that the page is drawn for next", async () => {
    await keepShare(cache, 1, FIRST, NOW);
    const view = await draw();
    expect(line()).toBeTruthy();
    act(() => view.rerender(settings(SECOND)));
    expect(line()).toBeNull();
    await settle();
    expect(line()).toBeNull();
  });

  it("follows what the share worker tells of a share, and goes with the last", async () => {
    for (const n of [1, 2]) await keepShare(cache, n, FIRST, NOW);
    await draw();
    for (const [n, text] of [[1, /^1 share kept/], [2, null]] as const) {
      await saveKept(cache, n, FIRST, NOW);
      serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "tuckaway-share", id: shareId(n), state: "saved" } }));
      await settle();
      if (text) expect(line()!.textContent).toMatch(text);
      else expect(line()).toBeNull();
    }
  });

  it("counts again when the browser itself brings the page back, with its whole document", async () => {
    for (const n of [1, 2]) await keepShare(cache, n, FIRST, NOW);
    await draw();
    // Saved while the document was put away: no word of it reached this page.
    await saveKept(cache, 1, FIRST, NOW);
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await settle();
    expect(line()!.textContent).toBe("1 share kept on this phone isn't saved yet. Signing out removes it.");
  });
});
