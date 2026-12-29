import { act, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHARE_WORKER_SCOPE, SHARE_WORKER_URL, ShareWorker } from "./share-worker";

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
});

const load = () => act(async () => render(createElement(ShareWorker)));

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
