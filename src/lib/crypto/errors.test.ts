import { describe, expect, it } from "vitest";

import { ContentKeyError, contentKeyLogLine, MAIN_KEY_CODES, reportContentKeyRefused } from "./errors";

describe("the main key's refusal (USE-134)", () => {
  it("has one fixed line for each code, naming the settings and the README step, and nothing else", () => {
    expect(contentKeyLogLine("check_failed")).toBe(
      'content_key refused: check_failed. Saving is refused until CONTENT_KEY and CONTENT_KEY_CHECK are corrected (README, "The content key").',
    );
    for (const code of MAIN_KEY_CODES) expect(contentKeyLogLine(code)).toBe(contentKeyLogLine("check_failed").replace("check_failed", code));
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
