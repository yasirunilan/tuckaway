import { act, fireEvent, render } from "@testing-library/react";
import { Activity, createElement, type ActivityProps } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RowsArrive } from "./rows-arrive";

// Look A's moment 9 (USE-312): what takes the loading rows' place fades in
// over 100ms (`.rows-arrive`, in CSS, so it also plays before the page's
// script runs), and only once: a page shown again doesn't fade again. The
// simulated page plays no CSS, so the animation the browser would be running
// is stood in for.

const box = () => document.querySelector<HTMLElement>("#rows")!.parentElement!;
const page = (mode: "visible" | "hidden" = "visible") => createElement(Activity, { mode } as ActivityProps, createElement(RowsArrive, null, createElement("ul", { id: "rows" }, createElement("li", { id: "row" }, "Item 1"))));
const settle = () => act(async () => void (await Promise.resolve()));

/** Whether the browser is still running the fade when the script starts. */
function fadeRunning(running: boolean) {
  vi.spyOn(HTMLElement.prototype, "getAnimations").mockImplementation(function (this: HTMLElement) {
    return running && this.classList.contains("rows-arrive") ? [{} as Animation] : [];
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("what replaces the loading rows", () => {
  it("is drawn by the server with its fade, so it plays before the page's script runs", () => {
    const drawn = new DOMParser().parseFromString(renderToString(page()), "text/html");
    expect(drawn.querySelector("#rows")?.parentElement?.className).toBe("rows-arrive");
  });

  it("keeps its fade until the fade has played, and then drops it", async () => {
    fadeRunning(true);
    render(page());
    await settle();
    expect(box().className).toBe("rows-arrive");
    fireEvent.animationEnd(box());
    expect(box().className).toBe("");
  });

  it("drops the fade at once when it played before the script ran, or with Remove animations", async () => {
    fadeRunning(false);
    render(page());
    await settle();
    expect(box().className).toBe("");
  });

  it("keeps its fade when something inside it ends an animation of its own", async () => {
    fadeRunning(true);
    render(page());
    await settle();
    fireEvent.animationEnd(document.getElementById("row")!);
    expect(box().className).toBe("rows-arrive");
  });

  it("doesn't fade again when the router hides the page and shows it again", async () => {
    fadeRunning(true);
    const view = render(page());
    await settle();
    fireEvent.animationEnd(box());
    view.rerender(page("hidden"));
    await settle();
    view.rerender(page("visible"));
    await settle();
    expect(box().className).toBe("");
  });
});
