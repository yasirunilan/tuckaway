import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";

import { SaveProvider } from "../../save-provider";
import { ItemScreen } from "./item-view";

// The handle at the top of the item page's two sheets (USE-320; docs/DESIGN.md,
// A3's "Sheet"): gone while "Saving…" or "Deleting…" shows, when a tap on the
// dimmed page doesn't close the sheet, and back when the save or the delete
// fails. That nothing else moves is checked in Chrome, in
// tests/built/control-shapes.test.ts.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {}, back() {}, replace() {} }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const NOTE: ItemDetail = {
  id: "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b",
  kind: "note",
  status: "ready",
  readFailure: null,
  createdAt: "2026-11-12T14:05:09.000000Z",
  skipAi: false,
  title: "A made-up note",
  titleChanged: false,
  tagsChanged: false,
  url: null,
  finalUrl: null,
  sharedTitle: null,
  note: "kept",
  summary: null,
  tags: [],
  text: null,
  tokenLabel: null,
  image: null,
  unreadable: false,
};

const sheet = () => document.querySelector<HTMLElement>("dialog[open]")!;
const handle = () => sheet().querySelector("[data-sheet-handle]");

afterEach(() => vi.unstubAllGlobals());

describe("the handle on the item page's sheets", () => {
  it.each([
    ["Edit title and tags", "Save", "Saving…"],
    ["Delete item", "Delete", "Deleting…"],
  ])("%s: gone while it works, back after a failure", async (opener, confirm, working) => {
    const user = userEvent.setup();
    render(createElement(SaveProvider, null, createElement(ItemScreen, { owner: "11111111-1111-4111-8111-111111111111", initial: NOTE })));
    await user.click(screen.getByRole("button", { name: opener }));
    expect(handle()?.getAttribute("aria-hidden")).toBe("true");
    if (confirm === "Save") await user.type(screen.getByRole("textbox", { name: "Title" }), " again");

    const { promise, resolve } = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => promise));
    await user.click(screen.getByRole("button", { name: confirm }));
    expect(screen.getByRole("button", { name: working })).toBeTruthy();
    expect(handle()).toBeNull();

    await act(async () => resolve(Response.json({ error: "unavailable" }, { status: 503 })));
    await screen.findByRole("button", { name: confirm });
    expect(handle()).not.toBeNull();
  });
});
