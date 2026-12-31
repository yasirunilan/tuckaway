import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHARE_WORKER_SCOPE, SHARE_WORKER_URL } from "@/lib/share/ask-worker";
import { FakeCacheStorage } from "@/lib/share/fake-caches";
import { FIRST, keepRecord, keepShare, shareId } from "@/lib/share/fake-kept";
import { MAX_AGE_MS, metaKey, SHARE_CACHE } from "@/lib/share/inbox";
import { recordKey } from "@/lib/share/store";

import { ShareWorker } from "./share-worker";

// Every page of the app registers the share worker, and in a browser that has
// it asks once per page load for a newer one (USE-388). In Chrome, with the
// built app: tests/built/share-worker-update.test.ts.

const register = vi.fn<(url: string, options: RegistrationOptions) => Promise<unknown>>();
const update = vi.fn<() => Promise<unknown>>();

beforeEach(() => {
  register.mockReset();
  update.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { register } });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllGlobals();
});

const load = () => act(async () => render(createElement(ShareWorker)));

/** The page is hidden, or seen again. Gives it a moment, for what must not happen then. */
function turn(to: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(to);
  document.dispatchEvent(new Event("visibilitychange"));
  return new Promise((resolve) => setTimeout(resolve, 10));
}

describe("the share worker's registration", () => {
  it("is for /share only, and never from the browser's cache", async () => {
    register.mockResolvedValue({ active: null, update });
    await load();
    expect(register.mock.calls).toEqual([[SHARE_WORKER_URL, { scope: SHARE_WORKER_SCOPE, updateViaCache: "none" }]]);
    expect([SHARE_WORKER_URL, SHARE_WORKER_SCOPE]).toEqual(["/sw.js", "/share"]);
  });

  it("asks once for a newer worker in a browser that has one, however often the page draws", async () => {
    register.mockResolvedValue({ active: {}, update });
    const page = await load();
    await act(async () => page.rerender(createElement(ShareWorker)));
    expect(register).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("doesn't ask on a first visit, when the worker was fetched just now", async () => {
    register.mockResolvedValue({ active: null, update });
    await load();
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["the registration", () => register.mockRejectedValue(new TypeError("Failed to register"))],
    [
      "the question",
      () => {
        register.mockResolvedValue({ active: {}, update });
        update.mockRejectedValue(new TypeError("Failed to update"));
      },
    ],
  ])("leaves the page as it is when %s fails, as it does offline", async (_what, fail) => {
    fail();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const page = await load();
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(page.container.innerHTML).toBe("");
  });

  it("draws nothing and throws nothing in a browser with no service workers", async () => {
    Reflect.deleteProperty(navigator, "serviceWorker");
    expect((await load()).container.innerHTML).toBe("");
  });
});

// USE-404: Chrome tries by itself only three times.
describe("the shares that this phone keeps to be saved later", () => {
  const getRegistration = vi.fn();
  let posted: unknown[];
  let storage: FakeCacheStorage;

  beforeEach(() => {
    posted = [];
    const active = {
      postMessage: (request: unknown, [port]: MessagePort[]) => {
        posted.push(request);
        port.postMessage(true);
      },
    };
    register.mockResolvedValue({ active, update });
    getRegistration.mockReset().mockResolvedValue({ active });
    Object.assign(navigator.serviceWorker, { getRegistration });
    storage = new FakeCacheStorage();
    vi.stubGlobal("caches", storage.asCacheStorage());
  });

  it("are sent by the worker, which every page asks once as it loads", async () => {
    await keepShare(await storage.open(SHARE_CACHE), 1, FIRST, Date.now());
    const page = await load();
    await vi.waitFor(() => expect(posted).toEqual([{ type: "send" }]));
    await act(async () => page.rerender(createElement(ShareWorker)));
    expect(posted).toEqual([{ type: "send" }]);
  });

  it("are sent when the page is seen again too, and not as it is left: opening the app may load no page", async () => {
    const page = await load();
    await keepShare(await storage.open(SHARE_CACHE), 1, FIRST, Date.now());
    await turn("hidden");
    expect(posted).toEqual([]);
    await turn("visible");
    await vi.waitFor(() => expect(posted).toEqual([{ type: "send" }]));
    page.unmount();
    await turn("visible");
    expect(posted).toEqual([{ type: "send" }]);
  });

  it("leave the worker alone when there are none, as on nearly every page, and make no store", async () => {
    await load();
    document.dispatchEvent(new Event("visibilitychange"));
    await keepRecord(await storage.open(SHARE_CACHE), 1, FIRST, Date.now());
    await load();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(posted).toEqual([]);
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it("leave the page as it is when the store can't be read, or no worker answers", async () => {
    vi.spyOn(storage, "has").mockRejectedValueOnce(new Error("made up"));
    expect((await load()).container.innerHTML).toBe("");
    await keepShare(await storage.open(SHARE_CACHE), 1, FIRST, Date.now());
    getRegistration.mockRejectedValue(new Error("made up"));
    expect((await load()).container.innerHTML).toBe("");
  });
});

describe("the shares that wait on the device", () => {
  // The installed app may only be brought to the front (USE-404). The website says that what is over goes the next time Tuckaway is opened.
  it("and the records of those kept are tidied when the page is seen again too, without the worker", async () => {
    register.mockResolvedValue({ active: null, update });
    const getRegistration = vi.fn();
    Object.assign(navigator.serviceWorker, { getRegistration });
    const storage = new FakeCacheStorage();
    vi.stubGlobal("caches", storage.asCacheStorage());
    await load();
    const cache = await storage.open(SHARE_CACHE);
    await keepRecord(cache, 1, FIRST, Date.now(), { until: Date.now() - 1 });
    await keepRecord(cache, 2, FIRST, Date.now(), { until: Date.now() + 60_000 });
    await turn("hidden");
    expect(cache.paths()).toEqual([recordKey(shareId(1)), recordKey(shareId(2))]);
    await turn("visible");
    await vi.waitFor(() => expect(cache.paths()).toEqual([recordKey(shareId(2))]));
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it("are tidied as the page loads: one past its time goes, one that has just arrived stays (USE-400)", async () => {
    register.mockResolvedValue({ active: null, update });
    const [old, arriving] = ["0b9f3c1e-2a4d-4c5e-8f6a-7b8c9d0e1f2a", "1c8e2b0d-3a5f-4d6e-9b7c-8a9b0c1d2e3f"];
    const description = (id: string, receivedAt: number) => Response.json({ id, receivedAt, title: "", text: "a made-up note", url: "", problem: null, fileType: null, fileSize: null, fileCount: 0 });
    const storage = new FakeCacheStorage();
    const cache = await storage.open(SHARE_CACHE);
    await cache.put(metaKey(old), description(old, Date.now() - MAX_AGE_MS - 1));
    vi.stubGlobal("caches", storage.asCacheStorage());
    const keys = cache.keys.bind(cache);
    vi.spyOn(cache, "keys").mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await cache.put(metaKey(arriving), description(arriving, Date.now()));
      return keys();
    });
    await load();
    await vi.waitFor(() => expect(cache.paths()).toEqual([metaKey(arriving)]));
  });
});
