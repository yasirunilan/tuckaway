import { describe, expect, it } from "vitest";

import { DISMISS, ENDED_WHY, endedLine, nowSavedText, settingsLine, waitingLines } from "./kept-words";

// The words the owner approved on 30 December 2026 (docs/DESIGN.md, "Shares
// saved later"), written out here again, so that a change on either
// side is made on purpose on both.

describe("how many shares wait on this phone", () => {
  it("on home, for one and for more", () => {
    expect(waitingLines(1)).toEqual({ line1: "1 share kept on this phone isn't saved yet", line2: "It will be saved by itself later, even if you close Tuckaway." });
    expect(waitingLines(2)).toEqual({ line1: "2 shares kept on this phone aren't saved yet", line2: "They will be saved by themselves later, even if you close Tuckaway." });
    expect(waitingLines(10).line1).toBe("10 shares kept on this phone aren't saved yet");
  });

  it("in Settings, with what signing out does to them", () => {
    expect(settingsLine(1)).toBe("1 share kept on this phone isn't saved yet. Signing out removes it.");
    expect(settingsLine(2)).toBe("2 shares kept on this phone aren't saved yet. Signing out removes them.");
    expect(settingsLine(10)).toBe("10 shares kept on this phone aren't saved yet. Signing out removes them.");
  });

  it("once they are saved", () => {
    expect(nowSavedText(1)).toBe("1 share kept on this phone is now saved.");
    expect(nowSavedText(2)).toBe("2 shares kept on this phone are now saved.");
    expect(nowSavedText(10)).toBe("10 shares kept on this phone are now saved.");
  });
});

describe("a share that wasn't saved", () => {
  it("is named by its kind and when it was shared", () => {
    expect(endedLine("link", "2 hours ago")).toBe("A link shared 2 hours ago wasn't saved");
    expect(endedLine("note", "yesterday")).toBe("A note shared yesterday wasn't saved");
    expect(endedLine("image", "on 21 Dec")).toBe("An image shared on 21 Dec wasn't saved");
  });

  it("has its reason, and what to do", () => {
    expect(ENDED_WHY).toEqual({
      expired: "It was kept on this phone for 24 hours without being saved. If you still want it, share it again.",
      daily_limit: "Your daily saving limit was reached. If you still want it, share it again.",
      item_limit: "Your library is full. Delete items you don't need, then share it again.",
      storage_full: "Your space for images was full. Delete images you don't need, then share it again.",
      refused: "Tuckaway refused it, and sharing it again won't help.",
      too_large: "It couldn't be made small enough to save.",
      unreadable: "Tuckaway couldn't read it as an image.",
      account_changed: "It couldn't be saved. If you still want it, share it again.",
      other: "It couldn't be saved. If you still want it, share it again.",
    });
    expect(DISMISS).toBe("Dismiss");
  });
});
