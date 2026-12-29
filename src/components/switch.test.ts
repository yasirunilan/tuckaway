import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Switch, SwitchBlockLoading } from "./switch";

// The switch with and without the "Don't analyze" block (USE-322), as its
// markup. How each looks, and the block's height while it is empty, are
// measured in tests/built/dont-analyze-block.test.ts.

const WORDS = { label: "A made-up switch", helper: "What it does.", note: "A second line." };
const draw = (props: Partial<Parameters<typeof Switch>[0]>) => renderToStaticMarkup(createElement(Switch, { id: "one", checked: false, onChange() {}, ...WORDS, ...props }));
const row = (html: string) => html.match(/^<label [^>]*class="([^"]*)"/)![1].split(" ");
const track = (html: string) => html.match(/<span aria-hidden="true" class="([^"]*)"/)![1].split(" ");

describe("the switch", () => {
  it.each([[true], [false]])("on a block (settings row: %s) has the one focus ring around the block, never the track", (settingsRow) => {
    const html = draw({ block: true, settingsRow });
    expect(row(html)).toEqual(expect.arrayContaining(["rounded-control", "bg-sunken", "p-[16px]", "outline-accent", "has-[input:focus-visible]:outline-2", "has-[input:focus-visible]:outline-offset-2"]));
    // The block's padding is in place of the row's own.
    expect(row(html)).not.toContain("py-2");
    expect(track(html).filter((name) => name.includes("outline"))).toEqual([]);
    // The checkbox covers the block, so a page that scrolls to it shows the ring whole, but is never taller than the screen.
    expect(html).toContain('class="absolute inset-0 size-full max-h-[calc(100dvh-16px)] cursor-pointer opacity-0"');
    expect(html.match(/<input [^>]*>/)![0]).toContain("max-h-");
    expect(row(html)).toContain("relative");
  });

  it.each([[true], [false]])("without a block (settings row: %s) keeps the ring around its track", (settingsRow) => {
    const html = draw({ settingsRow });
    expect(row(html).filter((name) => /outline|bg-|rounded|^p-/.test(name))).toEqual([]);
    expect(row(html)).toContain("py-2");
    expect(track(html)).toEqual(expect.arrayContaining(["outline-accent", "peer-focus-visible:outline-2", "peer-focus-visible:outline-offset-2"]));
  });

  it("keeps the room of the words its note stands in for, without drawing or reading them", () => {
    const html = draw({ block: true, settingsRow: true, note: "Saving…", noteInPlaceOf: WORDS.note, noteDescribes: true });
    expect(html).toContain('aria-describedby="one-helper one-note"');
    // Both in one cell of a grid, so its height is the taller one's.
    expect(html).toMatch(/<span class="[^"]*\bgrid\b[^"]*"><span id="one-note" class="col-start-1 row-start-1">Saving…<\/span><span aria-hidden="true" class="invisible col-start-1 row-start-1">A second line\.<\/span><\/span>/);
    expect(draw({ block: true, settingsRow: true })).not.toContain("invisible");
  });

  it("has an empty block for while its value is read: no control, nothing read out, and the same words to hold its height", () => {
    const html = renderToStaticMarkup(createElement(SwitchBlockLoading, WORDS));
    expect(html).toMatch(/^<div aria-hidden="true" /);
    expect(html).not.toMatch(/<(input|label|button|a)\b|\bid=|tabindex/);
    const words = (all: string) => all.replace(/<[^>]+>/g, "|").split("|").filter(Boolean);
    expect(words(html)).toEqual(Object.values(WORDS));
    expect(words(draw({ block: true, settingsRow: true }))).toEqual(Object.values(WORDS));
    // Laid out by the same classes, less the ones that colour or press.
    const block = html.match(/class="([^"]*)"/)![1].split(" ");
    expect(row(draw({ block: true, settingsRow: true })).filter((name) => !/outline|cursor|relative/.test(name))).toEqual(block);
  });
});
