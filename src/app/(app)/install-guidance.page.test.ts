import { act, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusWhenGone } from "../../../tests/focus-when-gone";

// Where focus goes when "Install Tuckaway" is pressed (USE-399,
// docs/DESIGN.md, "Install guidance"): the button goes with Chrome's offer,
// before its prompt is answered.

vi.mock("next/link", () => ({ default: ({ href, children }: { href: unknown; children?: ReactNode }) => createElement("a", { href: String(href) }, children) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {} }) }));

const ANDROID = "Mozilla/5.0 (Linux; Android 17; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36";
const FACTS = { skipAi: false, searchSendsQueries: false, privacyUrl: null };

beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  ["in Settings", "settings", 2, "Save from other apps"],
  ["in home's guide", "home", 3, "From any app"],
  ["on /guide", "page", 2, "From any app"],
] as const)('"Install Tuckaway" %s', (_where, place, level, name) => {
  const button = () => screen.getByRole("button", { name: "Install Tuckaway" });
  const heading = () => screen.getByRole("heading", { level, name });
  let close: () => void;
  /** What had focus as Chrome's prompt opened. */
  let atPrompt: Element | null;
  /** Chrome offers installation. */
  const offer = () =>
    act(async () => {
      const prompt = () => {
        atPrompt = document.activeElement;
        return new Promise<void>((resolve) => (close = resolve));
      };
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), { prompt, userChoice: new Promise(() => {}) }));
    });

  /** Pressed: Chrome's prompt is open, and gives back where focus was once the button was gone. */
  async function pressed() {
    // The device is read, and Chrome's offer kept, once for the whole document.
    vi.resetModules();
    const [{ InstallSection }, { WaysToSave }, { SaveProvider }, { watchInstallEvents }] = await Promise.all([
      import("./install-guidance"),
      import("./ways-to-save"),
      import("./save-provider"),
      import("@/lib/share/install"),
    ]);
    watchInstallEvents(window);
    render(createElement(SaveProvider, null, place === "settings" ? createElement(InstallSection) : createElement(WaysToSave, { facts: FACTS, place })));
    atPrompt = null;
    await offer();
    const install = button();
    act(() => install.focus());
    return focusWhenGone(install, () => install.click());
  }

  it("moves focus to the heading above it before Chrome's prompt opens, without scrolling", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const focused = await pressed();
    expect(focused).toBe(heading());
    expect(atPrompt).toBe(heading());
    expect(focus.mock.contexts.at(-1)).toBe(heading());
    expect(focus.mock.lastCall).toEqual([{ preventScroll: true }]);
    // The pretend browser gives focus to any element, Chrome to a heading only with this.
    expect(heading().getAttribute("tabindex")).toBe("-1");
    expect(heading().className).toContain("outline-none");
  });

  it("leaves it there after a no, and when Chrome offers installation again", async () => {
    await pressed();
    await act(async () => close());
    expect(document.activeElement).toBe(heading());
    await offer();
    expect(button()).toBeTruthy();
    expect(document.activeElement).toBe(heading());
  });

  it("moves on to the sentence that says so once Tuckaway is installed", async () => {
    await pressed();
    await act(async () => close());
    await act(async () => void window.dispatchEvent(new Event("appinstalled")));
    expect(document.activeElement).toBe(screen.getByRole("status"));
    expect(document.activeElement?.textContent).toMatch(/^Installed\. /);
  });
});
