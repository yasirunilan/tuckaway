import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { BesideLine } from "./beside-line";
import { InfoIcon } from "./icons";

// Every icon beside words is in a `BesideLine`, which keeps it level with the
// middle of their first line at any text size (USE-390; docs/DESIGN.md,
// Components, "An icon beside words"). With a margin of its own, or in a plain
// row, it is level at one text size only. Read from the code, as nothing here
// has a layout: tests/built/beside-line.test.ts measures the built pages.

const SRC = path.resolve(import.meta.dirname, "..");

/** An icon that is a control's own picture, not the start of a line. */
const CONTROL = /^(a|Link|button|Button|summary)$/;

/** The parts that take an icon as `icon` and draw it in a `BesideLine`, which is checked where they do. */
const PASSED_ON = /^(Note|StatusLine|Line|MetaPart)$/;

/**
 * The icons that don't start a line, which the designer left as they are: how
 * many each file has. A new icon belongs here only if it isn't beside words.
 */
const ELSEWHERE = {
  // Beside a single number, which can't wrap.
  "app/(app)/export/export-screen.tsx": 3,
  "app/(app)/import/batch-view.tsx": 3,
  // A row's picture, and the tile that stands for one.
  "app/(app)/import-row.tsx": 1,
  "app/(app)/item-row.tsx": 2,
  // The item page's empty picture: on hold, or not there.
  "app/(app)/items/[id]/item-view.tsx": 2,
  // The button under a swiped row, in its own column with its word.
  "app/(app)/row-delete.tsx": 1,
  "app/(app)/search.tsx": 1,
  // The result of a share, in its 40px box (USE-325), and that box.
  "app/(app)/share/share-screen.tsx": 12,
  // The ticks of a checkbox and a switch, and the arrow after a link's last word.
  "components/checkbox.tsx": 1,
  "components/policy-link.tsx": 1,
  "components/switch.tsx": 1,
};

type Place = "beside" | "control" | "elsewhere";
type Found = { at: string; icon: string; place: Place; ownPlace: string | undefined };

const className = (element: ts.JsxOpeningLikeElement, source: ts.SourceFile) =>
  element.attributes.properties
    .filter((one) => ts.isJsxAttribute(one) && one.name.getText(source) === "className")
    .map((one) => one.getText(source))
    .join(" ");

/** A margin, padding or offset above or below, at any width. */
const OWN_PLACE = /(?<![\w-])-?(?:m[tby]?|p[tby]?|top|bottom|inset-y|translate-y|self)-[^\s"'`}]+/;

/** Every icon a file draws, the app's own mark aside: an element named as one, or an `icon` handed on. */
function iconsOf(file: string, code: string): Found[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Found[] = [];

  function placeOf(node: ts.Node): Place | null {
    for (let at = node.parent; ; at = at.parent) {
      if (ts.isJsxAttribute(at)) return at.name.getText(source) === "icon" && PASSED_ON.test(at.parent.parent.tagName.getText(source)) ? "beside" : "elsewhere";
      if (ts.isJsxElement(at)) {
        const parent = at.openingElement.tagName.getText(source);
        // A context: it draws nothing itself.
        if (parent === "ReadingPaused") continue;
        return parent === "BesideLine" ? "beside" : CONTROL.test(parent) ? "control" : "elsewhere";
      }
      // `const icon = …`: looked at where it is drawn.
      if (ts.isVariableDeclaration(at) && at.name.getText(source) === "icon") return null;
      // A component that only chooses the icon, such as a spinner that is a clock with reduced motion: looked at where that is drawn.
      if (ts.isFunctionDeclaration(at)) return /(Icon|Spinner)$/.test(at.name?.text ?? "") ? null : "elsewhere";
      if (ts.isSourceFile(at)) return "elsewhere";
    }
  }

  function look(node: ts.Node) {
    const element = ts.isJsxSelfClosingElement(node) && /^(?!AppIcon$)(.*Icon|Spinner)$/.test(node.tagName.getText(source)) ? node : null;
    const handedOn = ts.isJsxExpression(node) && node.expression !== undefined && ts.isIdentifier(node.expression) && node.expression.text === "icon";
    const place = element || handedOn ? placeOf(node) : null;
    if (place) {
      const at = `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
      found.push({ at, icon: node.getText(source), place, ownPlace: element ? OWN_PLACE.exec(className(element, source))?.[0] : undefined });
    }
    ts.forEachChild(node, look);
  }
  look(source);
  return found;
}

/** The `className` of every `BesideLine` in a file. */
function boxesOf(file: string, code: string): { at: string; className: string }[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { at: string; className: string }[] = [];
  (function look(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) && node.tagName.getText(source) === "BesideLine")
      found.push({ at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`, className: className(node, source) });
    ts.forEachChild(node, look);
  })(source);
  return found;
}

/** A text size at every width (globals.css). */
const SIZE = /(?<![\w:-])text-(meta|label|body-sm|body|title|wordmark|code|section|heading|display)(?![\w-])/;

type Row = { at: string; row: string; box: string | null; words: string | null };

/**
 * How each `BesideLine` in a file sits in its row: the row's `items-` class,
 * and the text size of the box and of the first words after it, null where it
 * comes from further out. One taken out of the row has no place in it.
 */
function rowsOf(file: string, code: string): Row[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const drawn = (node: ts.Node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || (ts.isJsxExpression(node) && node.expression !== undefined) || (ts.isJsxText(node) && !node.containsOnlyTriviaWhiteSpaces);
  const sizeOf = (node: ts.Node): string | null => (ts.isJsxElement(node) ? (SIZE.exec(className(node.openingElement, source))?.[1] ?? null) : null);
  /** The size of an element's first line: its own, or its first part's. */
  const firstLine = (node: ts.Node): string | null => sizeOf(node) ?? (ts.isJsxElement(node) ? firstLine(node.children.find(drawn) ?? source) : null);

  const found: Row[] = [];
  (function look(node: ts.Node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "BesideLine" && !/\babsolute\b/.test(className(node.openingElement, source))) {
      let child: ts.Node = node;
      while (!ts.isJsxElement(child.parent)) child = child.parent;
      const row = child.parent;
      const text = node.openingElement.attributes.properties.find((one) => ts.isJsxAttribute(one) && one.name.getText(source) === "text");
      const children = row.children.filter(drawn);
      const next = children[children.indexOf(child as ts.JsxChild) + 1];
      found.push({
        at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`,
        row: /(?<![\w:-])items-\w+/.exec(className(row.openingElement, source))?.[0] ?? "",
        box: text ? text.getText(source).replace(/^text="(.*)"$/, "$1") : sizeOf(row),
        words: next ? (firstLine(next) ?? sizeOf(row)) : null,
      });
    }
    ts.forEachChild(node, look);
  })(source);
  return found;
}

const FILES = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx") && !/\.test\.tsx$/.test(file) && file !== "components/icons.tsx")
  .map((file) => ({ file, code: readFileSync(path.join(SRC, file), "utf8") }));
const ICONS = FILES.flatMap(({ file, code }) => iconsOf(file, code));

describe("an icon beside words (USE-390)", () => {
  it("is in a BesideLine, wherever the app draws one", () => {
    const elsewhere = ICONS.filter(({ place }) => place === "elsewhere");
    const count = Object.fromEntries(Object.keys(Object.groupBy(elsewhere, ({ at }) => at.replace(/:\d+$/, ""))).map((file) => [file, elsewhere.filter(({ at }) => at.startsWith(`${file}:`)).length]));
    expect(count, `not in a BesideLine:\n${elsewhere.map(({ at, icon }) => `${at} ${icon}`).join("\n")}\n`).toEqual(ELSEWHERE);
    // The search for them works: most icons of the app stand beside words.
    expect(ICONS.filter(({ place }) => place === "beside").length).toBeGreaterThan(120);
  });

  it("has no margin or offset of its own", () => {
    expect(ICONS.filter(({ place, ownPlace }) => place === "beside" && ownPlace)).toEqual([]);
  });

  it("gets its place from the BesideLine alone, except where it can stand above its words", () => {
    const placed = FILES.flatMap(({ file, code }) => boxesOf(file, code)).filter(({ className }) => OWN_PLACE.test(className));
    expect(placed.map(({ at, className }) => `${at.replace(/:\d+$/, "")} ${className}`).sort()).toEqual([
      // Out of the row, so that the line stays one paragraph to a screen reader.
      'app/(app)/item-row.tsx className="absolute top-0 left-0"',
      // Only while the column is too narrow for the words beside the icon.
      'app/(app)/play-test-invitation.tsx className="@max-[calc(100px+8rem)]:min-h-0 @max-[calc(100px+8rem)]:pt-0.5"',
      'app/(app)/ways-to-save.tsx className="@max-[calc(102px+8.25rem)]:min-h-0 @max-[calc(102px+8.25rem)]:pt-px"',
    ]);
  });

  const centred = ({ row }: Row) => row !== "items-start";
  const otherSize = ({ box, words }: Row) => words !== null && words !== box;

  it("is in a row whose items start at the top, or it would be between the lines of words that wrap", () => {
    const rows = FILES.flatMap(({ file, code }) => rowsOf(file, code));
    expect(rows.length).toBeGreaterThan(80);
    expect(rows.filter(centred)).toEqual([]);
  });

  it("is in a box with the text size of the words' first line, named on it where the row doesn't have it", () => {
    const rows = FILES.flatMap(({ file, code }) => rowsOf(file, code));
    expect(rows.filter(({ words }) => words !== null).length).toBeGreaterThan(60);
    expect(rows.filter(otherSize)).toEqual([]);
  });

  it("is refused in a centred row, and with a size that is missing or not the words'", () => {
    const refused = (row: string) => rowsOf("made-up.tsx", `function Row() { return ${row}; }`).map((one) => [centred(one), otherSize(one)]);
    const notice = (box: string) => `<div className="flex items-start gap-2">${box}<InfoIcon /></BesideLine><div><p className="text-label">First</p><p className="text-body-sm">Second</p></div></div>`;
    expect(refused('<p className="flex items-center gap-2 text-label"><BesideLine><InfoIcon /></BesideLine>Words</p>')).toEqual([[true, false]]);
    expect(refused('<p className="flex gap-2 text-label"><BesideLine><InfoIcon /></BesideLine>Words</p>')).toEqual([[true, false]]);
    expect(refused(notice("<BesideLine>"))).toEqual([[false, true]]);
    expect(refused(notice('<BesideLine text="body-sm">'))).toEqual([[false, true]]);
    expect(refused('<p className="flex items-start gap-2 text-label"><BesideLine text="body"><InfoIcon /></BesideLine>Words</p>')).toEqual([[false, true]]);
    expect(refused(notice('<BesideLine text="label">'))).toEqual([[false, false]]);
    expect(refused('<p className="flex items-start gap-2 text-label">{icon ? <BesideLine>{icon}</BesideLine> : null}<span>Words</span></p>')).toEqual([[false, false]]);
  });

  it("is found, and refused, in each of the ways it was placed before", () => {
    const placed = (row: string) => iconsOf("made-up.tsx", `function Row() { return ${row}; }`).map(({ place, ownPlace }) => ({ place, ownPlace }));
    expect(placed('<p className="flex items-start gap-2"><ErrorIcon className="mt-0.5" /><span>Words</span></p>')).toEqual([{ place: "elsewhere", ownPlace: "mt-0.5" }]);
    expect(placed('<p className="flex items-start gap-2"><PauseCircleIcon size={20} className="text-pending" /><span>Words</span></p>')).toEqual([{ place: "elsewhere", ownPlace: undefined }]);
    expect(placed('<p className="flex items-center gap-2">{done ? <CheckIcon /> : <Spinner />}Words</p>')).toEqual([
      { place: "elsewhere", ownPlace: undefined },
      { place: "elsewhere", ownPlace: undefined },
    ]);
    expect(placed('<p><span className="mt-px">{icon}</span><span>Words</span></p>')).toEqual([{ place: "elsewhere", ownPlace: undefined }]);
    expect(placed("<Card icon={<InfoIcon />}>Words</Card>")).toEqual([{ place: "elsewhere", ownPlace: undefined }]);
    expect(placed('<p className="flex items-start gap-2"><BesideLine><InfoIcon className="mt-px text-muted" /></BesideLine>Words</p>')).toEqual([{ place: "beside", ownPlace: "mt-px" }]);
    // And one placed as it should be.
    expect(placed('<p className="flex items-start gap-2"><BesideLine><InfoIcon className="text-muted" /></BesideLine>Words</p>')).toEqual([{ place: "beside", ownPlace: undefined }]);
  });
});

describe("BesideLine", () => {
  const box = (props: Parameters<typeof BesideLine>[0]) => renderToStaticMarkup(createElement(BesideLine, props));
  const icon = createElement(InfoIcon, { size: 20 });

  it("is a box one line high with the icon in its middle", () => {
    expect(box({ children: icon })).toBe(`<span class="flex min-h-[1lh] shrink-0 items-center">${renderToStaticMarkup(icon)}</span>`);
  });

  it("takes the first line's text size where the row doesn't have it", () => {
    expect(box({ text: "label", className: "text-muted", children: icon })).toContain('<span class="flex min-h-[1lh] shrink-0 items-center text-label text-muted">');
  });
});
