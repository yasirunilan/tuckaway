import { describe, expect, it } from "vitest";

import { ContentKeyError, contentKeyLogLine, MAIN_KEY_CODES, NEXT_KEY_CODES, reportContentKeyRefused } from "./errors";

describe("the main key's refusal (USE-134)", () => {
  it("has one fixed line for each code, naming the settings and the README step, and nothing else", () => {
    expect(contentKeyLogLine("check_failed")).toBe(
      'content_key refused: check_failed. Saving is refused until CONTENT_KEY and CONTENT_KEY_CHECK are corrected (README, "The content key").',
    );
    for (const code of MAIN_KEY_CODES) expect(contentKeyLogLine(code)).toBe(contentKeyLogLine("check_failed").replace("check_failed", code));
  });

  // USE-142: a fault in the next main key names its own two settings and README section.
  it("has one fixed line for each of the next key's codes, naming the next key's settings", () => {
    expect(contentKeyLogLine("next_same_id")).toBe(
      'content_key refused: next_same_id. Saving is refused until CONTENT_KEY_NEXT and CONTENT_KEY_NEXT_CHECK are corrected or removed (README, "Replacing the main key").',
    );
    for (const code of NEXT_KEY_CODES) expect(contentKeyLogLine(code)).toBe(contentKeyLogLine("next_same_id").replace("next_same_id", code));
    expect(NEXT_KEY_CODES.filter((code) => (MAIN_KEY_CODES as readonly string[]).includes(code))).toEqual([]);
  });

  it("is written once per process for each code, however often it happens", () => {
    const lines: string[] = [];
    const write = (line: string) => lines.push(line);
    for (let request = 0; request < 3; request += 1) reportContentKeyRefused("missing", write);
    reportContentKeyRefused("malformed", write);
    reportContentKeyRefused("missing", write);
    expect(lines).toEqual([contentKeyLogLine("missing"), contentKeyLogLine("malformed")]);
  });

  it("carries its code and nothing else", () => {
    const error = new ContentKeyError("ids_differ");
    expect(error.code).toBe("ids_differ");
    expect(error.message).toBe("content key refused: ids_differ");
    expect(Object.keys(error).sort()).toEqual(["code", "name"]);
  });
});
