import { parse } from "parse5";

export type ExtractLimits = {
  maxTextChars: number;
  maxTitleChars: number;
  maxDescriptionChars: number;
};

export type Extracted = { title: string | null; description: string | null; text: string };

// The part of parse5's tree this file reads.
type Node = {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
};

const SKIPPED = new Set([
  "script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed",
  "head", "nav", "header", "footer", "aside", "form", "button", "select", "dialog",
]);

const BLOCKS = new Set([
  "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "blockquote", "pre",
  "article", "main", "ul", "ol", "dl", "dt", "dd", "table", "figure", "figcaption", "hr", "address",
]);

const MIN_MAIN_CHARS = 500;

// Everything in C0 and C1 except tab and newline. Postgres rejects U+0000 in text.
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  // Do not leave half of a surrogate pair at the end.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end).trimEnd();
}

function clean(raw: string, max: number): string {
  const text = raw
    .toWellFormed()
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(/[  ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cut(text, max);
}

function oneLine(raw: string | undefined, max: number): string | null {
  if (!raw) return null;
  return clean(raw.replace(/\s+/g, " "), max) || null;
}

function attr(node: Node, name: string): string | undefined {
  return node.attrs?.find((entry) => entry.name === name)?.value;
}

function isHidden(node: Node): boolean {
  return attr(node, "hidden") !== undefined || attr(node, "aria-hidden")?.trim().toLowerCase() === "true";
}

type Region = { start: number; end: number; chars: number };

function extractHtml(html: string, limits: ExtractLimits): Extracted {
  const document = parse(html) as unknown as Node;

  const meta = new Map<string, string>();
  let titleTag: string | undefined;
  const readMeta = (node: Node) => {
    const key = (attr(node, "property") ?? attr(node, "name"))?.trim().toLowerCase();
    const content = attr(node, "content");
    if (key && content?.trim() && !meta.has(key)) meta.set(key, content);
  };
  const readTitle = (node: Node) => {
    if (titleTag?.trim()) return;
    titleTag = (node.childNodes ?? []).map((child) => child.value ?? "").join("");
  };

  // Kept text in document order. Regions are index ranges into it, so each
  // candidate's text is a slice and the tree is walked once.
  const pieces: string[] = [];
  let chars = 0;
  const emit = (piece: string) => {
    pieces.push(piece);
    chars += piece.length;
  };
  let main: Region | null = null;
  let firstH1: Region | null = null;

  type Frame = { node: Node; inPre: boolean; open?: { start: number; chars: number } };
  // An explicit stack, not recursion: a hostile page can nest elements far
  // deeper than the call stack allows.
  const stack: Frame[] = [{ node: document, inPre: false }];

  while (stack.length > 0) {
    const frame = stack.pop() as Frame;
    const { node } = frame;

    if (frame.open) {
      // Leaving an element.
      const tag = node.tagName as string;
      const region: Region = { start: frame.open.start, end: pieces.length, chars: chars - frame.open.chars };
      if (tag === "h1" && firstH1 === null) firstH1 = region;
      if ((tag === "article" || tag === "main") && (main === null || region.chars > main.chars)) {
        main = region;
      }
      if (BLOCKS.has(tag)) emit("\n");
      else if (tag === "td" || tag === "th") emit(" ");
      continue;
    }

    if (node.nodeName === "#text") {
      const value = node.value ?? "";
      // Outside <pre>, line breaks in the source are only spacing.
      emit(frame.inPre ? value : value.replace(/[ \t\n\r\f]+/g, " "));
      continue;
    }

    const tag = node.tagName;
    if (tag !== undefined) {
      if (tag === "meta") {
        readMeta(node);
        continue;
      }
      if (tag === "head") {
        for (const child of node.childNodes ?? []) {
          if (child.tagName === "meta") readMeta(child);
          else if (child.tagName === "title") readTitle(child);
        }
        continue;
      }
      if (tag === "title") {
        readTitle(node);
        continue;
      }
      if (SKIPPED.has(tag) || isHidden(node)) continue;
      if (tag === "br") {
        emit("\n");
        continue;
      }
      if (BLOCKS.has(tag)) emit("\n");
      stack.push({ node, inPre: frame.inPre, open: { start: pieces.length, chars } });
    }

    const children = node.childNodes ?? [];
    const inPre = frame.inPre || tag === "pre";
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], inPre });
    }
  }

  const textOf = (region: Region) => pieces.slice(region.start, region.end).join("");
  const h1 = firstH1 as Region | null;
  const candidate = main as Region | null;

  let text = "";
  if (candidate && candidate.chars >= MIN_MAIN_CHARS) {
    const mainText = clean(textOf(candidate), limits.maxTextChars);
    if (mainText.length >= MIN_MAIN_CHARS) text = mainText;
  }
  if (text === "") text = clean(pieces.join(""), limits.maxTextChars);

  return {
    title:
      oneLine(meta.get("og:title"), limits.maxTitleChars) ??
      oneLine(titleTag, limits.maxTitleChars) ??
      oneLine(meta.get("twitter:title"), limits.maxTitleChars) ??
      oneLine(h1 ? textOf(h1) : undefined, limits.maxTitleChars),
    description:
      oneLine(meta.get("og:description"), limits.maxDescriptionChars) ??
      oneLine(meta.get("description"), limits.maxDescriptionChars) ??
      oneLine(meta.get("twitter:description"), limits.maxDescriptionChars),
    text,
  };
}

/**
 * Turn a decoded page into plain text. The result holds no markup, no
 * attributes and no addresses lifted from the page. It is still untrusted.
 */
export function extractPage(kind: "html" | "text", decoded: string, limits: ExtractLimits): Extracted {
  if (kind === "text") {
    return { title: null, description: null, text: clean(decoded, limits.maxTextChars) };
  }
  return extractHtml(decoded, limits);
}
