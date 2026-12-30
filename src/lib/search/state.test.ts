import { describe, expect, it } from "vitest";

import { reasonLine } from "./reason";
import { isSearching, keptSearch, queryToRetry, queryToSearch, queryToSubmit, resultsLabel, retryFromButton, searchFor, searchFromKept, searchReducer, startSearch, type SearchAction, type SearchState } from "./state";
import type { SearchItem } from "./types";

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

function item(change: Partial<SearchItem> = {}): SearchItem {
  return {
    id: crypto.randomUUID(),
    kind: "note",
    status: "ready",
    title: "A title",
    site: null,
    notAnalyzed: false,
    createdAt: "2026-12-05T11:00:00+00:00",
    thumbUrl: null,
    unreadable: false,
    heading: "A title",
    titleFrom: "title",
    match: { in: ["note"], meaning: false, loose: false },
    ...change,
  };
}

/** A row found by meaning alone, and only just (USE-92). */
const loose = () => item({ match: { in: [], meaning: true, loose: true } });

const run = (state: SearchState, ...actions: SearchAction[]) => actions.reduce(searchReducer, state);
const start = () => startSearch(ALICE);
const page = (count: number, more = false) => ({ items: Array.from({ length: count }, () => item()), more });
/** Typed, started and answered. */
const answered = (query: string, outcome: Parameters<typeof settle>[1]) => run(start(), { type: "type", text: query }, { type: "start", query }, settle(query, outcome));
function settle(query: string, outcome: Extract<SearchAction, { type: "settle" }>["outcome"]): SearchAction {
  return { type: "settle", query, outcome };
}

describe("when a search starts", () => {
  it("starts with the home list and nothing to search", () => {
    expect(start()).toEqual({ owner: ALICE, text: "", view: { kind: "recent" }, pending: null, searching: false, announcement: "", slowed: null, leftWith: null });
    expect(queryToSearch(start())).toBeNull();
    expect(queryToSubmit(start())).toBeNull();
    expect(isSearching(start())).toBe(false);
  });

  it("searches by itself from two characters, and on Enter from one", () => {
    const one = run(start(), { type: "type", text: "a" });
    expect(queryToSearch(one)).toBeNull();
    expect(queryToSubmit(one)).toBe("a");
    const two = run(start(), { type: "type", text: "ab" });
    expect(queryToSearch(two)).toBe("ab");
    expect(queryToSubmit(two)).toBe("ab");
    // One character outside the basic plane is still one character.
    expect(queryToSearch(run(start(), { type: "type", text: "🙂" }))).toBeNull();
  });

  it("treats only spaces as an empty box", () => {
    const spaces = run(start(), { type: "type", text: "   " });
    expect(queryToSearch(spaces)).toBeNull();
    expect(queryToSubmit(spaces)).toBeNull();
    expect(spaces.view).toEqual({ kind: "recent" });
    // The box still holds what was typed.
    expect(spaces.text).toBe("   ");
  });

  it("compares queries after trimming, so a trailing space is not a new search", () => {
    const done = answered("pricing", page(2));
    const spaced = run(done, { type: "type", text: "pricing " });
    expect(queryToSearch(spaced)).toBeNull();
    expect(queryToSubmit(spaced)).toBeNull();
    expect(spaced.view.kind).toBe("results");
  });

  it("does not search again for the query in flight", () => {
    const flying = run(start(), { type: "type", text: "pricing" }, { type: "start", query: "pricing" });
    expect(queryToSearch(flying)).toBeNull();
    expect(queryToSubmit(flying)).toBeNull();
    expect(flying.pending).toEqual({ query: "pricing", slow: false });
  });

  it("ignores a start for something that is not in the box", () => {
    const typed = run(start(), { type: "type", text: "pricing" });
    expect(run(typed, { type: "start", query: "other" })).toBe(typed);
    expect(run(typed, { type: "start", query: "" })).toBe(typed);
  });
});

describe("while a search is on its way", () => {
  it("keeps what is on screen, and says Searching only once the request is slow", () => {
    const shown = answered("pricing", page(3));
    const next = run(shown, { type: "type", text: "pricing guide" }, { type: "start", query: "pricing guide" });
    expect(next.view).toBe(shown.view);
    expect(next.pending?.slow).toBe(false);
    const slow = run(next, { type: "slow", query: "pricing guide" });
    expect(slow.pending?.slow).toBe(true);
    expect(slow.view).toBe(shown.view);
    // Nothing is announced while typing or waiting.
    expect(slow.announcement).toBe(shown.announcement);
  });

  it("keeps saying Searching while typing goes on, until a reply for the newest query settles", () => {
    const shown = answered("pricing", page(1));
    const slow = run(shown, { type: "type", text: "pricing g" }, { type: "start", query: "pricing g" }, { type: "slow", query: "pricing g" });
    expect(slow.searching).toBe(true);
    // More typing gives the slow request up. The label does not go back to "1 match" in the pause.
    const typing = run(slow, { type: "type", text: "pricing gu" });
    expect(typing.pending).toBeNull();
    expect(typing.searching).toBe(true);
    expect(typing.view).toBe(shown.view);
    // The next request is slow from the start: no 300 ms of the old label.
    const next = run(typing, { type: "start", query: "pricing gu" });
    expect(next.pending).toEqual({ query: "pricing gu", slow: true });
    expect(next.searching).toBe(true);
    // A late answer to the earlier query changes nothing.
    expect(run(next, settle("pricing g", page(3)))).toBe(next);
    // Nothing was announced on the way.
    expect(next.announcement).toBe(shown.announcement);
    // It ends with the reply for the newest query, whatever that is.
    for (const outcome of [page(2), page(0), null, "signed_out"] as const) {
      const done = run(next, settle("pricing gu", outcome));
      expect(done.searching).toBe(false);
      expect(done.pending).toBeNull();
    }
  });

  it("stops saying Searching when no reply is coming any more", () => {
    const slow = run(answered("pricing", page(1)), { type: "type", text: "pricing g" }, { type: "start", query: "pricing g" }, { type: "slow", query: "pricing g" });
    // Back to the query whose answer is on screen: nothing will be sent.
    expect(run(slow, { type: "type", text: "pricing" }).searching).toBe(false);
    // Cut to one character, emptied, or cleared.
    expect(run(slow, { type: "type", text: "p" }).searching).toBe(false);
    expect(run(slow, { type: "type", text: "" }).searching).toBe(false);
    expect(run(slow, { type: "clear" }).searching).toBe(false);
  });

  it("does not say Searching for a fast search that follows a finished slow one", () => {
    const done = run(start(), { type: "type", text: "ab" }, { type: "start", query: "ab" }, { type: "slow", query: "ab" }, settle("ab", page(1)));
    const next = run(done, { type: "type", text: "abc" }, { type: "start", query: "abc" });
    expect(next.searching).toBe(false);
    expect(next.pending).toEqual({ query: "abc", slow: false });
  });

  it("ignores the slow clock of a search that is no longer the one in flight", () => {
    const flying = run(start(), { type: "type", text: "ab" }, { type: "start", query: "ab" });
    expect(run(flying, { type: "slow", query: "other" })).toBe(flying);
    expect(run(start(), { type: "slow", query: "ab" })).toEqual(start());
  });

  it("throws away an answer to a query that is no longer in the box", () => {
    const moved = run(start(), { type: "type", text: "pricing" }, { type: "start", query: "pricing" }, { type: "type", text: "pricing guide" });
    expect(moved.pending).toBeNull();
    const late = run(moved, settle("pricing", page(3)));
    expect(late).toBe(moved);
    expect(late.view).toEqual({ kind: "recent" });
  });

  it("goes back to the list when the text is cut to one character, since nothing will answer it", () => {
    const shown = answered("pricing", page(3));
    const cut = run(shown, { type: "type", text: "p" });
    expect(cut.view).toEqual({ kind: "recent" });
    expect(queryToSearch(cut)).toBeNull();
    expect(queryToSubmit(cut)).toBe("p");
  });
});

describe("when a search settles", () => {
  it.each([
    [1, false, "1 match", "1 match"],
    [12, false, "12 matches", "12 matches"],
    [50, false, "50 matches", "50 matches"],
    [50, true, "Best 50 matches", "Best 50 matches shown. More items matched."],
  ])("shows %s rows (more: %s) under the label %s and announces it", (count, more, label, said) => {
    const done = answered("pricing", page(count, more));
    expect(done.view.kind).toBe("results");
    expect(resultsLabel(done.view)).toBe(label);
    expect(done.announcement).toBe(said);
    expect(done.pending).toBeNull();
    expect(queryToSearch(done)).toBeNull();
    // A query equal to the one already answered is not sent again.
    expect(queryToSubmit(done)).toBeNull();
  });

  // USE-92: the words the owner approved, exactly.
  it.each([
    [1, "No close matches. 1 item might be similar in meaning."],
    [3, "No close matches. 3 items might be similar in meaning."],
    [50, "No close matches. 50 items might be similar in meaning."],
  ])("doesn't call %s loose rows matches when every row is loose, and shows them all", (count, said) => {
    const items = Array.from({ length: count }, loose);
    const done = answered("pricing", { items, more: false });
    expect(done.view).toEqual({ kind: "results", query: "pricing", items, more: false });
    expect(resultsLabel(done.view)).toBe("No close matches");
    expect(done.announcement).toBe(said);
    // Answered all the same: the query isn't sent again by itself or by Enter.
    expect([queryToSearch(done), queryToSubmit(done)]).toEqual([null, null]);
  });

  it.each([
    ["a close row", item({ match: { in: [], meaning: true, loose: false } })],
    ["a row holding one of the words", item({ match: { in: ["text"], meaning: true, loose: false } })],
    ["a row found by its words alone", item()],
  ])("counts every row, the loose ones too, beside %s", (_what, other) => {
    for (const items of [[other, loose(), loose()], [loose(), loose(), other]]) {
      const done = answered("pricing", { items, more: false });
      expect(resultsLabel(done.view)).toBe("3 matches");
      expect(done.announcement).toBe("3 matches");
    }
  });

  it("keeps the best 50's words when more matched, though every row shown is loose", () => {
    const done = answered("pricing", { items: Array.from({ length: 50 }, loose), more: true });
    expect(resultsLabel(done.view)).toBe("Best 50 matches");
    expect(done.announcement).toBe("Best 50 matches shown. More items matched.");
  });

  it("goes by the rows still shown: with the only close one deleted, the label says no close matches", () => {
    const [close, other] = [item({ match: { in: [], meaning: true, loose: false } }), loose()];
    const { view } = answered("pricing", { items: [close, other], more: false });
    if (view.kind !== "results") throw new Error("expected rows");
    expect(resultsLabel(view)).toBe("2 matches");
    expect(resultsLabel({ ...view, items: [other] })).toBe("No close matches");
    expect(resultsLabel({ ...view, items: [close] })).toBe("1 match");
  });

  it("shows no matches for an empty answer", () => {
    const done = answered("qqq", page(0));
    expect(done.view).toEqual({ kind: "none", query: "qqq" });
    expect(done.announcement).toBe("No matches");
    expect(resultsLabel(done.view)).toBeNull();
    expect(queryToSubmit(done)).toBeNull();
  });

  it("shows the error for a failure, does not try again by itself, and does on a press", () => {
    const failed = answered("pricing", null);
    expect(failed.view).toEqual({ kind: "error", query: "pricing" });
    expect(failed.announcement).toBe("Search didn't work");
    // Not by itself: that would ask again every 400 ms for as long as it fails.
    expect(queryToSearch(failed)).toBeNull();
    expect(queryToSubmit(failed)).toBe("pricing");
    // Typing something else searches again.
    expect(queryToSearch(run(failed, { type: "type", text: "pricing guide" }))).toBe("pricing guide");
  });

  // USE-162: its own heading and paragraph, with Try again, and nothing sent by itself.
  it("shows busy as an error with its own words, and tries again only on a press", () => {
    const busy = answered("pricing", "session_busy");
    expect(busy.view).toEqual({ kind: "error", query: "pricing", busy: true });
    expect(busy.announcement).toBe("Tuckaway is busy");
    expect(queryToSearch(busy)).toBeNull();
    expect(queryToRetry(busy)).toBe("pricing");
    expect(run(busy, { type: "start", query: "pricing" }, settle("pricing", page(1))).view.kind).toBe("results");
  });

  it("keeps the error on screen while it is tried again", () => {
    const retrying = run(answered("pricing", null), { type: "start", query: "pricing" });
    expect(retrying.view).toEqual({ kind: "error", query: "pricing" });
    expect(retrying.pending).toEqual({ query: "pricing", slow: false });
    expect(run(retrying, settle("pricing", page(1))).view.kind).toBe("results");
  });

  it("shows signed out, and removes the rows that were there", () => {
    const shown = answered("pricing", page(3));
    const out = run(shown, { type: "type", text: "pricing guide" }, { type: "start", query: "pricing guide" }, settle("pricing guide", "signed_out"));
    expect(out.view).toEqual({ kind: "signed_out", query: "pricing guide" });
    expect(out.announcement).toBe("You've been signed out");
    // The query stays in the box.
    expect(out.text).toBe("pricing guide");
  });

  it("empties the status once rows are deleted in this visit, never counting again, and a search that settles after fills it", () => {
    const shown = answered("pricing", page(4));
    const results = shown.view.kind === "results" ? shown.view.items : [];
    // Every row drawn: nothing changes.
    expect(run(shown, { type: "drawn", results, count: 4 })).toBe(shown);
    // A count written here would be read out before "Item deleted.", so it is
    // emptied, which is not read out (USE-214, des207's check of becb583).
    const three = run(shown, { type: "drawn", results, count: 3 });
    expect(three.announcement).toBe("");
    expect(three.view).toBe(shown.view);
    expect(run(three, { type: "drawn", results, count: 1 })).toBe(three);
    expect(run(three, { type: "drawn", results, count: 0 })).toBe(three);
    expect(run(shown, { type: "drawn", results, count: 0 }).announcement).toBe("");
    // The next search that settles is read out as usual, with the same words too.
    const again = run(three, { type: "type", text: "pricing guide" }, { type: "start", query: "pricing guide" }, settle("pricing guide", page(4)));
    expect(again.announcement).toBe("4 matches");
  });

  it("leaves the status alone for the best 50, for results no longer on screen, and with no results", () => {
    const best = answered("pricing", page(50, true));
    const bestItems = best.view.kind === "results" ? best.view.items : [];
    expect(run(best, { type: "drawn", results: bestItems, count: 49 })).toBe(best);
    const shown = answered("pricing", page(4));
    const replaced = run(shown, { type: "type", text: "pricing guide" }, { type: "start", query: "pricing guide" }, settle("pricing guide", page(4)));
    const old = shown.view.kind === "results" ? shown.view.items : [];
    expect(run(replaced, { type: "drawn", results: old, count: 3 })).toBe(replaced);
    const none = answered("qqq", page(0));
    expect(run(none, { type: "drawn", results: [], count: 0 })).toBe(none);
  });

  it("announces the same words again when two searches end the same way", () => {
    const first = answered("qqq", page(0));
    const second = run(first, { type: "type", text: "zzz" }, { type: "start", query: "zzz" }, settle("zzz", page(0)));
    expect(second.announcement).not.toBe(first.announcement);
    expect(second.announcement.trim()).toBe("No matches");
  });

  it("never puts the query into an announcement", () => {
    const states = [answered("SENTINEL", page(2)), answered("SENTINEL", page(0)), answered("SENTINEL", null), answered("SENTINEL", "signed_out"), run(answered("SENTINEL", page(2)), { type: "clear" })];
    for (const state of states) expect(state.announcement).not.toContain("SENTINEL");
  });
});

describe("Try again", () => {
  it("sends the query that failed, once", () => {
    const failed = answered("pricing", null);
    expect(queryToRetry(failed)).toBe("pricing");
    // While it is on its way a second press sends nothing.
    expect(queryToRetry(run(failed, { type: "start", query: "pricing" }))).toBeNull();
    // Nothing failed: nothing to try again.
    expect(queryToRetry(start())).toBeNull();
    expect(queryToRetry(answered("pricing", page(1)))).toBeNull();
    expect(queryToRetry(answered("pricing", "signed_out"))).toBeNull();
  });

  it("moves the focus to the search box before the button is disabled, then searches", () => {
    const order: string[] = [];
    retryFromButton({ focus: () => order.push("focus") }, () => order.push("retry"));
    expect(order).toEqual(["focus", "retry"]);
  });

  it("still searches when the box is not there to focus", () => {
    let sent = 0;
    retryFromButton(null, () => sent++);
    expect(sent).toBe(1);
  });
});

describe("clearing", () => {
  it("empties the box, brings the list back, gives up the search in flight and says so", () => {
    const flying = run(answered("pricing", page(3)), { type: "type", text: "pricing guide" }, { type: "start", query: "pricing guide" });
    const cleared = run(flying, { type: "clear" });
    expect(cleared).toMatchObject({ text: "", view: { kind: "recent" }, pending: null, announcement: "Search cleared. Showing recent items." });
    expect(isSearching(cleared)).toBe(false);
    // An answer that still arrives is dropped.
    expect(run(cleared, settle("pricing guide", page(3)))).toBe(cleared);
  });

  it("is the same as deleting the text", () => {
    const deleted = run(answered("pricing", page(3)), { type: "type", text: "" });
    expect(deleted).toMatchObject({ text: "", view: { kind: "recent" }, pending: null, announcement: "Search cleared. Showing recent items." });
  });

  it("says nothing when there was nothing to clear", () => {
    expect(run(start(), { type: "clear" })).toEqual(start());
    // Typed and deleted before anything was shown.
    expect(run(start(), { type: "type", text: "ab" }, { type: "type", text: "" }).announcement).toBe("");
  });

  it("counts a box that holds text, results on screen or a request in flight as a search showing", () => {
    expect(isSearching(run(start(), { type: "type", text: "a" }))).toBe(true);
    expect(isSearching(answered("pricing", page(1)))).toBe(true);
  });
});

describe("a search belongs to one account", () => {
  it("is not used for another account: that one starts empty", () => {
    const alices = answered("SENTINEL", page(3));
    expect(searchFor(alices, ALICE)).toBe(alices);
    const bobs = searchFor(alices, BOB);
    expect(bobs).toEqual(startSearch(BOB));
    expect(JSON.stringify(bobs)).not.toContain("SENTINEL");
  });
});

describe("why a row matched", () => {
  const line = (change: Partial<SearchItem>) => reasonLine(item(change));

  it("says nothing when the title matched: the title is on screen", () => {
    expect(line({ match: { in: ["title", "note", "text"], meaning: true, loose: false } })).toBeNull();
  });

  it.each([
    [["note"], "note", "Found in your note"],
    [["description"], "link", "Found in the description"],
    [["text"], "link", "Found in the page text"],
    [["text"], "image", "Found in the text in the image"],
    [["text"], "note", "Found in the saved text"],
    [["link"], "link", "Found in the link"],
    [["note", "description"], "link", "Found in your note and the description"],
    [["text", "link"], "image", "Found in the text in the image and the link"],
    [["note", "description", "text", "link"], "link", "Found in your note and the description"],
  ] as const)("%j on a %s reads %s", (found, kind, text) => {
    expect(line({ kind, match: { in: [...found], meaning: false, loose: false } })).toBe(text);
  });

  it("drops a reason the title already shows", () => {
    // A note shown by its own opening words.
    expect(line({ titleFrom: "note", match: { in: ["note"], meaning: false, loose: false } })).toBeNull();
    // A link shown by its address.
    expect(line({ kind: "link", titleFrom: "link", match: { in: ["link"], meaning: false, loose: false } })).toBeNull();
    expect(line({ kind: "link", titleFrom: "link", match: { in: ["note", "link"], meaning: false, loose: false } })).toBe("Found in your note");
    // The note of a link whose title is its address is not on screen.
    expect(line({ kind: "link", titleFrom: "link", match: { in: ["note"], meaning: false, loose: false } })).toBe("Found in your note");
  });

  it("says your tags for a row with no description: pending, failed or not analyzed (USE-50)", () => {
    const found = { in: ["description"], meaning: false, loose: false } as SearchItem["match"];
    expect(line({ status: "pending", match: found })).toBe("Found in your tags");
    expect(line({ status: "failed", match: found })).toBe("Found in your tags");
    expect(line({ status: "ready", notAnalyzed: true, match: found })).toBe("Found in your tags");
    expect(line({ status: "failed", match: { in: ["note", "description"], meaning: false, loose: false } })).toBe("Found in your note and your tags");
    expect(line({ status: "ready", notAnalyzed: false, match: found })).toBe("Found in the description");
  });

  it("keeps your note once the owner gives a note-titled row a title of its own", () => {
    // Before: the title was the note's opening words, so "your note" was left out.
    expect(line({ titleFrom: "note", match: { in: ["note"], meaning: false, loose: false } })).toBeNull();
    // After the item page noted the owner's title, with where it came from.
    expect(line({ titleFrom: "title", match: { in: ["note"], meaning: false, loose: false } })).toBe("Found in your note");
  });

  it("says Similar in meaning only when no field matched at all", () => {
    expect(line({ match: { in: [], meaning: true, loose: false } })).toBe("Similar in meaning");
    expect(line({ match: { in: ["note"], meaning: true, loose: false } })).toBe("Found in your note");
    // A field matched and the title shows it: the meaning flag is still ignored.
    expect(line({ titleFrom: "note", match: { in: ["note"], meaning: true, loose: false } })).toBeNull();
    expect(line({ match: { in: [], meaning: false, loose: false } })).toBeNull();
  });

  it("says a loose row only might be similar, and never instead of where a word was found (USE-92)", () => {
    expect(line({ match: { in: [], meaning: true, loose: true } })).toBe("Might be similar in meaning");
    expect(line({ match: { in: ["note"], meaning: true, loose: true } })).toBe("Found in your note");
    expect(line({ titleFrom: "note", match: { in: ["note"], meaning: true, loose: true } })).toBeNull();
    expect(line({ match: { in: ["title"], meaning: true, loose: true } })).toBeNull();
  });
});

describe("too many searches (USE-116)", () => {
  const slowDown = (retryAfter: number) => ({ slowDown: { retryAfter, forTheDay: retryAfter > 60, resetsAt: "2026-12-10T00:00:00.000Z", at: 0 } });

  it("shows the error block with its own words, and offers Try again for a minute only", () => {
    const minute = answered("pricing", slowDown(30));
    expect(minute.view).toEqual({ kind: "error", query: "pricing", ...slowDown(30) });
    expect(minute.announcement).toBe("Too many searches");
    // Nothing is sent while the minute lasts: not by typing, Enter or Try again.
    expect(minute.slowed).toEqual(slowDown(30).slowDown);
    expect([queryToSearch(minute), queryToSubmit(minute), queryToRetry(minute)]).toEqual([null, null, null]);
    const typed = run(minute, { type: "type", text: "pricing plan" });
    expect(typed.view).toEqual({ kind: "error", query: "pricing plan", ...slowDown(30) });
    expect([queryToSearch(typed), queryToSubmit(typed)]).toEqual([null, null]);
    expect(run(typed, { type: "start", query: "pricing plan" })).toBe(typed);
    // Once it is over, the text in the box is searched once, and Try again works again.
    const resumed = run(typed, { type: "resume" });
    expect(resumed.slowed).toBeNull();
    expect(queryToSearch(resumed)).toBe("pricing plan");
    expect(queryToRetry(resumed)).toBe("pricing plan");

    const day = answered("pricing", slowDown(3000));
    expect(day.announcement).toBe("Too many searches today");
    expect(queryToRetry(day)).toBeNull();
    // Nothing searches it again by itself, and the day does not end by itself.
    expect(queryToSearch(day)).toBeNull();
    const stillDay = run(day, { type: "resume" }, { type: "clear" }, { type: "type", text: "other words" });
    expect(stillDay.slowed).toEqual(slowDown(3000).slowDown);
    expect([queryToSearch(stillDay), queryToSubmit(stillDay)]).toEqual([null, null]);
  });
});

describe("a refusal that answers a search given up since (USE-116, fix round 2)", () => {
  const slowDown = (retryAfter: number, resetsAt = "2026-12-10T00:00:00.000Z") => ({ retryAfter, forTheDay: retryAfter > 60, resetsAt, at: 0 });

  it("holds whatever is in the box now, and stops the search in flight", () => {
    const typing = run(start(), { type: "type", text: "pri" }, { type: "start", query: "pri" }, { type: "type", text: "pric" }, { type: "start", query: "pric" });
    const refused = run(typing, { type: "refused", slowDown: slowDown(30) });
    expect(refused.slowed).toEqual(slowDown(30));
    expect(refused.view).toEqual({ kind: "error", query: "pric", slowDown: slowDown(30) });
    expect(refused.pending).toBeNull();
    expect(refused.announcement).toBe("Too many searches");
    expect([queryToSearch(refused), queryToSubmit(refused), queryToRetry(refused)]).toEqual([null, null, null]);
    // A search answered later is not drawn.
    expect(run(refused, settle("pric", page(2)))).toBe(refused);
  });

  it("keeps the refusal that holds longer, and says nothing more", () => {
    const first = run(start(), { type: "type", text: "pricing" }, { type: "refused", slowDown: slowDown(30, "2026-12-09T12:00:30.000Z") });
    const later = run(first, { type: "refused", slowDown: slowDown(50, "2026-12-09T12:00:50.000Z") });
    expect(later.slowed?.retryAfter).toBe(50);
    expect(later.announcement).toBe(first.announcement);
    const day = run(later, { type: "refused", slowDown: slowDown(9000) });
    expect(day.slowed?.forTheDay).toBe(true);
    expect(run(day, { type: "refused", slowDown: slowDown(59, "2026-12-11T00:00:00.000Z") }).slowed?.forTheDay).toBe(true);
  });
});


// USE-249: a search left behind as home is hidden or let go of, and home's
// copy of it (src/lib/items/kept-home.ts), which a home made again by Back
// starts from. Nothing is sent by itself on return.
describe("a search left behind, and home's copy of it (USE-249)", () => {
  const slowDown = (retryAfter: number) => ({ retryAfter, forTheDay: retryAfter > 60, resetsAt: "2026-12-10T00:00:00.000Z", at: 0 });
  const leave = (state: SearchState) => run(state, { type: "leave" });
  /** Left, and made again from the copy, with no refusal held now. */
  const madeAgain = (state: SearchState) => searchFromKept(ALICE, keptSearch(state), null);
  const matches = answered("cat", page(3));

  it("keeps the text exactly as typed, what was below the box and the refusal, and nothing of the search on its way", () => {
    const typed = run(matches, { type: "type", text: "  Cat  Food " }, { type: "start", query: "Cat  Food" }, { type: "slow", query: "Cat  Food" });
    expect(typed.pending).not.toBeNull();
    expect(typed.searching).toBe(true);
    expect(typed.announcement).not.toBe("");
    expect(keptSearch(typed)).toEqual({ text: "  Cat  Food ", view: matches.view, slowed: null });
    const refused = run(start(), { type: "type", text: "Pricing" }, { type: "refused", slowDown: slowDown(30) });
    expect(keptSearch(refused)).toEqual({ text: "Pricing", view: { kind: "error", query: "Pricing", slowDown: slowDown(30) }, slowed: slowDown(30) });
    // The same objects, not copies.
    expect(keptSearch(matches).view).toBe(matches.view);
  });

  it("gives up the search on its way, and its answer is not drawn, but a refusal in its reply holds", () => {
    const typed = run(matches, { type: "type", text: "cats" }, { type: "start", query: "cats" }, { type: "slow", query: "cats" });
    const left = leave(typed);
    expect(left.pending).toBeNull();
    expect(left.searching).toBe(false);
    expect(left.leftWith).toBe("cats");
    expect(left.view).toBe(matches.view);
    expect(run(left, settle("cats", page(5)))).toBe(left);
    const refused = run(left, { type: "refused", slowDown: slowDown(30) });
    expect(refused.view).toEqual({ kind: "error", query: "cats", slowDown: slowDown(30) });
    expect(refused.slowed).toEqual(slowDown(30));
  });

  it.each<[string, SearchState]>([
    ["text whose query isn't the one on screen", run(matches, { type: "type", text: "cats" })],
    ["text typed during the pause", run(start(), { type: "type", text: "harb" })],
    ["Search didn't work", answered("harbour", null)],
    ["signed out", answered("harbour", "signed_out")],
    ["the day's refusal", answered("harbour", { slowDown: slowDown(3000) })],
  ])("sends nothing by itself after it, nor once made again from the copy: %s", (_what, state) => {
    expect(queryToSearch(leave(state))).toBeNull();
    expect(queryToSearch(madeAgain(state))).toBeNull();
  });

  it("still sends what is asked for: Enter for new text, Try again for a search that didn't work", () => {
    for (const state of [run(matches, { type: "type", text: "cats" }), run(start(), { type: "type", text: "harb" })]) {
      expect(queryToSubmit(leave(state))).toBe(state.text);
      expect(queryToSubmit(madeAgain(state))).toBe(state.text);
    }
    const failed = answered("harbour", null);
    expect(queryToRetry(leave(failed))).toBe("harbour");
    expect(queryToRetry(madeAgain(failed))).toBe("harbour");
  });

  it("searches as before once the text is typed, even back to the same text", () => {
    const left = leave(run(start(), { type: "type", text: "harb" }));
    for (const text of ["harbo", "harb"]) {
      const typed = run(left, { type: "type", text });
      expect(typed.leftWith).toBeNull();
      expect(queryToSearch(typed)).toBe(text);
    }
    const madeAgainTyped = run(madeAgain(run(start(), { type: "type", text: "harb" })), { type: "type", text: "harb" });
    expect(queryToSearch(madeAgainTyped)).toBe("harb");
    expect(run(left, { type: "clear" }).leftWith).toBeNull();
  });

  it("searches the text once a minute's refusal is over, as on a kept home: its one exception", () => {
    const minute = run(start(), { type: "type", text: "pricing" }, { type: "refused", slowDown: slowDown(30) });
    for (const state of [leave(minute), madeAgain(minute)]) {
      expect(queryToSearch(state)).toBeNull();
      const over = run(state, { type: "resume" });
      expect(queryToSearch(over)).toBe("pricing");
      expect(queryToSearch(run(over, { type: "start", query: "pricing" }))).toBeNull();
    }
    // No refusal kept, the minute's error block on screen: the same.
    const shown = { text: "pricing", view: minute.view, slowed: null };
    expect(queryToSearch(searchFromKept(ALICE, shown, null))).toBe("pricing");
  });

  it("holds a refusal the copy didn't know, shown for the text in the box, and announces nothing", () => {
    const madeAgainRefused = searchFromKept(ALICE, keptSearch(run(matches, { type: "type", text: "cats" })), slowDown(30));
    expect(madeAgainRefused.view).toEqual({ kind: "error", query: "cats", slowDown: slowDown(30) });
    expect(madeAgainRefused.slowed).toEqual(slowDown(30));
    expect(madeAgainRefused.announcement).toBe("");
    expect([queryToSearch(madeAgainRefused), queryToSubmit(madeAgainRefused), queryToRetry(madeAgainRefused)]).toEqual([null, null, null]);
    // With an empty box, the list stays.
    const empty = searchFromKept(ALICE, keptSearch(start()), slowDown(30));
    expect(empty.view).toEqual({ kind: "recent" });
    expect(empty.slowed).toEqual(slowDown(30));
    expect(empty.announcement).toBe("");
  });

  it.each<[string, SearchState]>([
    ["matches", matches],
    ["best 50", answered("cat", page(50, true))],
    ["no matches", answered("cat", page(0))],
    ["Search didn't work", answered("cat", null)],
    ["a minute's refusal", answered("cat", { slowDown: slowDown(30) })],
    ["the day's refusal", answered("cat", { slowDown: slowDown(3000) })],
    ["signed out", answered("cat", "signed_out")],
    ["a search on its way", run(matches, { type: "type", text: "cats" }, { type: "start", query: "cats" }, { type: "slow", query: "cats" })],
    ["one character", run(start(), { type: "type", text: "c" })],
    ["text typed during the pause", run(start(), { type: "type", text: "harb" })],
  ])("comes back from the copy with nothing announced, nothing on its way and no Searching…: %s", (_what, state) => {
    const again = searchFromKept(ALICE, keptSearch(state), null);
    expect(again.announcement).toBe("");
    expect(again.pending).toBeNull();
    expect(again.searching).toBe(false);
    expect(again.owner).toBe(ALICE);
    expect(again.text).toBe(state.text);
    expect(again.view).toBe(state.view);
  });
});
