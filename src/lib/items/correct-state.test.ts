import { describe, expect, it } from "vitest";

import { addTyped, openSheet, removeTag, saveFailed, savedWords, startSave, tagMessageParts, titleMessageText, typeAdd, typeTitle, type EditSheet } from "./correct-state";

const c = (...points: number[]) => String.fromCodePoint(...points);
const open = (title: string | null = "A title", tags: string[] = ["Recipe", "food"]) => openSheet({ title, tags });
const sent = (sheet: EditSheet) => {
  const step = startSave(sheet);
  return step.step === "send" ? step.change : step.step;
};
const many = (count: number) => Array.from({ length: count }, (_, at) => `tag ${at}`);

describe("opening", () => {
  it("starts from the item as the page shows it, focused on the heading", () => {
    const sheet = open();
    expect(sheet).toMatchObject({ title: "A title", startTitle: "A title", tags: ["Recipe", "food"], opened: ["Recipe", "food"], add: "", focus: { to: "heading" } });
  });
  it("starts the title empty when the page shows no title", () => {
    expect(open(null).title).toBe("");
    expect(open("   ").title).toBe("");
  });
  it("starts from a link's shared title when the page shows it, and sends it only once changed (USE-209)", () => {
    const shared = openSheet({ title: null, sharedTitle: "A shared page", tags: [] });
    expect(shared).toMatchObject({ title: "A shared page", startTitle: "A shared page" });
    expect(sent(shared)).toBe("close");
    expect(sent(typeTitle(shared, "A shared page, renamed"))).toEqual({ title: "A shared page, renamed" });
    expect(openSheet({ title: "A title", sharedTitle: "A shared page", tags: [] }).title).toBe("A title");
    expect(openSheet({ title: null, sharedTitle: " ", tags: [] }).title).toBe("");
  });
});

describe("the title field", () => {
  it("turns pasted line breaks and tabs into single spaces as they arrive", () => {
    expect(typeTitle(open(), "one\r\ntwo\tthree").title).toBe("one two three");
  });
  it("is checked and sent only when it changed, after NFC", () => {
    expect(sent(typeTitle(open(`caf${c(0xe9)}`), `cafe${c(0x301)}`))).toBe("close");
    expect(sent(typeTitle(open(), "  A title  "))).toBe("close");
    expect(sent(typeTitle(open(), "  New title\n"))).toEqual({ title: "New title" });
  });
  it("leaves an AI title over 200 characters, or with a hidden character, as it is when untouched", () => {
    expect(sent(open("x".repeat(250)))).toBe("close");
    expect(sent(removeTag(open(`a${c(0x202e)}b`), 0))).toEqual({ tagsRemoved: ["Recipe"] });
  });
  it("gives each message, and focuses the title first", () => {
    const empty = startSave(typeTitle(open(), "  "));
    expect(empty.step === "stay" && empty.sheet.titleMessage).toEqual({ kind: "empty" });
    expect(empty.step === "stay" && empty.sheet.focus?.to).toBe("title");
    const long = startSave(typeTitle(open(), "y".repeat(1250)));
    expect(long.step === "stay" && titleMessageText(long.sheet.titleMessage!)).toBe("This title has 1,250 characters. Use 200 or fewer.");
    const hidden = startSave(typeAdd(typeTitle(open(), `a${c(0x200b)}b`), `x${c(0x202e)}`));
    expect(hidden.step === "stay" && titleMessageText(hidden.sheet.titleMessage!)).toBe("This title has a hidden character in it, which can't be saved. Clear the field and type the title again.");
    expect(hidden.step === "stay" && hidden.sheet.focus?.to).toBe("title");
  });
  it("takes the message away when the field changes", () => {
    const stayed = startSave(typeTitle(open(), ""));
    expect(stayed.step === "stay" && typeTitle(stayed.sheet, "x").titleMessage).toBeNull();
  });
});

describe("adding tags", () => {
  it("adds on Add, lower case and trimmed, at the end, and empties the field", () => {
    const sheet = addTyped(typeAdd(open(), "  Slow   Cooker "));
    expect(sheet).toMatchObject({ tags: ["Recipe", "food", "slow cooker"], add: "", said: { text: "Tag added." }, focus: { to: "add" } });
  });
  it("adds what is before a comma that arrives as text, with no key event, and keeps the rest", () => {
    // Gboard can send "," as insertText; the field's text is all that is seen.
    const sheet = typeAdd(open(), "dinner,sou");
    expect(sheet.tags).toEqual(["Recipe", "food", "dinner"]);
    expect(sheet.add).toBe("sou");
  });
  it("adds when a line break arrives as text, and never keeps it", () => {
    const sheet = typeAdd(open(), "dinner\n");
    expect(sheet.tags.at(-1)).toBe("dinner");
    expect(sheet.add).toBe("");
  });
  it("waits while an input method is composing, and adds when it ends", () => {
    const composing = typeAdd(open(), "dinner,", true);
    expect(composing.tags).toEqual(["Recipe", "food"]);
    // compositionend passes the field's text again, no longer composing.
    expect(typeAdd(composing, composing.add).tags.at(-1)).toBe("dinner");
  });
  it("adds several at once, in order, and says how many", () => {
    const sheet = addTyped(typeAdd(open(), "a, b ,c", true));
    expect(sheet.tags).toEqual(["Recipe", "food", "a", "b", "c"]);
    expect(sheet.said?.text).toBe("3 tags added.");
  });
  it("skips empty parts without a message", () => {
    const sheet = addTyped(typeAdd(open(), " , ,x,,", true));
    expect(sheet).toMatchObject({ tags: ["Recipe", "food", "x"], tagMessage: null, add: "" });
  });
  it("does not add a repeat, empties the field and says Already a tag., without an error", () => {
    const sheet = addTyped(typeAdd(open(), "FOOD", true));
    expect(sheet).toMatchObject({ tags: ["Recipe", "food"], add: "", repeat: true, tagMessage: null, said: { text: "Already a tag." } });
    expect(typeAdd(sheet, "x", true).repeat).toBe(false);
  });
  it("treats an AI tag in another case as a different tag", () => {
    expect(addTyped(typeAdd(open(), "recipe", true)).tags).toEqual(["Recipe", "food", "recipe"]);
  });
  it("stops at the first part that fails, keeping it and the rest in the field", () => {
    const sheet = addTyped(typeAdd(open(), "ok, Łódź, later", true));
    expect(sheet.tags).toEqual(["Recipe", "food", "ok"]);
    expect(sheet.add).toBe("Łódź, later");
    expect(tagMessageParts(sheet.tagMessage!)).toEqual({ before: "Tags can't use “", character: "Ł", after: "”. Write the tag in English, or put this word in the title instead." });
  });
  it("joins an accent typed as a separate mark to its letter", () => {
    expect(addTyped(typeAdd(open(), `Cafe${c(0x301)}`, true)).tags.at(-1)).toBe(`caf${c(0xe9)}`);
  });
  it("gives the hidden, named and length messages in that order", () => {
    const hidden = addTyped(typeAdd(open(), `x${c(0x200b)}${c(0x107)}`, true));
    expect(tagMessageParts(hidden.tagMessage!).before).toBe("This tag has a hidden character in it, which can't be saved. Clear the field and type the tag again.");
    const long = addTyped(typeAdd(open(), "x".repeat(45), true));
    expect(tagMessageParts(long.tagMessage!).before).toBe("This tag has 45 characters. Use 40 or fewer.");
  });
  it("stops adding at 20 tags in the list, and the message goes when a tag is removed", () => {
    const full = addTyped(typeAdd(open("T", many(20)), "one more", true));
    expect(full.tags).toHaveLength(20);
    expect(tagMessageParts(full.tagMessage!).before).toBe("You can add tags until an item has 20. Remove one to add another.");
    const removed = removeTag(full, 0);
    expect(removed.tagMessage).toBeNull();
    expect(addTyped(removed).tags.at(-1)).toBe("one more");
  });
  it("says how many to remove when the sheet opened with more than 20", () => {
    const over = addTyped(typeAdd(open("T", many(27)), "x", true));
    expect(tagMessageParts(over.tagMessage!).before).toBe("You can add tags until an item has 20. This one has 27, so remove 8 to add another.");
    // Removing, the title and Save still work.
    expect(sent(removeTag(typeAdd(open("T", many(27)), ""), 3))).toEqual({ tagsRemoved: ["tag 3"] });
    expect(sent(typeTitle(open("T", many(27)), "New"))).toEqual({ title: "New" });
  });
});

describe("removing tags", () => {
  it("moves focus to the cross that took its place, the one before, or the add field", () => {
    expect(removeTag(open("T", ["a", "b", "c"]), 1).focus).toEqual({ to: "cross", index: 1 });
    expect(removeTag(open("T", ["a", "b", "c"]), 2).focus).toEqual({ to: "cross", index: 1 });
    expect(removeTag(open("T", ["a"]), 0).focus).toEqual({ to: "add", index: 0 });
    expect(removeTag(open(), 0).said?.text).toBe("Tag removed.");
  });
});

describe("saving", () => {
  it("adds what is in the add field first, then sends only the difference against the list it opened with", () => {
    const sheet = typeAdd(removeTag(open(), 0), "dinner", true);
    expect(sent(sheet)).toEqual({ tagsAdded: ["dinner"], tagsRemoved: ["Recipe"] });
  });
  it("sends a removed AI tag exactly as shown, even one the owner could not type", () => {
    expect(sent(removeTag(open("T", ["Ćevapi"]), 0))).toEqual({ tagsRemoved: ["Ćevapi"] });
  });
  it("sends nothing for a tag removed and typed back in the same sitting", () => {
    expect(sent(addTyped(typeAdd(removeTag(open(), 1), "food", true)))).toBe("close");
  });
  it("closes without sending when nothing changed", () => {
    expect(startSave(open())).toEqual({ step: "close" });
  });
  it("sends nothing while a message stands, and focuses the first field with one", () => {
    const step = startSave(typeAdd(open(), "Łódź", true));
    expect(step.step).toBe("stay");
    expect(step.step === "stay" && step.sheet.focus?.to).toBe("add");
  });
  it("is busy until the answer, ignores every change meanwhile, and a second press sends nothing", () => {
    const step = startSave(typeTitle(open(), "New"));
    expect(step.step).toBe("send");
    const busy = step.step === "send" ? step.sheet : open();
    expect(busy.busy).toBe(true);
    expect(typeTitle(busy, "Other")).toBe(busy);
    expect(typeAdd(busy, "x,")).toBe(busy);
    expect(removeTag(busy, 0)).toBe(busy);
    expect(startSave(busy).step).toBe("stay");
    const failed = saveFailed(busy, "server_error");
    expect(failed).toMatchObject({ busy: false, problem: "server_error", title: "New", focus: { to: "save" } });
    // The list it opened with stays, so Save sends the same change again.
    expect(sent(failed)).toEqual({ title: "New" });
  });
  it("says what was saved by what was sent", () => {
    expect(savedWords(true, false)).toBe("Title saved.");
    expect(savedWords(false, true)).toBe("Tags saved.");
    expect(savedWords(true, true)).toBe("Title and tags saved.");
  });
});
