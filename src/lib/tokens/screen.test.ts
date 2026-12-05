import { describe, expect, it } from "vitest";

import { activeCount, atLimit, initialTokenScreen, labelProblem, orderTokens, tokenScreenReducer, type TokenScreenAction, type TokenScreenState } from "./screen";
import type { TokenSummary } from "./types";

const TOKEN = `tka_${"Zq9-_".repeat(8)}abc`;

function token(n: number, change: Partial<TokenSummary> = {}): TokenSummary {
  return { id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, label: `device ${n}`, createdAt: `2026-12-0${n % 9 || 1}T10:00:00Z`, lastUsedAt: null, revokedAt: null, ...change };
}

function run(state: TokenScreenState, ...actions: TokenScreenAction[]): TokenScreenState {
  return actions.reduce(tokenScreenReducer, state);
}

const created: TokenScreenAction = { type: "created", request: 1, id: token(9).id, token: TOKEN, label: "New phone", createdAt: "2026-12-05T12:00:00Z" };
const revealed = () => run(initialTokenScreen([token(1)]), { type: "open_create" }, { type: "label", label: "New phone" }, { type: "create_start", request: 1 }, created);

describe("labelProblem", () => {
  it("accepts a plain label of 1 to 100 characters after trimming", () => {
    expect(labelProblem("iPhone Shortcut")).toBeNull();
    expect(labelProblem("  padded  ")).toBeNull();
    expect(labelProblem("😀".repeat(100))).toBeNull();
    expect(labelProblem("ශ්‍රී")).toBeNull();
  });

  it("names each of the three problems", () => {
    expect(labelProblem("")).toBe("empty");
    expect(labelProblem("     ")).toBe("empty");
    expect(labelProblem("😀".repeat(101))).toBe("too_long");
    expect(labelProblem("line\nbreak")).toBe("invalid");
    expect(labelProblem("tab\there")).toBe("invalid");
    expect(labelProblem("abc‮def")).toBe("invalid");
    expect(labelProblem("​")).toBe("invalid");
  });
});

describe("the list", () => {
  it("puts live tokens first, newest at the top, then revoked ones, most recently revoked at the top", () => {
    const list = [
      token(1, { createdAt: "2026-12-01T00:00:00Z" }),
      token(2, { createdAt: "2026-11-01T00:00:00Z", revokedAt: "2026-12-02T00:00:00Z" }),
      token(3, { createdAt: "2026-12-03T00:00:00Z" }),
      token(4, { createdAt: "2026-12-04T00:00:00Z", revokedAt: "2026-12-04T05:00:00Z" }),
    ];
    expect(orderTokens(list).map((found) => found.label)).toEqual(["device 3", "device 1", "device 4", "device 2"]);
  });

  it("counts live tokens only toward the limit of ten", () => {
    const nine = Array.from({ length: 9 }, (_unused, n) => token(n + 1));
    expect(atLimit(nine)).toBe(false);
    expect(atLimit([...nine, token(20, { revokedAt: "2026-12-05T00:00:00Z" })])).toBe(false);
    expect(atLimit([...nine, token(10)])).toBe(true);
    expect(activeCount(null)).toBe(0);
  });

  it("starts in the could-not-load state when there is no list", () => {
    expect(initialTokenScreen(null).load).toEqual({ error: "failed", busy: false });
    expect(initialTokenScreen([]).load).toEqual({ error: null, busy: false });
  });
});

describe("creating a token", () => {
  it("opens with an empty label and focus in the field", () => {
    const state = run(initialTokenScreen([]), { type: "open_create" });
    expect(state.sheet).toEqual({ step: "create", label: "", error: null, busy: false });
    expect(state.focus?.target).toBe("label");
  });

  it("does not open at ten live tokens", () => {
    const ten = Array.from({ length: 10 }, (_unused, n) => token(n + 1));
    expect(run(initialTokenScreen(ten), { type: "open_create" }).sheet.step).toBe("closed");
  });

  it("keeps the label as typed after an error, and puts focus back in the field for a label error only", () => {
    const typed = run(initialTokenScreen([]), { type: "open_create" }, { type: "label", label: "bad\tlabel" });
    const refused = run(typed, { type: "create_failed", error: "invalid" });
    expect(refused.sheet).toMatchObject({ label: "bad\tlabel", error: "invalid", busy: false });
    expect(refused.focus?.target).toBe("label");
    expect(refused.focus?.seq).toBeGreaterThan(typed.focus?.seq ?? 0);
    const failed = run(typed, { type: "create_start", request: 1 }, { type: "create_failed", error: "failed" });
    expect(failed.focus).toEqual(typed.focus);
  });

  it("holds the label still and cannot be closed while it is being created", () => {
    const busy = run(initialTokenScreen([]), { type: "open_create" }, { type: "label", label: "x" }, { type: "create_start", request: 1 });
    expect(run(busy, { type: "label", label: "changed" }).sheet).toMatchObject({ label: "x" });
    expect(run(busy, { type: "close" })).toBe(busy);
  });

  it("shows the token on the next step, with the new row first and never used", () => {
    const state = revealed();
    expect(state.sheet).toEqual({ step: "reveal", id: token(9).id, token: TOKEN, copy: "none", copied: false, presses: 0 });
    expect(state.focus?.target).toBe("heading");
    expect(state.tokens?.[0]).toEqual({ id: token(9).id, label: "New phone", createdAt: "2026-12-05T12:00:00Z", lastUsedAt: null, revokedAt: null });
    // The token is in the sheet and nowhere else in the state.
    expect(JSON.stringify({ ...state, sheet: null })).not.toContain(TOKEN);
  });

  it("does not pretend a list it could not read is complete", () => {
    const state = run(initialTokenScreen(null), { type: "open_create" }, { type: "create_start", request: 1 }, created);
    expect(state.tokens).toBeNull();
    expect(state.sheet.step).toBe("reveal");
  });
});

describe("the token, shown once", () => {
  it("cannot be closed by the close action (scrim, Escape) on the token step or the leave step", () => {
    const state = revealed();
    expect(run(state, { type: "close" })).toBe(state);
    const leaving = run(state, { type: "done" });
    expect(run(leaving, { type: "close" })).toBe(leaving);
  });

  it("asks before leaving when no copy has worked, and gives the token back on the way back", () => {
    const leaving = run(revealed(), { type: "done" });
    expect(leaving.sheet).toMatchObject({ step: "leave", token: TOKEN });
    expect(leaving.focus?.target).toBe("heading");
    const back = run(leaving, { type: "back_to_token" });
    expect(back.sheet).toMatchObject({ step: "reveal", token: TOKEN });
    expect(back.focus?.target).toBe("copy");
  });

  it("asks also after a failed copy", () => {
    expect(run(revealed(), { type: "copied", ok: false }, { type: "done" }).sheet.step).toBe("leave");
  });

  it("closes without asking once a copy has worked, even if a later one failed", () => {
    const state = run(revealed(), { type: "copied", ok: true }, { type: "copied", ok: false });
    expect(state.sheet).toMatchObject({ copy: "failed", copied: true, presses: 2 });
    const done = run(state, { type: "done" });
    expect(done.sheet).toEqual({ step: "closed" });
    expect(done.focus?.target).toBe("create");
  });

  it("forgets the token when the sheet closes, by either way out", () => {
    for (const closed of [run(revealed(), { type: "copied", ok: true }, { type: "done" }), run(revealed(), { type: "done" }, { type: "leave" })]) {
      expect(closed.sheet).toEqual({ step: "closed" });
      expect(JSON.stringify(closed)).not.toContain(TOKEN);
      expect(closed.tokens?.[0]).toMatchObject({ label: "New phone", lastUsedAt: null });
    }
  });

  it("counts presses, so the same result is read out again", () => {
    const once = run(revealed(), { type: "copied", ok: true });
    const twice = run(once, { type: "copied", ok: true });
    expect([once.sheet, twice.sheet].map((sheet) => (sheet.step === "reveal" ? sheet.presses : -1))).toEqual([1, 2]);
  });
});

describe("revoking a token", () => {
  const live = token(1, { lastUsedAt: "2026-12-05T08:00:00Z" });

  it("opens on a live token with focus on Cancel, and not on a revoked or unknown one", () => {
    const state = run(initialTokenScreen([live, token(2, { revokedAt: "2026-12-01T00:00:00Z" })]), { type: "open_revoke", id: live.id });
    expect(state.sheet).toEqual({ step: "revoke", id: live.id, error: null, busy: false });
    expect(state.focus?.target).toBe("cancel");
    expect(run(initialTokenScreen([token(2, { revokedAt: "2026-12-01T00:00:00Z" })]), { type: "open_revoke", id: token(2).id }).sheet.step).toBe("closed");
    expect(run(initialTokenScreen([live]), { type: "open_revoke", id: token(3).id }).sheet.step).toBe("closed");
  });

  it("closes on Cancel with nothing changed and focus back on the row's Revoke", () => {
    const start = initialTokenScreen([live]);
    const state = run(start, { type: "open_revoke", id: live.id }, { type: "close" });
    expect(state.tokens).toEqual(start.tokens);
    expect(state.focus).toMatchObject({ target: "revoke", id: live.id });
  });

  it("cannot be closed while revoking, and keeps the token live when revoking failed", () => {
    const busy = run(initialTokenScreen([live]), { type: "open_revoke", id: live.id }, { type: "revoke_start" });
    expect(run(busy, { type: "close" })).toBe(busy);
    const failed = run(busy, { type: "revoke_failed", error: "failed" });
    expect(failed.sheet).toMatchObject({ step: "revoke", error: "failed", busy: false });
    expect(failed.tokens?.[0].revokedAt).toBeNull();
  });

  it("marks the row revoked, announces it, and puts focus on the row", () => {
    const state = run(initialTokenScreen([live]), { type: "open_revoke", id: live.id }, { type: "revoke_start" }, { type: "revoked", id: live.id, at: "2026-12-05T12:00:00Z" });
    expect(state.sheet).toEqual({ step: "closed" });
    expect(state.tokens?.[0]).toEqual({ ...live, revokedAt: "2026-12-05T12:00:00Z" });
    expect(state.announcement).toBe("Token revoked.");
    expect(state.focus).toMatchObject({ target: "row", id: live.id });
    // A second revoke in a row is read out again.
    const second = token(2);
    const again = run({ ...state, tokens: [...(state.tokens ?? []), second] }, { type: "open_revoke", id: second.id }, { type: "revoked", id: second.id, at: "2026-12-05T12:01:00Z" });
    expect(again.announcement).toBe("Token revoked. ");
  });

  it("brings the create button back below ten", () => {
    const ten = Array.from({ length: 10 }, (_unused, n) => token(n + 1));
    const state = run(initialTokenScreen(ten), { type: "open_revoke", id: ten[0].id }, { type: "revoked", id: ten[0].id, at: "2026-12-05T12:00:00Z" });
    expect(atLimit(state.tokens)).toBe(false);
  });

  it("drops a token that is not there for this account any more", () => {
    const state = run(initialTokenScreen([live]), { type: "open_revoke", id: live.id }, { type: "revoke_gone", id: live.id });
    expect(state.tokens).toEqual([]);
    expect(state.sheet.step).toBe("closed");
  });
});

describe("the page being hidden (left by a navigation, kept by Next.js)", () => {
  it("drops the token from the token step and from the leave step, and keeps its row", () => {
    for (const state of [revealed(), run(revealed(), { type: "done" }), run(revealed(), { type: "copied", ok: true })]) {
      const hidden = run(state, { type: "hidden" });
      expect(hidden.sheet).toEqual({ step: "closed" });
      expect(JSON.stringify(hidden)).not.toContain(TOKEN);
      expect(hidden.tokens?.[0]).toMatchObject({ label: "New phone", lastUsedAt: null, revokedAt: null });
    }
  });

  it("gives up the create and revoke steps too, and does nothing with no sheet open", () => {
    expect(run(initialTokenScreen([]), { type: "open_create" }, { type: "hidden" }).sheet.step).toBe("closed");
    expect(run(initialTokenScreen([token(1)]), { type: "open_revoke", id: token(1).id }, { type: "hidden" }).sheet.step).toBe("closed");
    const quiet = initialTokenScreen([token(1)]);
    expect(run(quiet, { type: "hidden" })).toBe(quiet);
  });

  it("does not show a token that arrives after the page was hidden, but lists it", () => {
    const leftWhileCreating = run(initialTokenScreen([]), { type: "open_create" }, { type: "label", label: "New phone" }, { type: "create_start", request: 1 }, { type: "hidden" }, created);
    expect(leftWhileCreating.sheet).toEqual({ step: "closed" });
    expect(JSON.stringify(leftWhileCreating)).not.toContain(TOKEN);
    expect(leftWhileCreating.tokens?.map((found) => found.label)).toEqual(["New phone"]);
  });

  // Reported by QA: a slow reply, Back, Forward, then a new create sheet.
  const second = { type: "created", request: 2, id: token(8).id, token: `tka_${"Mp4_-".repeat(8)}w7Q`, label: "Second", createdAt: "2026-12-05T12:01:00Z" } as const;

  it("lists, and never shows, the earlier request's token when it lands in a new sheet the person is typing in", () => {
    const typing = run(initialTokenScreen([]), { type: "open_create" }, { type: "label", label: "New phone" }, { type: "create_start", request: 1 }, { type: "hidden" }, { type: "open_create" }, { type: "label", label: "Typed meanwhile" });
    const landed = run(typing, created);
    expect(landed.sheet).toEqual({ step: "create", label: "Typed meanwhile", error: null, busy: false });
    expect(JSON.stringify(landed)).not.toContain(TOKEN);
    expect(landed.tokens?.map((found) => found.label)).toEqual(["New phone"]);
    expect(landed.focus).toEqual(typing.focus);
  });

  it("does not let the earlier request's reply take over a new sheet that is waiting for its own", () => {
    const waiting = run(initialTokenScreen([]), { type: "open_create" }, { type: "create_start", request: 1 }, { type: "hidden" }, { type: "open_create" }, { type: "label", label: "Second" }, { type: "create_start", request: 2 });
    // The old reply first: listed, not shown; the new sheet still waits for its own.
    const oldFirst = run(waiting, created);
    expect(oldFirst.sheet).toMatchObject({ step: "create", busy: true });
    expect(JSON.stringify(oldFirst)).not.toContain(TOKEN);
    // Then its own reply: that one is shown.
    const thenOwn = run(oldFirst, second);
    expect(thenOwn.sheet).toMatchObject({ step: "reveal", token: second.token });
    expect(JSON.stringify(thenOwn)).not.toContain(TOKEN);
    expect(thenOwn.tokens?.map((found) => found.label)).toEqual(["Second", "New phone"]);
    // The other order: its own reply first, then the old one, which changes nothing on screen.
    const ownFirst = run(waiting, second, created);
    expect(ownFirst.sheet).toMatchObject({ step: "reveal", token: second.token });
    expect(JSON.stringify(ownFirst)).not.toContain(TOKEN);
    expect(ownFirst.tokens?.map((found) => found.label).sort()).toEqual(["New phone", "Second"]);
  });

  it("does not let the earlier request's failure touch a new sheet", () => {
    const waiting = run(initialTokenScreen([]), { type: "open_create" }, { type: "create_start", request: 1 }, { type: "hidden" }, { type: "open_create" }, { type: "create_start", request: 2 });
    expect(run(waiting, { type: "create_failed", request: 1, error: "failed" })).toBe(waiting);
    expect(run(waiting, { type: "create_failed", request: 2, error: "failed" }).sheet).toMatchObject({ busy: false, error: "failed" });
  });

  it("still marks a token revoked when the answer arrives after the page was hidden", () => {
    const live = token(1);
    const state = run(initialTokenScreen([live]), { type: "open_revoke", id: live.id }, { type: "revoke_start" }, { type: "hidden" }, { type: "revoked", id: live.id, at: "2026-12-05T12:00:00Z" });
    expect(state.tokens?.[0].revokedAt).toBe("2026-12-05T12:00:00Z");
    expect(state.sheet.step).toBe("closed");
    expect(state.announcement).toBe("");
  });
});

describe("trying the list again", () => {
  it("shows the list when it arrives, and the reason when it does not", () => {
    const busy = run(initialTokenScreen(null), { type: "reload_start" });
    expect(busy.load.busy).toBe(true);
    expect(run(busy, { type: "reloaded", tokens: [token(1)] })).toMatchObject({ tokens: [token(1)], load: { error: null, busy: false } });
    expect(run(busy, { type: "reload_failed", error: "signed_out" })).toMatchObject({ tokens: null, load: { error: "signed_out", busy: false } });
  });
});
