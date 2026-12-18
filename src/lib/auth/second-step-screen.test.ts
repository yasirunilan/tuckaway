import { describe, expect, it } from "vitest";

import {
  ANNOUNCEMENTS,
  closable,
  givesUp,
  initialSecondStepScreen,
  secondStepReducer,
  sectionForFragment,
  setupOf,
  sheetAnnouncement,
  signInTooOld,
  turnOffAnswer,
  type SecondStepAction,
  type SecondStepScreen,
  type Setup,
} from "./second-step-screen";

// The "Sign-in" section and its sheet as a value (USE-49). The page draws
// these states and makes the calls; here each rule is seen alone.

const NOW = Date.parse("2026-12-07T12:00:00Z");
// Made up, and built from parts so that no secret scanner mistakes it for a key.
const SETUP: Setup = { factorId: "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f", key: ["ABCD", "EFGH"].join("").repeat(4), qrUrl: "blob:https://tuckaway.example/1", link: "otpauth://totp/Tuckaway:x?secret=ABCD", replacedUnfinished: false };

const run = (state: SecondStepScreen, ...actions: SecondStepAction[]) => actions.reduce(secondStepReducer, state);
const off = () => initialSecondStepScreen({ on: false, since: null });
const on = () => initialSecondStepScreen({ on: true, since: "2026-12-01T10:00:00Z" });
/** Turned on as far as the setup key, with request 1. */
const withKey = () => run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 }, { type: "key_ready", request: 1, setup: SETUP });
const atCode = () => run(withKey(), { type: "next" });

/** Whether the setup key or its QR address is anywhere in the value. */
const holdsSetup = (state: SecondStepScreen) => {
  const text = JSON.stringify(state);
  return text.includes(SETUP.key) || text.includes(SETUP.qrUrl);
};

describe("the section", () => {
  it("is drawn from the server's state, and never as off when that could not be read", () => {
    expect(off().section).toEqual({ kind: "off" });
    expect(on().section).toEqual({ kind: "on", since: "2026-12-01T10:00:00Z" });
    expect(initialSecondStepScreen(null).section).toEqual({ kind: "unknown", busy: false, signedOut: false });
  });

  it("asks once on 'Try again', and shows what it found", () => {
    const unknown = initialSecondStepScreen(null);
    const asking = run(unknown, { type: "reload_start" });
    expect(asking.section).toEqual({ kind: "unknown", busy: true, signedOut: false });
    expect(run(asking, { type: "reload_start" })).toBe(asking);
    expect(run(asking, { type: "reloaded", status: { on: true, since: null } }).section).toEqual({ kind: "on", since: null });
    expect(run(asking, { type: "reload_failed", signedOut: true }).section).toEqual({ kind: "unknown", busy: false, signedOut: true });
  });

  it("asks for a fresh sign-in before a setup when this one is more than 10 minutes old, or its time is not known", () => {
    expect(signInTooOld(NOW - 5 * 60_000, NOW)).toBe(false);
    expect(signInTooOld(NOW - 11 * 60_000, NOW)).toBe(true);
    expect(signInTooOld(null, NOW)).toBe(true);
  });

  it("acts on the #sign-in fragment and the guide's two (USE-107), and on no other", () => {
    expect(sectionForFragment("#sign-in")).toBe("sign-in-heading");
    expect(sectionForFragment("#new-items")).toBe("new-items-heading");
    expect(sectionForFragment("#capture-tokens")).toBe("tokens-heading");
    for (const hash of ["", "#", "#tokens-heading", "#new-items-heading", "#sign-in-heading", "#Sign-in", "#New-items", "#capture-tokens/", "#constructor", "#__proto__", "#toString"]) expect(sectionForFragment(hash), hash).toBeNull();
  });
});

describe("turning it on", () => {
  it("opens on what will happen, with focus on Cancel, and no key made yet", () => {
    const opened = run(off(), { type: "open_on", old: false });
    expect(opened.sheet).toEqual({ step: "confirm", old: false });
    expect(opened.focus?.target).toBe("cancel");
    expect(opened.pending).toBeNull();
  });

  it("does not open from On, or twice", () => {
    expect(run(on(), { type: "open_on", old: false })).toEqual(on());
    const opened = run(off(), { type: "open_on", old: false });
    expect(run(opened, { type: "open_on", old: true })).toBe(opened);
  });

  it("with an old sign-in offers only 'Sign in again': no key is asked for", () => {
    const old = run(off(), { type: "open_on", old: true });
    expect(run(old, { type: "key_start", request: 1 })).toBe(old);
  });

  it("asks for a key on Continue, says so politely, and shows only the key it is waiting for", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 7 });
    expect(asking.sheet).toMatchObject({ step: "key", setup: null, problem: null });
    expect(sheetAnnouncement(asking)).toBe(ANNOUNCEMENTS.gettingKey);
    expect(asking.focus?.target).toBe("heading");
    // A reply to another request changes nothing.
    expect(run(asking, { type: "key_ready", request: 6, setup: SETUP })).toBe(asking);
    expect(run(asking, { type: "key_ready", request: 7, setup: SETUP }).sheet).toMatchObject({ step: "key", setup: SETUP });
  });

  it("says 'Getting your setup key…' only while the key is on its way", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 });
    const keyed = run(asking, { type: "key_ready", request: 1, setup: SETUP });
    // However the request ends, the words go: none is left in the sheet for
    // the views that follow, or for the page's region once the sheet closes.
    const ended: [string, SecondStepScreen][] = [
      ["the key arrives (2b)", keyed],
      ["2c", run(keyed, { type: "next" })],
      ["2d", run(keyed, { type: "next" }, { type: "setup_over", reason: "setup_gone" })],
      ["no key", run(asking, { type: "key_failed", request: 1, problem: "offline" })],
      ["sign-in too old", run(asking, { type: "too_old", request: 1 })],
      ["closed while waiting", run(asking, { type: "give_up" })],
      ["the page hidden while waiting", run(asking, { type: "hidden" })],
    ];
    for (const [moment, state] of ended) expect(sheetAnnouncement(state), moment).toBe("");
    // Asked for again, it is said again.
    expect(sheetAnnouncement(run(asking, { type: "key_failed", request: 1, problem: "offline" }, { type: "key_start", request: 2 }))).toBe(ANNOUNCEMENTS.gettingKey);
    // A reply to another request leaves it, as the key is still on its way.
    expect(sheetAnnouncement(run(asking, { type: "key_ready", request: 9, setup: SETUP }))).toBe(ANNOUNCEMENTS.gettingKey);
  });

  it("says 'Copied…' only while the key view shows, and leaves the page's region to done lines", () => {
    const copied = run(withKey(), { type: "copied", ok: true });
    expect(sheetAnnouncement(copied)).toBe(ANNOUNCEMENTS.copied);
    // A failed copy is an alert of its own; the region says nothing.
    expect(sheetAnnouncement(run(withKey(), { type: "copied", ok: false }))).toBe("");
    for (const state of [run(copied, { type: "next" }), run(copied, { type: "next" }, { type: "back" }), run(copied, { type: "give_up" })]) expect(sheetAnnouncement(state)).toBe("");
    // Neither of the sheet's words ever reaches the page's region.
    for (const state of [copied, run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 }), run(copied, { type: "next" }, { type: "setup_over", reason: "too_late" }, { type: "close" })]) {
      expect(state.announcement).not.toContain(ANNOUNCEMENTS.copied);
      expect(state.announcement).not.toContain(ANNOUNCEMENTS.gettingKey);
    }
  });

  it("makes the same words a change by a no-break space, so they are said again", () => {
    const copied = run(withKey(), { type: "copied", ok: true });
    expect(sheetAnnouncement(copied)).toBe(ANNOUNCEMENTS.copied);
    expect(sheetAnnouncement(run(copied, { type: "copied", ok: true }, { type: "copied", ok: true }))).toBe(ANNOUNCEMENTS.copied);
    // The page's region does the same for a done line said twice in a row.
    const twice = run(on(), { type: "open_off" }, { type: "already", on: false }, { type: "open_off" }, { type: "already", on: false });
    expect(twice.announcement).toBe(`${ANNOUNCEMENTS.alreadyOff} `);
    expect(sheetAnnouncement(run(copied, { type: "copied", ok: true }))).toBe(`${ANNOUNCEMENTS.copied} `);
  });

  it("only ever holds the QR code as a blob: address", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 });
    for (const qrUrl of ["data:image/svg+xml,<svg/>", "https://tuckaway.example/qr.svg", "javascript:alert(1)", ""]) {
      expect(run(asking, { type: "key_ready", request: 1, setup: { ...SETUP, qrUrl } }), qrUrl).toBe(asking);
    }
  });

  it("goes back to the question with 'Sign in again' when the server finds the sign-in too old", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 });
    const back = run(asking, { type: "too_old", request: 1 });
    expect(back.sheet).toEqual({ step: "confirm", old: true });
    expect(back.focus?.target).toBe("sign_in_again");
  });

  it("shows why there is no key, and lets 'Try again' ask for a new one", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 });
    const failed = run(asking, { type: "key_failed", request: 1, problem: "offline" });
    expect(failed.sheet).toMatchObject({ step: "key", setup: null, problem: "offline" });
    expect(run(failed, { type: "key_start", request: 2 }).sheet).toMatchObject({ step: "key", problem: null });
  });

  it("goes from the key to the code and back, keeping the key and dropping what was typed", () => {
    const code = run(atCode(), { type: "code", code: "123456" });
    expect(code.sheet).toMatchObject({ step: "code", setup: SETUP, code: "123456" });
    expect(code.focus?.target).toBe("field");
    const back = run(code, { type: "back" });
    expect(back.sheet).toMatchObject({ step: "key", setup: SETUP });
    expect(JSON.stringify(back.sheet)).not.toContain("123456");
  });

  it("checks a code once at a time, and counts wrong codes in this sheet only", () => {
    const sent = run(atCode(), { type: "code", code: "111111" }, { type: "check_start" });
    expect(sent.sheet).toMatchObject({ busy: true });
    expect(run(sent, { type: "check_start" })).toBe(sent);
    expect(run(sent, { type: "code", code: "2" })).toBe(sent);
    // Nothing closes it while it checks.
    expect(run(sent, { type: "give_up" })).toBe(sent);
    expect(run(sent, { type: "close" })).toBe(sent);
    const wrong = run(sent, { type: "check_failed", field: "wrong" });
    expect(wrong.sheet).toMatchObject({ busy: false, field: "wrong", wrongs: 1 });
    expect(wrong.focus?.target).toBe("field");
    const again = run(wrong, { type: "check_start" }, { type: "check_failed", field: "wrong" });
    expect(again.sheet).toMatchObject({ wrongs: 2 });
    // Busy is not a verdict on what was typed: focus goes to the button.
    expect(run(again, { type: "check_start" }, { type: "check_failed", field: "busy" }).focus?.target).toBe("primary");
    expect(run(again, { type: "check_start" }, { type: "check_failed", problem: "server_error" }).sheet).toMatchObject({ problem: "server_error", field: null });
  });

  it("closes on success with the done line, focused, the key gone", () => {
    const done = run(atCode(), { type: "check_start" }, { type: "turned_on", since: "2026-12-07T12:00:00Z" });
    expect(done.sheet).toEqual({ step: "closed" });
    expect(done.section).toEqual({ kind: "on", since: "2026-12-07T12:00:00Z" });
    expect(done.done).toBe("turned_on");
    expect(done.focus?.target).toBe("done");
    expect(done.announcement).toBe(ANNOUNCEMENTS.turned_on);
    expect(holdsSetup(done)).toBe(false);
  });

  it("ends the setup when it took too long or is gone, dropping the key", () => {
    for (const reason of ["too_late", "setup_gone"] as const) {
      const ended = run(atCode(), { type: "check_start" }, { type: "setup_over", reason });
      expect(ended.sheet).toEqual({ step: "ended", reason });
      expect(ended.focus?.target).toBe("heading");
      expect(holdsSetup(ended)).toBe(false);
    }
    // "Start again" after a setup that ended elsewhere asks for a new key; after "too late" it does not.
    expect(run(atCode(), { type: "setup_over", reason: "setup_gone" }, { type: "key_start", request: 9 }).sheet).toMatchObject({ step: "key", setup: null });
    const late = run(atCode(), { type: "setup_over", reason: "too_late" });
    expect(run(late, { type: "key_start", request: 9 })).toBe(late);
  });

  it("closes as already on, without a done line, when another tab turned it on", () => {
    const already = run(atCode(), { type: "already", on: true });
    expect(already.sheet).toEqual({ step: "closed" });
    expect(already.section).toEqual({ kind: "on", since: null });
    expect(already.done).toBeNull();
    expect(already.announcement).toBe(ANNOUNCEMENTS.alreadyOn);
    expect(holdsSetup(already)).toBe(false);
  });
});

describe("a setup's key and QR code", () => {
  it("are shown once: Escape and the scrim do not close the key or code views; the close button gives the setup up", () => {
    expect(closable(withKey().sheet)).toBe(false);
    expect(closable(atCode().sheet)).toBe(false);
    expect(run(withKey(), { type: "close" })).toEqual(withKey());
    expect(givesUp(withKey().sheet)).toBe(true);
    const cancelled = run(withKey(), { type: "give_up" });
    expect(cancelled.sheet).toEqual({ step: "closed" });
    expect(cancelled.done).toBe("cancelled");
    expect(cancelled.focus?.target).toBe("opener");
    expect(holdsSetup(cancelled)).toBe(false);
  });

  it("are gone after a close, a hide and a give-up, whichever view held them", () => {
    for (const state of [withKey(), atCode(), run(atCode(), { type: "code", code: "123456" })]) {
      expect(holdsSetup(state)).toBe(true);
      expect(setupOf(state.sheet)).toEqual(SETUP);
      expect(holdsSetup(run(state, { type: "hidden" }))).toBe(false);
      expect(holdsSetup(run(state, { type: "give_up" }))).toBe(false);
    }
  });

  it("closing before any key was shown says nothing: nothing was made", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 });
    const closed = run(asking, { type: "give_up" });
    expect(closed.done).toBeNull();
    expect(closed.pending).toBeNull();
    // The reply that comes after is not shown.
    expect(run(closed, { type: "key_ready", request: 1, setup: SETUP })).toBe(closed);
    expect(run(off(), { type: "open_on", old: false }, { type: "close" }).done).toBeNull();
  });

  it("are not kept across a hide: the sheet is gone, and so is the request it was waiting for", () => {
    const asking = run(off(), { type: "open_on", old: false }, { type: "key_start", request: 1 });
    const hidden = run(asking, { type: "hidden" });
    expect(hidden.sheet).toEqual({ step: "closed" });
    expect(hidden.pending).toBeNull();
    expect(run(hidden, { type: "key_ready", request: 1, setup: SETUP })).toBe(hidden);
  });

  it("are never in what is announced", () => {
    const states = [withKey(), run(withKey(), { type: "copied", ok: true }), run(withKey(), { type: "copied", ok: false }), atCode()];
    for (const state of states) {
      expect(state.announcement).not.toContain(SETUP.key);
      expect(state.announcement).not.toContain("blob:");
    }
  });
});

describe("turning it off", () => {
  it("asks for a code, with focus in the field, and closes as Off with its done line", () => {
    const opened = run(on(), { type: "open_off" });
    expect(opened.sheet).toMatchObject({ step: "off", code: "", busy: false });
    expect(opened.focus?.target).toBe("field");
    expect(run(off(), { type: "open_off" })).toEqual(off());
    const done = run(opened, { type: "code", code: "123456" }, { type: "check_start" }, { type: "turned_off" });
    expect(done.section).toEqual({ kind: "off" });
    expect(done.done).toBe("turned_off");
    expect(done.focus?.target).toBe("done");
  });

  it("closes with Cancel, Escape or the scrim, but not while checking", () => {
    const opened = run(on(), { type: "open_off" });
    expect(closable(opened.sheet)).toBe(true);
    expect(run(opened, { type: "close" }).focus?.target).toBe("opener");
    const checking = run(opened, { type: "check_start" });
    expect(closable(checking.sheet)).toBe(false);
    expect(run(checking, { type: "close" })).toBe(checking);
  });

  it("closes as already off when it was turned off elsewhere", () => {
    const already = run(on(), { type: "open_off" }, { type: "check_start" }, { type: "already", on: false });
    expect(already.section).toEqual({ kind: "off" });
    expect(already.announcement).toBe(ANNOUNCEMENTS.alreadyOff);
  });

  it("drops the done line when a sheet opens again", () => {
    const done = run(on(), { type: "open_off" }, { type: "check_start" }, { type: "turned_off" });
    expect(run(done, { type: "open_on", old: false }).done).toBeNull();
  });

  it("tells a failure that changed nothing from one after the other devices were signed out (decision 96)", () => {
    const checking = run(on(), { type: "open_off" }, { type: "code", code: "123456" }, { type: "check_start" });
    const nothing = run(checking, turnOffAnswer("failed"));
    const after = run(checking, turnOffAnswer("failed_after_signout"));
    expect(nothing.sheet).toMatchObject({ step: "off", busy: false, problem: "server_error", field: null });
    expect(after.sheet).toMatchObject({ step: "off", busy: false, problem: "failed_after_signout", field: null });
    // Both stay on, with focus on "Turn off" for another try.
    for (const state of [nothing, after]) {
      expect(state.section.kind).toBe("on");
      expect(state.focus?.target).toBe("primary");
    }
  });

  it("maps every other answer as before", () => {
    expect(turnOffAnswer("wrong")).toEqual({ type: "check_failed", field: "wrong" });
    expect(turnOffAnswer("busy")).toEqual({ type: "check_failed", field: "busy" });
    expect(turnOffAnswer("already_off")).toEqual({ type: "already", on: false });
    expect(turnOffAnswer("signed_out")).toEqual({ type: "check_failed", problem: "signed_out" });
  });
});
