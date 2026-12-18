// Where the app is open, for the install guidance in settings and in the
// guide on home's empty state (docs/DESIGN.md, "Install guidance" and
// "First screen: ways to save (USE-107)"). Chrome offers
// installation itself; the app only says how and, when Chrome allows it,
// opens Chrome's own prompt.

export type Platform = "android" | "ios" | "desktop";

export type InstallPlace = "prompt" | "menu" | "installed" | "just_installed" | "ios" | "desktop";

export function platformOf(userAgent: string, maxTouchPoints: number): Platform {
  if (/Android/i.test(userAgent)) return "android";
  // An iPad asks for the desktop site and calls itself a Mac, but has a touch screen.
  if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)) return "ios";
  return "desktop";
}

export type InstallState = { platform: Platform; standalone: boolean; promptAvailable: boolean; justInstalled: boolean };

export function installPlace({ platform, standalone, promptAvailable, justInstalled }: InstallState): InstallPlace {
  if (justInstalled) return "just_installed";
  if (platform === "ios") return "ios";
  if (platform === "desktop") return "desktop";
  if (standalone) return "installed";
  return promptAvailable ? "prompt" : "menu";
}

export const INSTALL_COPY: Record<InstallPlace, string> = {
  prompt: "Install Tuckaway on this phone to save links and screenshots from any app's Share menu, in two taps.",
  menu: 'To save from any app\'s Share menu, install Tuckaway: in Chrome, open the menu (the three dots) and choose "Install app" or "Add to Home screen".',
  installed: "Tuckaway is installed on this phone. To save something, tap Share in any app, then Tuckaway.",
  just_installed: "Installed. Open Tuckaway from your home screen, then share to it from any app.",
  ios: "On iPhone and iPad, save from other apps with a Shortcut and a capture token. See Capture tokens below.",
  desktop: "Saving from other apps' Share menu works on Android. Open Tuckaway in Chrome on your phone to install it there.",
};

/**
 * Row 1 of the guide, "From any app" (USE-107): home's empty state and
 * `/guide`. Its own words, not the settings section's: the row's heading
 * already says where saving happens.
 */
export const GUIDE_SHARE_COPY: Record<InstallPlace, string> = {
  prompt: "Install Tuckaway on this phone. Then, in any app, tap Share and choose Tuckaway: two taps, and it's saved.",
  menu: 'Install Tuckaway on this phone: in Chrome, open the menu (the three dots) and choose "Install app" or "Add to Home screen". Then, in any app, tap Share and choose Tuckaway.',
  installed: "In any app, tap Share and choose Tuckaway. It saves at once.",
  just_installed: "Installed. Open Tuckaway from your home screen, then share to it from any app.",
  ios: "On iPhone and iPad, save from other apps with a Shortcut and a capture token.",
  desktop: "On an Android phone, open Tuckaway in Chrome and install it. Then, in any app, tap Share and choose Tuckaway.",
};

/** Chrome's install prompt event, which the DOM types do not include. */
export type InstallPromptEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

type Snapshot = { prompt: InstallPromptEvent | null; justInstalled: boolean };

// Chrome fires its event once, early in the page's life, so it is caught for
// the whole document and kept here until settings asks.
let snapshot: Snapshot = { prompt: null, justInstalled: false };
const listeners = new Set<() => void>();
let watching = false;

function set(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

/** Starts listening for Chrome's install events. Called once per document. */
export function watchInstallEvents(target: Pick<Window, "addEventListener">) {
  if (watching) return;
  watching = true;
  // Not prevented: Chrome's own install bar may still show, and the design works either way.
  target.addEventListener("beforeinstallprompt", (event) => set({ ...snapshot, prompt: event as InstallPromptEvent }));
  target.addEventListener("appinstalled", () => set({ prompt: null, justInstalled: true }));
}

export const installEvents = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => snapshot,
  /** After the prompt was used: Chrome offers it once per event. */
  used() {
    set({ ...snapshot, prompt: null });
  },
};
