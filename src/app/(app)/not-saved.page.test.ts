import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode, type Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetOpened } from "@/lib/items/opened";
import { toListItem, type ListItem } from "@/lib/items/summary";

import { AddControl } from "./add-control";
import { ItemList } from "./item-list";
import { SaveProvider } from "./save-provider";

// USE-172, N2 (docs/DESIGN.md, "Saving feels instant (USE-172)"): a save
// whose row showed at the tap and then failed keeps its row, which says "Not
// saved" and why, with "Try again" where another try could work, and
// "Discard". Checked here: what is sent, what is read out and where focus
// goes. How the row looks at 320px and 200% text is checked by hand.

vi.mock("@/lib/save/warm", () => ({ warmSave: () => {} }));
// Outside the App Router a Link has no router to talk to: a plain link, which
// passes on its ref as next/link does.
vi.mock("next/link", () => ({
  default: ({ href, children, className, ref }: { href: unknown; children?: ReactNode; className?: string; ref?: Ref<HTMLAnchorElement> }) =>
    createElement("a", { href: String(href), className, ref }, children),
}));

const OWNER = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-05T12:00:00Z");

/** A saved note, `n` minutes after 11:00: the higher the number, the newer. */
function saved(n: number): ListItem {
  return toListItem({
    id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
    kind: "note",
    status: "ready",
    sourceUrl: null,
    note: "n",
    skipAi: false,
    createdAt: `2026-12-05T11:${String(n).padStart(2, "0")}:00+00:00`,
    title: `Item ${n}`,
  });
}

type Sent = { url: string; method: string; body: { id?: string; note?: string } };

/** A server that keeps each request waiting until the test answers it. */
function server() {
  const sent: Sent[] = [];
  const waiting: ((response: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      sent.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : {} });
      return new Promise<Response>((resolve) => waiting.push(resolve));
    }),
  );
  return {
    sent,
    /** Answers the oldest request still waiting. */
    async answer(response: Response) {
      await act(async () => {
        waiting.shift()?.(response);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    /** Answers the newest request still waiting, before the others. */
    async answerNewest(response: Response) {
      await act(async () => {
        waiting.pop()?.(response);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

const SAVED = () => Response.json({ skipAi: false }, { status: 201 });
const SERVER = () => new Response(null, { status: 500 });

/** Home with `rows` saved, and the floating Save button and its sheet after the list, as the page draws them. */
function home(rows: ListItem[] = [saved(2), saved(1)]) {
  render(
    createElement(
      SaveProvider,
      null,
      createElement("main", null, createElement(ItemList, { owner: OWNER, initial: { items: rows, nextCursor: null }, serverNow: NOW, importBacklog: null }), createElement(AddControl)),
    ),
  );
}

const floatingSave = () => document.querySelector<HTMLButtonElement>("main > button")!;

/** Opens the sheet, types `text` and presses Save. */
async function add(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.click(floatingSave());
  await user.keyboard(text);
  await user.click(document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!);
}

/** What the save's own live region last read out, without the mark that makes a repeat heard. It follows the sheet. */
const said = () => document.querySelector("dialog + p[role=status]")?.textContent?.trim();
/** Each row's title, in the list's order. */
const titlesOf = () => [...document.querySelectorAll("main li > div > p:first-child bdi")];
const rowTitles = () => titlesOf().map((title) => title.textContent);
const rowOf = (title: string) => {
  const found = titlesOf().filter((bdi) => bdi.textContent === title);
  if (found.length !== 1) throw new Error(`${found.length} rows titled ${title}`);
  return found[0].closest("li")!;
};

beforeEach(() => {
  resetOpened();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a row whose save failed", () => {
  it("stays, says Not saved and why, offers Try again and Discard, and leaves focus where it was", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    // The sheet closed at the press, and focus went back to the Save button.
    expect(document.activeElement).toBe(floatingSave());
    const row = rowOf("a made-up note");
    expect(within(row).getByText("Saving…")).toBeTruthy();
    expect(said()).toBe("Saving…");

    await network.answer(SERVER());
    expect(rowTitles()[0]).toBe("a made-up note");
    expect(within(row).getByText("Not saved")).toBeTruthy();
    expect(within(row).getByText("Something went wrong on our side. Try again.")).toBeTruthy();
    expect(said()).toBe("Not saved. Something went wrong on our side. Try again.");
    // Not a link: nothing was saved.
    expect(within(row).queryByRole("link")).toBeNull();
    expect(document.activeElement).toBe(floatingSave());

    // Each button names the row it acts on.
    const title = row.querySelector("div > p:first-child")!;
    expect(title.textContent).toBe("Note: a made-up note");
    for (const name of ["Try again", "Discard"]) {
      const button = within(row).getByRole("button", { name });
      expect(button.getAttribute("aria-describedby")).toBe(title.id);
      expect(button.hasAttribute("disabled")).toBe(false);
    }
  });

  it("on Try again, sends the same save with the same id, puts focus on the row, and moves it to the row's link once saved", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    const row = rowOf("a made-up note");
    const first = network.sent[0];

    await user.click(within(row).getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("tabindex")).toBe("-1");
    expect(said()).toBe("Saving…");
    expect(within(row).getByText("Saving…")).toBeTruthy();
    // No button is left to press again while it saves.
    expect(within(row).queryByRole("button")).toBeNull();
    expect(network.sent).toHaveLength(2);
    expect(network.sent[1]).toEqual(first);
    expect(first.body.id).toMatch(/^[0-9a-f-]{36}$/);

    await network.answer(SAVED());
    const link = within(row).getByRole("link");
    expect(document.activeElement).toBe(link);
    // Back to a row that is a link, and no longer a stop of its own.
    expect(row.hasAttribute("tabindex")).toBe(false);
    expect(said()).toBe("Saved.");
    expect(within(row).getByText("Saved")).toBeTruthy();
  });

  it("on Try again, leaves focus where the person moved it while it saved", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    await user.click(within(rowOf("a made-up note")).getByRole("button", { name: "Try again" }));
    act(() => floatingSave().focus());
    await network.answer(SAVED());
    expect(document.activeElement).toBe(floatingSave());
  });

  it("on Discard, takes the row away, says Discarded. and puts focus on the next row's link", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    await user.click(within(rowOf("a made-up note")).getByRole("button", { name: "Discard" }));
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
    expect(said()).toBe("Discarded.");
    expect(document.activeElement).toBe(within(rowOf("Item 2")).getByRole("link"));
    // Nothing was saved, so nothing is deleted: nothing more is sent.
    expect(network.sent).toHaveLength(1);
  });

  it("on Discard of the last row, puts focus on the row above's link", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "an older made-up note");
    await network.answer(SERVER());
    await add(user, "a newer made-up note");
    await network.answer(SAVED());
    expect(rowTitles()).toEqual(["a newer made-up note", "an older made-up note"]);
    await user.click(within(rowOf("an older made-up note")).getByRole("button", { name: "Discard" }));
    expect(rowTitles()).toEqual(["a newer made-up note"]);
    expect(document.activeElement).toBe(within(rowOf("a newer made-up note")).getByRole("link"));
  });

  it("on Discard with no row left, brings the guide back and puts focus on the Save button", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up first note");
    await network.answer(SERVER());
    expect(screen.queryByRole("heading", { name: "Save your first item" })).toBeNull();
    await user.click(within(rowOf("a made-up first note")).getByRole("button", { name: "Discard" }));
    expect(screen.getByRole("heading", { name: "Save your first item" })).toBeTruthy();
    expect(document.activeElement).toBe(floatingSave());
  });

  it("on Discard of a row next to one still saving, puts focus on that row", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up note that fails");
    await network.answer(SERVER());
    await add(user, "a made-up note still saving");
    // Above the failed one, with no link yet: it takes the focus itself.
    await user.click(within(rowOf("a made-up note that fails")).getByRole("button", { name: "Discard" }));
    expect(document.activeElement).toBe(rowOf("a made-up note still saving"));
  });

  it.each([
    ["refused for good", () => new Response(null, { status: 400 }), "Tuckaway refused it, and trying again won't help.", false],
    ["refused for a minute", () => Response.json({ error: "slow_down" }, { status: 429, headers: { "retry-after": "60" } }), "Too many requests at once. Wait a minute, then try again.", true],
    [
      "at the library's limit",
      () => Response.json({ error: "item_limit", limit: 500, used: 500 }, { status: 429 }),
      "Your library has reached its limit of 500 items. Delete items you don't need to make room.",
      true,
    ],
  ])("%s, gives its reason, with Try again only where it could work", async (_name, answer, reason, retry) => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(answer());
    const row = rowOf("a made-up note");
    expect(within(row).getByText(reason)).toBeTruthy();
    expect(said()).toBe(`Not saved. ${reason}`);
    expect(within(row).queryByRole("button", { name: "Try again" }) !== null).toBe(retry);
    expect(within(row).getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("never opens the sheet by itself", async () => {
    const user = userEvent.setup();
    const network = server();
    home();
    await add(user, "a made-up note");
    await network.answer(SERVER());
    expect(document.querySelector("dialog")?.open).toBe(false);
  });
});

// USE-172, "Copy first": a press that finds another account signed in on
// this browser takes every row that isn't saved off the page, and brings each
// back in the sheet, newest first, with "Reload" only in the last.
describe("rows that aren't saved, when a save finds another account", () => {
  const ACCOUNT_CHANGED = () => Response.json({ error: "account_changed" }, { status: 409 });
  const WORDS = "This tab is signed in to a different account now. Copy your text, then reload.";
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
  // The sheet's own alert: the out-of-date notice on the page is one too.
  const alertWords = () => document.querySelector('dialog [role="alert"] p')?.textContent;

  it("come back one at a time in the sheet, newest first, and only the last offers Reload", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up first note");
    await network.answer(SERVER());
    await add(user, "a made-up second note");
    await network.answer(SERVER());
    await add(user, "a made-up third note");
    await network.answer(ACCOUNT_CHANGED());

    // Nothing of the old account's is left on the page.
    expect(rowTitles()).toEqual([]);
    const dialog = document.querySelector("dialog")!;
    for (const text of ["a made-up third note", "a made-up second note"]) {
      expect(dialog.open).toBe(true);
      expect(field().value).toBe(text);
      expect(alertWords()).toBe(WORDS);
      // The sheet's own: the out-of-date notice under it has one of its own, which the modal sheet keeps out of reach.
      expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Close" }));
    }
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up first note");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).getByRole("button", { name: "Reload" })).toBeTruthy();
    // Nothing is sent again.
    expect(network.sent).toHaveLength(3);
  });

  it("bring back a row still saving once its answer comes, and Reload waits for it", async () => {
    const user = userEvent.setup();
    const network = server();
    home([]);
    await add(user, "a made-up note still saving");
    await add(user, "a made-up note that finds it");
    await network.answerNewest(ACCOUNT_CHANGED());

    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note that finds it");
    expect(rowTitles()).toEqual([]);
    // The save still on its way could come back after this sheet: no Reload yet.
    expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();

    // It fails, and waits its turn behind the sheet shown.
    await network.answer(SERVER());
    expect(field().value).toBe("a made-up note that finds it");
    expect(within(dialog).queryByRole("button", { name: "Reload" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up note still saving");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(network.sent).toHaveLength(2);
  });
});

// Until USE-172's PR (c) keeps rows on the device, signing in again clears
// the page, so a save refused because the person was signed out brings what
// isn't saved back in the sheet the same way, with today's words and "Sign in
// again" only in the last. What is saved stays: it is the same account's.
describe("rows that aren't saved, when a save finds the person signed out", () => {
  const SIGNED_OUT = () => new Response(null, { status: 401 });
  const WORDS = "You've been signed out, so this wasn't saved. Signing in again clears this form, so copy your text first.";
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Link or note" });
  const alertWords = () => document.querySelector('dialog [role="alert"] p')?.textContent;
  const submit = () => document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!;

  /** A row not saved, then a newer save that finds the person signed out. */
  async function cameBack(user: ReturnType<typeof userEvent.setup>, network: ReturnType<typeof server>) {
    home();
    await add(user, "a made-up first note");
    await network.answer(SERVER());
    await add(user, "a made-up second note");
    await network.answer(SIGNED_OUT());
    return document.querySelector("dialog")!;
  }

  it("come back one at a time in the sheet, newest first, and only the last offers Sign in again", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up second note");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).queryByRole("link", { name: "Sign in again" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up first note");
    expect(alertWords()).toBe(WORDS);
    expect(within(dialog).getByRole("link", { name: "Sign in again" }).getAttribute("href")).toBe("/sign-in");
    expect(network.sent).toHaveLength(2);
  });

  it("saved from the sheet in place, once signed in again elsewhere: the sheet closes, the row shows at the top as saved, and the next opens", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    await user.click(submit());
    // The sheet stays open while it saves, with Save busy and focused (USE-239).
    expect(dialog.open).toBe(true);
    expect(submit().textContent).toBe("Saving…");
    expect(document.activeElement).toBe(submit());
    expect(network.sent).toHaveLength(3);
    // The same save, its id included.
    expect(network.sent[2]).toEqual(network.sent[1]);
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);

    await network.answer(SAVED());
    expect(rowTitles()).toEqual(["a made-up second note", "Item 2", "Item 1"]);
    expect(within(rowOf("a made-up second note")).getByText("Saved")).toBeTruthy();
    expect(within(rowOf("a made-up second note")).getByRole("link")).toBeTruthy();
    expect(said()).toBe("Saved.");
    // The next that waits opens, the last, with the way out.
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up first note");
    expect(within(dialog).getByRole("link", { name: "Sign in again" })).toBeTruthy();
  });

  it("refused again in place: the sheet says why and adds no row", async () => {
    const user = userEvent.setup();
    const network = server();
    const dialog = await cameBack(user, network);
    await user.click(submit());
    await network.answer(Response.json({ error: "item_limit", limit: 500, used: 500 }, { status: 429 }));
    expect(dialog.open).toBe(true);
    expect(field().value).toBe("a made-up second note");
    expect(alertWords()).toBe("Couldn't save: your library has reached its limit of 500 items. Delete items you don't need to make room.");
    expect(submit().textContent).toBe("Save");
    expect(rowTitles()).toEqual(["Item 2", "Item 1"]);
  });
});
