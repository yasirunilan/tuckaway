import { describe, expect, it, vi } from "vitest";

import { GUIDE_SHARE_COPY, INSTALL_COPY, installEvents, installPlace, platformOf, watchInstallEvents, type InstallState } from "./install";

const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

describe("the platform", () => {
  it.each([
    [ANDROID, 5, "android"],
    [IPHONE, 5, "ios"],
    [MAC, 5, "ios"],
    [MAC, 0, "desktop"],
    [WINDOWS, 0, "desktop"],
  ] as const)("%s with %s touch points is %s", (agent, touches, platform) => {
    expect(platformOf(agent, touches)).toBe(platform);
  });
});

describe("the settings section", () => {
  const state = (part: Partial<InstallState>): InstallState => ({ platform: "android", standalone: false, promptAvailable: false, justInstalled: false, ...part });

  it.each([
    [state({ promptAvailable: true }), "prompt"],
    [state({}), "menu"],
    [state({ standalone: true }), "installed"],
    [state({ justInstalled: true }), "just_installed"],
    [state({ platform: "ios", promptAvailable: true }), "ios"],
    [state({ platform: "desktop", promptAvailable: true }), "desktop"],
  ] as const)("%j shows %s", (input, place) => {
    expect(installPlace(input)).toBe(place);
  });

  it("uses the design's words", () => {
    expect(INSTALL_COPY.prompt).toBe("Install Tuckaway on this phone to save links and screenshots from any app's Share menu, in two taps.");
    expect(INSTALL_COPY.installed).toBe("Tuckaway is installed on this phone. To save something, tap Share in any app, then Tuckaway.");
  });
});

describe("the guide's first row (USE-107)", () => {
  it("uses the design's words for every place", () => {
    expect(GUIDE_SHARE_COPY).toEqual({
      prompt: "Install Tuckaway on this phone. Then, in any app, tap Share and choose Tuckaway: two taps, and it's saved.",
      menu: 'Install Tuckaway on this phone: in Chrome, open the menu (the three dots) and choose "Install app" or "Add to Home screen". Then, in any app, tap Share and choose Tuckaway.',
      installed: "In any app, tap Share and choose Tuckaway. It saves at once.",
      just_installed: "Installed. Open Tuckaway from your home screen, then share to it from any app.",
      ios: "On iPhone and iPad, save from other apps with a Shortcut and a capture token.",
      desktop: "On an Android phone, open Tuckaway in Chrome and install it. Then, in any app, tap Share and choose Tuckaway.",
    });
  });

  it("says the same as settings once Tuckaway has just been installed", () => {
    expect(GUIDE_SHARE_COPY.just_installed).toBe(INSTALL_COPY.just_installed);
  });
});

describe("Chrome's install events", () => {
  it("keeps the offer until it is used, and notes an install", () => {
    const handlers = new Map<string, (event: Event) => void>();
    watchInstallEvents({ addEventListener: (type: string, handler: (event: Event) => void) => handlers.set(type, handler) } as Pick<Window, "addEventListener">);
    const heard = vi.fn();
    const stop = installEvents.subscribe(heard);
    const offer = Object.assign(new Event("beforeinstallprompt"), { prompt: async () => {}, userChoice: Promise.resolve({ outcome: "accepted" as const }) });
    handlers.get("beforeinstallprompt")!(offer);
    expect(installEvents.get().prompt).toBe(offer);
    expect(offer.defaultPrevented).toBe(false);
    installEvents.used();
    expect(installEvents.get().prompt).toBeNull();
    handlers.get("appinstalled")!(new Event("appinstalled"));
    expect(installEvents.get()).toEqual({ prompt: null, justInstalled: true });
    expect(heard).toHaveBeenCalledTimes(3);
    stop();
  });
});
