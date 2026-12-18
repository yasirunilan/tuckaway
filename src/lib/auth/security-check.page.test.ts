import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSecurityCheck, TAKE_WAIT_MS, TURNSTILE_SCRIPT_URL, type TurnstileApi, type WidgetOptions } from "./security-check";

// The security check's widget in the browser (USE-103), with a stand-in for
// Cloudflare's script: what it is rendered with, that a token is handed over
// once and the widget then reset, why `take()` had none, and how the script
// is added. Nothing here loads Cloudflare's script: the page settings forbid
// loading script files, and every widget test passes its own stand-in.

type Fake = TurnstileApi & { options: WidgetOptions | null; resets: number; removed: string[]; container: HTMLElement | null };

function fakeTurnstile(widgetId: string | null = "w1"): Fake {
  const fake: Fake = {
    options: null,
    resets: 0,
    removed: [],
    container: null,
    render(container, options) {
      fake.container = container;
      fake.options = options;
      return widgetId;
    },
    reset() {
      fake.resets += 1;
    },
    remove(id) {
      fake.removed.push(id);
    },
  };
  return fake;
}

/** A check mounted on a fresh element, with Cloudflare's stand-in loaded. */
async function mounted(fake = fakeTurnstile(), action: "sign_in" | "sign_up" | "delete_account" = "sign_in") {
  const check = createSecurityCheck({ siteKey: "1x00000000000000000000BB", action, loadApi: async () => fake });
  const unmount = check.mount(document.createElement("div"));
  await Promise.resolve();
  await Promise.resolve();
  return { check, fake, unmount, options: () => fake.options! };
}

afterEach(() => {
  vi.useRealTimers();
  delete window.turnstile;
  document.head.querySelectorAll("script").forEach((script) => script.remove());
});

describe("the widget's settings", () => {
  it("renders once, with the designer's options and the page's action", async () => {
    const { fake, options } = await mounted(fakeTurnstile(), "sign_up");
    expect(fake.container).toBeInstanceOf(HTMLElement);
    const { callback, ...rest } = options();
    expect(typeof callback).toBe("function");
    expect(Object.fromEntries(Object.entries(rest).filter(([, value]) => typeof value !== "function"))).toEqual({
      sitekey: "1x00000000000000000000BB",
      action: "sign_up",
      appearance: "interaction-only",
      execution: "render",
      size: "flexible",
      theme: "auto",
      language: "en",
      "refresh-expired": "auto",
      "refresh-timeout": "auto",
      retry: "auto",
      "retry-interval": 8000,
      "feedback-enabled": false,
      "response-field": false,
    });
    // Left at Cloudflare's defaults: the frame's tab stop and its privacy and help links.
    for (const name of ["tabindex", "offlabel-show-privacy", "offlabel-show-help", "cData"]) expect(options()).not.toHaveProperty(name);
  });

  it.each([
    [299, "compact"],
    [272, "compact"],
    [224, "compact"],
    [300, "flexible"],
    [400, "flexible"],
    [0, "flexible"],
  ])("draws a %ipx slot as %s, so the box never overflows a narrow column", async (width, size) => {
    const fake = fakeTurnstile();
    const check = createSecurityCheck({ siteKey: "k", action: "sign_in", loadApi: async () => fake });
    const container = document.createElement("div");
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);
    check.mount(container);
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.options?.size).toBe(size);
  });

  it("removes the widget when its page goes", async () => {
    const { fake, unmount } = await mounted();
    unmount();
    expect(fake.removed).toEqual(["w1"]);
  });
});

describe("take()", () => {
  it("hands over the live token once, and resets the widget so it makes the next one", async () => {
    const { check, fake, options } = await mounted();
    options().callback("token-1");
    expect(await check.take()).toEqual({ token: "token-1" });
    expect(fake.resets).toBe(1);
    options().callback("token-2");
    expect(await check.take()).toEqual({ token: "token-2" });
    expect(fake.resets).toBe(2);
  });

  it("never hands the same token over twice: the next take waits for the widget's next one", async () => {
    vi.useFakeTimers();
    try {
      const { check, options } = await mounted();
      options().callback("token-1");
      expect(await check.take()).toEqual({ token: "token-1" });
      const next = check.take();
      expect(check.waiting()).toBe(true);
      options().callback("token-2");
      expect(await next).toEqual({ token: "token-2" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a token that is still being made, and is waiting meanwhile", async () => {
    const { check, options } = await mounted();
    const seen: boolean[] = [];
    check.subscribe(() => seen.push(check.waiting()));
    const taken = check.take();
    expect(check.waiting()).toBe(true);
    options().callback("late-token");
    expect(await taken).toEqual({ token: "late-token" });
    expect(check.waiting()).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it("gives a second press during the wait the same answer, not a second token", async () => {
    const { check, options } = await mounted();
    const first = check.take();
    const second = check.take();
    expect(second).toBe(first);
    options().callback("only-token");
    expect(await first).toEqual({ token: "only-token" });
  });

  it("gives up after 30 seconds: unfinished while Cloudflare's box shows", async () => {
    vi.useFakeTimers();
    const { check, options } = await mounted();
    options()["before-interactive-callback"]();
    const taken = check.take();
    await vi.advanceTimersByTimeAsync(TAKE_WAIT_MS - 1);
    expect(check.waiting()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await taken).toEqual({ token: undefined, missing: "unfinished" });
    expect(TAKE_WAIT_MS).toBe(30_000);
  });

  it("counts the box as showing when the slot measures it, too", async () => {
    vi.useFakeTimers();
    const { check } = await mounted();
    check.setShowing(true);
    const taken = check.take();
    await vi.advanceTimersByTimeAsync(TAKE_WAIT_MS);
    expect(await taken).toEqual({ token: undefined, missing: "unfinished" });
  });

  it("gives up after 30 seconds: unavailable when no box showed, as while the script still loads", async () => {
    vi.useFakeTimers();
    const check = createSecurityCheck({ siteKey: "k", action: "sign_in", loadApi: () => new Promise(() => {}) });
    check.mount(document.createElement("div"));
    const taken = check.take();
    await vi.advanceTimersByTimeAsync(TAKE_WAIT_MS);
    expect(await taken).toEqual({ token: undefined, missing: "unavailable" });
  });

  it("answers unavailable at once when the script failed to load", async () => {
    const check = createSecurityCheck({ siteKey: "k", action: "sign_in", loadApi: async () => Promise.reject(new Error("blocked")) });
    check.mount(document.createElement("div"));
    await Promise.resolve();
    await Promise.resolve();
    expect(await check.take()).toEqual({ token: undefined, missing: "unavailable" });
    expect(check.waiting()).toBe(false);
  });

  it("ends a wait at once when the widget fails meanwhile", async () => {
    const { check, options } = await mounted();
    const taken = check.take();
    expect(options()["error-callback"]()).toBe(false);
    expect(await taken).toEqual({ token: undefined, missing: "unavailable" });
  });

  it("answers unavailable for a browser Cloudflare does not support", async () => {
    const { check, options } = await mounted();
    options()["unsupported-callback"]();
    expect(await check.take()).toEqual({ token: undefined, missing: "unavailable" });
  });

  it("answers unavailable when the widget could not be drawn", async () => {
    const { check } = await mounted(fakeTurnstile(null));
    expect(await check.take()).toEqual({ token: undefined, missing: "unavailable" });
  });

  it("recovers when Cloudflare's own retry brings a token after an error", async () => {
    const { check, options } = await mounted();
    options()["error-callback"]();
    options().callback("after-retry");
    expect(await check.take()).toEqual({ token: "after-retry" });
  });

  it("does not hand over an expired token", async () => {
    vi.useFakeTimers();
    const { check, options } = await mounted();
    options().callback("old");
    options()["expired-callback"]();
    const taken = check.take();
    options().callback("fresh");
    expect(await taken).toEqual({ token: "fresh" });
  });

  it("forgets the token when its page goes", async () => {
    vi.useFakeTimers();
    const { check, options, unmount } = await mounted();
    options().callback("left-behind");
    unmount();
    const taken = check.take();
    await vi.advanceTimersByTimeAsync(TAKE_WAIT_MS);
    expect(await taken).toEqual({ token: undefined, missing: "unavailable" });
  });
});

describe("loadTurnstile", () => {
  // What the page adds is kept here, not put in the document, where the test
  // page would refuse to load it at once.
  let added: HTMLScriptElement[];
  // A fresh copy of the module for each test, as for each page load.
  let loadTurnstile: typeof import("./security-check").loadTurnstile;

  beforeEach(async () => {
    vi.resetModules();
    ({ loadTurnstile } = await import("./security-check"));
    const own = document.createElement("script");
    own.setAttribute("nonce", "page-nonce-AAAAAAAAAAAAAAAA");
    document.head.append(own);
    added = [];
    vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
      added.push(...(nodes as HTMLScriptElement[]));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("adds Cloudflare's explicit-render script once, async, with the page's nonce", async () => {
    const first = loadTurnstile();
    const second = loadTurnstile();
    expect(second).toBe(first);
    expect(added).toHaveLength(1);
    expect(added[0].src).toBe(TURNSTILE_SCRIPT_URL);
    expect(TURNSTILE_SCRIPT_URL).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
    expect(added[0].async).toBe(true);
    expect(added[0].getAttribute("nonce")).toBe("page-nonce-AAAAAAAAAAAAAAAA");
    const api = fakeTurnstile();
    window.turnstile = api;
    added[0].dispatchEvent(new Event("load"));
    expect(await first).toBe(api);
    // Once loaded, no script is added again.
    expect(await loadTurnstile()).toBe(api);
  });

  it("fails when the script is blocked, and tries again on the next page", async () => {
    const first = loadTurnstile();
    const [script] = added;
    script.dispatchEvent(new Event("error"));
    await expect(first).rejects.toThrow();
    const again = loadTurnstile();
    expect(again).not.toBe(first);
    expect(added).toHaveLength(2);
    again.catch(() => {});
  });
});
