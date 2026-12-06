import { describe, expect, it } from "vitest";

import { toListItem, type ListItem } from "@/lib/items/summary";

import {
  addedFor,
  EMPTY_DRAFT,
  INITIAL_SAVE_STATE,
  saveReducer,
  sheetSkipAi,
  sheetSkipAiNote,
  skipAiSetting,
  wireSkipAi,
  type Draft,
  type SaveAction,
  type SaveState,
} from "./state";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

function note(text: string): ListItem {
  return toListItem({ id: crypto.randomUUID(), kind: "note", status: "ready", sourceUrl: null, note: text, skipAi: true, createdAt: "2026-12-05T11:00:00+00:00", title: null });
}

function run(actions: SaveAction[], from: SaveState = INITIAL_SAVE_STATE): SaveState {
  return actions.reduce(saveReducer, from);
}

const draft = (text: string): Draft => ({ ...EMPTY_DRAFT, id: crypto.randomUUID(), text });

// Two times as Postgres writes `updated_at`, T1 before T2.
const T1 = "2026-12-06T06:20:26.7111+00:00";
const T2 = "2026-12-06T06:21:03.5+00:00";
const setting = (owner: string, skipAiByDefault: boolean | null, updatedAt: string | null): SaveAction => ({ type: "setting", owner, skipAiByDefault, updatedAt });

describe("whose rows the shared state holds (threat 53)", () => {
  it("keeps what was saved before the first list arrived", () => {
    const early = note("saved while loading");
    const state = run([{ type: "open" }, { type: "add", key: 1, item: early, announce: "Saved." }, { type: "claim", owner: ALICE }]);
    expect(state.owner).toBe(ALICE);
    expect(addedFor(state, ALICE)).toEqual([early]);
  });

  it("is untouched when the same account's list arrives again", () => {
    const state = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "add", key: 1, item: note("a"), announce: "Saved." }]);
    expect(saveReducer(state, { type: "claim", owner: ALICE })).toBe(state);
  });

  it("holds nothing of the last account once another account's list arrives", () => {
    const alices = note("alice's private note");
    const before = run([
      { type: "claim", owner: ALICE },
      { type: "open" },
      { type: "add", key: 1, item: alices, announce: "Saved." },
      // Closed with text in it: the draft is kept for the next opening.
      { type: "close", draft: draft("alice's kept draft") },
      { type: "open" },
      { type: "fail", key: 1, draft: draft("alice's waiting draft"), error: "refused" },
    ]);
    expect(before.added).toEqual([alices]);
    expect(before.draft.text).toBe("alice's kept draft");
    expect(before.waiting).not.toBeNull();

    const after = saveReducer(before, { type: "claim", owner: BOB });
    expect(after).toEqual({ ...INITIAL_SAVE_STATE, owner: BOB, key: before.key + 1, floor: before.key + 1 });
    expect(JSON.stringify(after)).not.toContain("alice");
    expect(addedFor(after, BOB)).toEqual([]);
  });

  it("hands another account nothing even before the state has been emptied", () => {
    const state = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "add", key: 1, item: note("alice's"), announce: "Saved." }]);
    expect(addedFor(state, BOB)).toEqual([]);
    expect(addedFor(state, ALICE)).toHaveLength(1);
  });

  it("drops a save of the last account that finishes after the switch", () => {
    const uploading = { ...note("alice's image"), status: "uploading" as const };
    const alice = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "add", key: 1, item: uploading, announce: "Uploading…" }, { type: "close_if", key: 1 }]);
    const bob = saveReducer(alice, { type: "claim", owner: BOB });

    // Every way a late result can come back, each sent with the old draft's key.
    const late: SaveAction[] = [
      { type: "update", key: 1, id: uploading.id, change: { status: "ready" }, announce: "Saved." },
      { type: "add", key: 1, item: note("alice's late note"), announce: "Saved." },
      { type: "fail", key: 1, draft: draft("alice's failed draft"), error: "failed" },
      { type: "remove", id: uploading.id },
    ];
    for (const action of late) expect(saveReducer(bob, action)).toBe(bob);
  });

  it("lets the new account save straight away", () => {
    const bob = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "claim", owner: BOB }, { type: "open" }]);
    const bobs = note("bob's");
    const state = saveReducer(bob, { type: "add", key: bob.key, item: bobs, announce: "Saved." });
    expect(addedFor(state, BOB)).toEqual([bobs]);
  });
});

describe("the add sheet", () => {
  it("opens empty, with the switch untouched, the first time and after every save", () => {
    const first = run([{ type: "open" }]);
    expect(first).toMatchObject({ open: true, key: 1, draft: EMPTY_DRAFT, error: null });
    // The draft was saved: nothing of it is kept, the switch included.
    const next = run([{ type: "close_if", key: 1 }, { type: "open" }], { ...first, draft: { ...draft("saved"), skipAiChoice: true } });
    expect(next).toMatchObject({ open: true, key: 2, draft: EMPTY_DRAFT, error: null });
  });

  it.each([
    ["text", { ...EMPTY_DRAFT, text: "half a thought" }],
    ["the switch turned on", { ...EMPTY_DRAFT, skipAiChoice: true }],
    ["an image", { ...EMPTY_DRAFT, image: { blob: new Blob(["x"]), contentType: "image/webp" as const, previewUrl: "blob:x" } as Draft["image"] }],
    ["an attempt already made", { ...draft("tried once"), skipAiChoice: true }],
    ["text and the switch turned off against the setting", { ...draft("analyze this one"), skipAiChoice: false }],
  ])("keeps a draft with %s when the sheet is closed, and opens with it next time", (_what, left) => {
    const closed = run([{ type: "open" }, { type: "close", draft: left }]);
    expect(closed).toMatchObject({ open: false, draft: left, error: null });
    const again = saveReducer(closed, { type: "open" });
    expect(again).toMatchObject({ open: true, key: 2, draft: left, error: null });
  });

  it.each([
    ["nothing in it", EMPTY_DRAFT],
    ["only spaces in it", { ...EMPTY_DRAFT, text: "  \n " }],
    // On only because of the setting, or turned off for an item that has nothing in it.
    ["only an untouched switch", { ...EMPTY_DRAFT, skipAiChoice: null }],
    ["only the switch turned off", { ...EMPTY_DRAFT, skipAiChoice: false }],
  ])("keeps nothing when the sheet is closed with %s", (_what, left) => {
    const again = run([{ type: "open" }, { type: "close", draft: left }, { type: "open" }]);
    expect(again.draft).toEqual(EMPTY_DRAFT);
  });

  it("forgets a kept draft once the person has emptied it", () => {
    const state = run([{ type: "open" }, { type: "close", draft: draft("kept") }, { type: "open" }, { type: "close", draft: EMPTY_DRAFT }, { type: "open" }]);
    expect(state.draft).toEqual(EMPTY_DRAFT);
  });

  it("drops the error with the closing, and keeps the draft it was about", () => {
    const failed = draft("not sent");
    const state = run([{ type: "open" }, { type: "fail", key: 1, draft: failed, error: "signed_out" }, { type: "close", draft: failed }, { type: "open" }]);
    expect(state).toMatchObject({ open: true, draft: failed, error: null });
  });

  it("does not take a draft from a closing that comes after the sheet has already closed", () => {
    // The dialog reports its own closing after a save has closed the sheet.
    const saved = run([{ type: "open" }, { type: "close_if", key: 1 }]);
    expect(saveReducer(saved, { type: "close", draft: draft("already saved") })).toBe(saved);
  });

  it("does not carry a kept draft to another account", () => {
    const state = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "close", draft: draft("alice's kept draft") }, { type: "claim", owner: BOB }, { type: "open" }]);
    expect(state.draft).toEqual(EMPTY_DRAFT);
    expect(JSON.stringify(state)).not.toContain("alice");
  });

  it("shows the error in the draft it belongs to while that draft is open", () => {
    const state = run([{ type: "open" }, { type: "fail", key: 1, draft: draft("x"), error: "signed_out" }]);
    expect(state).toMatchObject({ open: true, key: 1, error: "signed_out" });
    expect(saveReducer(state, { type: "clear_error", key: 1 }).error).toBeNull();
  });

  it("opens again with everything in it when a save fails after it closed", () => {
    const failed = draft("an image caption");
    const state = run([{ type: "open" }, { type: "close_if", key: 1 }, { type: "fail", key: 1, draft: failed, error: "failed" }]);
    expect(state).toMatchObject({ open: true, key: 2, draft: failed, error: "failed" });
  });

  it("makes a failed draft wait while a newer one is open, then shows it", () => {
    const failed = draft("first");
    const busy = run([{ type: "open" }, { type: "close_if", key: 1 }, { type: "open" }, { type: "fail", key: 1, draft: failed, error: "refused" }]);
    expect(busy).toMatchObject({ open: true, key: 2, draft: EMPTY_DRAFT, error: null });
    expect(saveReducer(busy, { type: "close" })).toMatchObject({ open: true, key: 3, draft: failed, error: "refused", waiting: null });
  });

  it("does not close a newer draft for an older one's result", () => {
    const state = run([{ type: "open" }, { type: "close_if", key: 1 }, { type: "open" }]);
    expect(state.key).toBe(2);
    expect(saveReducer(state, { type: "close_if", key: 1 })).toBe(state);
    expect(saveReducer(state, { type: "close_if", key: 2 }).open).toBe(false);
  });
});

describe("what is saved in this visit", () => {
  it("puts the newest first and shows an item once", () => {
    const [first, second] = [note("first"), note("second")];
    const state = run([{ type: "open" }, { type: "add", key: 1, item: first, announce: "Saved." }, { type: "add", key: 1, item: second, announce: "Saved." }, { type: "add", key: 1, item: first, announce: "Saved." }]);
    expect(state.added).toEqual([first, second]);
  });

  it("changes and removes a row by its id, and ignores an id it does not hold", () => {
    const row = { ...note("image"), status: "uploading" as const };
    const state = run([{ type: "open" }, { type: "add", key: 1, item: row, announce: "Uploading…" }]);
    expect(saveReducer(state, { type: "update", key: 1, id: row.id, change: { status: "pending" }, announce: "Saved." }).added[0].status).toBe("pending");
    expect(saveReducer(state, { type: "update", key: 1, id: crypto.randomUUID(), change: { status: "pending" }, announce: "Saved." })).toBe(state);
    expect(saveReducer(state, { type: "remove", id: row.id }).added).toEqual([]);
    expect(saveReducer(state, { type: "remove", id: crypto.randomUUID() })).toBe(state);
  });
});

describe("what is read out", () => {
  it("changes for every save, also when two in a row say the same", () => {
    const steps = [note("one"), note("two"), note("three"), note("four")];
    const heard: string[] = [];
    let state = saveReducer(INITIAL_SAVE_STATE, { type: "open" });
    for (const item of steps) {
      state = saveReducer(state, { type: "add", key: 1, item, announce: "Saved." });
      heard.push(state.announcement);
    }
    // A live region speaks when its text changes. Every step differs from the one before.
    for (let step = 1; step < heard.length; step += 1) expect(heard[step]).not.toBe(heard[step - 1]);
    // And every one reads as the same word.
    expect(heard.map((text) => text.trim())).toEqual(["Saved.", "Saved.", "Saved.", "Saved."]);
    expect(heard.map((text) => text.replace(/ /g, ""))).toEqual(["Saved.", "Saved.", "Saved.", "Saved."]);
  });

  it("says uploading, then saved, for an image", () => {
    const row = { ...note("image"), status: "uploading" as const };
    const adding = run([{ type: "open" }, { type: "add", key: 1, item: row, announce: "Uploading…" }]);
    expect(adding.announcement).toBe("Uploading…");
    expect(saveReducer(adding, { type: "update", key: 1, id: row.id, change: { status: "ready" }, announce: "Saved." }).announcement).toBe("Saved.");
  });
});

// Threat 53: the session has become another account's while this page was
// open. The server refuses what the page sends; this is what the page does
// with the refusal.
describe("when the server says the account has changed", () => {
  const withRows = () => run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "add", key: 1, item: note("alice one"), announce: "Saved." }]);

  it("lets go of every row and draws none for anyone from then on", () => {
    const stale = saveReducer(withRows(), { type: "account_changed" });
    expect(stale.stale).toBe(true);
    expect(stale.added).toEqual([]);
    expect(addedFor(stale, ALICE)).toEqual([]);
    expect(addedFor(stale, BOB)).toEqual([]);
    expect(JSON.stringify(stale)).not.toContain("alice one");
  });

  // The reducer never leaves a row behind in a stale state, so only a state
  // built by hand shows that `addedFor` does not rely on that alone.
  it("hands back no row of a stale state, even one still held for the same account", () => {
    const held: SaveState = { ...withRows(), stale: true };
    expect(held.added).toHaveLength(1);
    expect(addedFor(held, ALICE)).toEqual([]);
  });

  it("takes in no row afterwards and never says saved", () => {
    const stale = saveReducer(withRows(), { type: "account_changed" });
    const later = run(
      [
        { type: "add", key: 1, item: note("late"), announce: "Saved." },
        { type: "update", key: 1, id: "x", change: { status: "ready" }, announce: "Saved." },
      ],
      stale,
    );
    expect(later).toBe(stale);
    expect(later.announcement).toBe("");
  });

  it("keeps the sheet open with its draft when a save is refused, and shows why", () => {
    const refused = saveReducer(withRows(), { type: "fail", key: 1, draft: draft("typed in the stale tab"), error: "account_changed" });
    expect(refused).toMatchObject({ open: true, key: 1, error: "account_changed", stale: true, added: [] });
    expect(refused.announcement).toBe("");
  });

  it("brings an image's draft back when its upload is refused after the sheet closed", () => {
    const uploading = { ...note("image"), status: "uploading" as const };
    const failed = draft("caption");
    const state = run(
      [
        { type: "add", key: 1, item: uploading, announce: "Uploading…" },
        { type: "close_if", key: 1 },
        { type: "remove", id: uploading.id },
        { type: "fail", key: 1, draft: failed, error: "account_changed" },
      ],
      withRows(),
    );
    expect(state).toMatchObject({ open: true, draft: failed, error: "account_changed", stale: true, added: [] });
  });

  it("stays out of date until the page is loaded again", () => {
    const stale = saveReducer(withRows(), { type: "account_changed" });
    expect(saveReducer(stale, { type: "claim", owner: ALICE }).stale).toBe(true);
    expect(saveReducer(stale, { type: "account_changed" })).toBe(stale);
  });
});

describe("the sheet's switch and the owner's \"Don't analyze new items\"", () => {
  // choice: null untouched, true turned on, false turned off. setting: null when not known.
  it.each([
    // setting off: as before the setting existed, but nothing is sent unless the owner chose on
    [null, false, false, undefined, null],
    [true, false, true, true, null],
    [false, false, false, undefined, null],
    // setting on: the switch starts on and says why; turning it off is the one way to send false
    [null, true, true, true, "On because of your setting for new items."],
    [false, true, false, false, "This item will be analyzed. Your setting stays on."],
    [true, true, true, true, "On because of your setting for new items."],
    // not known: drawn off, and nothing sent unless the owner chose
    [null, null, false, undefined, null],
    [true, null, true, true, null],
    [false, null, false, undefined, null],
  ] as const)("choice %s with setting %s: shows %s, sends %s, notes %j", (choice, setting, shows, sends, said) => {
    expect(sheetSkipAi(choice, setting)).toBe(shows);
    expect(wireSkipAi(choice, setting)).toBe(sends);
    expect(sheetSkipAiNote(choice, setting)).toBe(said);
  });

  it("never sends false unless the owner turned the switch off while the setting was on (threat 102)", () => {
    for (const choice of [null, true, false] as const) {
      for (const setting of [null, true, false] as const) {
        if (wireSkipAi(choice, setting) === false) expect([choice, setting]).toEqual([false, true]);
      }
    }
  });

  it("a stale tab, drawn before the setting was turned on elsewhere, sends nothing, so the server's setting decides", () => {
    expect(wireSkipAi(null, false)).toBeUndefined();
  });

  it("is told the setting for the account whose rows it holds, and keeps it across that account's claim", () => {
    const told = run([setting(ALICE, true, T1), { type: "claim", owner: ALICE }]);
    expect(skipAiSetting(told)).toBe(true);
    expect(skipAiSetting(saveReducer(told, setting(ALICE, false, T2)))).toBe(false);
  });

  it("never takes in another account's setting, and drops one when another account claims the state", () => {
    const alice = run([{ type: "claim", owner: ALICE }, setting(ALICE, true, T1)]);
    expect(saveReducer(alice, setting(BOB, false, T2))).toBe(alice);
    expect(skipAiSetting(saveReducer(alice, { type: "claim", owner: BOB }))).toBeNull();
    // Told before any list claimed the state, then Bob's list arrives.
    expect(skipAiSetting(run([setting(ALICE, true, T1), { type: "claim", owner: BOB }]))).toBeNull();
  });

  it("is not known until the page has said", () => {
    expect(skipAiSetting(INITIAL_SAVE_STATE)).toBeNull();
    expect(skipAiSetting(run([setting(ALICE, null, null)]))).toBeNull();
  });

  it.each([
    [true, false],
    [false, true],
  ])("an older value never replaces a newer one: %s from before, after %s was saved", (older, newer) => {
    const state = run([{ type: "claim", owner: ALICE }, setting(ALICE, newer, T2), setting(ALICE, older, T1)]);
    expect(skipAiSetting(state)).toBe(newer);
    // And a newer one does replace an older one.
    expect(skipAiSetting(run([{ type: "claim", owner: ALICE }, setting(ALICE, older, T1), setting(ALICE, newer, T2)]))).toBe(newer);
  });

  it("orders values a microsecond apart", () => {
    const state = run([{ type: "claim", owner: ALICE }, setting(ALICE, false, "2026-12-06T06:20:26.711124+00:00"), setting(ALICE, true, "2026-12-06T06:20:26.711123+00:00")]);
    expect(skipAiSetting(state)).toBe(false);
  });

  it("an account with no row is older than any value the server has written", () => {
    expect(skipAiSetting(run([{ type: "claim", owner: ALICE }, setting(ALICE, true, T1), setting(ALICE, false, null)]))).toBe(true);
    expect(skipAiSetting(run([{ type: "claim", owner: ALICE }, setting(ALICE, false, null), setting(ALICE, true, T1)]))).toBe(true);
  });

  it("a value that could not be read never hides a known one", () => {
    expect(skipAiSetting(run([{ type: "claim", owner: ALICE }, setting(ALICE, true, null), setting(ALICE, null, null)]))).toBe(true);
    expect(skipAiSetting(run([{ type: "claim", owner: ALICE }, setting(ALICE, null, null), setting(ALICE, false, null)]))).toBe(false);
  });

  it("Back after changing the setting: home shown again with the props it was drawn with keeps the newer value", () => {
    // Home drawn with the setting on, then Settings turns it off, then Back shows home again and its effect runs once more.
    for (const [drawnWith, drawnAt, changedTo] of [
      [true, T1, false],
      [true, null, false],
      [false, null, true],
      [false, T1, true],
    ] as const) {
      const home = run([{ type: "claim", owner: ALICE }, setting(ALICE, drawnWith, drawnAt)]);
      const changed = saveReducer(home, setting(ALICE, changedTo, T2));
      const back = run([{ type: "claim", owner: ALICE }, setting(ALICE, drawnWith, drawnAt), { type: "open" }], changed);
      expect(skipAiSetting(back)).toBe(changedTo);
      expect(sheetSkipAi(back.draft.skipAiChoice, skipAiSetting(back))).toBe(changedTo);
      expect(wireSkipAi(back.draft.skipAiChoice, skipAiSetting(back))).toBe(changedTo ? true : undefined);
    }
  });

  it("a kept draft keeps only a touched switch: an untouched one follows the setting as it is when the sheet opens again", () => {
    const kept = run([
      setting(ALICE, false, null),
      { type: "open" },
      { type: "close", draft: { ...draft("half a thought"), skipAiChoice: null } },
      setting(ALICE, true, T1),
      { type: "open" },
    ]);
    expect(kept.draft.skipAiChoice).toBeNull();
    expect(sheetSkipAi(kept.draft.skipAiChoice, skipAiSetting(kept))).toBe(true);
  });
});
