import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EyeOffIcon, InfoIcon } from "@/components/icons";
import type { AiNoteFacts } from "@/lib/guide/ai-note";
import { resetOpened } from "@/lib/items/opened";

import { focusWhenGone } from "../../../tests/focus-when-gone";
import { LANDING_MS } from "./answer-region";

// The guide (USE-107) on a simulated page: what a screen reader meets and in
// which order, the first row by device, "Save something" and where focus goes
// after the first save, and that nothing is stored to show it. Since USE-175
// also the AI note's search sentence and icon in every state, and which
// action may hyphenate its label. How it looks at each width and text size
// is checked by hand in a browser (docs/ARCHITECTURE.md, "How behaviour is
// tested").

// Opening the sheet warms the save's function with a request of its own
// (USE-172), which these tests leave out.
vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
// Outside the App Router a Link has no router to talk to; a plain link keeps its address and its attributes, and a press calls its onNavigate.
vi.mock("next/link", () => ({
  default: ({ href, children, className, onNavigate }: { href: unknown; children?: ReactNode; className?: string; onNavigate?: () => void }) =>
    createElement("a", { href: String(href), className, onClick: (event: Event) => (event.preventDefault(), onNavigate?.()) }, children),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, back() {} }) }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-18T12:00:00Z");
const POLICY = "https://usetuckaway.example/privacy";
const FACTS: AiNoteFacts = { skipAi: false, searchSendsQueries: true, privacyUrl: POLICY };

const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

/** The device as the page reads it: its user agent, and whether it is open from the home screen. */
function onDevice(agent: string, standalone = false) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  vi.spyOn(navigator, "maxTouchPoints", "get").mockReturnValue(agent === WINDOWS ? 0 : 5);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: standalone && query === "(display-mode: standalone)", media: query, addEventListener() {}, removeEventListener() {} }));
}

/**
 * Fresh modules for each draw: the device is read once per document, and
 * Chrome's install offer is kept for the whole document too.
 */
async function modules() {
  vi.resetModules();
  const [{ ItemList }, { AddControl, TopBarSave }, { SaveProvider }, { WaysToSave }, install, opened] = await Promise.all([
    import("./item-list"),
    import("./add-control"),
    import("./save-provider"),
    import("./ways-to-save"),
    import("@/lib/share/install"),
    import("@/lib/items/opened"),
  ]);
  return { ItemList, AddControl, TopBarSave, SaveProvider, WaysToSave, install, opened };
}

/** Home with nothing saved, as the page draws it: the top bar's Save, the list, then the floating Save and its sheet. */
async function drawHome(facts: AiNoteFacts = FACTS) {
  const { ItemList, AddControl, TopBarSave, SaveProvider } = await modules();
  render(
    createElement(
      SaveProvider,
      null,
      createElement("header", null, createElement(TopBarSave)),
      createElement("main", null, createElement(ItemList, { owner: OWNER, initial: { items: [], nextCursor: null }, serverNow: NOW, guide: facts }), createElement(AddControl)),
    ),
  );
  // The first render in the browser draws the device's row.
  await act(async () => {});
}

async function drawGuide(place: "home" | "page", facts: AiNoteFacts = FACTS) {
  const found = await modules();
  render(createElement(found.SaveProvider, null, createElement("main", null, createElement(found.WaysToSave, { facts, place }))));
  await act(async () => {});
  return found;
}

const shareRow = () => screen.getByRole("heading", { name: "From any app" }).closest("li")!;

beforeEach(() => {
  resetOpened();
  onDevice(ANDROID);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("home with nothing saved: the guide", () => {
  it("is read in the design's order: the heading, the paragraph, the AI note, then each way with its heading, sentence and action", async () => {
    await drawHome();
    const main = document.querySelector("main")!;
    const headings = within(main).getAllByRole("heading");
    expect(headings.map((heading) => [heading.tagName, heading.textContent])).toEqual([
      ["H2", "Save your first item"],
      ["H3", "What's sent to an AI provider"],
      ["H3", "From any app"],
      ["H3", "With the Save button"],
      ["H3", "Screenshots you already have"],
    ]);
    const text = main.textContent!;
    const order = ["Save your first item", "Keep links, notes and screenshots here. When you need one, search for it.", "What's sent to an AI provider", "From any app", "With the Save button", "Save something", "Screenshots you already have", "Import screenshots"].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    // "list, 3 items", and nothing else on home is a list.
    const list = within(main).getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    // The floating Save button comes after the guide.
    expect(headings[4].compareDocumentPosition(screen.getAllByRole("button", { name: "Save" }).at(-1)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("says what is sent above the ways, with the design's words and its two links", async () => {
    await drawHome();
    const note = screen.getByRole("heading", { name: "What's sent to an AI provider" }).nextElementSibling!;
    expect(note.textContent).toBe(
      "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. To keep new items from it, turn on Don't analyze new items in Settings; the privacy policy (opens in a new tab) names the providers.",
    );
    const setting = within(note as HTMLElement).getByRole("link", { name: "Don't analyze new items" });
    expect(setting.getAttribute("href")).toBe("/settings#new-items");
    const policy = within(note as HTMLElement).getByRole("link", { name: "privacy policy (opens in a new tab)" });
    expect([policy.getAttribute("href"), policy.getAttribute("target"), policy.getAttribute("rel")]).toEqual([POLICY, "_blank", "noopener noreferrer"]);
    // Before the first way: read before any of them is used.
    expect(note.compareDocumentPosition(screen.getByRole("list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says that what is typed in search is sent when the setting can't be read and an embedding model is set (USE-175)", async () => {
    await drawHome({ skipAi: null, searchSendsQueries: true, privacyUrl: POLICY });
    const note = screen.getByRole("heading", { name: "What's sent to an AI provider" }).nextElementSibling!;
    expect(note.textContent).toBe(
      "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. If Don't analyze new items is on in Settings, what you save isn't sent, but what you type in search is still sent; the privacy policy (opens in a new tab) names the providers.",
    );
    // Both sentences name search: without either, the setting could be read as keeping searches private.
    const [sent, setting] = note.textContent!.split(/(?<=\.) /);
    expect(sent).toMatch(/what you type in search are sent/);
    expect(setting).toMatch(/what you type in search is still sent/);
    expect(within(note as HTMLElement).getByRole("link", { name: "Don't analyze new items" }).getAttribute("href")).toBe("/settings#new-items");
  });

  it("gives every action its name from its text, never from aria-label", async () => {
    await drawHome();
    const list = within(screen.getByRole("list"));
    const actions = [...list.getAllByRole("button"), ...list.getAllByRole("link")];
    expect(actions.map((action) => action.textContent)).toEqual(["Save something", "Import screenshots"]);
    for (const action of actions) {
      expect(action.hasAttribute("aria-label")).toBe(false);
      expect(action.textContent).not.toBe("");
    }
    expect(screen.getByRole("link", { name: "Import screenshots" }).getAttribute("href")).toBe("/import");
  });

  it("hyphenates only \"Import screenshots\", the one label with a word too long for its button, so the others still break at a space (USE-175)", async () => {
    onDevice(IPHONE);
    await drawHome();
    const list = within(screen.getByRole("list"));
    const actions = [...list.getAllByRole("button"), ...list.getAllByRole("link")];
    // Breaking anywhere stays every action's last resort.
    expect(actions.map((action) => [action.textContent, action.classList.contains("hyphens-auto"), action.classList.contains("wrap-anywhere")])).toEqual([
      ["Save something", false, true],
      ["Set up a capture token", false, true],
      ["Import screenshots", true, true],
    ]);
  });

  it("opens the add sheet from \"Save something\", and after the first save focus goes to the Save button and the guide is gone", async () => {
    const user = userEvent.setup();
    const saved = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ skipAi: false }), { status: 201, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", saved);
    await drawHome();
    const opener = screen.getByRole("button", { name: "Save something" });
    expect(opener.getAttribute("aria-haspopup")).toBe("dialog");
    await user.click(opener);
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Link or note" }));

    await user.keyboard("a made-up first note");
    await user.click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(false);
    // The list took the guide's place: the new item under "Recent", and no "Save something".
    expect(screen.queryByRole("heading", { name: "Save your first item" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save something" })).toBeNull();
    expect(screen.getByText("Recent")).toBeTruthy();
    // One of the two Save buttons: the browser shows only one of them at any width.
    expect(screen.getAllByRole("button", { name: "Save" })).toContain(document.activeElement);
    // Said once the wait after the close is up (USE-358).
    await waitFor(() => expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Saved."), { timeout: LANDING_MS + 2000 });
  });

  it("gives focus back to \"Save something\" when the sheet is closed without saving", async () => {
    const user = userEvent.setup();
    await drawHome();
    const opener = screen.getByRole("button", { name: "Save something" });
    await user.click(opener);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(opener);
  });

  it("stores nothing to know it was seen: no cookie and nothing in the browser's storage", async () => {
    const user = userEvent.setup();
    const cookie = document.cookie;
    const local = vi.spyOn(Storage.prototype, "setItem");
    await drawHome();
    await user.click(screen.getByRole("button", { name: "Save something" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(local).not.toHaveBeenCalled();
    expect(document.cookie).toBe(cookie);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

describe("the guide's first row, by device", () => {
  it("on Android, before Chrome offers installation: the Chrome menu, and no button (no Play listing yet)", async () => {
    await drawGuide("home");
    expect(within(shareRow()).getByText(/^Install Tuckaway on this phone: in Chrome/).textContent).toBe(
      'Install Tuckaway on this phone: in Chrome, open the menu (the three dots) and choose "Install app" or "Add to Home screen". Then, in any app, tap Share and choose Tuckaway.',
    );
    expect(within(shareRow()).queryAllByRole("button")).toEqual([]);
    expect(within(shareRow()).queryAllByRole("link")).toEqual([]);
  });

  it("on Android, when Chrome offers installation: \"Install Tuckaway\" opens Chrome's own prompt", async () => {
    const user = userEvent.setup();
    const { install } = await drawGuide("home");
    install.watchInstallEvents(window);
    const prompt = vi.fn(async () => {});
    act(() => {
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), { prompt, userChoice: Promise.resolve({ outcome: "accepted" as const }) }));
    });
    expect(within(shareRow()).getByText(/^Install Tuckaway on this phone\. Then/).textContent).toBe(
      "Install Tuckaway on this phone. Then, in any app, tap Share and choose Tuckaway: two taps, and it's saved.",
    );
    await user.click(within(shareRow()).getByRole("button", { name: "Install Tuckaway" }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("just installed: says so, takes focus and is announced politely", async () => {
    const { install } = await drawGuide("home");
    install.watchInstallEvents(window);
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    const sentence = within(shareRow()).getByRole("status");
    expect(sentence.textContent).toBe("Installed. Open Tuckaway from your home screen, then share to it from any app.");
    expect(document.activeElement).toBe(sentence);
    expect(within(shareRow()).queryAllByRole("button")).toEqual([]);
  });

  // USE-251: the button goes with the task that says so, and focus is on the line by the end of it.
  it("just installed, from Chrome's own menu with focus on Install Tuckaway: focus never rests on the page", async () => {
    const { install } = await drawGuide("home");
    install.watchInstallEvents(window);
    act(() => {
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), { prompt: async () => {}, userChoice: Promise.resolve({ outcome: "accepted" as const }) }));
    });
    const button = within(shareRow()).getByRole("button", { name: "Install Tuckaway" });
    button.focus();
    const focused = await focusWhenGone(button, () => window.dispatchEvent(new Event("appinstalled")));
    expect(focused).toBe(within(shareRow()).getByRole("status"));
    expect(focused?.textContent).toMatch(/^Installed\. /);
    expect(document.activeElement).toBe(focused);
  });

  it("on Android, open from the home screen: how to share, and no action", async () => {
    onDevice(ANDROID, true);
    await drawGuide("home");
    expect(within(shareRow()).getByText("In any app, tap Share and choose Tuckaway. It saves at once.")).toBeTruthy();
    expect(within(shareRow()).queryAllByRole("button")).toEqual([]);
    expect(within(shareRow()).queryAllByRole("link")).toEqual([]);
  });

  it("on an iPhone: a capture token, with a link to that section of Settings", async () => {
    onDevice(IPHONE);
    await drawGuide("home");
    expect(within(shareRow()).getByText("On iPhone and iPad, save from other apps with a Shortcut and a capture token.")).toBeTruthy();
    expect(within(shareRow()).getByRole("link", { name: "Set up a capture token" }).getAttribute("href")).toBe("/settings#capture-tokens");
  });

  it("on a desktop: how it works on Android, and no action", async () => {
    onDevice(WINDOWS);
    await drawGuide("home");
    expect(within(shareRow()).getByText("On an Android phone, open Tuckaway in Chrome and install it. Then, in any app, tap Share and choose Tuckaway.")).toBeTruthy();
    expect(within(shareRow()).queryAllByRole("button")).toEqual([]);
    expect(within(shareRow()).queryAllByRole("link")).toEqual([]);
  });
});

// USE-188: a step back through history to home puts focus on the link that led away from it.
describe("the guide's links", () => {
  /** Presses the link named `name`, then the browser steps away to its page and back to home; returns what home would focus. */
  async function pressAndComeBack(found: Awaited<ReturnType<typeof drawGuide>>, name: string, href: string) {
    await userEvent.setup().click(screen.getByRole("link", { name }));
    history.replaceState(null, "", href);
    history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    return found.opened.takeReturnFocus();
  }

  beforeEach(() => history.replaceState(null, "", "/"));

  it.each([
    ["Import screenshots", "/import", ANDROID],
    ["Don't analyze new items", "/settings#new-items", ANDROID],
    ["Set up a capture token", "/settings#capture-tokens", IPHONE],
  ])("note \"%s\" on home, so a step back puts focus on it again", async (name, href, agent) => {
    onDevice(agent);
    const found = await drawGuide("home");
    expect(await pressAndComeBack(found, name, href)).toBe(href);
  });

  it("note nothing on /guide, which is not home", async () => {
    history.replaceState(null, "", "/guide");
    const found = await drawGuide("page");
    await userEvent.setup().click(screen.getByRole("link", { name: "Import screenshots" }));
    history.replaceState(null, "", "/import");
    history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(found.opened.takeReturnFocus()).toBeNull();
  });
});

describe("the guide again, on /guide", () => {
  it("puts its headings under the page's h1, and has no add sheet to open", async () => {
    await drawGuide("page");
    expect(screen.getAllByRole("heading").map((heading) => [heading.tagName, heading.textContent])).toEqual([
      ["H2", "What's sent to an AI provider"],
      ["H2", "From any app"],
      ["H2", "With the Save button"],
      ["H2", "Screenshots you already have"],
    ]);
    expect(screen.queryByRole("button", { name: "Save something" })).toBeNull();
    const row = screen.getByRole("heading", { name: "With the Save button" }).closest("li")!;
    // One of the two is shown: "tap" on a phone, "use" from 768px.
    expect(row.querySelector("p")!.innerHTML).toBe(
      '<span class="md:hidden">On your list, tap</span><span class="hidden md:inline">On your list, use</span> Save to paste a link, write a note or choose an image.',
    );
  });

  it("says that what is typed in search is sent when the setting can't be read, with no privacy policy address too (USE-175)", async () => {
    await drawGuide("page", { skipAi: null, searchSendsQueries: true, privacyUrl: null });
    expect(screen.getByRole("heading", { name: "What's sent to an AI provider" }).nextElementSibling!.textContent).toBe(
      "What you save and what you type in search are sent to an AI provider, so that your items can be described and found. If Don't analyze new items is on in Settings, what you save isn't sent, but what you type in search is still sent.",
    );
    expect(screen.queryByRole("link", { name: /privacy policy/ })).toBeNull();
  });

  it("says the setting is on, and that searches are still sent, when they are", async () => {
    await drawGuide("page", { skipAi: true, searchSendsQueries: true, privacyUrl: null });
    expect(screen.getByRole("heading", { name: "What's sent to an AI provider" }).nextElementSibling!.textContent).toBe(
      "Don't analyze new items is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note. What you type in search is still sent, to find items by meaning.",
    );
    expect(screen.queryByRole("link", { name: /privacy policy/ })).toBeNull();
  });
});

describe("the AI note's block (USE-316)", () => {
  it.each(["home", "page"] as const)("holds the note alone, on %s: its icon, its heading and its sentences, and none of the ways", async (place) => {
    await drawGuide(place);
    const blocks = document.querySelectorAll(".bg-accent-tint");
    expect(blocks).toHaveLength(1);
    const heading = screen.getByRole("heading", { name: "What's sent to an AI provider" });
    expect(blocks[0].textContent).toBe(heading.textContent! + heading.nextElementSibling!.textContent!);
    expect([...blocks[0].querySelectorAll("svg")].map((icon) => icon.getAttribute("aria-hidden"))).toEqual(["true"]);
    // Between the paragraph and the ways, as before.
    expect(blocks[0].previousElementSibling!.textContent).toBe("Keep links, notes and screenshots here. When you need one, search for it.");
    expect(blocks[0].nextElementSibling).toBe(screen.getByRole("list"));
  });
});

describe("the AI note in every state, on home and on /guide (USE-175)", () => {
  // The setting off, on or not known; an embedding model set or not; a privacy policy address or none.
  const STATES: AiNoteFacts[] = [false, true, null].flatMap((skipAi) => [true, false].flatMap((searchSendsQueries) => [POLICY, null].map((privacyUrl) => ({ skipAi, searchSendsQueries, privacyUrl }))));
  const namesSearch = () => /what you type in search/i.test(screen.getByRole("heading", { name: "What's sent to an AI provider" }).nextElementSibling!.textContent!);

  // So no state suggests that searches are private while they are sent.
  it.each(STATES)("on home, setting $skipAi, search sent $searchSendsQueries, policy $privacyUrl: says what is typed in search is sent exactly when it is", async (facts) => {
    await drawHome(facts);
    expect(namesSearch()).toBe(facts.searchSendsQueries);
  });

  it.each(STATES)("on /guide, setting $skipAi, search sent $searchSendsQueries, policy $privacyUrl: says what is typed in search is sent exactly when it is", async (facts) => {
    await drawGuide("page", facts);
    expect(namesSearch()).toBe(facts.searchSendsQueries);
  });

  // The crossed eye says that new items stay out of AI, so it stands only
  // while the setting is known to be on.
  const drawing = (icon: Element) => [...icon.children].map((shape) => shape.outerHTML).join("");
  const noteIcon = () => drawing(screen.getByRole("heading", { name: "What's sent to an AI provider" }).parentElement!.previousElementSibling!.querySelector("svg")!);
  const PLACES = [
    ["on home", drawHome],
    ["on /guide", (facts: AiNoteFacts) => drawGuide("page", facts)],
  ] as const;

  describe.each(PLACES)("%s", (_place, draw) => {
    it.each(STATES)("setting $skipAi, search sent $searchSendsQueries, policy $privacyUrl: shows the crossed eye exactly while the setting is on, else the i", async (facts) => {
      await draw(facts);
      const shown = noteIcon();
      cleanup();
      const [eye, info] = [EyeOffIcon, InfoIcon].map((icon) => drawing(render(createElement(icon)).container.querySelector("svg")!));
      expect(eye).not.toBe(info);
      expect(shown).toBe(facts.skipAi === true ? eye : info);
    });
  });
});
