import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import * as words from "./busy-words";

// USE-226's lines are the owner's to approve word for word (Done when 5), so
// each constant is checked against docs/DESIGN.md's table, "Words for the
// owner's approval (USE-226)". A change to either fails here until both agree.

const LINES: Record<string, string | { on: string; off: string }> = {
  B16: words.BUSY_TOKENS_TEXT,
  B17: words.BUSY_TOKEN_CREATE_TEXT,
  B18: words.BUSY_TOKEN_REVOKE_TEXT,
  B19: words.BUSY_LIMITS_TEXT,
  B20: words.BUSY_SETTING_LOAD_TEXT,
  B21: words.BUSY_SETTING_CHANGE_TEXT,
  B22: words.BUSY_SECOND_STEP_TEXT,
  B23: words.BUSY_SETUP_KEY_TEXT,
  B24: words.BUSY_SIGN_OUT_EVERYWHERE_TEXT,
  B25: words.BUSY_CHECK_NOW_TEXT,
  B26: words.BUSY_NOT_STARTED_TEXT,
  B27: words.BUSY_SHOW_ALL_TEXT,
  B28: words.BUSY_PICTURE_TEXT,
  B29: words.BUSY_EDIT_TEXT,
  B30: words.BUSY_DELETE_ITEM_TEXT,
  B31: words.BUSY_INVITATION_TEXT,
  B32: words.BUSY_SEND_CODE_TEXT,
  B33: words.BUSY_BOTH_CODES_TEXT,
  B34: words.BUSY_IMPORT_START_TEXT,
  B35: words.BUSY_IMPORT_SETTING_TEXT,
  B36: words.BUSY_EXPORT_COUNT_TEXT,
};

/** The table's rows, number to words, from its heading to the next heading. */
function designed(): Map<string, string> {
  const design = readFileSync(join(process.cwd(), "docs/DESIGN.md"), "utf8");
  const start = design.indexOf("### Words for the owner's approval (USE-226)");
  expect(start).toBeGreaterThan(-1);
  const section = design.slice(start, design.indexOf("\n### ", start + 1));
  const rows = new Map<string, string>();
  for (const match of section.matchAll(/^\| (B\d+) \| [^|]+ \| (.+) \|$/gm)) rows.set(match[1], match[2]);
  return rows;
}

describe("the busy words for the other places (USE-226)", () => {
  it("are docs/DESIGN.md's B16 to B36, word for word", () => {
    const rows = designed();
    expect([...rows.keys()]).toEqual(Object.keys(LINES));
    for (const [number, line] of Object.entries(LINES)) {
      const row = rows.get(number)!;
      if (typeof line === "string") {
        expect(line, number).toBe(row);
      } else {
        // B21 names one state and gives the other in brackets.
        expect(`${line.on} (Or "It is still off.")`, number).toBe(row);
        expect(line.off, number).toBe(line.on.replace("It is still on.", "It is still off."));
      }
    }
  });

  it("end with B6's sentences, apart from the invitation and the two codes", () => {
    for (const [number, line] of Object.entries(LINES)) {
      if (number === "B31" || number === "B33") continue;
      for (const text of typeof line === "string" ? [line] : [line.on, line.off]) expect(text.endsWith(` ${words.BUSY_MORE_TEXT}`), number).toBe(true);
    }
  });

  // The plan's rules for busy words (1g): nothing about the session, no cause.
  it("never say signed in or signed out, ask to sign in, or name a cause", () => {
    for (const line of Object.values(LINES)) {
      for (const text of typeof line === "string" ? [line] : [line.on, line.off]) expect(text).not.toMatch(/signed in|signed out|sign in again|rate limit|allowance|outage|\bdown\b/i);
    }
  });
});
