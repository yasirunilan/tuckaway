import { act, render } from "@testing-library/react";
import { Activity, createElement, StrictMode, useEffect, useLayoutEffect, useRef, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hideDocument, inReactState, restoreSheetMovement, slideSheets, slidOut } from "../../../tests/sheet-movement";

import { FADE_OUT_MS, SLIDE_OUT_MS, SLIDE_OUT_SPARE_MS, useLeavingSheet } from "./sheet-leaving";

// USE-332: what a sheet draws while it slides out, with its slide stood in
// for (tests/sheet-movement.ts), and when it lets go of it (threats 57 and
// 156: what it drew may be a token or a setup key).

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreSheetMovement();
});

type Words = { heading: string; line: string };

/** What the dialog held after each commit. */
let commits: string[] = [];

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
  useLayoutEffect(() => {
    commits.push(dialog.current?.textContent ?? "");
  });
  // `<dialog ref={dialog}>`, which the rule reads as a call that might read the ref.
  // eslint-disable-next-line react-hooks/refs
  return createElement("dialog", { ref: dialog }, shown ? createElement("p", null, `${shown.heading}: ${shown.line}`) : null);
}

const sheet = (open: boolean, words: Words, mode: "visible" | "hidden" = "visible", strict = false) => {
  const page = createElement(Activity, { mode } as ActivityProps, createElement(Sheet, { open, words }));
  return strict ? createElement(StrictMode, null, page) : page;
};
const dialog = () => document.querySelector("dialog")!;
const drawn = () => dialog().textContent;
const ASKING: Words = { heading: "Delete this item?", line: "Couldn't delete this item." };
const KEPT = "Delete this item?: Couldn't delete this item.";
// What the screen behind says once the sheet has closed: its problem line cleared, a heading for what comes next.
const MOVED_ON: Words = { heading: "Leave the import?", line: "" };
/** Time passes. */
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

describe.each([
  ["without Strict Mode", false],
  ["in Strict Mode", true],
])("a sheet sliding out, %s", (_mode, strict) => {
  beforeEach(() => {
    commits = [];
  });

  it("draws what it showed at its last moment open until its own transitionend, then nothing", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    expect(drawn()).toBe(KEPT);

    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(dialog().open).toBe(false);
    expect(drawn()).toBe(KEPT);
    // A transition inside it ending is not its own.
    await act(async () => void dialog().querySelector("p")!.dispatchEvent(new Event("transitionend", { bubbles: true })));
    expect(drawn()).toBe(KEPT);
    await act(async () => slidOut(dialog()));
    expect(drawn()).toBe("");
  });

  it("keeps the words it had at the close, not the ones before", async () => {
    slideSheets();
    const view = render(sheet(true, { heading: "Stop this import?", line: "3 of 9 are saved." }, "visible", strict));
    await act(async () => view.rerender(sheet(true, { heading: "Stop this import?", line: "4 of 9 are saved." }, "visible", strict)));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("Stop this import?: 4 of 9 are saved.");
  });

  it(`with no transitionend, draws nothing ${SLIDE_OUT_MS + SLIDE_OUT_SPARE_MS}ms after the close`, async () => {
    expect(SLIDE_OUT_MS + SLIDE_OUT_SPARE_MS).toBe(230);
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await wait(229);
    expect(drawn()).toBe(KEPT);
    await wait(1);
    expect(drawn()).toBe("");
  });

  it(`with less motion asked for, draws nothing ${FADE_OUT_MS + SLIDE_OUT_SPARE_MS}ms after the close`, async () => {
    expect(FADE_OUT_MS + SLIDE_OUT_SPARE_MS).toBe(150);
    slideSheets({ reduced: true });
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await wait(149);
    expect(drawn()).toBe(KEPT);
    await wait(1);
    expect(drawn()).toBe("");
  });

  it("opened again part way down, draws what it shows now from that render on, never what it kept", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await wait(100);
    commits = [];
    const reopened: Words = { heading: "Create a token", line: "" };
    await act(async () => view.rerender(sheet(true, reopened, "visible", strict)));
    expect(drawn()).toBe("Create a token: ");
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.filter((text) => text !== "Create a token: ")).toEqual([]);
    // Neither the old backstop nor the old slide's end empties it.
    await wait(200);
    await act(async () => slidOut(dialog()));
    expect(drawn()).toBe("Create a token: ");
  });

  it("closed again part way up, waits for its new close, not the first one's backstop", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    await wait(100);
    await act(async () => view.rerender(sheet(true, ASKING, "visible", strict)));
    await wait(50);
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    // 230ms after the first close.
    await wait(80);
    expect(drawn()).toBe(KEPT);
    await wait(149);
    expect(drawn()).toBe(KEPT);
    await wait(1);
    expect(drawn()).toBe("");
  });

  it("draws nothing once closed when nothing moves, as in a browser without `overlay`", async () => {
    slideSheets({ moving: false });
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

  it("lets go at once when the document is hidden mid-slide, drawn before the event is done with", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    // Still shown: nothing is let go.
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(drawn()).toBe(KEPT);
    let then: string | null = null;
    await act(async () => {
      hideDocument();
      then = drawn();
    });
    expect(then).toBe("");
    expect(drawn()).toBe("");
  });

  it("lets go at once when the page is put away mid-slide (`pagehide`), drawn before the event is done with", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    let then: string | null = null;
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      then = drawn();
    });
    expect(then).toBe("");
    expect(drawn()).toBe("");
  });

  it("keeps nothing when the document is already hidden at the close", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("");
  });

  it("lets go of what it kept as the page is hidden mid-slide, and draws nothing when it is shown again", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe(KEPT);
    await act(async () => view.rerender(sheet(false, MOVED_ON, "hidden", strict)));
    expect(drawn()).toBe("");
    await act(async () => view.rerender(sheet(false, MOVED_ON, "visible", strict)));
    expect(drawn()).toBe("");
    // The old slide ending later, or its backstop, draws nothing back.
    await act(async () => slidOut(dialog()));
    await wait(300);
    expect(drawn()).toBe("");
  });

  it("draws the same words again without keeping them anew, so the render ends", async () => {
    slideSheets();
    const view = render(sheet(true, ASKING, "visible", strict));
    // A new object with the same fields, as a parent makes each render.
    for (let n = 0; n < 3; n += 1) await act(async () => view.rerender(sheet(true, { ...ASKING }, "visible", strict)));
    expect(drawn()).toBe(KEPT);
  });
});

// arch207's ruling on USE-332: once the sheet has gone, what it kept is in
// neither the document nor any component's state, so a sheet that draws
// nothing can't keep a token for as long as the page stays open.
describe("what a sheet kept, once it has gone, is in no component's state", () => {
  const SECRET: Words = { heading: "Copy your token", line: "made-up-secret-kept-for-the-slide" };
  /** Open with the secret, then closed with the screen behind moved on: the secret is held for the slide. */
  async function closing() {
    slideSheets();
    const view = render(sheet(true, SECRET));
    expect(inReactState(view.container, SECRET.line)).toBe(true);
    await act(async () => view.rerender(sheet(false, MOVED_ON)));
    expect(drawn()).toContain(SECRET.line);
    expect(inReactState(view.container, SECRET.line)).toBe(true);
    return view;
  }

  it("after its own transitionend", async () => {
    const view = await closing();
    await act(async () => slidOut(dialog()));
    expect(drawn()).toBe("");
    expect(inReactState(view.container, SECRET.line)).toBe(false);
  });

  it("after its backstop, with no transitionend", async () => {
    const view = await closing();
    await wait(SLIDE_OUT_MS + SLIDE_OUT_SPARE_MS);
    expect(drawn()).toBe("");
    expect(inReactState(view.container, SECRET.line)).toBe(false);
  });

  it("as the router hides the page mid-slide, and when it is shown again", async () => {
    const view = await closing();
    await act(async () => view.rerender(sheet(false, MOVED_ON, "hidden")));
    expect(inReactState(view.container, SECRET.line)).toBe(false);
    await act(async () => view.rerender(sheet(false, MOVED_ON)));
    expect(inReactState(view.container, SECRET.line)).toBe(false);
  });

  it("when the document is hidden mid-slide", async () => {
    const view = await closing();
    await act(async () => hideDocument());
    expect(inReactState(view.container, SECRET.line)).toBe(false);
  });

  it("when the page is put away mid-slide (`pagehide`)", async () => {
    const view = await closing();
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    expect(inReactState(view.container, SECRET.line)).toBe(false);
  });

  it("when it opens again mid-slide with other words", async () => {
    const view = await closing();
    await act(async () => view.rerender(sheet(true, { heading: "Create a token", line: "" })));
    expect(inReactState(view.container, SECRET.line)).toBe(false);
  });
});
