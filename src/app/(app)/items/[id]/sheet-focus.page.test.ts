import { act, render, screen, within } from "@testing-library/react";
import { Activity, createElement, type ActivityProps, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ItemDetail } from "@/lib/items/detail";

import { focusWhenDrawn } from "../../../../../tests/focus-when-gone";
import { renderKept } from "../../../../../tests/kept-page";
import { DeleteItem } from "./delete-item";
import { EditTitleAndTags } from "./edit-sheet";

// Where focus is as the item page's two sheets close after an answer, and as
// the page is shown again with an answer still on its way (USE-399,
// docs/DESIGN.md, Accessibility checks): on the sheet's own button on the
// page, by the end of the task that draws it.

const OWNER = "11111111-1111-4111-8111-111111111111";
const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const item: ItemDetail = {
  id: ID,
  kind: "note",
  status: "ready",
  readFailure: null,
  createdAt: "2026-11-12T14:05:09.000000Z",
  skipAi: false,
  title: "A made-up note",
  sharedTitle: null,
  titleChanged: false,
  tagsChanged: false,
  url: null,
  finalUrl: null,
  note: "kept",
  summary: null,
  tags: ["one"],
  text: null,
  tokenLabel: null,
  image: null,
  unreadable: false,
};
const nothing = () => {};

const SHEETS: [string, { sheet: ReactElement; opener: string; before?: string; press: string; done: unknown }][] = [
  [
    "Edit title and tags, once saved",
    {
      sheet: createElement(EditTitleAndTags, { item, owner: OWNER, onSaved: nothing, onItem: nothing, onAccountChanged: nothing, onGone: nothing }),
      opener: "Edit title and tags",
      before: "Remove one",
      press: "Save",
      done: { result: "saved", item: { ...item, tags: [], tagsChanged: true }, owner: OWNER },
    },
  ],
  ["the delete question, once deleted", { sheet: createElement(DeleteItem, { item, owner: OWNER, onDeleted: nothing, onAccountChanged: nothing }), opener: "Delete item", press: "Delete", done: { result: "deleted", owner: OWNER } }],
];

let answers: ((response: Response) => void)[];
beforeEach(() => {
  answers = [];
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => answers.push(resolve)));
});

const press = (element: HTMLElement) => act(async () => (element.focus(), element.click()));
/** Opens the sheet and presses its button: the answer is on its way. */
async function send({ opener, before, press: name }: { opener: string; before?: string; press: string }) {
  await press(screen.getByRole("button", { name: opener }));
  const sheet = document.querySelector("dialog")!;
  if (before) await press(within(sheet).getByRole("button", { name: before }));
  await press(within(sheet).getByRole("button", { name }));
  expect(answers).toHaveLength(1);
  return sheet;
}

describe.each(SHEETS)("focus moves in the task that draws the change (USE-399): %s", (_name, { sheet: element, done, ...names }) => {
  it("is on its button on the page as the sheet closes", async () => {
    render(element);
    const sheet = await send(names);
    // Closing, the sheet is inert at once, which takes focus from everything
    // in it. Nothing outside it can have focus until the dialog has closed.
    let open: boolean | null = null;
    const focused = await focusWhenDrawn(
      () => sheet.inert && ((open ??= sheet.open), true),
      () => answers[0](Response.json(done)),
    );
    expect(open).toBe(false);
    expect(focused).toBe(screen.getByRole("button", { name: names.opener }));
    expect(document.activeElement).toBe(focused);
  });

  it("is on its button as the page is shown again, before the sheet opens by itself", async () => {
    const show = renderKept((mode) => createElement(Activity, { mode } as ActivityProps, createElement("main", null, element)));
    const sheet = await send(names);
    const main = document.querySelector("main")!;
    act(() => show("hidden"));
    expect(main.style.display).toBe("none");
    // As a browser does when what has focus is hidden.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    const focused = await focusWhenDrawn(() => main.style.display !== "none", () => show("visible"));
    expect(focused).toBe(screen.getByText(names.opener, { selector: "button, button *", ignore: "dialog *" }).closest("button"));
    // Then in the sheet, which waits for the answer still.
    expect(sheet.open).toBe(true);
    expect(sheet.contains(document.activeElement)).toBe(true);
  });
});
