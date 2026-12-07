import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { AddControl, TopBarSave } from "./add-control";
import { SaveProvider } from "./save-provider";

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

  it.each(OPENERS)("opened by %s, gives focus back to it after a save", async (_name, which) => {
    const user = userEvent.setup();
    const saved = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ skipAi: false }), { status: 201, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", saved);
    const page = draw();
    await user.click(page[which]);
    await user.keyboard("a made-up note");
    await user.click(page.dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(page.dialog.open).toBe(false);
    expect(document.activeElement).toBe(page[which]);
    expect(screen.getByRole("status").textContent).toBe("Saved.");
  });
});
