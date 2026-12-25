import { act, render } from "@testing-library/react";
import { Activity, createElement, StrictMode, useEffect, useRef, type ActivityProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { movement, restoreSheetMovement, slideSheets } from "../../../tests/sheet-movement";

import { useLeavingSheet } from "./sheet-leaving";

// USE-332: what a sheet draws while it slides out, with its slide stood in
// for (tests/sheet-movement.ts).

afterEach(() => {
  vi.restoreAllMocks();
  restoreSheetMovement();
});

type Words = { heading: string; line: string };

/** A sheet as the six draw theirs: it opens and closes with `open`, and draws what the hook gives. */
function Sheet({ open, words }: { open: boolean; words: Words }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const shown = useLeavingSheet(dialog, open, words);
  // After the hook's own effect, as in each sheet: the close() that starts the slide comes later in the same commit.
  useEffect(() => {
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    else if (!open && element?.open) element.close();
  }, [open]);
  // `<dialog ref={dialog}>`, which the rule reads as a call that might read the ref.
  // eslint-disable-next-line react-hooks/refs
  return createElement("dialog", { ref: dialog }, shown ? createElement("p", null, `${shown.heading}: ${shown.line}`) : null);
}

const sheet = (open: boolean, words: Words, mode: "visible" | "hidden" = "visible", strict = false) => {
  const page = createElement(Activity, { mode } as ActivityProps, createElement(Sheet, { open, words }));
  return strict ? createElement(StrictMode, null, page) : page;
};
const drawn = () => document.querySelector("dialog")?.textContent ?? null;
const ASKING: Words = { heading: "Delete this item?", line: "Couldn't delete this item." };
// What the screen behind says once the sheet has closed: its problem line cleared, a heading for what comes next.
const MOVED_ON: Words = { heading: "Leave the import?", line: "" };

describe.each([
  ["without Strict Mode", false],
  ["in Strict Mode", true],
])("a sheet sliding out, %s", (_mode, strict) => {
  it("draws what it showed at its last moment open until its movements end, then nothing", async () => {
    const started = slideSheets(() => [movement(), movement()]);
    const view = render(sheet(true, ASKING, "visible", strict));
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");

    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(started).toHaveLength(1);
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");

    // One of the two ending is not enough.
    await act(async () => started[0][0].end());
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");
    await act(async () => started[0][1].end());
    expect(drawn()).toBe("");
  });

  it("keeps the words it had at the close, not the ones before", async () => {
    slideSheets();
    const view = render(sheet(true, { heading: "Stop this import?", line: "3 of 9 are saved." }, "visible", strict));
    await act(async () => view.rerender(sheet(true, { heading: "Stop this import?", line: "4 of 9 are saved." }, "visible", strict)));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("Stop this import?: 4 of 9 are saved.");
  });

  it("opened again part way down, draws what it shows now at once, and stays drawn as its old movement is turned round", async () => {
    const started = slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    const reopened: Words = { heading: "Delete this item?", line: "" };
    await act(async () => view.rerender(sheet(true, reopened, "visible", strict)));
    expect(started[0][0].playState).toBe("idle");
    expect(drawn()).toBe("Delete this item?: ");
    await act(async () => view.rerender(sheet(true, { heading: "Delete this item?", line: "Deleting…" }, "visible", strict)));
    expect(drawn()).toBe("Delete this item?: Deleting…");
  });

  it("closed again part way up, waits for the new movement, not the turned-round one", async () => {
    const started = slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await act(async () => view.rerender(sheet(true, ASKING, "visible", strict)));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(started).toHaveLength(2);
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");
    await act(async () => started[1][0].end());
    expect(drawn()).toBe("");
  });

  it("closed again, isn't ended by an older movement that ends late", async () => {
    const started = slideSheets();
    // Opening again here leaves the old movement running, to end after the second close.
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await act(async () => view.rerender(sheet(true, ASKING, "visible", strict)));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await act(async () => started[0][0].end());
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");
    await act(async () => started[1][0].end());
    expect(drawn()).toBe("");
  });

  it("draws nothing once closed when nothing moves, as in a browser without `overlay`", async () => {
    slideSheets(() => []);
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("");
  });

  it("draws nothing once closed where there is no getAnimations at all", async () => {
    vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    });
    vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("");
  });

  it("lets go of what it kept as the page is hidden mid-slide, and draws nothing when it is shown again", async () => {
    const started = slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");
    await act(async () => view.rerender(sheet(false, MOVED_ON, "hidden", strict)));
    expect(drawn()).toBe("");
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("");
    // The old slide ending later draws nothing back.
    await act(async () => started[0][0].end());
    expect(drawn()).toBe("");
  });

  it("draws the same words again without keeping them anew, so the render ends", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    // A new object with the same fields, as a parent makes each render.
    for (let n = 0; n < 3; n += 1) await act(async () => view.rerender(sheet(true, { ...ASKING }, "visible", strict)));
    expect(drawn()).toBe("Delete this item?: Couldn't delete this item.");
  });
});
