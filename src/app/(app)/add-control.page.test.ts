import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, createElement, type ActivityProps } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionBusyResponse } from "@/lib/auth/session-busy";
import type { ShrunkImage } from "@/lib/save/shrink";
import { EMPTY_DRAFT, INITIAL_SAVE_STATE, type SaveState } from "@/lib/save/state";
import { warmSave } from "@/lib/save/warm";

import { focusWhenGone } from "../../../tests/focus-when-gone";
import { keptText, shownText } from "../../../tests/kept-space";
import { AddControl, TopBarSave } from "./add-control";
import { LANDING_MS } from "./answer-region";
import { SaveProvider } from "./save-provider";

// The warm-ups (USE-172) are their own requests: recorded here, never sent.
vi.mock("@/lib/save/warm", () => ({ warmSave: vi.fn() }));

// A chosen image is made smaller only when a test answers, so focus can be
// checked while it is and once it is done (USE-240).
const shrink = vi.hoisted(() => ({ waiting: [] as ((image: ShrunkImage | null) => void)[] }));
vi.mock("@/lib/save/shrink", async (original) => ({
  ...(await original<typeof import("@/lib/save/shrink")>()),
  shrinkImage: () => new Promise<ShrunkImage | null>((resolve) => shrink.waiting.push(resolve)),
}));

// The add sheet's focus on a simulated page (USE-35): where focus starts, the
// order through the sheet, and focus going back to the Save button that
// opened it, by each route that closes it. Two things stay with the browser's
// own dialog and are checked by hand: keeping focus inside the sheet, and
// Escape closing it (docs/ARCHITECTURE.md, "How behaviour is tested").

function draw() {
  render(createElement(SaveProvider, null, createElement("header", null, createElement(TopBarSave)), createElement("main", null, createElement(AddControl))));
  const dialog = document.querySelector("dialog");
  if (!dialog) throw new Error("no dialog");
  return {
    dialog,
    // Both read "Save"; the phone's floats, the desktop's sits in the top bar.
    floating: document.querySelector<HTMLButtonElement>("main > button")!,
    topBar: document.querySelector<HTMLButtonElement>("header > button")!,
  };
}

const OPENERS = [
  ["the floating Save button", "floating"],
  ["the top bar's Save button", "topBar"],
] as const;

describe("the add sheet", () => {
  it.each(OPENERS)("opened by %s, is open with focus in the text field", async (_name, which) => {
    const user = userEvent.setup();
    const page = draw();
    expect(page[which].textContent).toBe("Save");
    expect(page.dialog.open).toBe(false);
    await user.click(page[which]);
    expect(page.dialog.open).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Link or note" }));
  });

  it("has the \"Don't analyze\" switch on a block, which is one press target (USE-322)", async () => {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    const toggle = screen.getByRole<HTMLInputElement>("switch", { name: /Don't analyze/ });
    const block = page.dialog.querySelector<HTMLElement>(".bg-sunken")!;
    expect(block.contains(toggle)).toBe(true);
    await user.click(block);
    expect(toggle.checked).toBe(true);
    await user.click(screen.getByText("Never sent to AI. Search will only match what you typed."));
    expect(toggle.checked).toBe(false);
  });

  it("is gone through in the design's order: close, field, image button, switch, then Save once it can be pressed", async () => {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    const field = screen.getByRole("textbox", { name: "Link or note" });

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    await user.tab();
    expect(document.activeElement).toBe(field);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Choose an image" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("switch", { name: /Don't analyze/ }));

    // Save is disabled while the field is empty, so it is not a stop yet.
    const save = page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.disabled).toBe(true);
    field.focus();
    await user.keyboard("a made-up note");
    expect(save.disabled).toBe(false);
    await user.tab();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(save);
  });

  it.each(OPENERS)("opened by %s, gives focus back to it when the close button is pressed", async (_name, which) => {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page[which]);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(page.dialog.open).toBe(false);
    expect(document.activeElement).toBe(page[which]);
  });

  it.each(OPENERS)("opened by %s, gives focus back to it when the dialog closes itself, as it does for Escape", async (_name, which) => {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page[which]);
    expect(page.dialog.contains(document.activeElement)).toBe(true);
    // The browser closes the dialog, then fires its close event.
    act(() => {
      page.dialog.close();
    });
    expect(page.dialog.open).toBe(false);
    expect(document.activeElement).toBe(page[which]);
  });

  it.each(OPENERS)("opened by %s, gives focus back to it when focus had left for the page itself as the dialog closed", async (_name, which) => {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page[which]);
    // As after a tap on the scrim: nothing in the sheet has focus.
    act(() => {
      (document.activeElement as HTMLElement).blur();
    });
    expect(document.activeElement).toBe(document.body);
    act(() => {
      page.dialog.close();
    });
    expect(document.activeElement).toBe(page[which]);
  });

  it.each(OPENERS)("opened by %s, gives focus back to it when no element has focus as the dialog closes", async (_name, which) => {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page[which]);
    // Some browsers report no focused element at all, rather than the body.
    const nothing = vi.spyOn(document, "activeElement", "get").mockReturnValue(null);
    act(() => {
      page.dialog.close();
    });
    nothing.mockRestore();
    expect(page.dialog.open).toBe(false);
    expect(document.activeElement).toBe(page[which]);
  });

  it.each(OPENERS)("opened by %s, closes at the press, gives focus back to it, and says Saved only once the server has it (USE-172)", async (_name, which) => {
    const user = userEvent.setup();
    let reply: (response: Response) => void = () => {};
    const saved = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => (reply = resolve)));
    vi.stubGlobal("fetch", saved);
    const page = draw();
    await user.click(page[which]);
    await user.keyboard("a made-up note");
    await user.click(page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(page.dialog.open).toBe(false);
    expect(document.activeElement).toBe(page[which]);
    expect(screen.getByRole("status").textContent).toBe("Saving…");

    await act(async () => {
      reply(Response.json({ skipAi: false }, { status: 201 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // Said once the wait after the close is up (USE-358).
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved."), { timeout: LANDING_MS + 2000 });
    expect(document.activeElement).toBe(page[which]);
    expect(saved).toHaveBeenCalledTimes(1);
  });
});

// USE-172: the function that takes a save is started while the person types
// or picks. Each warm-up is a request of its own (src/lib/save/warm.ts).
describe("the add sheet's warm-ups", () => {
  const SHRUNK: ShrunkImage = { blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null };

  beforeEach(() => {
    vi.mocked(warmSave).mockClear();
    shrink.waiting.length = 0;
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:made-for-this-draft");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warms the save's function when the sheet opens, and the upload's when a picture is chosen", async () => {
    const user = userEvent.setup();
    const page = draw();
    expect(warmSave).not.toHaveBeenCalled();
    await user.click(page.floating);
    expect(vi.mocked(warmSave).mock.calls).toEqual([["capture"]]);

    const picker = page.dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    vi.spyOn(picker, "click").mockImplementation(() => {});
    fireEvent.change(picker, { target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })] } });
    // At the choice, while the picture is still being made smaller.
    expect(vi.mocked(warmSave).mock.calls).toEqual([["capture"], ["upload"]]);
    await act(async () => {
      shrink.waiting.shift()?.(SHRUNK);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText("1 image chosen")).toBeTruthy();
  });

  it("warms the upload's too when the sheet opens with a picture already chosen", async () => {
    const user = userEvent.setup();
    const image = { ...SHRUNK, previewUrl: "blob:kept" };
    render(createElement(SaveProvider, { initial: { ...INITIAL_SAVE_STATE, draft: { ...EMPTY_DRAFT, image } } }, createElement("main", null, createElement(AddControl))));
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    expect(vi.mocked(warmSave).mock.calls).toEqual([["capture"], ["upload"]]);
  });

  it("sends no warm-up of its own: the module decides how often, and nothing else goes out", async () => {
    const user = userEvent.setup();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const page = draw();
    await user.click(page.floating);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(page.floating);
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(warmSave).mock.calls).toEqual([["capture"], ["capture"]]);
  });
});

// USE-149. Escape and Android's back gesture are a close request: the
// browser sends `cancel`, then, unless that was prevented, closes the dialog
// and sends `toggle`. Chrome 158 often sent `close` as well only for the
// first such close in a page. And the router keeps home, hidden in
// <Activity>, when it is left, with the sheet's state held above it.
describe("the add sheet, closed by the browser and on a home left and shown again", () => {
  const OWNER = "11111111-1111-4111-8111-111111111111";
  const homePage = (mode: "visible" | "hidden", initial?: SaveState) =>
    createElement(
      SaveProvider,
      { initial },
      createElement(Activity, { mode } as ActivityProps, createElement("header", null, createElement(TopBarSave)), createElement("main", null, createElement(AddControl))),
    );
  const sheet = () => document.querySelector<HTMLDialogElement>('dialog[aria-labelledby="save-heading"]')!;
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
  let closeRequests = 0;

  /** As Chrome 158 answers Escape on a modal dialog: `cancel`, then the close and `toggle`, and `close` the first time only. `cancel` is skipped without user activation. */
  function closeRequest({ cancel: sendCancel = true } = {}) {
    act(() => {
      const dialog = sheet();
      const cancel = new Event("cancel", { cancelable: true });
      if (sendCancel) dialog.dispatchEvent(cancel);
      if (cancel.defaultPrevented) return;
      closeRequests += 1;
      dialog.removeAttribute("open");
      if (closeRequests === 1) dialog.dispatchEvent(new Event("close"));
      dialog.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
    });
  }

  beforeEach(() => {
    closeRequests = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("closes when the browser closes it for Escape, and opens again each time Save is pressed", async () => {
    const user = userEvent.setup();
    render(homePage("visible"));
    const save = document.querySelector<HTMLButtonElement>("main > button")!;
    for (let round = 0; round < 3; round += 1) {
      await user.click(save);
      expect(sheet().open).toBe(true);
      closeRequest();
      expect(sheet().open).toBe(false);
      expect(document.activeElement).toBe(save);
    }
  });

  it("closed by the browser on its own, with no cancel and no close event, opens again when Save is pressed", async () => {
    const user = userEvent.setup();
    render(homePage("visible"));
    const save = document.querySelector<HTMLButtonElement>("main > button")!;
    for (let round = 0; round < 2; round += 1) {
      await user.click(save);
      expect(sheet().open).toBe(true);
      // The second time, `toggle` is all that arrives.
      closeRequest({ cancel: false });
      expect(sheet().open).toBe(false);
    }
    await user.click(save);
    expect(sheet().open).toBe(true);
  });

  it("left while open, closes, keeps what was typed, stays closed when home is shown again, and opens with it", async () => {
    const user = userEvent.setup();
    const view = render(homePage("visible"));
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    await user.keyboard("a made-up note");

    view.rerender(homePage("hidden"));
    // Left open, the modal dialog would keep the page shown next from being used.
    expect(sheet().open).toBe(false);

    view.rerender(homePage("visible"));
    expect(sheet().open).toBe(false);
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a made-up note");
  });

  /**
   * The sheet open on a newer draft, with a save that found the person
   * signed out waiting its turn to come back (copy first, USE-172).
   */
  const waiting: SaveState = {
    ...INITIAL_SAVE_STATE,
    owner: OWNER,
    open: true,
    key: 2,
    draft: { ...EMPTY_DRAFT, text: "a newer made-up note" },
    waiting: [{ draft: { ...EMPTY_DRAFT, id: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b", text: "a made-up note that failed" }, error: "signed_out" }],
  };
  const SIGNED_OUT = "You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first.";
  /** The words of the sheet's alert, without the link or button that goes with them. */
  const alertWords = () => screen.getByRole("alert").querySelector("p")?.textContent;

  it("left while a failed save waits its turn, brings it back in the sheet when home is shown again", async () => {
    // As Chrome does for a script's close(): `close` and `toggle` come later, so they reach a home that is already hidden.
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      if (!this.open) return;
      this.removeAttribute("open");
      setTimeout(() => {
        this.dispatchEvent(new Event("close"));
        this.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
      }, 0);
    });
    const view = render(homePage("visible", waiting));
    view.rerender(homePage("hidden"));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
    expect(sheet().open).toBe(false);

    view.rerender(homePage("visible"));
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a made-up note that failed");
    expect(alertWords()).toBe(SIGNED_OUT);
  });

  // The clean-up tells the state once. A browser that sends `close` inside
  // close(), as happy-dom does, reaches the dialog's listeners before React
  // has taken them down: told there as well, the save brought back would be
  // closed again.
  it("left while a failed save waits its turn, with `close` sent at once, still brings that save back when home is shown again", () => {
    const view = render(homePage("visible", waiting));
    expect(field().value).toBe("a newer made-up note");
    view.rerender(homePage("hidden"));
    expect(sheet().open).toBe(false);

    view.rerender(homePage("visible"));
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a made-up note that failed");
    expect(alertWords()).toBe(SIGNED_OUT);
  });

  it("closed by Escape on a newer draft, brings back a failed save waiting its turn in the same sheet", () => {
    render(homePage("visible", waiting));
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a newer made-up note");
    // The same sheet stays open: it is not closed and opened again.
    const dialog = sheet();
    const watch = new MutationObserver(() => {});
    watch.observe(dialog, { attributes: true, attributeFilter: ["open"] });

    closeRequest();
    const changes = watch.takeRecords();
    watch.disconnect();
    expect(dialog.open).toBe(true);
    expect(changes).toEqual([]);
    expect(field().value).toBe("a made-up note that failed");
    expect(alertWords()).toBe(SIGNED_OUT);
  });

  /**
   * Home as a browser loads it: the server's HTML, which React takes over
   * (hydrates) rather than draws. React then listens on the dialog for
   * `cancel` and `close`, but not `toggle`.
   */
  function loadedHome(initial?: SaveState) {
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = renderToString(homePage("visible", initial));
    const served = container.querySelector("dialog");
    render(homePage("visible", initial), { container, hydrate: true });
    // Taken over, not drawn again in the browser.
    expect(container.querySelector("dialog")).toBe(served);
  }

  /**
   * A close request the page cannot refuse, as Android's back gesture with no
   * press on the page since the sheet opened: `cancel` that cannot be
   * prevented, then the browser closes the dialog and sends `toggle`, and
   * `close` after it only when asked. React draws what `cancel` changed
   * before the browser closes the dialog, as the browser's microtask
   * checkpoint lets it; `toggle` and `close` come before it draws again.
   */
  function closeRequestNotRefused({ close = false } = {}) {
    act(() => {
      sheet().dispatchEvent(new Event("cancel", { cancelable: false }));
    });
    act(() => {
      const dialog = sheet();
      dialog.removeAttribute("open");
      dialog.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
      if (close) dialog.dispatchEvent(new Event("close"));
    });
  }

  it("on home loaded from the server, closed by the browser on its own with only toggle, opens again when Save is pressed", async () => {
    const user = userEvent.setup();
    loadedHome();
    const save = document.querySelector<HTMLButtonElement>("main > button")!;
    for (let round = 0; round < 2; round += 1) {
      await user.click(save);
      expect(sheet().open).toBe(true);
      // The second time, `toggle` is all that arrives.
      closeRequest({ cancel: false });
      expect(sheet().open).toBe(false);
    }
    await user.click(save);
    expect(sheet().open).toBe(true);
  });

  it.each([
    ["drawn in the browser", false, false],
    ["drawn in the browser, with close after toggle", false, true],
    ["loaded from the server", true, false],
    ["loaded from the server, with close after toggle", true, true],
  ])("on home %s, closed by a request it cannot refuse while a failed save waits its turn, shows that save with its error", (_how, loaded, close) => {
    if (loaded) loadedHome(waiting);
    else render(homePage("visible", waiting));
    expect(field().value).toBe("a newer made-up note");

    closeRequestNotRefused({ close });
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a made-up note that failed");
    expect(alertWords()).toBe(SIGNED_OUT);
  });

  it("closed at the press, brings the draft back when the save finds the person signed out, even before the dialog's own close events", async () => {
    const user = userEvent.setup();
    // The dialog's `close` and `toggle` wait until the test sends them, as a browser queues them.
    let sendCloseEvents = () => {};
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      if (!this.open) return;
      this.removeAttribute("open");
      sendCloseEvents = () => {
        this.dispatchEvent(Object.assign(new Event("toggle"), { oldState: "open", newState: "closed" }));
        this.dispatchEvent(new Event("close"));
      };
    });
    let reply: (response: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (reply = resolve))));
    render(homePage("visible"));
    await user.click(document.querySelector<HTMLButtonElement>("main > button")!);
    await user.keyboard("a made-up note");
    await user.click(sheet().querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(sheet().open).toBe(false);

    // The save is refused, and the dialog's close events arrive before React has drawn that.
    await act(async () => {
      reply(new Response(null, { status: 401 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      sendCloseEvents();
    });
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a made-up note");
    expect(alertWords()).toBe(SIGNED_OUT);
    // The last sheet to come back: the way out is offered.
    expect(screen.getByRole("link", { name: "Sign in again" })).toBeTruthy();
  });

  it.each([
    ["drawn in the browser", false],
    ["loaded from the server", true],
  ])("on home %s, closed by a request it cannot refuse, keeps the draft and opens with it when Save is pressed", async (_how, loaded) => {
    const user = userEvent.setup();
    if (loaded) loadedHome();
    else render(homePage("visible"));
    const save = document.querySelector<HTMLButtonElement>("main > button")!;
    await user.click(save);
    await user.keyboard("a made-up note");

    closeRequestNotRefused();
    expect(sheet().open).toBe(false);
    expect(document.activeElement).toBe(save);
    await user.click(save);
    expect(sheet().open).toBe(true);
    expect(field().value).toBe("a made-up note");
  });
});

// USE-172: the sheet closes at the press for every kind, so nothing in it is
// busy: no "Saving…" button, and nothing locked while a save is on its way.
// The row carries the save (src/app/(app)/not-saved.page.test.ts). The one
// exception, a sheet that came back to copy first, is below.
describe("the add sheet, at the press", () => {
  /** A server that keeps each save waiting. */
  function server() {
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("closes for a note before the server answers, sends it once, and opens empty again", async () => {
    const fetch = server();
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    await user.keyboard("a made-up note");
    const save = page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.textContent).toBe("Save");
    expect(save.hasAttribute("aria-disabled")).toBe(false);
    await user.click(save);
    expect(page.dialog.open).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toBe("Saving…");

    await user.click(page.floating);
    expect(page.dialog.open).toBe(true);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).value).toBe("");
    // Nothing is locked: the switch and the image button work while the first save is on its way.
    expect(screen.getByRole("switch", { name: /Don't analyze/ }).hasAttribute("aria-disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Choose an image" }).hasAttribute("aria-disabled")).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("sends a note with keepalive, so it can finish if the page closes", async () => {
    const fetch = server();
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    await user.keyboard("a made-up note");
    await user.click(page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/capture");
    expect(init.keepalive).toBe(true);
  });
});

// USE-172 with USE-239: a sheet that came back to copy first stays open
// while it saves (docs/DESIGN.md, "Saving feels instant (USE-172)", section
// 6). "Saving…" is then a busy button, and the field, the switch, the image
// button and "Remove" are held the same way: marked, doing nothing, never
// disabled, so focus stays where the person pressed (docs/DESIGN.md, "Busy
// button").
describe("the add sheet that came back to copy first, while it saves", () => {
  const SIGNED_OUT = "You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first.";
  const SHRUNK: ShrunkImage = { blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null };

  beforeEach(() => {
    shrink.waiting.length = 0;
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:made-for-this-draft");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A server that keeps each save waiting until the test answers the oldest. */
  function server() {
    const waiting: ((response: Response) => void)[] = [];
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => new Promise<Response>((resolve) => waiting.push(resolve)));
    vi.stubGlobal("fetch", fetch);
    return {
      fetch,
      async answer(response: Response) {
        await act(async () => {
          waiting.shift()?.(response);
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      },
    };
  }

  /**
   * A note, or a picture with one, saved from the sheet, which closes; its
   * save finds the person signed out, so it comes back in the sheet; and its
   * Save is pressed there, and waits.
   */
  async function saving({ image = false } = {}) {
    const network = server();
    const user = userEvent.setup();
    const page = draw();
    const submit = () => page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await user.click(page.floating);
    await user.keyboard("a made-up note");
    if (image) {
      await user.click(screen.getByRole("button", { name: "Choose an image" }));
      fireEvent.change(page.dialog.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File(["x"], "made-up.png", { type: "image/png" })] } });
      await act(async () => {
        shrink.waiting.shift()?.(SHRUNK);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    await user.click(submit());
    expect(page.dialog.open).toBe(false);
    await network.answer(new Response(null, { status: 401 }));
    expect(page.dialog.open).toBe(true);
    expect(screen.getByRole("alert").querySelector("p")?.textContent).toBe(SIGNED_OUT);

    const save = submit();
    await user.click(save);
    expect(network.fetch).toHaveBeenCalledTimes(2);
    return { network, user, page, save };
  }

  function expectMarked(control: HTMLElement) {
    expect(control.getAttribute("aria-disabled")).toBe("true");
    expect(control.hasAttribute("disabled")).toBe(false);
    expect(control.isConnected).toBe(true);
  }

  it("stays open with Saving… focused and marked busy, sends nothing more for a second press, Space or Enter, and says a refusal in place", async () => {
    const { network, user, page, save } = await saving();
    expect(page.dialog.open).toBe(true);
    expect(document.activeElement).toBe(save);
    expect(save.textContent).toBe("Saving…");
    expectMarked(save);
    // The look of a busy primary button, as `disabled` gave it before.
    expect(save.className).toContain("aria-disabled:bg-disabled");
    expect(save.className).toContain("aria-disabled:text-muted");
    // What is being saved is what the field holds.
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).readOnly).toBe(true);
    // Its words go while it saves, and their space stays (USE-241).
    expect(shownText(screen.getByRole("alert"))).toBe("");
    expect(keptText(screen.getByRole("alert"))).toContain(SIGNED_OUT);

    await user.click(save);
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    expect(network.fetch).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(save);
    expect(save.textContent).toBe("Saving…");

    // Refused: the sheet stays open and says why, and focus is still on Save.
    await network.answer(new Response(null, { status: 500 }));
    expect(page.dialog.open).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save. Something went wrong on our side. Try again.");
    expect(save.textContent).toBe("Save");
    expect(save.hasAttribute("aria-disabled")).toBe(false);
    expect(save.disabled).toBe(false);
    expect(document.activeElement).toBe(save);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).readOnly).toBe(false);
    expect(network.fetch).toHaveBeenCalledTimes(2);
  });

  // USE-241: the space above Save holds what was there, its way out included,
  // until the answer, which is put in afresh. The way out is the last draft's.
  it.each([
    ["the person signed out", () => new Response(null, { status: 401 }), `${SIGNED_OUT}Sign in again`],
    ["another account signed in", () => Response.json({ error: "account_changed" }, { status: 409 }), /Reload$/],
    ["Tuckaway busy", () => sessionBusyResponse(), /^Couldn't save\. /],
    ["a server error", () => new Response(null, { status: 500 }), "Couldn't save. Something went wrong on our side. Try again."],
    ["the day's saves used up", () => Response.json({ error: "daily_limit", message: "m", limit: 50, resetsAt: "2026-12-30T00:00:00.000Z" }, { status: 429 }), /50/],
  ])("keeps the space of its message while it saves, and says the answer afresh: %s, twice", async (_how, refusal, words) => {
    const { network, user, save } = await saving();
    const area = screen.getByRole("alert");
    await network.answer(refusal());
    const before = area.querySelector("p")!;
    const text = shownText(area);
    if (typeof words === "string") expect(text).toBe(words);
    else expect(text).toMatch(words);
    expect(keptText(area)).toBeNull();

    await user.click(save);
    expect(save.textContent).toBe("Saving…");
    expect(before.isConnected).toBe(false);
    expect(shownText(area)).toBe("");
    expect(keptText(area)).toBe(text);
    const kept = area.querySelector("p")!;
    // Drawn just as it was, so it is just as tall.
    expect(kept.outerHTML).toBe(before.outerHTML);

    await network.answer(refusal());
    expect(shownText(area)).toBe(text);
    expect(keptText(area)).toBeNull();
    expect(area.querySelector("p")).not.toBe(kept);
  });

  it("keeps no second space under a line that stays while it saves: the one about an image that can't be used", async () => {
    const { network, user, page, save } = await saving();
    await network.answer(new Response(null, { status: 500 }));
    fireEvent.change(page.dialog.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [new File(["x"], "made-up.png", { type: "image/png" })] } });
    await act(async () => {
      shrink.waiting.shift()?.(null);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const area = screen.getByRole("alert");
    const line = area.querySelector("p");
    expect(shownText(area)).toBe("That file can't be saved as an image. Choose a different one.");
    await user.click(save);
    expect(save.textContent).toBe("Saving…");
    expect(area.querySelector("p")).toBe(line);
    expect(shownText(area)).toBe("That file can't be saved as an image. Choose a different one.");
    expect(keptText(area)).toBeNull();
  });

  it("locks the switch and the image button: marked, doing nothing, keeping focus, and working again after the answer", async () => {
    const { network, user, page } = await saving();
    const toggle = screen.getByRole<HTMLInputElement>("switch", { name: /Don't analyze/ });
    const image = screen.getByRole("button", { name: "Choose an image" });
    const pick = vi.spyOn(page.dialog.querySelector<HTMLInputElement>('input[type="file"]')!, "click").mockImplementation(() => {});
    expectMarked(toggle);
    expectMarked(image);
    // Locked, not busy: no change of the switch's own is on its way.
    expect(toggle.closest("label")?.hasAttribute("aria-busy")).toBe(false);
    expect(image.className).toContain("aria-disabled:text-muted");

    // Checked after each press: two changes would cancel out.
    await user.click(toggle);
    expect(toggle.checked).toBe(false);
    expect(document.activeElement).toBe(toggle);
    await user.keyboard(" ");
    expect(toggle.checked).toBe(false);

    await user.click(image);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(pick).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(image);

    await network.answer(new Response(null, { status: 500 }));
    expect(toggle.hasAttribute("aria-disabled")).toBe(false);
    expect(image.hasAttribute("aria-disabled")).toBe(false);
    await user.click(toggle);
    expect(toggle.checked).toBe(true);
    await user.click(image);
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it("with a picture, keeps the sheet open and locks Remove too, keeping focus on it", async () => {
    const { network, user, page } = await saving({ image: true });
    const [url] = network.fetch.mock.calls[1];
    expect(url.startsWith("/api/capture/upload?")).toBe(true);
    expect(page.dialog.open).toBe(true);
    const remove = screen.getByRole("button", { name: "Remove" });
    expectMarked(remove);
    await user.click(remove);
    expect(screen.getByText("1 image chosen")).toBeTruthy();
    expect(document.activeElement).toBe(remove);

    await network.answer(new Response(null, { status: 500 }));
    expect(remove.hasAttribute("aria-disabled")).toBe(false);
    await user.click(remove);
    expect(screen.queryByText("1 image chosen")).toBeNull();
  });

  it("closes once saved, says Saved., and sends focus back to the Save button", async () => {
    const { network, page } = await saving();
    await network.answer(Response.json({ id: "x", status: "saved", skipAi: false }, { status: 201 }));
    expect(page.dialog.open).toBe(false);
    expect(screen.getByRole("status").textContent?.trim()).toBe("Saved.");
    expect(document.activeElement).toBe(page.floating);
    // It keeps nothing: it opens empty.
    await userEvent.setup().click(page.floating);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).value).toBe("");
  });
});

// USE-311: the sheet slides down after it has closed, so what it showed at
// that moment stays until it has gone: "Saving…" after a save, and an error
// line after a close by any route. The next opening starts fresh. Since
// USE-172 a save from the sheet closes it at the press, so the sheet that
// can show either is one that came back to copy first: it saves in place,
// and says a refusal in place.
describe("the add sheet, as it leaves", () => {
  /** Each save waits until the test answers the oldest. */
  function server() {
    const waiting: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => waiting.push(resolve))));
    return async (response: Response) => {
      await act(async () => {
        waiting.shift()?.(response);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
  }

  const submitButton = (dialog: HTMLDialogElement) => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  // The alert is always there, empty without an error, so a line read out is announced.
  const errorLine = (dialog: HTMLDialogElement) => dialog.querySelector('[role="alert"]')!.textContent;
  const FAILED = "Couldn't save. Something went wrong on our side. Try again.";

  /** A note saved from the sheet, which closes; its save finds the person signed out, so it comes back in the sheet, where its Save is pressed and waits. */
  async function cameBackSaving() {
    const answer = server();
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    await user.keyboard("a made-up note");
    await user.click(submitButton(page.dialog));
    expect(page.dialog.open).toBe(false);
    await answer(new Response(null, { status: 401 }));
    expect(page.dialog.open).toBe(true);
    await user.click(submitButton(page.dialog));
    expect(submitButton(page.dialog).textContent).toBe("Saving…");
    return { answer, user, page };
  }

  it("leaves as it was at the press once a save from it has closed it, and opens next time empty", async () => {
    server();
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    await user.keyboard("a made-up note");
    await user.click(submitButton(page.dialog));
    expect(page.dialog.open).toBe(false);
    expect(errorLine(page.dialog)).toBe("");
    expect(submitButton(page.dialog).textContent).toBe("Save");
    expect(submitButton(page.dialog).hasAttribute("aria-disabled")).toBe(false);

    await user.click(page.floating);
    expect(page.dialog.open).toBe(true);
    expect(submitButton(page.dialog).textContent).toBe("Save");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).value).toBe("");
  });

  it("still reads Saving… and is still marked busy once a save has closed it, and opens next time with Save", async () => {
    const { answer, user, page } = await cameBackSaving();

    await answer(Response.json({ skipAi: false }, { status: 201 }));
    expect(page.dialog.open).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("Saved.");
    expect(submitButton(page.dialog).textContent).toBe("Saving…");
    expect(submitButton(page.dialog).getAttribute("aria-disabled")).toBe("true");

    await user.click(page.floating);
    expect(page.dialog.open).toBe(true);
    expect(submitButton(page.dialog).textContent).toBe("Save");
    expect(submitButton(page.dialog).hasAttribute("aria-disabled")).toBe(false);
  });

  const CLOSES = [
    ["the close button", async (_dialog: HTMLDialogElement, user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Close" }))],
    ["Escape", async (dialog: HTMLDialogElement) => act(() => void dialog.dispatchEvent(new Event("cancel", { cancelable: true })))],
    ["a tap on the scrim", async (dialog: HTMLDialogElement) => act(() => void fireEvent.click(dialog))],
  ] as const;

  it.each(CLOSES)("closed by %s with an error showing, keeps the error line, and opens next time without it", async (_route, closeBy) => {
    const { answer, user, page } = await cameBackSaving();
    await answer(new Response(null, { status: 500 }));
    expect(page.dialog.open).toBe(true);
    expect(errorLine(page.dialog)).toBe(FAILED);
    expect(submitButton(page.dialog).textContent).toBe("Save");

    await closeBy(page.dialog, user);
    expect(page.dialog.open).toBe(false);
    expect(errorLine(page.dialog)).toBe(FAILED);
    expect(submitButton(page.dialog).textContent).toBe("Save");

    await user.click(page.floating);
    expect(page.dialog.open).toBe(true);
    expect(errorLine(page.dialog)).toBe("");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" }).value).toBe("a made-up note");
  });
});

// Where focus goes when the image button or "Remove" goes (USE-240,
// docs/DESIGN.md, "Where focus goes when the image button goes"): to the one
// that takes its place, only if focus was on the one that went, and in the
// same task, so it never falls to the page.
describe("the add sheet's image buttons, when one takes the other's place", () => {
  const SHRUNK: ShrunkImage = { blob: new Blob(["x"], { type: "image/webp" }), contentType: "image/webp", width: 10, height: 10, small: null };
  const UNUSABLE = "That file can't be saved as an image. Choose a different one.";

  beforeEach(() => {
    shrink.waiting.length = 0;
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:made-for-this-draft");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The sheet open, "Choose an image" pressed, and a file chosen in the dialog it opened: it is being made smaller. */
  async function chosen() {
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    const picker = page.dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    // The browser's own file dialog: focus stays on the page's button while it is open.
    const pick = vi.spyOn(picker, "click").mockImplementation(() => {});
    const choose = screen.getByRole("button", { name: "Choose an image" });
    await user.click(choose);
    expect(pick).toHaveBeenCalledTimes(1);
    fireEvent.change(picker, { target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })] } });
    expect(shrink.waiting).toHaveLength(1);
    const alert = page.dialog.querySelector('[role="alert"]')!;
    return { user, choose, pick, alert };
  }

  /** The image made smaller, answered inside `act`, for a test that checks only where focus ends up. */
  async function shrunk(image: ShrunkImage | null) {
    await act(async () => {
      shrink.waiting.shift()?.(image);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("keeps Choose an image in place, focused and marked, while the chosen image is made smaller, and a press does nothing", async () => {
    const { user, choose, pick } = await chosen();
    expect(screen.getByRole("button", { name: "Choose an image" })).toBe(choose);
    expect(document.activeElement).toBe(choose);
    expect(choose.getAttribute("aria-disabled")).toBe("true");
    expect(choose.hasAttribute("disabled")).toBe(false);
    // The look it had when it was disabled.
    expect(choose.className).toContain("aria-disabled:text-muted");

    await user.click(choose);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(pick).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(choose);
  });

  it("draws the chosen image 64px, as a row's picture is, at any text size (USE-323)", async () => {
    await chosen();
    await shrunk(SHRUNK);
    const preview = document.querySelector<HTMLImageElement>('dialog img[src="blob:made-for-this-draft"]');
    expect(preview?.className.split(" ")).toEqual(expect.arrayContaining(["size-[64px]", "shrink-0", "rounded-control"]));
  });

  it("moves focus to Remove in the task that draws the image row, and announces nothing new", async () => {
    const { choose, alert } = await chosen();
    const focused = await focusWhenGone(choose, () => shrink.waiting.shift()?.(SHRUNK));
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(screen.getByText("1 image chosen")).toBeTruthy();
    expect(focused).toBe(remove);
    expect(document.activeElement).toBe(remove);
    expect(alert.textContent).toBe("");
  });

  it("moves focus to Choose an image in the task that takes the image row away after Remove", async () => {
    const { choose } = await chosen();
    await focusWhenGone(choose, () => shrink.waiting.shift()?.(SHRUNK));
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(document.activeElement).toBe(remove);

    // Enter or a tap on it: focus is on it as it goes.
    const focused = await focusWhenGone(remove, () => remove.click());
    const again = screen.getByRole("button", { name: "Choose an image" });
    expect(focused).toBe(again);
    expect(document.activeElement).toBe(again);
    expect(again.hasAttribute("aria-disabled")).toBe(false);
  });

  it("keeps focus on Choose an image when the file can't be used, and the error is read out", async () => {
    const { user, choose, pick, alert } = await chosen();
    await shrunk(null);
    expect(screen.getByRole("button", { name: "Choose an image" })).toBe(choose);
    expect(document.activeElement).toBe(choose);
    expect(choose.hasAttribute("aria-disabled")).toBe(false);
    expect(alert.textContent).toBe(UNUSABLE);
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();

    await user.click(choose);
    expect(pick).toHaveBeenCalledTimes(2);
  });

  it("leaves focus where it was moved while the image was made smaller", async () => {
    const { user, choose } = await chosen();
    const field = screen.getByRole("textbox");
    await user.click(field);
    const focused = await focusWhenGone(choose, () => shrink.waiting.shift()?.(SHRUNK));
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    expect(focused).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("leaves focus where it is when Remove is clicked without focus on it", async () => {
    await chosen();
    await shrunk(SHRUNK);
    const remove = screen.getByRole("button", { name: "Remove" });
    const field = screen.getByRole("textbox");
    act(() => field.focus());
    const focused = await focusWhenGone(remove, () => remove.click());
    expect(screen.getByRole("button", { name: "Choose an image" })).toBeTruthy();
    expect(focused).toBe(field);
    expect(document.activeElement).toBe(field);
  });
});

// USE-115: the add sheet hands the chosen image's small copy to the save,
// which sends it once the item is saved. Nothing on screen shows it missing:
// the row would keep its placeholder until the item's page was opened.
describe("the add sheet's image save, with its small copy (USE-115)", () => {
  const SMALL = new Blob([new Uint8Array(500)], { type: "image/webp" });
  const SHRUNK: ShrunkImage = {
    blob: new Blob(["x"], { type: "image/webp" }),
    contentType: "image/webp",
    width: 10,
    height: 10,
    small: { blob: SMALL, contentType: "image/webp" },
  };

  beforeEach(() => {
    shrink.waiting.length = 0;
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:made-for-this-draft");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("posts the upload, then the confirm, then the small copy with its own bytes", async () => {
    const calls: { address: string; method?: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const address = String(input);
        calls.push({ address, method: init?.method, body: init?.body });
        if (address.startsWith("/api/capture/upload")) return new Response(null, { status: 201 });
        if (address === "/api/capture") return Response.json({ skipAi: false }, { status: 201 });
        return Response.json({ result: "attached" }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    const page = draw();
    await user.click(page.floating);
    const picker = page.dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    vi.spyOn(picker, "click").mockImplementation(() => {});
    await user.click(screen.getByRole("button", { name: "Choose an image" }));
    fireEvent.change(picker, { target: { files: [new File(["x"], "photo.jpg", { type: "image/jpeg" })] } });
    await act(async () => {
      shrink.waiting.shift()?.(SHRUNK);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const save = page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(save.disabled).toBe(false);
    await user.click(save);

    await vi.waitFor(() => expect(calls.some((call) => call.address.endsWith("/small-image"))).toBe(true), { timeout: 3000 });
    const order = calls.map((call) => call.address.replace(/\?.*$/, "").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, "<id>"));
    expect(order).toEqual(["/api/capture/upload", "/api/capture", "/api/items/<id>/small-image"]);
    const sent = calls.find((call) => call.address.endsWith("/small-image"))!;
    expect(sent.method).toBe("POST");
    expect(sent.body).toBe(SMALL);
  });
});

// USE-184: while the floating Save button is drawn, the page keeps room for
// it at the bottom, so a control that takes focus is scrolled clear of it.
// The room itself is a rule in globals.css, checked in Chrome by
// tests/built/floating-save.test.ts; here, when the root carries its mark.
describe("the room the page keeps for the floating Save button", () => {
  const ROOM = "data-floating-save";
  const kept = () => document.documentElement.hasAttribute(ROOM);
  const homePage = (mode: "visible" | "hidden", initial?: SaveState) =>
    createElement(SaveProvider, { initial }, createElement(Activity, { mode } as ActivityProps, createElement("main", null, createElement(AddControl))));

  it("is kept while the button is drawn, and not while the router keeps home hidden", () => {
    expect(kept()).toBe(false);
    const view = render(homePage("visible"));
    expect(document.querySelector("main > button")?.textContent).toBe("Save");
    expect(kept()).toBe(true);
    view.rerender(homePage("hidden"));
    expect(kept()).toBe(false);
    view.rerender(homePage("visible"));
    expect(kept()).toBe(true);
    view.unmount();
    expect(kept()).toBe(false);
  });

  it("is not kept while the tab is out of date, when there is no button", () => {
    render(homePage("visible", { ...INITIAL_SAVE_STATE, stale: true }));
    expect(document.querySelector("main > button")).toBeNull();
    expect(kept()).toBe(false);
  });

  it("is not kept for the top bar's Save button alone, as on a page without the floating one", () => {
    render(createElement(SaveProvider, null, createElement("header", null, createElement(TopBarSave))));
    expect(kept()).toBe(false);
  });
});
