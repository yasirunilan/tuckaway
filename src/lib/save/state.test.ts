import { describe, expect, it } from "vitest";

import { toListItem } from "@/lib/items/summary";

import {
  addedFor,
  EMPTY_DRAFT,
  holdsUnsaved,
  INITIAL_SAVE_STATE,
  isLastSheet,
  saveReducer,
  sheetSaving,
  sheetSkipAi,
  sheetSkipAiNote,
  skipAiSetting,
  wireSkipAi,
  type Draft,
  type SaveAction,
  type SaveState,
  type SubmittedDraft,
} from "./state";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

function run(actions: SaveAction[], from: SaveState = INITIAL_SAVE_STATE): SaveState {
  return actions.reduce(saveReducer, from);
}

const draft = (text: string): SubmittedDraft => ({ ...EMPTY_DRAFT, id: crypto.randomUUID(), text });

/** A note sent from the sheet opened under `key`: its row shows at once, saving. */
function start(text: string, key = 1, quiet = false): Extract<SaveAction, { type: "start" }> {
  const sent = draft(text);
  const item = toListItem({ id: sent.id, kind: "note", status: "saving", sourceUrl: null, note: text, skipAi: quiet, createdAt: "2026-12-05T11:00:00+00:00", title: null });
  return { type: "start", key, item, draft: sent, sending: { kind: "text", input: { kind: "note", id: sent.id, note: text } }, quiet };
}

/** Sends `text` from a sheet opened for it: the sheet opens, and the row starts. */
function sent(text: string, from: SaveState = INITIAL_SAVE_STATE, quiet = false): { state: SaveState; id: string; draft: SubmittedDraft } {
  const opened = saveReducer(from, { type: "open" });
  const action = start(text, opened.key, quiet);
  return { state: saveReducer(opened, action), id: action.item.id, draft: action.draft };
}

const saved = (id: string, skipAi: boolean | null = null): SaveAction => ({ type: "saved", id, skipAi });
const failed = (id: string, error: Extract<SaveAction, { type: "fail" }>["error"], announce = "Not saved. Something went wrong on our side. Try again."): SaveAction => ({
  type: "fail",
  id,
  error,
  announce,
});
const titles = (state: SaveState) => state.added.map((item) => `${item.title} (${item.status})`);

// Two times as Postgres writes `updated_at`, T1 before T2.
const T1 = "2026-12-06T06:20:26.7111+00:00";
const T2 = "2026-12-06T06:21:03.5+00:00";
const setting = (owner: string, skipAiByDefault: boolean | null, updatedAt: string | null): SaveAction => ({ type: "setting", owner, skipAiByDefault, updatedAt });

describe("whose rows the shared state holds (threat 53)", () => {
  it("keeps what was saved before the first list arrived", () => {
    const early = sent("saved while loading");
    const state = run([saved(early.id, true), { type: "claim", owner: ALICE }], early.state);
    expect(state.owner).toBe(ALICE);
    expect(addedFor(state, ALICE).map((item) => item.id)).toEqual([early.id]);
  });

  it("is untouched when the same account's list arrives again", () => {
    const state = sent("a", run([{ type: "claim", owner: ALICE }])).state;
    expect(saveReducer(state, { type: "claim", owner: ALICE })).toBe(state);
  });

  it("holds nothing of the last account once another account's list arrives", () => {
    const one = sent("alice's private note", run([{ type: "claim", owner: ALICE }]));
    const two = sent("alice's failed note", saveReducer(one.state, saved(one.id)));
    const three = sent("alice's note still on its way", saveReducer(two.state, failed(two.id, "server")));
    const before = run(
      [
        { type: "open" },
        // Closed with text in it: the draft is kept for the next opening.
        { type: "close", draft: draft("alice's kept draft") },
      ],
      three.state,
    );
    expect(titles(before)).toEqual(["alice's note still on its way (saving)", "alice's failed note (not_saved)", "alice's private note (pending)"]);
    expect(before.draft.text).toBe("alice's kept draft");
    expect(before.attempts.size).toBe(2);

    const after = saveReducer(before, { type: "claim", owner: BOB });
    expect(after).toEqual({ ...INITIAL_SAVE_STATE, owner: BOB, key: before.key + 1, floor: before.key + 1 });
    expect(JSON.stringify({ ...after, attempts: [...after.attempts] })).not.toContain("alice");
    expect(addedFor(after, BOB)).toEqual([]);
  });

  it("holds nothing of the last account's copy-first queue once another account's list arrives", () => {
    const one = sent("alice's first", run([{ type: "claim", owner: ALICE }]));
    const two = sent("alice's second", saveReducer(one.state, failed(one.id, "server")));
    const queued = run([failed(two.id, "account_changed")], two.state);
    expect(queued.waiting).toHaveLength(1);
    const after = saveReducer(queued, { type: "claim", owner: BOB });
    expect(after.waiting).toEqual([]);
    expect(after.draft).toEqual(EMPTY_DRAFT);
    expect(after.open).toBe(false);
  });

  it("hands another account nothing even before the state has been emptied", () => {
    const state = sent("alice's", run([{ type: "claim", owner: ALICE }])).state;
    expect(addedFor(state, BOB)).toEqual([]);
    expect(addedFor(state, ALICE)).toHaveLength(1);
  });

  it("drops a save of the last account that finishes after the switch", () => {
    const alice = sent("alice's image", run([{ type: "claim", owner: ALICE }]));
    const bob = saveReducer(alice.state, { type: "claim", owner: BOB });

    // Every way a late result can come back, and a sheet opened for Alice that sends late.
    const late: SaveAction[] = [saved(alice.id), failed(alice.id, "failed"), failed(alice.id, "account_changed"), failed(alice.id, "signed_out"), { type: "retry", id: alice.id }, { type: "discard", id: alice.id }, start("alice's late note", 1)];
    for (const action of late) expect(saveReducer(bob, action)).toBe(bob);
  });

  it("lets the new account save straight away", () => {
    const bob = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "claim", owner: BOB }]);
    const state = sent("bob's", bob);
    expect(titles(state.state)).toEqual(["bob's (saving)"]);
    expect(addedFor(saveReducer(state.state, saved(state.id)), BOB).map((item) => item.status)).toEqual(["pending"]);
  });
});

describe("the add sheet", () => {
  it("opens empty, with the switch untouched, the first time and after every save", () => {
    const first = run([{ type: "open" }]);
    expect(first).toMatchObject({ open: true, key: 1, draft: EMPTY_DRAFT, error: null });
    // The draft was sent: nothing of it is kept, the switch included.
    const opened = { ...first, draft: { ...draft("sent"), skipAiChoice: true } };
    const next = run([start("sent", 1), { type: "open" }], opened);
    expect(next).toMatchObject({ open: true, key: 2, draft: EMPTY_DRAFT, error: null });
  });

  it("closes at the tap, for every kind, before the server has answered (USE-172)", () => {
    const { state } = sent("a note");
    expect(state).toMatchObject({ open: false, draft: EMPTY_DRAFT, error: null });
    expect(titles(state)).toEqual(["a note (saving)"]);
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

  it("does not take a draft from a closing that comes after the sheet has already closed", () => {
    // The dialog reports its own closing after a save has closed the sheet.
    const { state } = sent("already sent");
    expect(saveReducer(state, { type: "close", draft: draft("already sent") })).toBe(state);
  });

  it("does not carry a kept draft to another account", () => {
    const state = run([{ type: "claim", owner: ALICE }, { type: "open" }, { type: "close", draft: draft("alice's kept draft") }, { type: "claim", owner: BOB }, { type: "open" }]);
    expect(state.draft).toEqual(EMPTY_DRAFT);
    expect(JSON.stringify(state)).not.toContain("alice");
  });

  it("does not close a newer draft for an older one's save", () => {
    const state = run([{ type: "open" }, { type: "close" }, { type: "open" }]);
    expect(state.key).toBe(2);
    const older = saveReducer(state, start("from the first opening", 1));
    expect(older).toMatchObject({ open: true, key: 2 });
    expect(saveReducer(state, start("from this one", 2)).open).toBe(false);
  });

  it("never opens by itself for a save that fails with a reason the row can show (USE-172, N2)", () => {
    const { state, id } = sent("a note");
    for (const error of ["failed", "server", "refused", "rejected"] as const) {
      expect(saveReducer(state, failed(id, error))).toMatchObject({ open: false, waiting: [], error: null });
    }
  });
});

describe("what is added in this visit", () => {
  it("puts the newest first and shows an item once", () => {
    const first = sent("first");
    const second = sent("second", first.state);
    const again = saveReducer(second.state, { ...start("first", second.state.key + 1), item: first.state.added[0], draft: first.draft });
    expect(titles(again)).toEqual(["first (saving)", "second (saving)"]);
  });

  it("says Saved only once the server has it, drawn as the server stored it", () => {
    const { state, id } = sent("a note", INITIAL_SAVE_STATE, false);
    expect(state.added[0]).toMatchObject({ status: "saving", notAnalyzed: false });
    expect(saveReducer(state, saved(id, false)).added[0]).toMatchObject({ status: "pending", notAnalyzed: false });
    // The setting changed elsewhere: the server's answer wins over the switch as shown.
    expect(saveReducer(state, saved(id, true)).added[0]).toMatchObject({ status: "ready", notAnalyzed: true });
    // An answer that doesn't say follows the switch as shown.
    const quiet = sent("quiet", INITIAL_SAVE_STATE, true);
    expect(saveReducer(quiet.state, saved(quiet.id)).added[0]).toMatchObject({ status: "ready", notAnalyzed: true });
    expect(saveReducer(state, saved(id)).attempts.size).toBe(0);
  });

  it("keeps a failed row where it was, Not saved, with what was sent, until it is tried again or discarded", () => {
    const first = sent("first");
    const second = sent("second", first.state);
    const failing = saveReducer(second.state, failed(first.id, "server"));
    expect(titles(failing)).toEqual(["second (saving)", "first (not_saved)"]);
    expect(failing.attempts.get(first.id)).toMatchObject({ draft: first.draft, error: "server", sending: { kind: "text", input: { kind: "note", id: first.id, note: "first" } } });
    expect(failing.announcement).toBe("Not saved. Something went wrong on our side. Try again.");

    const again = saveReducer(failing, { type: "retry", id: first.id });
    expect(titles(again)).toEqual(["second (saving)", "first (saving)"]);
    expect(again.attempts.get(first.id)?.error).toBeNull();
    expect(again.announcement).toBe("Saving…");
    expect(saveReducer(again, saved(first.id)).added.map((item) => item.status)).toEqual(["saving", "pending"]);

    const gone = saveReducer(failing, { type: "discard", id: first.id });
    expect(titles(gone)).toEqual(["second (saving)"]);
    expect(gone.attempts.has(first.id)).toBe(false);
    expect(gone.announcement).toBe("Discarded.");
  });

  it("tries again or discards only a row that isn't saved, and takes one answer for each send", () => {
    const { state, id } = sent("on its way");
    // Still saving: nothing to try again or discard.
    expect(saveReducer(state, { type: "retry", id })).toBe(state);
    expect(saveReducer(state, { type: "discard", id })).toBe(state);
    expect(saveReducer(state, { type: "retry", id: crypto.randomUUID() })).toBe(state);
    const done = saveReducer(state, saved(id));
    expect(saveReducer(done, saved(id))).toBe(done);
    expect(saveReducer(done, failed(id, "server"))).toBe(done);
    const notSaved = saveReducer(state, failed(id, "server"));
    expect(saveReducer(notSaved, failed(id, "refused"))).toBe(notSaved);
    expect(saveReducer(notSaved, saved(id))).toBe(notSaved);
  });
});

describe("what is read out", () => {
  it("changes for every save, also when two in a row say the same", () => {
    const heard: string[] = [];
    let state = INITIAL_SAVE_STATE;
    const ids: string[] = [];
    // Four sent one after the other, then their answers one after the other.
    for (const text of ["one", "two", "three", "four"]) {
      const next = sent(text, state);
      state = next.state;
      ids.push(next.id);
      heard.push(state.announcement);
    }
    for (const id of ids) {
      state = saveReducer(state, saved(id));
      heard.push(state.announcement);
    }
    // A live region speaks when its text changes. Every step differs from the one before.
    for (let step = 1; step < heard.length; step += 1) expect(heard[step]).not.toBe(heard[step - 1]);
    // And every one reads as the same words.
    expect(heard.map((text) => text.replace(/\u00a0/g, ""))).toEqual(["Saving…", "Saving…", "Saving…", "Saving…", "Saved.", "Saved.", "Saved.", "Saved."]);
  });

  // USE-359: as that sheet closes, an old "Saved." would sound like the answer for what was just typed.
  it("lets go of an earlier Saved. when the add sheet opens, and says none that comes while it is open, but keeps every failure", () => {
    const first = sent("first");
    const second = sent("second", first.state);
    const third = sent("third", second.state);
    const words = (state: SaveState) => state.news.filter(({ answer }) => answer !== null).map(({ id, answer }) => [id, answer]);
    const answered = saveReducer(saveReducer(third.state, saved(first.id)), failed(second.id, "server"));
    expect(words(answered)).toEqual([
      [first.id, "saved"],
      [second.id, "failed"],
    ]);
    const open = saveReducer(answered, { type: "open" });
    expect(words(open)).toEqual([[second.id, "failed"]]);
    const later = saveReducer(open, saved(third.id));
    expect(words(later)).toEqual([[second.id, "failed"]]);
    // The row shows it all the same.
    expect(titles(later)).toEqual(["third (pending)", "second (not_saved)", "first (pending)"]);
    expect(words(saveReducer(later, { type: "close" }))).toEqual([[second.id, "failed"]]);
  });

  it("keeps a failure to be said however many lines come after it (USE-359)", () => {
    const first = sent("first");
    let state = saveReducer(first.state, failed(first.id, "server"));
    for (let n = 1; n <= 30; n += 1) state = sent(`note ${n}`, state).state;
    expect(state.news.filter(({ answer }) => answer === "failed").map(({ id }) => id)).toEqual([first.id]);
    expect(state.news.length).toBeLessThan(30);
  });

  it("says saving at the tap, then saved", () => {
    const { state, id } = sent("a note");
    expect(state.announcement).toBe("Saving…");
    expect(saveReducer(state, saved(id)).announcement).toBe("Saved.");
  });
});

// Threat 53: the session has become another account's while this page was
// open. The server refuses what the page sends; this is what the page does
// with the refusal.
describe("when the server says the account has changed", () => {
  const withRows = () => {
    const one = sent("alice one", run([{ type: "claim", owner: ALICE }]));
    return saveReducer(one.state, saved(one.id));
  };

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
    const late = sent("late", stale);
    expect(late.state.added).toEqual([]);
    expect(late.state.announcement).toBe("");
    const done = saveReducer(late.state, saved(late.id));
    expect(done.added).toEqual([]);
    expect(done.announcement).toBe("");
    expect(done.attempts.size).toBe(0);
  });

  it("brings the draft back in the sheet when a save is refused, and shows why (copy first)", () => {
    const one = sent("typed in the stale tab", withRows());
    const refused = saveReducer(one.state, failed(one.id, "account_changed"));
    expect(refused).toMatchObject({ open: true, draft: one.draft, error: "account_changed", stale: true, added: [], waiting: [] });
    expect(refused.attempts.size).toBe(0);
    expect(isLastSheet(refused)).toBe(true);
  });

  it("brings back every row that isn't saved, one at a time, newest first, with Reload only in the last", () => {
    const one = sent("oldest, not saved", withRows());
    const two = sent("newer, not saved", saveReducer(one.state, failed(one.id, "failed")));
    const three = sent("still on its way", saveReducer(two.state, failed(two.id, "rejected")));
    const four = sent("the press that finds it", three.state);
    const found = saveReducer(four.state, failed(four.id, "account_changed"));
    expect(found).toMatchObject({ open: true, draft: four.draft, error: "account_changed", stale: true, added: [] });
    expect(found.waiting).toEqual([
      { draft: two.draft, error: "account_changed" },
      { draft: one.draft, error: "account_changed" },
    ]);
    expect(isLastSheet(found)).toBe(false);

    const second = saveReducer(found, { type: "close" });
    expect(second).toMatchObject({ open: true, draft: two.draft, error: "account_changed" });
    const third = saveReducer(second, { type: "close" });
    expect(third).toMatchObject({ open: true, draft: one.draft, error: "account_changed", waiting: [] });
    // The save still on its way can come back after this one.
    expect(isLastSheet(third)).toBe(false);

    // Its answer: a failure joins the queue, and is then the last.
    const joined = saveReducer(third, failed(three.id, "server"));
    expect(joined.waiting).toEqual([{ draft: three.draft, error: "account_changed" }]);
    const last = saveReducer(joined, { type: "close" });
    expect(last).toMatchObject({ open: true, draft: three.draft, error: "account_changed", waiting: [] });
    expect(isLastSheet(last)).toBe(true);
    expect(last.added).toEqual([]);
  });

  it("drops a save still on its way when it turns out saved, and shows nothing of it", () => {
    const one = sent("on its way", withRows());
    const stale = saveReducer(one.state, { type: "account_changed" });
    expect(isLastSheet(stale)).toBe(false);
    const done = saveReducer(stale, saved(one.id));
    expect(done).toMatchObject({ added: [], open: false, waiting: [], announcement: "" });
    expect(isLastSheet(done)).toBe(true);
  });

  it("brings back an image as it was chosen", () => {
    const image = { blob: new Blob(["x"]), contentType: "image/webp" as const, previewUrl: "blob:x", width: 1, height: 1 } as unknown as Draft["image"];
    const opened = saveReducer(withRows(), { type: "open" });
    const chosen: SubmittedDraft = { ...EMPTY_DRAFT, id: crypto.randomUUID(), text: "caption", image };
    const item = toListItem({ id: chosen.id, kind: "image", status: "saving", sourceUrl: null, note: null, skipAi: false, createdAt: "2026-12-05T11:00:00+00:00", title: null }, "blob:x");
    const state = run(
      [
        { type: "start", key: opened.key, item, draft: chosen, sending: { kind: "image", input: { id: chosen.id, blob: new Blob(["x"]), contentType: "image/webp", note: "caption" } }, quiet: false },
        failed(chosen.id, "account_changed"),
      ],
      opened,
    );
    expect(state).toMatchObject({ open: true, draft: chosen, error: "account_changed", stale: true, added: [] });
    expect(state.draft.image).toBe(image);
  });

  it("brings back what isn't saved when another press finds it, after a sheet already open", () => {
    const one = sent("not saved", withRows());
    const opened = run([failed(one.id, "server"), { type: "open" }], one.state);
    const found = saveReducer(opened, { type: "account_changed" });
    // The sheet the person has open stays as it is; the draft waits its turn.
    expect(found).toMatchObject({ open: true, draft: EMPTY_DRAFT, error: null, stale: true, added: [] });
    expect(found.waiting).toEqual([{ draft: one.draft, error: "account_changed" }]);
    expect(saveReducer(found, { type: "close" })).toMatchObject({ open: true, draft: one.draft, error: "account_changed", waiting: [] });
  });

  it("can no longer try again on a page out of date", () => {
    const one = sent("not saved", withRows());
    const stale = run([failed(one.id, "server"), { type: "account_changed" }], one.state);
    expect(saveReducer(stale, { type: "retry", id: one.id })).toBe(stale);
  });

  it("stays out of date until the page is loaded again", () => {
    const stale = saveReducer(withRows(), { type: "account_changed" });
    expect(saveReducer(stale, { type: "claim", owner: ALICE }).stale).toBe(true);
    expect(saveReducer(stale, { type: "account_changed" })).toBe(stale);
  });
});

// Until rows are kept on the device (USE-172's PR c), signing in again
// clears the page, so a save refused because the person was signed out
// brings what isn't saved back in the sheet first, as today.
describe("when a save finds the person signed out", () => {
  const withRows = () => {
    const one = sent("saved", run([{ type: "claim", owner: ALICE }]));
    return saveReducer(one.state, saved(one.id));
  };

  it("brings the draft back in the sheet with today's words, and keeps what is saved", () => {
    const one = sent("typed, then signed out", withRows());
    const out = saveReducer(one.state, failed(one.id, "signed_out"));
    expect(out).toMatchObject({ open: true, draft: one.draft, error: "signed_out", stale: false, waiting: [] });
    expect(titles(out)).toEqual(["saved (pending)"]);
    expect(isLastSheet(out)).toBe(true);
  });

  it("brings back every other row that isn't saved after it, newest first, and one still saving when it fails", () => {
    const one = sent("not saved", withRows());
    const two = sent("on its way", saveReducer(one.state, failed(one.id, "failed")));
    const three = sent("the press that finds it", two.state);
    const out = saveReducer(three.state, failed(three.id, "signed_out"));
    expect(out).toMatchObject({ open: true, draft: three.draft, error: "signed_out" });
    expect(out.waiting).toEqual([{ draft: one.draft, error: "signed_out" }]);
    expect(titles(out)).toEqual(["on its way (saving)", "saved (pending)"]);
    expect(isLastSheet(saveReducer(out, { type: "close" }))).toBe(false);

    // Whatever its own reason, it comes back too, with the same words.
    const joined = saveReducer(out, failed(two.id, "server"));
    expect(titles(joined)).toEqual(["saved (pending)"]);
    expect(joined.waiting).toEqual([
      { draft: one.draft, error: "signed_out" },
      { draft: two.draft, error: "signed_out" },
    ]);
    const last = run([{ type: "close" }, { type: "close" }], joined);
    expect(last).toMatchObject({ open: true, draft: two.draft, waiting: [] });
    expect(isLastSheet(last)).toBe(true);
  });

  it("keeps a save still on its way that turns out saved", () => {
    const one = sent("on its way", withRows());
    const two = sent("the press that finds it", one.state);
    const out = run([failed(two.id, "signed_out"), saved(one.id)], two.state);
    expect(titles(out)).toEqual(["on its way (pending)", "saved (pending)"]);
    expect(isLastSheet(out)).toBe(true);
  });
});

// A sheet that came back to copy first is there so that nothing is lost
// unseen: its Save keeps it open until the answer, and the row shows only
// once the item is saved (docs/DESIGN.md, USE-172 section 6).
describe("a sheet that came back to copy first saves in place", () => {
  const withRows = () => {
    const one = sent("saved", run([{ type: "claim", owner: ALICE }]));
    return saveReducer(one.state, saved(one.id));
  };

  /** The sheet's Save, sending the draft it shows. */
  function press(state: SaveState, quiet = false): Extract<SaveAction, { type: "start" }> {
    const shown = { ...state.draft, id: state.draft.id ?? crypto.randomUUID() };
    const item = toListItem({ id: shown.id, kind: "note", status: "saving", sourceUrl: null, note: shown.text, skipAi: quiet, createdAt: "2026-12-05T11:00:00+00:00", title: null });
    return { type: "start", key: state.key, item, draft: shown, sending: { kind: "text", input: { kind: "note", id: shown.id, note: shown.text } }, quiet };
  }

  /** Two rows refused because the person was signed out: the newer is shown, the older waits. */
  function cameBack() {
    const one = sent("older, not saved", withRows());
    const two = sent("the press that finds it", saveReducer(one.state, failed(one.id, "failed")));
    const state = saveReducer(two.state, failed(two.id, "signed_out"));
    expect(state).toMatchObject({ open: true, back: true, draft: two.draft, error: "signed_out", waiting: [{ draft: one.draft, error: "signed_out" }] });
    return { state, one, two };
  }

  it("stays open while it saves, with no row and without its words, and a second press sends nothing", () => {
    const { state, two } = cameBack();
    const saving = saveReducer(state, press(state));
    expect(saving).toMatchObject({ open: true, key: state.key, draft: two.draft, error: null, back: true });
    expect(sheetSaving(saving)).toBe(true);
    expect(titles(saving)).toEqual(["saved (pending)"]);
    expect(saving.attempts.get(two.id)?.sheet?.key).toBe(state.key);
    expect(saveReducer(saving, press(saving))).toBe(saving);
  });

  it("closes once saved, shows the row at the top as saved, says so, and opens the next that waits", () => {
    const { state, one, two } = cameBack();
    const done = run([press(state), saved(two.id)], state);
    expect(done).toMatchObject({ open: true, key: state.key + 1, back: true, draft: one.draft, error: "signed_out", waiting: [], announcement: "Saved." });
    expect(titles(done)).toEqual(["the press that finds it (pending)", "saved (pending)"]);
    expect(done.attempts.has(two.id)).toBe(false);
    expect(sheetSaving(done)).toBe(false);
    expect(isLastSheet(done)).toBe(true);

    // The last one, stored as "don't analyze": the sheet closes and keeps nothing.
    const last = run([press(done), saved(one.id, true)], done);
    expect(last).toMatchObject({ open: false, back: false, draft: EMPTY_DRAFT, error: null, announcement: "Saved.\u00a0" });
    expect(last.added[0]).toMatchObject({ id: one.id, status: "ready", notAnalyzed: true });
  });

  it.each([
    ["no usable answer", "failed"],
    ["a refusal it would get again", "rejected"],
    ["a limit", { outcome: "item_limit", limit: 500 }],
  ] as const)("shows %s in place, and can send again", (_, error) => {
    const { state, two } = cameBack();
    const refused = run([press(state), failed(two.id, error)], state);
    expect(refused).toMatchObject({ open: true, key: state.key, back: true, draft: two.draft, error, waiting: state.waiting });
    expect(sheetSaving(refused)).toBe(false);
    expect(refused.attempts.has(two.id)).toBe(false);
    expect(titles(refused)).toEqual(["saved (pending)"]);
    expect(sheetSaving(saveReducer(refused, press(refused)))).toBe(true);
  });

  it("shows another account in place, and the page goes out of date; a save still on its way joins when it fails", () => {
    const one = sent("older, not saved", withRows());
    const three = sent("on its way", saveReducer(one.state, failed(one.id, "failed")));
    const two = sent("the press that finds it", three.state);
    const state = saveReducer(two.state, failed(two.id, "signed_out"));
    const found = run([press(state), failed(two.id, "account_changed")], state);
    expect(found).toMatchObject({ open: true, key: state.key, draft: two.draft, error: "account_changed", stale: true, added: [], waiting: [{ draft: one.draft, error: "signed_out" }] });
    expect(isLastSheet(found)).toBe(false);
    const joined = saveReducer(found, failed(three.id, "server"));
    expect(joined.waiting).toEqual([
      { draft: one.draft, error: "signed_out" },
      { draft: three.draft, error: "account_changed" },
    ]);
  });

  it("saved on a page out of date: the sheet closes, with no row and nothing said", () => {
    const one = sent("typed in the stale tab", withRows());
    const state = saveReducer(one.state, failed(one.id, "account_changed"));
    const done = run([press(state), saved(one.id)], state);
    expect(done).toMatchObject({ open: false, back: false, stale: true, added: [], announcement: "", draft: EMPTY_DRAFT });
  });

  it("closed while it saves: once saved, its row shows and the kept draft goes", () => {
    const one = sent("typed, then signed out", withRows());
    const state = saveReducer(one.state, failed(one.id, "signed_out"));
    const closed = run([press(state), { type: "close", draft: one.draft }], state);
    expect(closed).toMatchObject({ open: false, back: false, draft: one.draft });
    // It can come back while it is on its way.
    expect(isLastSheet(closed)).toBe(false);
    const done = saveReducer(closed, saved(one.id));
    expect(done).toMatchObject({ open: false, draft: EMPTY_DRAFT, announcement: "Saved." });
    expect(titles(done)).toEqual(["typed, then signed out (pending)", "saved (pending)"]);
  });

  it("closed while it saves: refused, it comes back next with the refusal's words, before any already waiting", () => {
    const { state, one, two } = cameBack();
    const next = run([press(state), { type: "close" }], state);
    expect(next).toMatchObject({ open: true, draft: one.draft, waiting: [] });
    expect(sheetSaving(next)).toBe(false);
    expect(isLastSheet(next)).toBe(false);
    const refused = saveReducer(next, failed(two.id, "failed"));
    expect(refused).toMatchObject({ open: true, draft: one.draft, waiting: [{ draft: two.draft, error: "failed" }] });
    expect(saveReducer(refused, { type: "close" })).toMatchObject({ open: true, back: true, draft: two.draft, error: "failed", waiting: [] });

    // Closed with nothing waiting, it opens again by itself, as a failed save did before USE-172.
    const only = sent("only", withRows());
    const out = saveReducer(only.state, failed(only.id, "signed_out"));
    const shut = run([press(out), { type: "close" }], out);
    expect(shut.open).toBe(false);
    expect(saveReducer(shut, failed(only.id, "server"))).toMatchObject({ open: true, back: true, draft: only.draft, error: "server" });
  });

  it("a sheet opened afresh is not one that came back: its Save closes it at the tap", () => {
    const { state } = cameBack();
    const fresh = run([{ type: "close" }, { type: "close" }, { type: "open" }], state);
    expect(fresh).toMatchObject({ open: true, back: false });
    const action = press({ ...fresh, draft: { ...EMPTY_DRAFT, text: "new" } });
    const after = saveReducer(fresh, action);
    expect(after.open).toBe(false);
    expect(titles(after)[0]).toBe("new (saving)");
  });
});

// A "Reload" offered on another page because another account signed in
// opens home instead while something added there could be lost unseen
// (USE-172, "Copy first"; docs/DESIGN.md, "No other "Reload" drops one
// unseen").
describe("whether something added in this visit could still be lost unseen", () => {
  const claimed = () => run([{ type: "claim", owner: ALICE }]);

  it("holds nothing at first, or once every row is saved", () => {
    expect(holdsUnsaved(claimed())).toBe(false);
    const one = sent("a made-up note", claimed());
    expect(holdsUnsaved(saveReducer(one.state, saved(one.id)))).toBe(false);
  });

  it("holds a save on its way and a row that isn't saved, until it is saved or discarded", () => {
    const one = sent("a made-up note", claimed());
    expect(holdsUnsaved(one.state)).toBe(true);
    const failedOnce = saveReducer(one.state, failed(one.id, "server"));
    expect(holdsUnsaved(failedOnce)).toBe(true);
    expect(holdsUnsaved(saveReducer(failedOnce, { type: "discard", id: one.id }))).toBe(false);
    expect(holdsUnsaved(run([{ type: "retry", id: one.id }, saved(one.id)], failedOnce))).toBe(false);
  });

  it("holds what came back to copy first until each has been in the sheet, and a save still on its way", () => {
    const one = sent("not saved", claimed());
    const two = sent("on its way", saveReducer(one.state, failed(one.id, "server")));
    // A press on another page finds another account: the sheet, which only home shows, holds the row that isn't saved.
    const stale = saveReducer(two.state, { type: "account_changed" });
    expect(stale).toMatchObject({ open: true, back: true, draft: one.draft, waiting: [] });
    expect(holdsUnsaved(stale)).toBe(true);
    // Seen and closed on home, it holds nothing more; the save on its way still does.
    const closed = saveReducer(stale, { type: "close" });
    expect(closed.open).toBe(false);
    expect(holdsUnsaved(closed)).toBe(true);
    // Saved: the page is out of date, so no row shows, and nothing is held.
    expect(holdsUnsaved(saveReducer(closed, saved(two.id)))).toBe(false);
    // Refused: it comes back in the sheet, and is held until it has been there.
    const back = saveReducer(closed, failed(two.id, "server"));
    expect(back).toMatchObject({ open: true, back: true, draft: two.draft });
    expect(holdsUnsaved(back)).toBe(true);
    expect(holdsUnsaved(saveReducer(back, { type: "close" }))).toBe(false);
  });

  it("holds a draft waiting its turn behind the sheet", () => {
    const one = sent("older", claimed());
    const two = sent("newer", saveReducer(one.state, failed(one.id, "server")));
    const stale = run([failed(two.id, "server"), { type: "account_changed" }], two.state);
    expect(stale.waiting).toHaveLength(1);
    const closedOnce = saveReducer(stale, { type: "close" });
    expect(closedOnce).toMatchObject({ open: true, back: true, waiting: [] });
    expect(holdsUnsaved(closedOnce)).toBe(true);
    expect(holdsUnsaved(saveReducer(closedOnce, { type: "close" }))).toBe(false);
  });

  it("doesn't hold a draft kept in a closed sheet that never came back: it was never sent", () => {
    const kept = run([{ type: "open" }, { type: "close", draft: { ...EMPTY_DRAFT, text: "a made-up draft" } }], claimed());
    expect(kept.draft.text).toBe("a made-up draft");
    expect(holdsUnsaved(kept)).toBe(false);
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
